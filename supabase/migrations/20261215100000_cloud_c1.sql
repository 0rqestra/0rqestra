-- Cloud Execution C1 (docs/molnkorning.md): what the prototype (20261214100000_cloud_runs) needs before real people
-- use it. Commercial only; not run anywhere without Philip's approval.
--
--   cloud_worker role   the worker's own database role: only the worker functions, nothing else (not the service role).
--   run tokens          the worker reaches the AI gateway with a short-lived token for one run (x-orqestra-run-token),
--                       never with the person's sign-in or a provider key. The token works only while that worker holds
--                       the run, and the gateway charges the run's owner with the run's budget as a hard cap.
--   budget reservation  several runs at once (max_concurrent) may not together promise more than the account holds.
--   costs               each finished run's cost, split: AI, CPU, memory, storage, network; for the admin panel and
--                       pricing. Only AI is charged to the person today (through the gateway).
--   project storage     the bucket cloud-projects: <user>/<project>/... A person reads their own files; workers write.

-- ---------------------------------------------------------------------------------------------------------------
-- The worker's role. PostgREST switches to it from a JWT with role "cloud_worker" (signed with the project's JWT
-- secret by Philip, kept on the worker machine only).

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'cloud_worker') then create role cloud_worker nologin noinherit; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticator') then execute 'grant cloud_worker to authenticator'; end if;
end $$;
grant usage on schema public to cloud_worker;

-- ---------------------------------------------------------------------------------------------------------------
-- Settings: concurrent runs, and the rates behind cloud costs (micro-USD per unit; placeholders until a worker runs
-- on a real machine and its bill is known).

alter table private.cloud_settings add column if not exists max_concurrent integer not null default 1 check (max_concurrent between 1 and 20);
alter table private.cloud_settings add column if not exists rates jsonb not null default
  '{"cpu_second": 2.5, "memory_gb_second": 1.2, "storage_gb_hour": 27.4, "network_gb": 10000}'::jsonb;

-- ---------------------------------------------------------------------------------------------------------------
-- What a run has used of its AI budget so far: held and not yet settled, or charged (the gateway's own books).

create or replace function private.cloud_run_ai_used(p_run uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(case when h.settled_at is null then h.held_micros else coalesce(u.charged_micros, 0) end), 0)::bigint
  from public.cloud_runs r
  join public.gateway_holds h on h.user_id = r.user_id and h.run_id = r.id
  left join public.ai_usage u on u.hold_id = h.id
  where r.id = p_run
$$;
revoke all on function private.cloud_run_ai_used(uuid) from public, anon, authenticated;

-- Starting: as before, plus several runs at once up to max_concurrent, and the budget reserved: what the person's
-- other active runs may still spend is set aside first.
create or replace function public.cloud_run_start(p_project text, p_goal text, p_budget_micros bigint, p_preapproved text[] default '{}', p_repo text default null, p_limits jsonb default '{}'::jsonb)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  s private.cloud_settings;
  run uuid;
  active integer;
  reserved bigint;
  balance bigint;
begin
  if me is null then raise exception 'not_signed_in' using errcode = '42501'; end if;
  select * into s from private.cloud_settings where id;
  if not coalesce(s.enabled, false) then raise exception 'cloud_off' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.billing_testers where user_id = me) then raise exception 'cloud_testers_only' using errcode = '42501'; end if;
  if not exists (select 1 from public.sync_items where user_id = me and kind = 'project' and id = p_project and not deleted) then
    raise exception 'unknown_project' using errcode = 'P0001';
  end if;
  if p_budget_micros is null or p_budget_micros < 1 then raise exception 'bad_budget' using errcode = 'P0001'; end if;
  -- Two starts at the same moment are counted one after the other.
  perform pg_advisory_xact_lock(hashtext('cloud_run_start'), hashtext(me::text));
  select count(*), coalesce(sum(greatest(r.budget_micros - private.cloud_run_ai_used(r.id), 0)), 0)
    into active, reserved
    from public.cloud_runs r where r.user_id = me and r.status in ('queued', 'running', 'waiting');
  if active >= s.max_concurrent then raise exception 'cloud_busy' using errcode = 'P0001'; end if;
  -- One project at a time: two runs writing the same project would overwrite each other's work.
  if exists (select 1 from public.cloud_runs where user_id = me and project_id = p_project and status in ('queued', 'running', 'waiting')) then
    raise exception 'cloud_project_busy' using errcode = 'P0001';
  end if;
  if (select count(*) from public.cloud_runs where user_id = me and created_at > now() - interval '1 day') >= s.runs_per_day then
    raise exception 'cloud_daily_limit' using errcode = 'P0001';
  end if;
  balance := coalesce((select balance_micros from public.billing_accounts where user_id = me), 0);
  if reserved + p_budget_micros > balance then raise exception 'cloud_budget_over_balance' using errcode = 'P0001'; end if;
  insert into public.cloud_runs (user_id, project_id, goal, repo_url, preapproved, limits, budget_micros)
  values (me, p_project, p_goal, p_repo, coalesce(p_preapproved, '{}'), coalesce(p_limits, '{}'::jsonb), p_budget_micros)
  returning id into run;
  return run;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Run tokens for the AI gateway.

