-- Shared app nodes (docs/hosting-plan.md): the apps, pages and documents of a shared project as ONE list for every member, and members
-- who may control the project's hosting. PROPOSAL, not applied anywhere. For both projects (it needs teams, shared projects and the
-- hosting tables of 20261221100000 and 20261221110000). Philip approves it before it is applied (supabase/README.md).
--
--   project_artifacts  one row per app node of a shared project. Its key is made from the node's own relative folder and entry (never an
--                      absolute path from someone's computer), so two members who both see the same app make ONE node, never two.
--                      A node is removed by marking it (deleted_at), so a removal reaches everyone, and a member whose own folder
--                      still has the files does not bring it back unless they ask to.
--   hosting_request_shared  an editor of a shared project asks for deploy, stop, start, restart or rollback of the project's hosting. At
--                      most one request waits for each hosted project, so two members cannot give conflicting commands.
--
-- Changes are announced on the project's own private topic (teams:<project>:briefs), like the shared tree: artifact_changed when a node
-- changes, hosting_changed when the worker reports a new state for a project that is shared, both through the traffic guard (at most 120 a
-- minute for a project). A change that changes nothing is not saved and not announced.

-- ---------------------------------------------------------------------------------------------------------------
-- The nodes

create table if not exists public.project_artifacts (
  id uuid not null unique default gen_random_uuid(),
  shared_project_id uuid not null references public.shared_projects (id) on delete cascade,
  artifact_key text not null check (artifact_key ~ '^[0-9a-f]{16}$'),
  kind text not null check (kind in ('web', 'app', 'document')),
  name text not null check (char_length(btrim(name)) between 1 and 80),
  icon text check (icon is null or icon ~ '^[a-z0-9-]{1,40}$'),
  -- Relative to the project's own folder: no leading slash, no drive letter, no backslash, no "." or ".." part.
  entry text not null check (char_length(entry) between 1 and 300 and entry ~ '^[A-Za-z0-9._~ -]+(/[A-Za-z0-9._~ -]+)*$' and entry !~ '(^|/)\.{1,2}(/|$)'),
  app_kind text check (app_kind is null or app_kind in ('web', 'api', 'mobile-web', 'mobile-native', 'desktop', 'unknown')),
  -- The project's hosting (hosted_projects) this node opens, when it has one.
  hosting_project text check (hosting_project is null or hosting_project ~ '^[A-Za-z0-9_-]{1,64}$'),
  hosting_owner uuid references auth.users (id) on delete set null,
  version integer not null default 1,
  created_by uuid references auth.users (id) on delete set null,
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  primary key (shared_project_id, artifact_key)
);
create index if not exists project_artifacts_created_by on public.project_artifacts (created_by);
create index if not exists project_artifacts_updated_by on public.project_artifacts (updated_by);
create index if not exists project_artifacts_hosting_owner on public.project_artifacts (hosting_owner);

alter table public.project_artifacts enable row level security;
drop policy if exists project_artifacts_members on public.project_artifacts;
create policy project_artifacts_members on public.project_artifacts for select to authenticated using (private.is_project_member(shared_project_id));
revoke all on public.project_artifacts from public, anon, authenticated;
grant select on public.project_artifacts to authenticated;

create or replace function private.announce_artifact_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- Through the traffic guard (20261217100000): at most 120 of these a minute for a project, however busy it gets.
  perform private.send_limited(new.shared_project_id, jsonb_build_object('key', new.artifact_key, 'version', new.version, 'deleted', new.deleted_at is not null), 'artifact_changed', 'teams:' || new.shared_project_id::text || ':briefs', 120);
  return null;
end $$;
drop trigger if exists project_artifacts_announce on public.project_artifacts;
create trigger project_artifacts_announce after insert or update on public.project_artifacts for each row execute function private.announce_artifact_change();

-- The one place that checks "an editor of this project": a member who is not a viewer.
create or replace function private.require_editor(p_project uuid) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  if me is null then raise exception 'not_signed_in'; end if;
  if not private.is_project_member(p_project) then raise exception 'not_project_member' using errcode = '42501'; end if;
  if private.is_project_viewer(p_project) then raise exception 'You can view this project but not change it. Ask the owner for editor access.' using errcode = '42501'; end if;
  return me;
end $$;
revoke all on function private.require_editor(uuid) from public, anon, authenticated;

