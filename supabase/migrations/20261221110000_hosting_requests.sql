-- Project Hosting, requests and status (docs/hosting-plan.md): how the app asks the hosting worker to deploy, stop, start,
-- restart or roll back a project, and how it sees the answer. PROPOSAL, not applied anywhere. For both projects, like
-- 20261221100000_project_hosting.sql, which it builds on. Philip approves it before it is applied (supabase/README.md).
--
--   hosting_requests  what a person asked for, one row per request, taken by one worker at a time (SKIP LOCKED, a lease).
--   hosting_status    what the worker last said about each hosted project: its state, version, address, last error and log.
--   private.hosting_settings  the switch (OFF until Philip turns it on), and how many requests one person may have waiting.
--
-- People ask and read through functions and RLS; workers use the service role. A worker that stops before it finishes
-- leaves a request that is closed as failed when the next worker looks, never run twice.

create table if not exists private.hosting_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  max_pending integer not null default 5 check (max_pending between 1 and 50)
);
insert into private.hosting_settings (id) values (true) on conflict (id) do nothing;
revoke all on private.hosting_settings from public, anon, authenticated;

create table if not exists public.hosting_requests (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  project_id text not null check (project_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  action text not null check (action in ('deploy', 'stop', 'start', 'restart', 'rollback')),
  -- What the person set by hand (start command, port, folder to serve) and the limits they asked for; the worker checks both.
  manual jsonb check (manual is null or jsonb_typeof(manual) = 'object'),
  limits jsonb not null default '{}'::jsonb check (jsonb_typeof(limits) = 'object'),
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  worker text,
  lease_until timestamptz,
  message text check (message is null or char_length(message) <= 500),
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists hosting_requests_queue on public.hosting_requests (created_at) where status in ('queued', 'running');
create index if not exists hosting_requests_owner on public.hosting_requests (owner_id, created_at desc);

create table if not exists public.hosting_status (
  owner_id uuid not null references auth.users (id) on delete cascade,
  project_id text not null check (project_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  status jsonb not null check (jsonb_typeof(status) = 'object'),
  url text check (url is null or url ~ '^https://[a-z0-9.-]{3,200}/$'),
  updated_at timestamptz not null default now(),
  primary key (owner_id, project_id)
);

alter table public.hosting_requests enable row level security;
alter table public.hosting_status enable row level security;

drop policy if exists hosting_requests_owner on public.hosting_requests;
create policy hosting_requests_owner on public.hosting_requests for select to authenticated using (owner_id = auth.uid());
drop policy if exists hosting_status_owner on public.hosting_status;
create policy hosting_status_owner on public.hosting_status for select to authenticated using (owner_id = auth.uid());
drop policy if exists hosting_status_members on public.hosting_status;
create policy hosting_status_members on public.hosting_status for select to authenticated using (
  exists (select 1 from public.hosted_projects h where h.owner_id = hosting_status.owner_id and h.project_id = hosting_status.project_id
          and h.access = 'shared' and private.is_project_member(h.shared_project_id))
);

revoke all on public.hosting_requests, public.hosting_status from public, anon, authenticated;
-- The worker's name and lease stay on the server.
grant select (id, owner_id, project_id, action, manual, limits, status, message, created_at, finished_at) on public.hosting_requests to authenticated;
grant select on public.hosting_status to authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- For people (authenticated)

create or replace function public.hosting_request(p_project text, p_action text, p_manual jsonb default null, p_limits jsonb default '{}'::jsonb)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  cfg record;
  id uuid;
begin
  if me is null then raise exception 'not_signed_in'; end if;
  select enabled, max_pending into cfg from private.hosting_settings where private.hosting_settings.id;
  if not coalesce(cfg.enabled, false) then raise exception 'hosting_off'; end if;
  if p_project is null or p_project !~ '^[A-Za-z0-9_-]{1,64}$' then raise exception 'hosting_bad_project'; end if;
  if p_action not in ('deploy', 'stop', 'start', 'restart', 'rollback') then raise exception 'hosting_bad_action'; end if;
  if (select count(*) from public.hosting_requests where owner_id = me and status in ('queued', 'running')) >= cfg.max_pending then
    raise exception 'hosting_busy';
  end if;
  -- A hosted project is private until its owner says otherwise (hosting_set_access).
  insert into public.hosted_projects (owner_id, project_id) values (me, p_project) on conflict (owner_id, project_id) do nothing;
  insert into public.hosting_requests (owner_id, project_id, action, manual, limits)
  values (me, p_project, p_action, p_manual, coalesce(p_limits, '{}'::jsonb)) returning hosting_requests.id into id;
  return id;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- For workers (service role only)

-- The oldest waiting request, now this worker's for `p_lease_seconds`. First, requests whose worker stopped are closed as failed.
create or replace function public.hosting_claim(p_worker text, p_lease_seconds integer)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r record;
begin
  if p_worker is null or p_worker !~ '^[A-Za-z0-9_.-]{1,64}$' or p_lease_seconds not between 10 and 3600 then raise exception 'hosting_bad_claim'; end if;
  -- Where the commercial worker registry exists (cloud_production), the token's worker must be the worker this call is made for.
  if to_regprocedure('private.cloud_worker_check(text)') is not null then execute 'select private.cloud_worker_check($1)' using p_worker; end if;
  update public.hosting_requests set status = 'failed', message = 'The hosting worker stopped before it finished. Try again.', finished_at = now()
    where status = 'running' and lease_until < now();
  select * into r from public.hosting_requests where status = 'queued' order by created_at for update skip locked limit 1;
  if not found then return null; end if;
  update public.hosting_requests set status = 'running', worker = p_worker, lease_until = now() + make_interval(secs => p_lease_seconds) where id = r.id;
  return jsonb_build_object('id', r.id, 'owner_id', r.owner_id, 'project_id', r.project_id, 'action', r.action, 'manual', r.manual, 'limits', r.limits);
end $$;

create or replace function public.hosting_finish(p_request uuid, p_worker text, p_status text, p_message text)
returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if p_status not in ('done', 'failed') then raise exception 'hosting_bad_status'; end if;
  if to_regprocedure('private.cloud_worker_check(text)') is not null then execute 'select private.cloud_worker_check($1)' using p_worker; end if;
  update public.hosting_requests set status = p_status, message = left(p_message, 500), finished_at = now(), lease_until = null
    where id = p_request and worker = p_worker and status = 'running';
  return found;
end $$;

-- What the worker says about a project now. `p_url` is its address (https, a plain name) or null.
create or replace function public.hosting_report(p_owner uuid, p_project text, p_status jsonb, p_url text)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_status is null or jsonb_typeof(p_status) <> 'object' or pg_column_size(p_status) > 20000 then raise exception 'hosting_bad_status'; end if;
  insert into public.hosting_status (owner_id, project_id, status, url) values (p_owner, p_project, p_status, p_url)
  on conflict (owner_id, project_id) do update set status = excluded.status, url = excluded.url, updated_at = now();
end $$;

revoke all on function public.hosting_request(text, text, jsonb, jsonb), public.hosting_claim(text, integer),
  public.hosting_finish(uuid, text, text, text), public.hosting_report(uuid, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.hosting_request(text, text, jsonb, jsonb) to authenticated;
grant execute on function public.hosting_claim(text, integer), public.hosting_finish(uuid, text, text, text), public.hosting_report(uuid, text, jsonb, text) to service_role;

-- The commercial worker signs in as its own role (cloud_worker, 20261215100000_cloud_c1.sql), which exists only in Commercial. Where it
-- exists it gets exactly these worker functions (the request queue, the status, and hosting_check for the gateway that runs beside it)
-- and nothing else of hosting. It cannot ask for hosting, change who may open a project, or make a link.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'cloud_worker') then
    grant execute on function public.hosting_claim(text, integer), public.hosting_finish(uuid, text, text, text), public.hosting_report(uuid, text, jsonb, text),
      public.hosting_check(uuid, text, uuid, bytea) to cloud_worker;
  end if;
end $$;
