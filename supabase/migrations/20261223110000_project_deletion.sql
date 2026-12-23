-- Permanent project deletion (docs/projektradering.md). For both projects. Applied to Dev 2026-12-23, not to Commercial.
--
-- Only the project's owner deletes it, and only after three separate steps that the database itself keeps count of:
--   1. project_deletion_begin        opens a confirmation for one project, one person, ten minutes
--   2. project_deletion_acknowledge  the person has seen what goes and said so
--   3. project_deletion_confirm      the person typed the project's exact name; ownership is checked once more, and only now anything goes
-- A confirmation works once. It is worth nothing for another project, for another person, after an ownership change, after it was
-- cancelled, or after it ran out. The direct DELETE on teams and shared_projects that apps used until now is taken away.
--
-- What step 3 does, in ONE transaction (all of it, or nothing): the project's rows go, and with them every member's access, sessions
-- tickets, invitations, tasks, reservations, trees, chat, history, links and secrets (foreign keys and the Vault trigger). A hosted
-- project's containers and folders are on a server and its stored files are in Storage, where SQL cannot remove them; those are written
-- down first, as work that remains:
--   private.hosting_purges      one row per hosted project and worker that ever held it. The worker takes it (hosting_purge_claim), removes
--                               what is the project's, and says so (hosting_purge_finish). It can only ever carry out a deletion that is
--                               already decided. A failed try is made again, later and later, at most ten times.
--   private.project_deletions   the deletion itself: what remains, and the record that this id is gone, which stops an old app or a late
--                               message from making it again. The stored files are removed by the owner's app through the Storage API
--                               (project_deletion_files), as the workspace cleanup already works: the worker gets no right to delete files.
-- A deletion is 'deleted' only when nothing remains on any server, in Storage, in Vault or in a table (project_deletion_settle looks).
-- The project's name is forgotten then. The id, the owner's id and the times stay, as the audit and the stop for old clients.
--
-- Local folders and GitHub repositories are not known here and are never touched.

-- ---------------------------------------------------------------------------------------------------------------
-- The only way to delete a project

drop policy if exists "Owners remove projects" on public.shared_projects;
drop policy if exists "Owners delete their teams" on public.teams;
revoke delete on public.shared_projects, public.teams from authenticated;

create table if not exists private.project_deletion_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  -- 'shared': the id of a shared project. 'solo': the app's own id of a project that only its owner has.
  kind text not null check (kind in ('shared', 'solo')),
  project text not null check (project ~ '^[A-Za-z0-9_-]{1,64}$'),
  name text not null check (char_length(btrim(name)) between 1 and 200),
  step integer not null default 1 check (step in (1, 2)),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '10 minutes',
  -- At most one open confirmation per person and project; beginning again starts over.
  unique (user_id, kind, project)
);
alter table private.project_deletion_sessions enable row level security;

create table if not exists private.project_deletions (
  id uuid primary key default gen_random_uuid(),
  -- No foreign key to the project (it is gone) or the person (the record outlives the account).
  owner_id uuid not null,
  kind text not null check (kind in ('shared', 'solo')),
  project text not null check (project ~ '^[A-Za-z0-9_-]{1,64}$'),
  -- Only until it is finished, so the owner can see which one it is.
  name text check (name is null or char_length(name) <= 200),
  state text not null default 'deleting' check (state in ('deleting', 'cleanup_pending', 'cleanup_failed', 'deleted')),
  requested_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz,
  check ((state = 'deleted') = (finished_at is not null))
);
create unique index if not exists project_deletions_shared on private.project_deletions (project) where kind = 'shared';
create unique index if not exists project_deletions_solo on private.project_deletions (owner_id, project) where kind = 'solo';
create index if not exists project_deletions_owner on private.project_deletions (owner_id, requested_at desc);
alter table private.project_deletions enable row level security;