-- p_mode: 'create'  makes the node when there is none, and leaves an existing one (also a removed one) as it is. What a member's own
--                   folder scan does, so two scans never fight over a name;
--         'revive'  makes the node, or brings a removed one back with these values: someone asked for it;
--         'update'  changes the values of a node that exists and is not removed.
-- Answers {id, version, created, changed, deleted}.
create or replace function public.artifact_upsert(p_project uuid, p_key text, p_kind text, p_name text, p_icon text, p_entry text, p_app_kind text, p_mode text default 'create')
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := private.require_editor(p_project);
  r public.project_artifacts%rowtype;
begin
  if p_mode not in ('create', 'revive', 'update') then raise exception 'artifact_bad_mode'; end if;
  if p_mode <> 'update' then
    insert into public.project_artifacts as a (shared_project_id, artifact_key, kind, name, icon, entry, app_kind, created_by, updated_by)
    values (p_project, p_key, p_kind, btrim(p_name), p_icon, p_entry, p_app_kind, me, me)
    on conflict (shared_project_id, artifact_key) do nothing
    returning * into r;
    if r.id is not null then return jsonb_build_object('id', r.id, 'version', r.version, 'created', true, 'changed', true, 'deleted', false); end if;
  end if;
  select * into r from public.project_artifacts where shared_project_id = p_project and artifact_key = p_key for update;
  -- 'update' of a node that does not exist: nothing to change.
  if not found then return jsonb_build_object('id', null, 'version', 0, 'created', false, 'changed', false, 'deleted', false); end if;
  if p_mode = 'create' or (p_mode = 'update' and r.deleted_at is not null) then
    return jsonb_build_object('id', r.id, 'version', r.version, 'created', false, 'changed', false, 'deleted', r.deleted_at is not null);
  end if;
  if r.deleted_at is null and (r.kind, r.name, r.icon, r.entry, r.app_kind) is not distinct from (p_kind, btrim(p_name), p_icon, p_entry, p_app_kind) then
    return jsonb_build_object('id', r.id, 'version', r.version, 'created', false, 'changed', false, 'deleted', false);
  end if;
  update public.project_artifacts set kind = p_kind, name = btrim(p_name), icon = p_icon, entry = p_entry, app_kind = p_app_kind,
    deleted_at = null, version = version + 1, updated_by = me, updated_at = now()
    where id = r.id returning * into r;
  return jsonb_build_object('id', r.id, 'version', r.version, 'created', false, 'changed', true, 'deleted', false);
end $$;

-- Removes a node for everyone. Its hosting is not stopped by this.
create or replace function public.artifact_remove(p_project uuid, p_key text)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := private.require_editor(p_project);
begin
  update public.project_artifacts set deleted_at = now(), version = version + 1, updated_by = me, updated_at = now()
    where shared_project_id = p_project and artifact_key = p_key and deleted_at is null;
  return found;
end $$;

-- Links a node to the project's hosting (or, with null, unlinks it). The hosting must be this project's own and shared with its members.
create or replace function public.artifact_set_hosting(p_project uuid, p_key text, p_hosting text)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := private.require_editor(p_project);
  owner uuid;
begin
  if p_hosting is not null then
    select h.owner_id into owner from public.hosted_projects h where h.project_id = p_hosting and h.shared_project_id = p_project and h.access = 'shared';
    if not found then raise exception 'unknown_hosted_project'; end if;
  end if;
  update public.project_artifacts set hosting_project = p_hosting, hosting_owner = owner, version = version + 1, updated_by = me, updated_at = now()
    where shared_project_id = p_project and artifact_key = p_key and deleted_at is null
      and (hosting_project, hosting_owner) is distinct from (p_hosting, owner);
  return found;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Members control the hosting of a shared project

alter table public.hosting_requests add column if not exists requested_by uuid references auth.users (id) on delete set null;
create index if not exists hosting_requests_requested_by on public.hosting_requests (requested_by);
grant select (requested_by) on public.hosting_requests to authenticated;

-- A project is hosted once: one hosting per shared project and name, whoever made it first.
create unique index if not exists hosted_projects_shared_once on public.hosted_projects (shared_project_id, project_id) where shared_project_id is not null;

