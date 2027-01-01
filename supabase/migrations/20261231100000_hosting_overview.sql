-- Hosting overview: every hosted project a person owns or shares in one list, a name to show it by, and the room the hosting
-- machine has. Dev only: applied to Orqestra Dev on 2026-12-30, after Edwin's and Philip's approval. Not on Commercial.
--
--   private.hosting_capacity   what each worker last said about its room. It names every account that hosts something, so it is
--                              never read directly: only hosting_overview reads it, and hands out the totals and the caller's
--                              own numbers.
--   hosting_capacity_report    the worker's word (the service role, or a worker role for its own name).
--   hosted_projects.name       what the overview calls a project (hosting_set_name).
--   hosting_overview           the caller's own hosted projects, and those of shared projects they are a member of now.
--   hosting_report             updated_at now says when the state or the address last changed: the worker reports everything
--                              again and again, and the app reads a newer time as "the earlier failure is old".
--
-- Take it back: supabase/deploy/rollback-20261231100000_hosting_overview.sql.
begin;

create table if not exists private.hosting_capacity (
  worker text primary key check (worker ~ '^[A-Za-z0-9_.-]{1,64}$'),
  capacity jsonb not null check (jsonb_typeof(capacity) = 'object'),
  updated_at timestamptz not null default now()
);
alter table private.hosting_capacity enable row level security;
revoke all on private.hosting_capacity from public, anon, authenticated;