create table if not exists private.hosting_purges (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  project_id text not null check (project_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  worker text not null,
  deletion_id uuid references private.project_deletions (id) on delete set null,
  state text not null default 'queued' check (state in ('queued', 'running', 'done', 'failed')),
  attempts integer not null default 0,
  lease_until timestamptz,
  next_try_at timestamptz not null default now(),
  last_error text check (last_error is null or char_length(last_error) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- One open purge per hosted project and worker, however often its row is deleted.
create unique index if not exists hosting_purges_open on private.hosting_purges (owner_id, project_id, worker) where state <> 'done';
create index if not exists hosting_purges_queue on private.hosting_purges (worker, next_try_at) where state in ('queued', 'running');
create index if not exists hosting_purges_deletion on private.hosting_purges (deletion_id);
alter table private.hosting_purges enable row level security;

revoke all on private.project_deletion_sessions, private.project_deletions, private.hosting_purges from public, anon, authenticated;

alter table public.hosting_audit drop constraint if exists hosting_audit_event_check;
alter table public.hosting_audit add constraint hosting_audit_event_check
  check (event in ('access_changed', 'link_created', 'link_revoked', 'links_revoked_all', 'shared_request', 'secret_set', 'secret_removed', 'project_deleted'));

-- ---------------------------------------------------------------------------------------------------------------
-- A hosted project that goes, however it went, leaves its cleanup behind and nothing else

-- The id of the shared project in the name of its hosting (<project>-<16 hex>), or null.
create or replace function private.hosting_shared_id(p_project text) returns uuid
language sql immutable set search_path = '' as $$
  select case when p_project ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-[0-9a-f]{16}$' then left(p_project, 36)::uuid end;
$$;
revoke all on function private.hosting_shared_id(text) from public, anon, authenticated;

create or replace function private.hosted_project_gone() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_workers text[];
begin
  -- Taking the requests first waits for a worker that is claiming one right now, so its name is in the list.
  with gone as (delete from public.hosting_requests r where r.owner_id = old.owner_id and r.project_id = old.project_id returning r.worker)
    select array_agg(distinct g.worker) into v_workers from gone g where g.worker is not null;
  insert into private.hosting_purges (owner_id, project_id, worker)
    select old.owner_id, old.project_id, w from unnest(coalesce(v_workers, '{}')) as w
    on conflict (owner_id, project_id, worker) where state <> 'done' do update set state = 'queued', attempts = 0, lease_until = null, next_try_at = now(), updated_at = now();
  delete from public.hosting_status s where s.owner_id = old.owner_id and s.project_id = old.project_id;
  insert into public.hosting_audit (owner_id, project_id, actor, event) values (old.owner_id, old.project_id, auth.uid(), 'project_deleted');
  return null;
end $$;
revoke all on function private.hosted_project_gone() from public, anon, authenticated;
drop trigger if exists hosted_projects_gone on public.hosted_projects;
create trigger hosted_projects_gone after delete on public.hosted_projects for each row execute function private.hosted_project_gone();

-- A deleted project does not come back: not while its cleanup remains, and not from an app that has not heard of the deletion.
create or replace function private.refuse_deleted_hosting() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from private.hosting_purges g where g.owner_id = new.owner_id and g.project_id = new.project_id and g.state <> 'done')
     or exists (select 1 from private.project_deletions d where d.kind = 'solo' and d.owner_id = new.owner_id and d.project = new.project_id)
     or exists (select 1 from private.project_deletions d where d.kind = 'shared' and d.project = private.hosting_shared_id(new.project_id)::text) then
    raise exception 'project_deleted' using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function private.refuse_deleted_hosting() from public, anon, authenticated;
drop trigger if exists hosted_projects_not_deleted on public.hosted_projects;
create trigger hosted_projects_not_deleted before insert on public.hosted_projects for each row execute function private.refuse_deleted_hosting();

-- As in 20261221110000, except: a worker's late word about a project that is gone is dropped instead of making its status again. The row
-- is held while the status is written, so a deletion at the same moment comes before (and the word is dropped) or after (and removes it).
create or replace function public.hosting_report(p_owner uuid, p_project text, p_status jsonb, p_url text)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_status is null or jsonb_typeof(p_status) <> 'object' or pg_column_size(p_status) > 20000 then raise exception 'hosting_bad_status'; end if;
  perform 1 from public.hosted_projects h where h.owner_id = p_owner and h.project_id = p_project for key share;
  if not found then return; end if;
  insert into public.hosting_status (owner_id, project_id, status, url) values (p_owner, p_project, p_status, p_url)
  on conflict (owner_id, project_id) do update set status = excluded.status, url = excluded.url, updated_at = now();
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- What remains of a deletion

-- The stored files of a deleted project: the shared workspace's, and (where that bucket exists) a solo project's own in the cloud.
create or replace function private.project_deletion_objects(d private.project_deletions) returns table (bucket text, name text)
language sql stable security definer set search_path = '' as $$
  select o.bucket_id, o.name from storage.objects o
  where (d.kind = 'shared' and o.bucket_id = 'workspaces' and starts_with(o.name, d.project || '/'))
     or (d.kind = 'solo' and o.bucket_id = 'cloud-projects' and starts_with(o.name, d.owner_id::text || '/' || d.project || '/'));
$$;
revoke all on function private.project_deletion_objects(private.project_deletions) from public, anon, authenticated;

-- Looks at what is really left, and writes down the state that follows from it. Answers what the owner may see.
create or replace function private.project_deletion_settle(p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  d private.project_deletions%rowtype;
  v_hosting integer;
  v_failed integer;
  v_waiting integer;
  v_files integer;
  v_rows integer := 0;
  v_secrets integer := 0;
  v_state text;
begin
  select * into d from private.project_deletions x where x.id = p_id for update;
  if not found then return null; end if;
  if d.state <> 'deleted' then
    select count(*) filter (where g.state <> 'done'), count(*) filter (where g.state = 'failed'),
           -- No worker has taken it for two minutes, or a try failed and the next is due later: it waits.
           count(*) filter (where g.state = 'queued' and (g.attempts > 0 or g.created_at < now() - interval '2 minutes'))
      into v_hosting, v_failed, v_waiting from private.hosting_purges g where g.deletion_id = d.id;
    select count(*) into v_files from private.project_deletion_objects(d);
    if v_files = 0 and d.kind = 'shared' then delete from public.workspace_blobs b where b.project_id = d.project::uuid; end if;
    -- Everything else went with the project's row. Looked at all the same: a table added later without a foreign key would show here.
    if d.kind = 'shared' then
      select (select count(*) from public.shared_projects p where p.id::text = d.project)
           + (select count(*) from public.workspace_blobs b where b.project_id::text = d.project)
           + (select count(*) from public.hosted_projects h where h.shared_project_id::text = d.project or private.hosting_shared_id(h.project_id)::text = d.project)
        into v_rows;
    else
      select count(*) into v_rows from public.hosted_projects h where h.owner_id = d.owner_id and h.project_id = d.project;
    end if;
    -- The Vault names are hosting/<owner>/<hosted project>/<name> (hosting_secret_set).
    if to_regclass('vault.secrets') is not null then
      execute $q$ select count(*) from vault.secrets s where s.name like 'hosting/%'
        and case when $1 = 'shared' then private.hosting_shared_id(split_part(s.name, '/', 3))::text = $2 else split_part(s.name, '/', 2) = $3 and split_part(s.name, '/', 3) = $2 end $q$
        into v_secrets using d.kind, d.project, d.owner_id::text;
      v_rows := v_rows + v_secrets;
    end if;
    v_state := case when v_failed > 0 then 'cleanup_failed'
                    when v_hosting = 0 and v_files = 0 and v_rows = 0 then 'deleted'
                    when v_waiting > 0 or d.requested_at < now() - interval '2 minutes' then 'cleanup_pending'
                    else 'deleting' end;
    update private.project_deletions x set state = v_state, updated_at = now(),
        finished_at = case when v_state = 'deleted' then now() end, name = case when v_state = 'deleted' then null else x.name end
      where x.id = d.id and (x.state is distinct from v_state) returning * into d;
    if not found then select * into d from private.project_deletions x where x.id = p_id; end if;
    -- The purges were only a list of work.
    if d.state = 'deleted' then delete from private.hosting_purges g where g.deletion_id = d.id; end if;
  end if;
  return jsonb_build_object('id', d.id, 'kind', d.kind, 'project', d.project, 'name', d.name, 'state', d.state, 'requested_at', d.requested_at, 'finished_at', d.finished_at,
    'hosting_left', coalesce(v_hosting, 0), 'files_left', coalesce(v_files, 0),
    'stage', case when d.state = 'deleted' then 'done' when coalesce(v_hosting, 0) > 0 then 'hosting' when coalesce(v_files, 0) > 0 then 'files' else 'data' end);
end $$;
revoke all on function private.project_deletion_settle(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- The three steps (authenticated)

-- Whether the caller owns this project now, and its name. A solo project's id is the app's own: it is the caller's by being keyed to
-- them, but never the name of a shared project's hosting, which a member may have been the first to deploy.
create or replace function private.project_deletion_target(p_kind text, p_project text, p_name text) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  v_name text;
begin
  if me is null then raise exception 'not_signed_in' using errcode = '28000'; end if;
  if p_kind = 'shared' then
    if p_project is null or p_project !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception 'unknown_project' using errcode = 'P0002'; end if;
    select p.name into v_name from public.shared_projects p join public.teams t on t.id = p.team_id
      join public.team_members m on m.team_id = t.id and m.user_id = me and m.role = 'owner'
      where p.id = p_project::uuid and t.owner_id = me;
    if not found then raise exception 'not_project_owner' using errcode = '42501'; end if;
    return v_name;
  elsif p_kind = 'solo' then
    if p_project is null or p_project !~ '^[A-Za-z0-9_-]{1,64}$' or p_name is null or char_length(btrim(p_name)) not between 1 and 200 then
      raise exception 'unknown_project' using errcode = 'P0002';
    end if;
    if private.hosting_shared_id(p_project) is not null
       or exists (select 1 from public.hosted_projects h where h.owner_id = me and h.project_id = p_project and h.shared_project_id is not null)
       or exists (select 1 from public.shared_projects p where p.id::text = p_project) then
      raise exception 'not_project_owner' using errcode = '42501';
    end if;
    return p_name;
  end if;
  raise exception 'unknown_project' using errcode = 'P0002';
end $$;
revoke all on function private.project_deletion_target(text, text, text) from public, anon, authenticated;

-- Step 1. Answers the confirmation and what the project has in the cloud, for the next step to show. Deletes nothing.
create or replace function public.project_deletion_begin(p_kind text, p_project text, p_name text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  v_name text := private.project_deletion_target(p_kind, p_project, p_name);
  s private.project_deletion_sessions%rowtype;
begin
  delete from private.project_deletion_sessions x where x.expires_at < now() or (x.user_id = me and x.kind = p_kind and x.project = p_project);
  insert into private.project_deletion_sessions (user_id, kind, project, name) values (me, p_kind, p_project, v_name) returning * into s;
  return jsonb_build_object('session', s.id, 'name', s.name, 'expires_at', s.expires_at, 'has', case when p_kind = 'shared' then jsonb_build_object(
      'members', (select count(*) from public.team_members m join public.shared_projects p on p.team_id = m.team_id where p.id = p_project::uuid),
      'files', (select count(*) from public.workspace_files f where f.project_id = p_project::uuid),
      'bytes', (select coalesce(sum(b.size), 0) from public.workspace_blobs b where b.project_id = p_project::uuid),
      'hosted', (select count(*) from public.hosted_projects h where h.shared_project_id = p_project::uuid),
      'secrets', (select count(*) from public.hosting_secrets x join public.hosted_projects h on h.owner_id = x.owner_id and h.project_id = x.project_id where h.shared_project_id = p_project::uuid))
    else jsonb_build_object('members', 1, 'files', 0, 'bytes', 0,
      'hosted', (select count(*) from public.hosted_projects h where h.owner_id = me and h.project_id = p_project),
      'secrets', (select count(*) from public.hosting_secrets x where x.owner_id = me and x.project_id = p_project)) end);
end $$;

-- The caller's open confirmation at this step, locked; or an error that says nothing about anyone else's.
create or replace function private.project_deletion_session(p_session uuid, p_step integer) returns private.project_deletion_sessions
language plpgsql security definer set search_path = '' as $$
declare
  s private.project_deletion_sessions%rowtype;
begin
  if auth.uid() is null then raise exception 'not_signed_in' using errcode = '28000'; end if;
  select * into s from private.project_deletion_sessions x where x.id = p_session and x.user_id = auth.uid() for update;
  if not found or s.expires_at <= now() then raise exception 'confirmation_expired' using errcode = 'P0001'; end if;
  if s.step <> p_step then raise exception 'confirmation_out_of_order' using errcode = 'P0001'; end if;
  return s;
end $$;
revoke all on function private.project_deletion_session(uuid, integer) from public, anon, authenticated;

-- Step 2. The person has read what goes and ticked the box. Deletes nothing.
create or replace function public.project_deletion_acknowledge(p_session uuid) returns timestamptz
language plpgsql security definer set search_path = '' as $$
declare
  s private.project_deletion_sessions%rowtype := private.project_deletion_session(p_session, 1);
begin
  perform private.project_deletion_target(s.kind, s.project, s.name);
  update private.project_deletion_sessions set step = 2 where id = s.id;
  return s.expires_at;
end $$;

-- Cancel, at any step.
create or replace function public.project_deletion_cancel(p_session uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  delete from private.project_deletion_sessions where id = p_session and user_id = auth.uid();
  return found;
end $$;

-- Step 3. The only thing in the system that deletes a project. A wrong name leaves the confirmation open, to be typed again.
create or replace function public.project_deletion_confirm(p_session uuid, p_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  s private.project_deletion_sessions%rowtype := private.project_deletion_session(p_session, 2);
  v_name text;
  v_team uuid;
  v_id uuid;
  v_shared uuid;
begin
  if s.kind = 'shared' then
    v_shared := s.project::uuid;
    -- The team is locked first, as an ownership change does, so ownership cannot move between this check and the deletion.
    select p.team_id into v_team from public.shared_projects p where p.id = v_shared;
    perform 1 from public.teams t where t.id = v_team for update;
    perform 1 from public.shared_projects p where p.id = v_shared for update;
  end if;
  v_name := private.project_deletion_target(s.kind, s.project, s.name);
  if p_name is distinct from v_name then raise exception 'wrong_project_name' using errcode = '22023'; end if;
  delete from private.project_deletion_sessions x where x.kind = s.kind and x.project = s.project and (s.kind = 'shared' or x.user_id = me);

  insert into private.project_deletions (owner_id, kind, project, name) values (me, s.kind, s.project, v_name)
    on conflict do nothing returning id into v_id;
  if s.kind = 'shared' then
    -- Members who are here now hear it before the topic goes; the rest see that the project is gone when they next read their projects.
    perform realtime.send(jsonb_build_object('project', v_shared), 'project_deleted', 'teams:' || v_shared::text || ':briefs', true);
    -- Hosting of this project that its first owner has since made private no longer points at it; its name still says whose it is.
    delete from public.hosted_projects h where h.shared_project_id = v_shared or private.hosting_shared_id(h.project_id) = v_shared;
    update public.workspace_blobs b set state = 'trash' where b.project_id = v_shared;
    delete from public.shared_projects p where p.id = v_shared;
    -- Copies kept outside the project's own tables.
    delete from private.phase7_tree_preimages x where x.original_row ->> 'project_id' = s.project;
    delete from private.traffic_counts c where c.project_id = v_shared;
    -- The team was the project's members, unless it has other projects.
    delete from public.teams t where t.id = v_team and not exists (select 1 from public.shared_projects p where p.team_id = t.id);
  else
    -- A solo project deleted earlier, whose app forgot it was: the same deletion goes on.
    if v_id is null then select d.id into v_id from private.project_deletions d where d.kind = 'solo' and d.owner_id = me and d.project = s.project; end if;
    delete from public.hosted_projects h where h.owner_id = me and h.project_id = s.project;
  end if;
  update private.hosting_purges g set deletion_id = v_id
    where g.deletion_id is null and g.state <> 'done'
      and case when v_shared is not null then private.hosting_shared_id(g.project_id) = v_shared else g.owner_id = me and g.project_id = s.project end;
  return private.project_deletion_settle(v_id);
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Following it, and the stored files (the person who deleted the project)

-- The caller's deletions that are not finished, and those finished in the last day.
create or replace function public.project_deletions() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_out jsonb := '[]'::jsonb;
begin
  if auth.uid() is null then raise exception 'not_signed_in' using errcode = '28000'; end if;
  for v_id in select d.id from private.project_deletions d where d.owner_id = auth.uid() and (d.state <> 'deleted' or d.finished_at > now() - interval '1 day')
    order by d.requested_at desc limit 50 loop
    v_out := v_out || private.project_deletion_settle(v_id);
  end loop;
  return v_out;
end $$;

-- Which of these projects were deleted for good, so an app that was away takes them off its list instead of connecting them again. A shared project's id
-- is known only to those who were in it, and this says nothing but that it is gone; a solo project's deletion is told to its own owner alone.
create or replace function public.deleted_projects(p_projects text[]) returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(d.project), '{}') from private.project_deletions d
  where auth.uid() is not null and d.project = any (p_projects[1:200]) and (d.kind = 'shared' or d.owner_id = auth.uid());
$$;

-- Up to a hundred stored files of one of the caller's deletions, to delete through the Storage API. None left: the deletion moves on.
create or replace function public.project_deletion_files(p_deletion uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  d private.project_deletions%rowtype;
begin
  select * into d from private.project_deletions x where x.id = p_deletion and x.owner_id = auth.uid();
  if not found then raise exception 'unknown_deletion' using errcode = 'P0002'; end if;
  return jsonb_build_object('files', coalesce((select jsonb_agg(jsonb_build_object('bucket', f.bucket, 'name', f.name)) from (select * from private.project_deletion_objects(d) limit 100) f), '[]'::jsonb),
    'deletion', private.project_deletion_settle(d.id));
end $$;

-- Tries the server cleanup again after it was given up.
create or replace function public.project_deletion_retry(p_deletion uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from private.project_deletions x where x.id = p_deletion and x.owner_id = auth.uid()) then raise exception 'unknown_deletion' using errcode = 'P0002'; end if;
  update private.hosting_purges set state = 'queued', attempts = 0, next_try_at = now(), lease_until = null, updated_at = now() where deletion_id = p_deletion and state = 'failed';
  return private.project_deletion_settle(p_deletion);
end $$;

-- Whether the caller deleted the project this stored file belongs to. Then, and only then, they may delete it (and see it, which the
-- Storage API needs in order to delete).
create or replace function private.deleted_project_object(p_bucket text, p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.project_deletions d where d.owner_id = (select auth.uid()) and d.state <> 'deleted'
    and ((p_bucket = 'workspaces' and d.kind = 'shared' and d.project = split_part(p_name, '/', 1))
      or (p_bucket = 'cloud-projects' and d.kind = 'solo' and split_part(p_name, '/', 1) = d.owner_id::text and split_part(p_name, '/', 2) = d.project)));
$$;
revoke all on function private.deleted_project_object(text, text) from public, anon;
grant execute on function private.deleted_project_object(text, text) to authenticated;
drop policy if exists "Owners see files of a project they deleted" on storage.objects;
create policy "Owners see files of a project they deleted" on storage.objects for select to authenticated using (private.deleted_project_object(bucket_id, name));
drop policy if exists "Owners delete files of a project they deleted" on storage.objects;
create policy "Owners delete files of a project they deleted" on storage.objects for delete to authenticated using (private.deleted_project_object(bucket_id, name));

-- An empty team (all its projects deleted) can be removed. One with a project cannot: the project is deleted first, in three steps.
create or replace function public.delete_empty_team(p_team_id uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.teams t where t.id = p_team_id and t.owner_id = auth.uid() for update;
  if not found then raise exception 'not_team_owner' using errcode = '42501'; end if;
  if exists (select 1 from public.shared_projects p where p.team_id = p_team_id) then raise exception 'team_has_projects' using errcode = '22023'; end if;
  delete from public.teams t where t.id = p_team_id;
  return true;
end $$;

-- An ownership change ends every confirmation for the team's projects.
create or replace function private.end_deletion_sessions() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from private.project_deletion_sessions s using public.shared_projects p where p.team_id = new.id and s.kind = 'shared' and s.project = p.id::text;
  return null;
end $$;
revoke all on function private.end_deletion_sessions() from public, anon, authenticated;
drop trigger if exists teams_owner_changed on public.teams;
create trigger teams_owner_changed after update of owner_id on public.teams for each row when (old.owner_id is distinct from new.owner_id) execute function private.end_deletion_sessions();

-- ---------------------------------------------------------------------------------------------------------------
-- For the hosting worker

-- The next hosted project this worker must remove, its for `p_lease_seconds`. Only what it held itself: another worker's is never given
-- to it. A purge whose worker stopped is given out again (removing twice is harmless).
create or replace function public.hosting_purge_claim(p_worker text, p_lease_seconds integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  g private.hosting_purges%rowtype;
begin
  if p_worker is null or p_worker !~ '^[A-Za-z0-9_.-]{1,64}$' or p_lease_seconds is null or p_lease_seconds not between 10 and 3600 then raise exception 'hosting_bad_claim'; end if;
  if to_regprocedure('private.cloud_worker_check(text)') is not null then execute 'select private.cloud_worker_check($1)' using p_worker; end if;
  select * into g from private.hosting_purges x
    where x.worker = p_worker and ((x.state = 'queued' and x.next_try_at <= now()) or (x.state = 'running' and x.lease_until < now()))
    order by x.next_try_at for update skip locked limit 1;
  if not found then return null; end if;
  -- A worker that dies on it every time counts too.
  if g.attempts >= 10 then
    update private.hosting_purges set state = 'failed', lease_until = null, last_error = coalesce(last_error, 'The hosting worker stopped every time.'), updated_at = now() where id = g.id;
    return null;
  end if;
  update private.hosting_purges set state = 'running', attempts = attempts + 1, lease_until = now() + make_interval(secs => p_lease_seconds), updated_at = now() where id = g.id;
  return jsonb_build_object('id', g.id, 'owner_id', g.owner_id, 'project_id', g.project_id);
end $$;

-- p_ok: the worker looked, and nothing of the project is left on its machine. Otherwise it is tried again, after 1, 2, 4, ... minutes (at
-- most an hour apart), and given up after ten tries, which the owner sees and can start again.
create or replace function public.hosting_purge_finish(p_purge uuid, p_worker text, p_ok boolean, p_error text default null) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  g private.hosting_purges%rowtype;
begin
  if to_regprocedure('private.cloud_worker_check(text)') is not null then execute 'select private.cloud_worker_check($1)' using p_worker; end if;
  select * into g from private.hosting_purges x where x.id = p_purge and x.worker = p_worker and x.state = 'running' for update;
  if not found then return false; end if;
  update private.hosting_purges set
      state = case when coalesce(p_ok, false) then 'done' when g.attempts >= 10 then 'failed' else 'queued' end,
      next_try_at = now() + least(interval '1 minute' * power(2, g.attempts - 1), interval '1 hour'),
      last_error = case when coalesce(p_ok, false) then null else left(coalesce(p_error, 'It could not be removed.'), 300) end, lease_until = null, updated_at = now()
    where id = g.id;
  if g.deletion_id is not null then perform private.project_deletion_settle(g.deletion_id);
  elsif coalesce(p_ok, false) then delete from private.hosting_purges where id = g.id; end if;
  return true;
end $$;

revoke all on function public.project_deletion_begin(text, text, text), public.project_deletion_acknowledge(uuid), public.project_deletion_cancel(uuid),
  public.project_deletion_confirm(uuid, text), public.project_deletions(), public.deleted_projects(text[]), public.project_deletion_files(uuid), public.project_deletion_retry(uuid), public.delete_empty_team(uuid),
  public.hosting_purge_claim(text, integer), public.hosting_purge_finish(uuid, text, boolean, text) from public, anon, authenticated;
grant execute on function public.project_deletion_begin(text, text, text), public.project_deletion_acknowledge(uuid), public.project_deletion_cancel(uuid),
  public.project_deletion_confirm(uuid, text), public.project_deletions(), public.deleted_projects(text[]), public.project_deletion_files(uuid), public.project_deletion_retry(uuid), public.delete_empty_team(uuid) to authenticated;
grant execute on function public.hosting_purge_claim(text, integer), public.hosting_purge_finish(uuid, text, boolean, text) to service_role;
do $$
declare
  role_name text;
begin
  foreach role_name in array array['hosting_worker', 'cloud_worker'] loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant execute on function public.hosting_purge_claim(text, integer), public.hosting_purge_finish(uuid, text, boolean, text) to %I', role_name);
    end if;
  end loop;
end $$;