drop policy if exists hosting_requests_members on public.hosting_requests;
create policy hosting_requests_members on public.hosting_requests for select to authenticated using (
  exists (select 1 from public.hosted_projects h where h.owner_id = hosting_requests.owner_id and h.project_id = hosting_requests.project_id
          and h.access = 'shared' and private.is_project_member(h.shared_project_id))
);

alter table public.hosting_audit drop constraint if exists hosting_audit_event_check;
alter table public.hosting_audit add constraint hosting_audit_event_check check (event in ('access_changed', 'link_created', 'link_revoked', 'links_revoked_all', 'shared_request'));

-- The name of a shared project's hosting is the project's id and the node's key, so it is the same for everyone: <project>-<key>.
create or replace function public.hosting_request_shared(p_shared uuid, p_project text, p_action text, p_manual jsonb default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := private.require_editor(p_shared);
  cfg record;
  h record;
  pending record;
  id uuid;
begin
  select enabled, max_pending into cfg from private.hosting_settings where private.hosting_settings.id;
  if not coalesce(cfg.enabled, false) then raise exception 'hosting_off'; end if;
  if p_action not in ('deploy', 'stop', 'start', 'restart', 'rollback') then raise exception 'hosting_bad_action'; end if;
  if p_project is null or p_project !~ ('^' || p_shared::text || '-[0-9a-f]{16}$') then raise exception 'hosting_bad_project'; end if;
  if p_manual is not null and jsonb_typeof(p_manual) <> 'object' then raise exception 'hosting_bad_manual'; end if;
  -- The row is locked, so two members asking at the same moment are handled one after the other.
  select owner_id into h from public.hosted_projects where project_id = p_project and shared_project_id = p_shared and access = 'shared' for update;
  if not found then
    if p_action <> 'deploy' then raise exception 'unknown_hosted_project'; end if;
    -- The first deploy makes it, owned by whoever asked first, open to the project's members.
    insert into public.hosted_projects (owner_id, project_id, access, shared_project_id) values (me, p_project, 'shared', p_shared) on conflict do nothing;
    select owner_id into h from public.hosted_projects where project_id = p_project and shared_project_id = p_shared and access = 'shared' for update;
    if not found then raise exception 'unknown_hosted_project'; end if;
  end if;
  -- One command at a time for a project. The same command asked again while it waits is the same command.
  select r.id, r.action, r.status into pending from public.hosting_requests r
    where r.owner_id = h.owner_id and r.project_id = p_project and r.status in ('queued', 'running') order by r.created_at limit 1;
  if found then
    if pending.action = p_action and pending.status = 'queued' then return pending.id; end if;
    raise exception 'hosting_project_busy';
  end if;
  if (select count(*) from public.hosting_requests where requested_by = me and status in ('queued', 'running')) >= cfg.max_pending then raise exception 'hosting_busy'; end if;
  insert into public.hosting_requests (owner_id, project_id, action, manual, requested_by) values (h.owner_id, p_project, p_action, p_manual, me) returning hosting_requests.id into id;
  insert into public.hosting_audit (owner_id, project_id, actor, event, detail) values (h.owner_id, p_project, me, 'shared_request', jsonb_build_object('action', p_action, 'request', id));
  return id;
end $$;

-- A new state of a shared project's hosting is announced to its members, so every window shows Running, Updating, Stopped or Failed at once.
create or replace function private.announce_hosting_status() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  shared uuid;
begin
  select h.shared_project_id into shared from public.hosted_projects h where h.owner_id = new.owner_id and h.project_id = new.project_id and h.access = 'shared';
  if shared is not null then
    perform private.send_limited(shared, jsonb_build_object('project', new.project_id, 'state', new.status ->> 'state'), 'hosting_changed', 'teams:' || shared::text || ':briefs', 120);
  end if;
  return null;
end $$;
drop trigger if exists hosting_status_announce on public.hosting_status;
create trigger hosting_status_announce after insert or update on public.hosting_status for each row execute function private.announce_hosting_status();

revoke all on function public.artifact_upsert(uuid, text, text, text, text, text, text, text), public.artifact_remove(uuid, text),
  public.artifact_set_hosting(uuid, text, text), public.hosting_request_shared(uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.artifact_upsert(uuid, text, text, text, text, text, text, text), public.artifact_remove(uuid, text),
  public.artifact_set_hosting(uuid, text, text), public.hosting_request_shared(uuid, text, text, jsonb) to authenticated;