-- {containers: {used, max, perUser}, sites: {used, max, perUser}, owners: {"<owner>": {containers, sites}}, held: ["<owner>/<project>"]}
create or replace function public.hosting_capacity_report(p_worker text, p_capacity jsonb)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  whole constant text := '^[0-9]{1,7}$';
begin
  if p_worker is null or p_worker !~ '^[A-Za-z0-9_.-]{1,64}$' then raise exception 'hosting_bad_claim'; end if;
  if to_regprocedure('private.cloud_worker_check(text)') is not null then execute 'select private.cloud_worker_check($1)' using p_worker; end if;
  if p_capacity is null or jsonb_typeof(p_capacity) <> 'object' or octet_length(p_capacity::text) > 500000
     or jsonb_typeof(p_capacity -> 'owners') is distinct from 'object' or jsonb_typeof(p_capacity -> 'held') is distinct from 'array' then
    raise exception 'hosting_bad_capacity';
  end if;
  if exists (select 1 from unnest(array['containers', 'sites']) k, unnest(array['used', 'max', 'perUser']) f
             where jsonb_typeof(p_capacity -> k -> f) is distinct from 'number' or (p_capacity -> k ->> f) !~ whole) then
    raise exception 'hosting_bad_capacity';
  end if;
  if exists (select 1 from jsonb_each(p_capacity -> 'owners') o
             where o.key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' or jsonb_typeof(o.value) <> 'object'
                or coalesce(o.value ->> 'containers', '') !~ whole or coalesce(o.value ->> 'sites', '') !~ whole) then
    raise exception 'hosting_bad_capacity';
  end if;
  if exists (select 1 from jsonb_array_elements(p_capacity -> 'held') h
             where jsonb_typeof(h) <> 'string' or (h #>> '{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9_-]{1,64}$') then
    raise exception 'hosting_bad_capacity';
  end if;
  insert into private.hosting_capacity (worker, capacity)
  values (p_worker, jsonb_build_object('containers', p_capacity -> 'containers', 'sites', p_capacity -> 'sites', 'owners', p_capacity -> 'owners', 'held', p_capacity -> 'held'))
  on conflict (worker) do update set capacity = excluded.capacity, updated_at = now();
end $$;

alter table public.hosted_projects add column if not exists name text;
alter table public.hosted_projects drop constraint if exists hosted_projects_name_check;
alter table public.hosted_projects add constraint hosted_projects_name_check
  check (name is null or (char_length(name) between 1 and 80 and name !~ '[[:cntrl:]]'));

-- With `p_shared`, any editor of that project names a shared app's hosting; without it, the owner names their own.
create or replace function public.hosting_set_name(p_project text, p_name text, p_shared uuid default null)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  v_name text := btrim(p_name);
begin
  if me is null then raise exception 'not_signed_in'; end if;
  if v_name is null or char_length(v_name) not between 1 and 80 or v_name ~ '[[:cntrl:]]' then raise exception 'hosting_bad_name'; end if;
  if p_shared is not null then
    perform private.require_editor(p_shared);
    update public.hosted_projects set name = v_name where project_id = p_project and shared_project_id = p_shared and access = 'shared'
      and project_id ~ ('^' || p_shared::text || '-[0-9a-f]{16}$');
  else
    update public.hosted_projects set name = v_name where owner_id = me and project_id = p_project and private.hosting_owner_active(me, p_project);
  end if;
  return found;
end $$;

-- What the caller may see of hosting, and nothing about anybody else's: the capacity's owner map and held list are only
-- looked up, never returned.
create or replace function public.hosting_overview()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  cap jsonb;
  cap_at timestamptz;
  projects jsonb;
begin
  if me is null then raise exception 'not_signed_in'; end if;
  -- One worker serves a database (Dev); were there more, the newest word counts.
  select c.capacity, c.updated_at into cap, cap_at from private.hosting_capacity c order by c.updated_at desc limit 1;

  select coalesce(jsonb_agg(x.item order by x.at desc), '[]'::jsonb) into projects from (
    select coalesce(s.updated_at, h.updated_at) as at, jsonb_build_object(
      'project_id', h.project_id,
      'owner_id', h.owner_id,
      -- A shared project's and its node's names are read only by someone who is in it, which every row of a shared one here is.
      'name', coalesce(h.name, a.name, sp.name),
      'app', d.root,
      'shared_project_id', case when node.key is not null then h.shared_project_id end,
      'shared_key', node.key,
      'status', case when s.status is null then null else jsonb_build_object('state', s.status -> 'state', 'asleep', s.status -> 'asleep', 'kind', s.status -> 'kind',
        'version', s.status -> 'version', 'versions', s.status -> 'versions', 'lastError', s.status -> 'lastError') end,
      'updated_at', s.updated_at,
      'request', case when r.action is null then null else jsonb_build_object('action', r.action, 'status', r.status, 'message', r.message,
        'finished_at', r.finished_at, 'mine', coalesce(r.requested_by, h.owner_id) = me) end,
      -- A first owner who may no longer change the shared project reads it as a member and controls nothing.
      'can_control', (h.owner_id = me and private.hosting_owner_active(me, h.project_id)) or coalesce(node.key is not null and m.role in ('owner', 'member'), false),
      'confirmed', case when cap is null then null else coalesce((cap -> 'held') ? (h.owner_id::text || '/' || h.project_id), false) end
    ) as item
    from public.hosted_projects h
    left join public.shared_projects sp on sp.id = h.shared_project_id and h.access = 'shared'
    -- The caller's membership now; someone shut out of the project's workspace is not counted as a member.
    left join public.team_members m on m.team_id = sp.team_id and m.user_id = me
      and not exists (select 1 from public.project_workspace_revocations v where v.project_id = sp.id and v.user_id = me)
    left join lateral (select right(h.project_id, 16) as key where sp.id is not null and h.project_id ~ ('^' || sp.id::text || '-[0-9a-f]{16}$')) node on true
    left join public.project_artifacts a on a.shared_project_id = sp.id and a.artifact_key = node.key and a.deleted_at is null and m.user_id is not null
    left join public.hosting_status s on s.owner_id = h.owner_id and s.project_id = h.project_id
    left join lateral (select q.action, q.status, q.message, q.finished_at, q.requested_by from public.hosting_requests q
      where q.owner_id = h.owner_id and q.project_id = h.project_id order by q.created_at desc limit 1) r on true
    left join lateral (select q.manual ->> 'root' as root from public.hosting_requests q
      where q.owner_id = h.owner_id and q.project_id = h.project_id and q.action = 'deploy' order by q.created_at desc limit 1) d on true
    where (h.owner_id = me and private.hosting_owner_active(me, h.project_id)) or m.user_id is not null
    order by 1 desc
    limit 200
  ) x;

  return jsonb_build_object('projects', projects, 'capacity', case when cap is null then null else jsonb_build_object(
    'updated_at', cap_at,
    'containers', jsonb_build_object('used', cap -> 'containers' -> 'used', 'max', cap -> 'containers' -> 'max', 'perUser', cap -> 'containers' -> 'perUser',
      'mine', coalesce(cap -> 'owners' -> me::text -> 'containers', to_jsonb(0))),
    'sites', jsonb_build_object('used', cap -> 'sites' -> 'used', 'max', cap -> 'sites' -> 'max', 'perUser', cap -> 'sites' -> 'perUser',
      'mine', coalesce(cap -> 'owners' -> me::text -> 'sites', to_jsonb(0)))
  ) end);
end $$;

-- As 20261223110000 made it, except: the same word again changes nothing, and the measured usage alone does not move
-- updated_at.
create or replace function public.hosting_report(p_owner uuid, p_project text, p_status jsonb, p_url text)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_status is null or jsonb_typeof(p_status) <> 'object' or pg_column_size(p_status) > 20000 then raise exception 'hosting_bad_status'; end if;
  perform 1 from public.hosted_projects h where h.owner_id = p_owner and h.project_id = p_project for key share;
  if not found then return; end if;
  insert into public.hosting_status as s (owner_id, project_id, status, url) values (p_owner, p_project, p_status, p_url)
  on conflict (owner_id, project_id) do update set status = excluded.status, url = excluded.url,
    updated_at = case when (s.status - 'usage', s.url) is not distinct from (excluded.status - 'usage', excluded.url) then s.updated_at else now() end
    where (s.status, s.url) is distinct from (excluded.status, excluded.url);
end $$;

revoke all on function public.hosting_capacity_report(text, jsonb), public.hosting_set_name(text, text, uuid), public.hosting_overview()
  from public, anon, authenticated;
grant execute on function public.hosting_set_name(text, text, uuid), public.hosting_overview() to authenticated;
grant execute on function public.hosting_capacity_report(text, jsonb) to service_role;
-- The workers' own roles, where they exist: Dev's is hosting_worker, Commercial's cloud_worker.
do $$
declare
  role_name text;
begin
  foreach role_name in array array['hosting_worker', 'cloud_worker'] loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant execute on function public.hosting_capacity_report(text, jsonb) to %I', role_name);
    end if;
  end loop;
end $$;

commit;
