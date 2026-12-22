-- Project Hosting reads a shared project's files from the SAME place the members' file view does (docs/hosting-dev-worker-och-arbetsrum.md). APPLIED TO DEV
-- (wlwspolislzdkdqukdfd) on 2026-12-22 at Edwin's instruction, who stated that Philip had approved it; NOT applied to Commercial. Declared for both projects.
--
-- Why: 20261222100000 let a deploy read a workspace on an owner-run workspace server (kind 'remote'). Every workspace that exists on Dev is a Cloud workspace (kind
-- 'managed': the files are rows in workspace_files with their contents in the Storage bucket "workspaces" under <project>/blobs/<sha256>), so a deploy could read none.
--
--   hosting_workspace_open(request, worker)  one answer for either kind, under the same rules as hosting_workspace_ticket (a deploy this worker holds right now, for the
--                                            person who asked, who is still an editor and has not been shut out of the workspace, for a ready workspace):
--                                            remote   a ticket for the workspace server, as before;
--                                            managed  the list of files (path, SHA-256, size) AND the workspace version (workspace_heads.seq) they are at, made in ONE
--                                                     statement so that the list and the version are the same moment. Contents are stored under their own SHA-256 and never
--                                                     changed, so a file read later is either exactly the listed one or gone (the worker then starts again).
--   a storage policy                         the hosting worker may read a stored content of a project only while it holds a deploy of that project (the same test),
--                                            and nothing else in Storage.

create or replace function private.hosting_workspace_object_readable(p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  proj uuid := private.workspace_object_project(p_name);
  w text;
begin
  if proj is null then return false; end if;
  if to_regprocedure('private.hosting_worker_id()') is not null then execute 'select private.hosting_worker_id()' into w; end if;
  if w is null and to_regprocedure('private.cloud_worker_id()') is not null then execute 'select private.cloud_worker_id()' into w; end if;
  if w is null then return false; end if;
  return exists (
    select 1 from public.hosting_requests r join public.hosted_projects h on h.owner_id = r.owner_id and h.project_id = r.project_id
    where r.worker = w and r.status = 'running' and r.lease_until > now() and r.action = 'deploy' and h.access = 'shared' and h.shared_project_id = proj
  );
end $$;
revoke all on function private.hosting_workspace_object_readable(text) from public, anon, authenticated;

create or replace function public.hosting_workspace_open(p_request uuid, p_worker text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r record;
  shared uuid;
  who uuid;
  ws public.project_workspaces%rowtype;
  snap jsonb;
begin
  if p_worker is null or p_worker !~ '^[A-Za-z0-9_.-]{1,64}$' then raise exception 'hosting_bad_claim'; end if;
  if to_regprocedure('private.cloud_worker_check(text)') is not null then execute 'select private.cloud_worker_check($1)' using p_worker; end if;
  select * into r from public.hosting_requests where id = p_request and worker = p_worker and status = 'running' and lease_until > now() and action = 'deploy';
  if not found then raise exception 'hosting_no_such_request'; end if;
  select h.shared_project_id into shared from public.hosted_projects h where h.owner_id = r.owner_id and h.project_id = r.project_id and h.access = 'shared';
  if shared is null then raise exception 'hosting_not_shared'; end if;
  who := coalesce(r.requested_by, r.owner_id);
  if not exists (select 1 from public.shared_projects p join public.team_members m on m.team_id = p.team_id
                 where p.id = shared and m.user_id = who and m.role in ('owner', 'member')) then raise exception 'hosting_requester_not_editor'; end if;
  if exists (select 1 from public.project_workspace_revocations v where v.project_id = shared and v.user_id = who) then raise exception 'workspace_access_revoked'; end if;
  select * into ws from public.project_workspaces w where w.project_id = shared;
  if not found or ws.status <> 'ready' then raise exception 'no_workspace'; end if;
  if ws.kind = 'remote' then
    return public.hosting_workspace_ticket(p_request, p_worker) || jsonb_build_object('kind', 'remote');
  end if;
  -- One statement: the files and the version they are at are the same moment.
  select jsonb_build_object(
    'kind', 'managed', 'project', shared, 'bucket', 'workspaces',
    'head', coalesce((select h.seq from public.workspace_heads h where h.project_id = shared), 0),
    'files', coalesce((select jsonb_agg(jsonb_build_object('path', f.path, 'sha256', f.sha256, 'size', f.size) order by f.path) from public.workspace_files f where f.project_id = shared), '[]'::jsonb)
  ) into snap;
  return snap;
end $$;

revoke all on function public.hosting_workspace_open(uuid, text) from public, anon, authenticated;
grant execute on function public.hosting_workspace_open(uuid, text) to service_role;

do $$
declare
  role_name text;
begin
  foreach role_name in array array['hosting_worker', 'cloud_worker'] loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant execute on function public.hosting_workspace_open(uuid, text) to %I', role_name);
      execute format('grant execute on function private.hosting_workspace_object_readable(text) to %I', role_name);
      execute format('grant usage on schema storage to %I', role_name);
      execute format('grant select on storage.objects to %I', role_name);
      -- One policy per role (a policy name is per table, so two roles sharing a name would replace each other).
      execute format('drop policy if exists %I on storage.objects', 'Read held project files (' || role_name || ')');
      execute format('create policy %I on storage.objects for select to %I using (bucket_id = ''workspaces'' and private.hosting_workspace_object_readable(name))', 'Read held project files (' || role_name || ')', role_name);
    end if;
  end loop;
end $$;
