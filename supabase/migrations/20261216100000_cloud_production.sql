-- Cloud Production: the least a worker can do, and a way to stop the cloud.
--
--   cloud_workers        every worker is a registered Supabase Auth user (worker id, auth user, valid until). Its
--                        ordinary session tokens (signed with the project's current signing key, one hour) get the
--                        role cloud_worker from the access token hook below. No shared JWT secret is needed, so the
--                        legacy secret can stay revoked. A worker that is not registered, has run out or is revoked
--                        gets nothing, even while its token's signature is valid.
--   worker functions     act only as the worker named in the token: a worker cannot claim, heartbeat or finish runs
--                        as another worker. (Each one checks the token, then does what it did before.)
--   storage              a worker reads and writes only the files of runs it holds right now, not every person's
--                        projects.
--   kill switch          admin_cloud_kill: no new runs, queued runs cancelled, running runs told to stop, and the AI
--                        gateway refuses every run token at once. admin_cloud_resume turns the cloud back on.
--
-- Direct SQL (the service role, or postgres in tests and maintenance) has no worker token and is not limited.
--
-- After this migration, turn the hook on: Dashboard → Authentication → Hooks → Customize Access Token (JWT) Claims →
-- Postgres function public.cloud_access_token_hook. Until then a worker signs in as an ordinary user and refuses to
-- start (apps/cloud/src/worker-session.ts).

-- ---------------------------------------------------------------------------------------------------------------
-- Workers.

create table if not exists private.cloud_workers (
  id text primary key check (id ~ '^[A-Za-z0-9_.-]{1,64}$'),
  -- The Supabase Auth user the worker signs in as. One user is one worker, and never a person's account.
  auth_user uuid not null unique,
  -- The registration's end: after it the worker gets no cloud_worker token and its old ones stop working.
  expires_at timestamptz not null,
  revoked_at timestamptz,
  revoked_reason text,
  last_seen_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
revoke all on private.cloud_workers from public, anon, authenticated;

alter table private.cloud_settings add column if not exists stopped_reason text;
alter table private.cloud_settings add column if not exists stopped_at timestamptz;

-- The cloud starts off in production: it is turned on (admin_cloud_resume) only after every check on the real server
-- has passed (apps/cloud/deploy/verify-server.sh, docs/molnproduktion.md).
update private.cloud_settings set enabled = false, stopped_reason = 'Off until the checks on the real server pass', stopped_at = now()
where id and stopped_at is null;

-- The worker named in the request's token, when the request comes from a worker (role cloud_worker); null for a
-- request with no token at all (direct SQL). Raises when the token is not the registered, valid one for that worker.
create or replace function private.cloud_worker_id() returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  claims jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  w private.cloud_workers;
begin
  if coalesce(current_setting('role', true), '') <> 'cloud_worker' then return null; end if;
  if claims is null then return null; end if;
  select * into w from private.cloud_workers
  where id = claims ->> 'worker_id' and auth_user::text = claims ->> 'sub' and revoked_at is null and expires_at > now();
  if not found then raise exception 'worker_not_allowed' using errcode = '42501'; end if;
  return w.id;
end $$;

-- The check in front of every worker function: the token's worker must be the worker the call is made for.
create or replace function private.cloud_worker_check(p_worker text) returns void
language plpgsql stable security definer set search_path = '' as $$
declare
  w text := private.cloud_worker_id();
begin
  if w is not null and w is distinct from p_worker then raise exception 'worker_not_allowed' using errcode = '42501'; end if;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- The worker functions: the earlier ones move to private, and the public ones check the token first. A later
-- migration that changes one of them changes the private one.

do $$
declare
  f text;
begin
  foreach f in array array[
    'cloud_run_claim(text, integer)', 'cloud_run_heartbeat(uuid, text, integer)', 'cloud_run_save(uuid, text, jsonb)',
    'cloud_run_event(uuid, text, text, jsonb)', 'cloud_run_ask(uuid, text, text, text, text, text)',
    'cloud_run_answer(uuid, text, uuid, boolean)', 'cloud_run_finish(uuid, text, text, text, jsonb)', 'cloud_run_token(uuid, text, integer)'
  ] loop
    if to_regprocedure('public.' || f) is not null and to_regprocedure('private.' || f) is null then
      execute format('alter function public.%s set schema private', f);
      execute format('revoke all on function private.%s from public, anon, authenticated, cloud_worker', f);
    end if;
  end loop;
end $$;

create or replace function public.cloud_run_claim(p_worker text, p_lease_seconds integer default 120) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.cloud_worker_check(p_worker);
  update private.cloud_workers set last_seen_at = now() where id = p_worker;
  -- The cloud is switched off: nothing new is taken.
  if not coalesce((select enabled from private.cloud_settings where id), false) then return null; end if;
  return private.cloud_run_claim(p_worker, p_lease_seconds);
end $$;

create or replace function public.cloud_run_heartbeat(p_run uuid, p_worker text, p_lease_seconds integer default 120) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.cloud_worker_check(p_worker);
  update private.cloud_workers set last_seen_at = now() where id = p_worker;
  return private.cloud_run_heartbeat(p_run, p_worker, p_lease_seconds);
end $$;

create or replace function public.cloud_run_save(p_run uuid, p_worker text, p_journal jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform private.cloud_worker_check(p_worker);
  return private.cloud_run_save(p_run, p_worker, p_journal);
end $$;

create or replace function public.cloud_run_event(p_run uuid, p_worker text, p_kind text, p_data jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform private.cloud_worker_check(p_worker);
  return private.cloud_run_event(p_run, p_worker, p_kind, p_data);
end $$;

create or replace function public.cloud_run_ask(p_run uuid, p_worker text, p_kind text, p_agent text, p_title text, p_detail text) returns uuid
language plpgsql security definer set search_path = '' as $$
begin
  perform private.cloud_worker_check(p_worker);
  return private.cloud_run_ask(p_run, p_worker, p_kind, p_agent, p_title, p_detail);
end $$;

create or replace function public.cloud_run_answer(p_run uuid, p_worker text, p_approval uuid, p_give_up boolean default false) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform private.cloud_worker_check(p_worker);
  return private.cloud_run_answer(p_run, p_worker, p_approval, p_give_up);
end $$;

create or replace function public.cloud_run_finish(p_run uuid, p_worker text, p_status text, p_summary text, p_result jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform private.cloud_worker_check(p_worker);
  return private.cloud_run_finish(p_run, p_worker, p_status, p_summary, p_result);
end $$;

create or replace function public.cloud_run_token(p_run uuid, p_worker text, p_seconds integer default 3600) returns text
language plpgsql security definer set search_path = '' as $$
begin
  perform private.cloud_worker_check(p_worker);
  if not coalesce((select enabled from private.cloud_settings where id), false) then raise exception 'cloud_off' using errcode = 'P0001'; end if;
  return private.cloud_run_token(p_run, p_worker, p_seconds);
end $$;

-- The gateway takes no run token while the cloud is off, or from a worker that is no longer allowed.
create or replace function public.gateway_run_token(p_token text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  t private.cloud_run_tokens;
  r public.cloud_runs;
begin
  if p_token is null or p_token !~ '^orqrun_[0-9a-f]{64}$' then return null; end if;
  if not coalesce((select enabled from private.cloud_settings where id), false) then return null; end if;
  select * into t from private.cloud_run_tokens where hash = private.token_hash(p_token) and expires_at > now();
  if not found then return null; end if;
  if exists (select 1 from private.cloud_workers w where w.id = t.worker and (w.revoked_at is not null or w.expires_at <= now())) then return null; end if;
  select * into r from public.cloud_runs where id = t.run_id and worker = t.worker and status in ('running', 'waiting') and not stop_requested;
  if not found then return null; end if;
  return jsonb_build_object('user_id', r.user_id, 'run_id', r.id, 'cap_micros', r.budget_micros, 'project_id', r.project_id);
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Storage: a worker reaches only the files of the runs it holds now (the project's files and the run's own
-- checkpoints). A request without a token (direct SQL) is not limited.

create or replace function private.cloud_worker_may(p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  w text := private.cloud_worker_id();
begin
  if w is null then return coalesce(current_setting('role', true), '') <> 'cloud_worker' or nullif(current_setting('request.jwt.claims', true), '') is null; end if;
  return exists (
    select 1 from public.cloud_runs r
    where r.worker = w and r.status in ('running', 'waiting')
      and (starts_with(p_name, '_runs/' || r.id::text || '/') or starts_with(p_name, r.user_id::text || '/' || r.project_id || '/'))
  );
end $$;

drop policy if exists "Cloud workers keep project files" on storage.objects;
create policy "Cloud workers keep project files" on storage.objects for all to cloud_worker
  using (bucket_id = 'cloud-projects' and private.cloud_worker_may(name))
  with check (bucket_id = 'cloud-projects' and private.cloud_worker_may(name));

-- ---------------------------------------------------------------------------------------------------------------
-- For the operator: an admin signed in to Orqestra, or the database owner in Supabase's SQL editor (no request, no
-- role set: only someone who already holds the database can be there), so the kill switch works even when the app
-- or the admins' accounts do not.
create or replace function private.cloud_operator() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if session_user in ('postgres', 'supabase_admin') and coalesce(current_setting('role', true), 'none') = 'none'
     and coalesce(current_setting('request.jwt.claims', true), '') = '' then
    return;
  end if;
  perform private.require_admin();
end $$;
revoke all on function private.cloud_operator() from public, anon, authenticated, cloud_worker;


-- Registers a worker (new worker, or renewal: a new end date). The worker is a Supabase Auth user made for it alone
-- (Dashboard → Authentication → Users → Add user), never a person's account: an admin, or a user with credits,
-- projects or friends, is refused.
create or replace function public.admin_cloud_worker_register(p_worker text, p_email text, p_days integer default 30) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid;
  until timestamptz;
begin
  perform private.cloud_operator();
  if p_worker is null or p_worker !~ '^[A-Za-z0-9_.-]{1,64}$' then raise exception 'bad_worker' using errcode = 'P0001'; end if;
  if p_days is null or p_days < 1 or p_days > 90 then raise exception 'bad_days' using errcode = 'P0001'; end if;
  select id into u from auth.users where lower(email) = lower(trim(p_email));
  if u is null then raise exception 'unknown_user' using errcode = 'P0001'; end if;
  if exists (select 1 from private.admins where user_id = u)
     or (to_regclass('public.billing_accounts') is not null and exists (select 1 from public.billing_accounts where user_id = u))
     or (to_regclass('public.cloud_runs') is not null and exists (select 1 from public.cloud_runs where user_id = u)) then
    raise exception 'not_a_worker_account' using errcode = 'P0001';
  end if;
  if exists (select 1 from private.cloud_workers where auth_user = u and id <> p_worker) then
    raise exception 'user_is_another_worker' using errcode = 'P0001';
  end if;
  until := now() + make_interval(days => p_days);
  insert into private.cloud_workers (id, auth_user, expires_at) values (p_worker, u, until)
  on conflict (id) do update set auth_user = excluded.auth_user, expires_at = excluded.expires_at, revoked_at = null, revoked_reason = null, updated_at = now();
  return jsonb_build_object('worker', p_worker, 'expires_at', until);
end $$;

-- Supabase Auth's "Customize Access Token (JWT) Claims" hook. A registered, valid worker's token gets the role
-- cloud_worker, its worker id and its end date. A worker that is revoked or has run out gets the role anon (nothing).
-- Every other user's claims are returned unchanged, also if anything here fails, so a fault can never stop people
-- signing in or give anyone more than they had.
create or replace function public.cloud_access_token_hook(event jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  claims jsonb := event -> 'claims';
  w private.cloud_workers;
begin
  begin
    select * into w from private.cloud_workers where auth_user = (event ->> 'user_id')::uuid;
    if not found then return event; end if;
    if w.revoked_at is null and w.expires_at > now() then
      claims := claims || jsonb_build_object('role', 'cloud_worker', 'worker_id', w.id, 'worker_until', extract(epoch from w.expires_at)::bigint);
    else
      claims := claims || jsonb_build_object('role', 'anon');
    end if;
    return jsonb_build_object('claims', claims);
  exception when others then
    return event;
  end;
end $$;

-- Revokes a worker. Its runs are failed rather than handed to another worker: a worker that may be
-- compromised may also have changed their journals.
create or replace function public.admin_cloud_worker_revoke(p_worker text, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  n integer;
begin
  perform private.cloud_operator();
  update private.cloud_workers set revoked_at = now(), revoked_reason = left(coalesce(p_reason, ''), 300), updated_at = now() where id = p_worker;
  if not found then raise exception 'unknown_worker' using errcode = 'P0001'; end if;
  -- Its sessions end too, so it cannot renew a token. Tokens it already has are refused by cloud_worker_id().
  if to_regclass('auth.sessions') is not null then
    execute 'delete from auth.sessions where user_id = (select auth_user from private.cloud_workers where id = $1)' using p_worker;
  end if;
  update public.cloud_runs set status = 'failed', summary = 'Stopped by the operator for safety. Nothing more was charged.', finished_at = now(), updated_at = now(),
    worker = null, lease_until = null
  where worker = p_worker and status in ('running', 'waiting');
  get diagnostics n = row_count;
  delete from private.cloud_run_tokens where worker = p_worker;
  return jsonb_build_object('worker', p_worker, 'runs_failed', n);
end $$;

-- The kill switch. Takes effect at once for AI (the gateway refuses run tokens) and within a heartbeat for the
-- containers (the workers stop every run they hold).
create or replace function public.admin_cloud_kill(p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  cancelled integer;
  stopping integer;
begin
  perform private.cloud_operator();
  if coalesce(trim(p_reason), '') = '' then raise exception 'reason_needed' using errcode = 'P0001'; end if;
  update private.cloud_settings set enabled = false, stopped_reason = left(p_reason, 300), stopped_at = now() where id;
  update public.cloud_runs set status = 'cancelled', summary = 'The cloud was switched off by the operator.', finished_at = now(), updated_at = now()
  where status = 'queued';
  get diagnostics cancelled = row_count;
  update public.cloud_runs set stop_requested = true, updated_at = now() where status in ('running', 'waiting') and not stop_requested;
  get diagnostics stopping = row_count;
  return jsonb_build_object('cancelled', cancelled, 'stopping', stopping);
end $$;

create or replace function public.admin_cloud_resume() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.cloud_operator();
  update private.cloud_settings set enabled = true, stopped_reason = null, stopped_at = null where id;
  return jsonb_build_object('enabled', true);
end $$;

create or replace function public.admin_cloud_status() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  s private.cloud_settings;
begin
  perform private.cloud_operator();
  select * into s from private.cloud_settings where id;
  return jsonb_build_object(
    'enabled', s.enabled, 'stopped_reason', s.stopped_reason, 'stopped_at', s.stopped_at,
    'max_concurrent', s.max_concurrent, 'runs_per_day', s.runs_per_day,
    'active', (select count(*) from public.cloud_runs where status in ('queued', 'running', 'waiting')),
    'workers', coalesce((select jsonb_agg(jsonb_build_object('id', w.id, 'expires_at', w.expires_at, 'revoked', w.revoked_at is not null,
      'last_seen_at', w.last_seen_at, 'runs', (select count(*) from public.cloud_runs r where r.worker = w.id and r.status in ('running', 'waiting'))) order by w.id)
      from private.cloud_workers w), '[]'::jsonb)
  );
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Grants.

revoke all on function private.cloud_worker_id() from public, anon, authenticated;
revoke all on function private.cloud_worker_check(text) from public, anon, authenticated;
revoke all on function private.cloud_worker_may(text) from public, anon, authenticated;
grant usage on schema private to cloud_worker;
grant execute on function private.cloud_worker_may(text) to cloud_worker;

revoke all on function public.cloud_run_claim(text, integer) from public, anon, authenticated;
revoke all on function public.cloud_run_heartbeat(uuid, text, integer) from public, anon, authenticated;
revoke all on function public.cloud_run_save(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.cloud_run_event(uuid, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.cloud_run_ask(uuid, text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.cloud_run_answer(uuid, text, uuid, boolean) from public, anon, authenticated;
revoke all on function public.cloud_run_finish(uuid, text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.cloud_run_token(uuid, text, integer) from public, anon, authenticated;
revoke all on function public.gateway_run_token(text) from public, anon, authenticated, cloud_worker;
grant execute on function public.cloud_run_claim(text, integer) to cloud_worker, service_role;
grant execute on function public.cloud_run_heartbeat(uuid, text, integer) to cloud_worker, service_role;
grant execute on function public.cloud_run_save(uuid, text, jsonb) to cloud_worker, service_role;
grant execute on function public.cloud_run_event(uuid, text, text, jsonb) to cloud_worker, service_role;
grant execute on function public.cloud_run_ask(uuid, text, text, text, text, text) to cloud_worker, service_role;
grant execute on function public.cloud_run_answer(uuid, text, uuid, boolean) to cloud_worker, service_role;
grant execute on function public.cloud_run_finish(uuid, text, text, text, jsonb) to cloud_worker, service_role;
grant execute on function public.cloud_run_token(uuid, text, integer) to cloud_worker, service_role;
grant execute on function public.gateway_run_token(text) to service_role;

revoke all on function public.admin_cloud_worker_register(text, text, integer) from public, anon;
revoke all on function public.cloud_access_token_hook(jsonb) from public, anon, authenticated, cloud_worker;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    grant usage on schema public to supabase_auth_admin;
    grant execute on function public.cloud_access_token_hook(jsonb) to supabase_auth_admin;
  end if;
end $$;
revoke all on function public.admin_cloud_worker_revoke(text, text) from public, anon;
revoke all on function public.admin_cloud_kill(text) from public, anon;
revoke all on function public.admin_cloud_resume() from public, anon;
revoke all on function public.admin_cloud_status() from public, anon;
grant execute on function public.admin_cloud_worker_register(text, text, integer) to authenticated;
grant execute on function public.admin_cloud_worker_revoke(text, text) to authenticated;
grant execute on function public.admin_cloud_kill(text) to authenticated;
grant execute on function public.admin_cloud_resume() to authenticated;
grant execute on function public.admin_cloud_status() to authenticated;

-- A run's budget counts the open reservations of its agents at their highest possible cost. With a lead and
-- two helpers asking at the same moment, the reservations alone can pass the run's cap although little is spent.
-- Such a refusal is "busy", not "used up": the engine waits for the other answers and asks again. Only what is
-- already charged (plus this request) decides that the budget is used up.
alter function public.gateway_reserve(uuid, text, text, text, bigint, bigint, text, text, uuid, bigint) set schema private;
revoke all on function private.gateway_reserve(uuid, text, text, text, bigint, bigint, text, text, uuid, bigint) from public, anon, authenticated, service_role;

create function public.gateway_reserve(p_user uuid, p_provider text, p_model text, p_project text, p_micros bigint, p_provider_micros bigint,
  p_agent text default null, p_task text default null, p_run uuid default null, p_run_cap bigint default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r jsonb;
  charged bigint;
begin
  r := private.gateway_reserve(p_user, p_provider, p_model, p_project, p_micros, p_provider_micros, p_agent, p_task, p_run, p_run_cap);
  if r->>'reason' = 'run_budget' then
    select coalesce(sum(coalesce(u.charged_micros, 0)), 0) into charged
      from public.gateway_holds h left join public.ai_usage u on u.hold_id = h.id
      where h.user_id = p_user and h.run_id = p_run and h.settled_at is not null;
    if charged + p_micros <= p_run_cap then r := jsonb_set(r, '{reason}', '"run_busy"'); end if;
  end if;
  return r;
end $$;
revoke all on function public.gateway_reserve(uuid, text, text, text, bigint, bigint, text, text, uuid, bigint) from public, anon, authenticated;
grant execute on function public.gateway_reserve(uuid, text, text, text, bigint, bigint, text, text, uuid, bigint) to service_role;