create table if not exists private.cloud_run_tokens (
  hash text primary key check (hash ~ '^[0-9a-f]{64}$'),
  run_id uuid not null references public.cloud_runs (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  worker text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists cloud_run_tokens_run on private.cloud_run_tokens (run_id);
revoke all on private.cloud_run_tokens from public, anon, authenticated;

create or replace function private.token_hash(p_token text) returns text
language sql immutable set search_path = '' as $$ select encode(sha256(convert_to(p_token, 'UTF8')), 'hex') $$;

-- A new token for the run this worker holds (shown once; only its hash is kept). Lives p_seconds (at most an hour);
-- the worker asks for a new one before it runs out.
create or replace function public.cloud_run_token(p_run uuid, p_worker text, p_seconds integer default 3600) returns text
language plpgsql security definer set search_path = '' as $$
declare
  r public.cloud_runs;
  token text;
begin
  select * into r from public.cloud_runs where id = p_run and worker = p_worker and status in ('running', 'waiting');
  if not found then raise exception 'not_your_run' using errcode = '42501'; end if;
  token := 'orqrun_' || replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  delete from private.cloud_run_tokens where run_id = p_run and expires_at < now();
  insert into private.cloud_run_tokens (hash, run_id, user_id, worker, expires_at)
  values (private.token_hash(token), p_run, r.user_id, p_worker, now() + make_interval(secs => least(greatest(coalesce(p_seconds, 3600), 60), 3600)));
  return token;
end $$;

-- For the gateway (service role): whose run a token is for, and the run's budget as the hard cap. null: the token
-- is unknown, expired, the run is over, or another worker holds it now.
create or replace function public.gateway_run_token(p_token text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  t private.cloud_run_tokens;
  r public.cloud_runs;
begin
  if p_token is null or p_token !~ '^orqrun_[0-9a-f]{64}$' then return null; end if;
  select * into t from private.cloud_run_tokens where hash = private.token_hash(p_token) and expires_at > now();
  if not found then return null; end if;
  select * into r from public.cloud_runs where id = t.run_id and worker = t.worker and status in ('running', 'waiting') and not stop_requested;
  if not found then return null; end if;
  return jsonb_build_object('user_id', r.user_id, 'run_id', r.id, 'cap_micros', r.budget_micros, 'project_id', r.project_id);
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Costs per run.

create table if not exists public.cloud_run_costs (
  run_id uuid primary key references public.cloud_runs (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  ai_micros bigint not null default 0,
  cpu_micros bigint not null default 0,
  memory_micros bigint not null default 0,
  storage_micros bigint not null default 0,
  network_micros bigint not null default 0,
  total_micros bigint not null default 0,
  -- What was measured (cpu_seconds, memory_gb_seconds, storage_gb_hours, network_bytes, wall_seconds) and the rates.
  usage jsonb not null default '{}'::jsonb,
  rates jsonb not null default '{}'::jsonb,
  at timestamptz not null default now()
);
create index if not exists cloud_run_costs_at on public.cloud_run_costs (at);
alter table public.cloud_run_costs enable row level security;
drop policy if exists cloud_run_costs_own on public.cloud_run_costs;
create policy cloud_run_costs_own on public.cloud_run_costs for select to authenticated using (user_id = auth.uid());
revoke all on public.cloud_run_costs from public, anon, authenticated;
grant select on public.cloud_run_costs to authenticated;

-- A number from the worker's measurements, never negative, never absurd.
create or replace function private.cloud_measure(p_usage jsonb, p_key text) returns numeric
language sql immutable set search_path = '' as $$
  select least(greatest(coalesce(case when jsonb_typeof(p_usage -> p_key) = 'number' then (p_usage ->> p_key)::numeric end, 0), 0), 1e12)
$$;

-- Finishing: as before, plus the run's tokens end and its costs are written.
create or replace function public.cloud_run_finish(p_run uuid, p_worker text, p_status text, p_summary text, p_result jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  mine boolean;
  r public.cloud_runs;
  u jsonb := coalesce(p_result -> 'measured', '{}'::jsonb);
  rates jsonb := (select s.rates from private.cloud_settings s where s.id);
  ai bigint;
  cpu bigint;
  mem bigint;
  store bigint;
  net bigint;
begin
  if p_status not in ('done', 'blocked', 'limit', 'stopped', 'failed') then raise exception 'bad_status' using errcode = 'P0001'; end if;
  update public.cloud_runs set status = p_status, summary = left(p_summary, 20000), result = p_result, finished_at = now(), updated_at = now(),
    worker = null, lease_until = null
  where id = p_run and worker = p_worker and status in ('running', 'waiting')
  returning * into r;
  mine := found;
  if not mine then return false; end if;
  update public.cloud_approvals set answer = false, answered_at = now() where run_id = p_run and answer is null;
  delete from private.cloud_run_tokens where run_id = p_run;
  ai := private.cloud_run_ai_used(p_run);
  cpu := round(private.cloud_measure(u, 'cpu_seconds') * private.cloud_measure(rates, 'cpu_second'));
  mem := round(private.cloud_measure(u, 'memory_gb_seconds') * private.cloud_measure(rates, 'memory_gb_second'));
  store := round(private.cloud_measure(u, 'storage_gb_hours') * private.cloud_measure(rates, 'storage_gb_hour'));
  net := round(private.cloud_measure(u, 'network_bytes') / 1e9 * private.cloud_measure(rates, 'network_gb'));
  insert into public.cloud_run_costs (run_id, user_id, ai_micros, cpu_micros, memory_micros, storage_micros, network_micros, total_micros, usage, rates)
  values (p_run, r.user_id, ai, cpu, mem, store, net, ai + cpu + mem + store + net, u, coalesce(rates, '{}'::jsonb))
  on conflict (run_id) do update set ai_micros = excluded.ai_micros, cpu_micros = excluded.cpu_micros, memory_micros = excluded.memory_micros,
    storage_micros = excluded.storage_micros, network_micros = excluded.network_micros, total_micros = excluded.total_micros,
    usage = excluded.usage, rates = excluded.rates, at = now();
  return true;
end $$;

-- For the admin panel: cloud runs and their costs over the last p_days days, in total and per day.
create or replace function public.admin_cloud_costs(p_days integer default 30) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  days integer := least(greatest(coalesce(p_days, 30), 1), 366);
  since timestamptz := date_trunc('day', now()) - make_interval(days => least(greatest(coalesce(p_days, 30), 1), 366) - 1);
begin
  perform private.require_admin();
  return jsonb_build_object(
    'days', days,
    'runs', (select count(*) from public.cloud_runs where created_at >= since),
    'by_status', coalesce((select jsonb_object_agg(status, n) from (select status, count(*) n from public.cloud_runs where created_at >= since group by status) x), '{}'::jsonb),
    'total', (select jsonb_build_object('ai', coalesce(sum(ai_micros), 0), 'cpu', coalesce(sum(cpu_micros), 0), 'memory', coalesce(sum(memory_micros), 0),
      'storage', coalesce(sum(storage_micros), 0), 'network', coalesce(sum(network_micros), 0), 'total', coalesce(sum(total_micros), 0),
      'per_run', coalesce(round(avg(total_micros)), 0)) from public.cloud_run_costs where at >= since),
    'per_day', coalesce((select jsonb_agg(d order by d ->> 'day') from (
      select jsonb_build_object('day', to_char(date_trunc('day', at), 'YYYY-MM-DD'), 'runs', count(*), 'ai', sum(ai_micros),
        'compute', sum(cpu_micros + memory_micros), 'storage', sum(storage_micros), 'network', sum(network_micros), 'total', sum(total_micros)) d
      from public.cloud_run_costs where at >= since group by date_trunc('day', at)) x), '[]'::jsonb)
  );
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Project storage for cloud runs: cloud-projects/<user>/<project>/<path>. A person reads their own; only workers write.

insert into storage.buckets (id, name, public, file_size_limit)
values ('cloud-projects', 'cloud-projects', false, 104857600)
on conflict (id) do nothing;

drop policy if exists "People read their own cloud project files" on storage.objects;
create policy "People read their own cloud project files" on storage.objects for select to authenticated
  using (bucket_id = 'cloud-projects' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "Cloud workers keep project files" on storage.objects;
create policy "Cloud workers keep project files" on storage.objects for all to cloud_worker
  using (bucket_id = 'cloud-projects') with check (bucket_id = 'cloud-projects');
grant usage on schema storage to cloud_worker;
grant select, insert, update, delete on storage.objects to cloud_worker;
grant select on storage.buckets to cloud_worker;

-- ---------------------------------------------------------------------------------------------------------------
-- Grants: the worker functions to the worker's role (the service role keeps them for tests and maintenance).

revoke all on function private.token_hash(text) from public, anon, authenticated;
revoke all on function private.cloud_measure(jsonb, text) from public, anon, authenticated;
revoke all on function public.cloud_run_token(uuid, text, integer) from public, anon, authenticated;
revoke all on function public.gateway_run_token(text) from public, anon, authenticated, cloud_worker;
revoke all on function public.admin_cloud_costs(integer) from public, anon;
grant execute on function public.cloud_run_token(uuid, text, integer) to service_role, cloud_worker;
grant execute on function public.gateway_run_token(text) to service_role;
grant execute on function public.admin_cloud_costs(integer) to authenticated;
grant execute on function public.cloud_run_claim(text, integer) to cloud_worker;
grant execute on function public.cloud_run_heartbeat(uuid, text, integer) to cloud_worker;
grant execute on function public.cloud_run_save(uuid, text, jsonb) to cloud_worker;
grant execute on function public.cloud_run_event(uuid, text, text, jsonb) to cloud_worker;
grant execute on function public.cloud_run_ask(uuid, text, text, text, text, text) to cloud_worker;
grant execute on function public.cloud_run_answer(uuid, text, uuid, boolean) to cloud_worker;
grant execute on function public.cloud_run_finish(uuid, text, text, text, jsonb) to cloud_worker;
