-- Project Hosting, files from the SHARED workspace (docs/hosting-dev-worker-och-arbetsrum.md). PROPOSAL, not applied anywhere. For both projects
-- (it builds on 20261221110000_hosting_requests.sql, 20261221130000_shared_artifacts.sql and the workspace tables of 20261203170605).
-- Philip approves it before it is applied (supabase/README.md).
--
-- A deploy of a shared project must use the project's CURRENT files, which live on the workspace server (Live), not in anyone's cloud
-- bucket. The workspace server accepts only a member's own ticket (issue_workspace_ticket), so the hosting worker is given one:
--   hosting_workspace_ticket(request, worker)  for a request this worker holds right now. It makes a ticket for the person who asked,
--                                              for ten minutes, for this project's workspace server only, and only while that person is
--                                              still an editor of the project and has not been shut out of its workspace. The worker
--                                              reads the files with it and nothing else; the ticket is never stored in a request.
-- hosting_claim also says which shared project a request is for and who asked, so the worker knows whether to use this at all.

create or replace function public.hosting_claim(p_worker text, p_lease_seconds integer)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r record;
  shared uuid;
begin
  if p_worker is null or p_worker !~ '^[A-Za-z0-9_.-]{1,64}$' or p_lease_seconds not between 10 and 3600 then raise exception 'hosting_bad_claim'; end if;
  if to_regprocedure('private.cloud_worker_check(text)') is not null then execute 'select private.cloud_worker_check($1)' using p_worker; end if;
  update public.hosting_requests set status = 'failed', message = 'The hosting worker stopped before it finished. Try again.', finished_at = now()
    where status = 'running' and lease_until < now();
  select * into r from public.hosting_requests where status = 'queued' order by created_at for update skip locked limit 1;
  if not found then return null; end if;
  update public.hosting_requests set status = 'running', worker = p_worker, lease_until = now() + make_interval(secs => p_lease_seconds) where id = r.id;
  select h.shared_project_id into shared from public.hosted_projects h where h.owner_id = r.owner_id and h.project_id = r.project_id and h.access = 'shared';
  return jsonb_build_object('id', r.id, 'owner_id', r.owner_id, 'project_id', r.project_id, 'action', r.action, 'manual', r.manual, 'limits', r.limits,
    'shared_project_id', shared, 'requested_by', r.requested_by);
end $$;

create or replace function public.hosting_workspace_ticket(p_request uuid, p_worker text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r record;
  shared uuid;
  who uuid;
  ws public.project_workspaces%rowtype;
  ticket text;
  expires timestamptz := now() + interval '10 minutes';
begin
  if p_worker is null or p_worker !~ '^[A-Za-z0-9_.-]{1,64}$' then raise exception 'hosting_bad_claim'; end if;
  if to_regprocedure('private.cloud_worker_check(text)') is not null then execute 'select private.cloud_worker_check($1)' using p_worker; end if;
  -- Only for a request this worker holds right now, and only a deploy: nothing else reads files.
  select * into r from public.hosting_requests where id = p_request and worker = p_worker and status = 'running' and lease_until > now() and action = 'deploy';
  if not found then raise exception 'hosting_no_such_request'; end if;
  select h.shared_project_id into shared from public.hosted_projects h where h.owner_id = r.owner_id and h.project_id = r.project_id and h.access = 'shared';
  if shared is null then raise exception 'hosting_not_shared'; end if;
  -- The person who asked, and still an editor of the project: someone who was removed, or turned into a viewer, since asking gets nothing.
  who := coalesce(r.requested_by, r.owner_id);
  if not exists (select 1 from public.shared_projects p join public.team_members m on m.team_id = p.team_id
                 where p.id = shared and m.user_id = who and m.role in ('owner', 'member')) then raise exception 'hosting_requester_not_editor'; end if;
  if exists (select 1 from public.project_workspace_revocations v where v.project_id = shared and v.user_id = who) then raise exception 'workspace_access_revoked'; end if;
  select * into ws from public.project_workspaces w where w.project_id = shared;
  if not found or ws.status <> 'ready' or ws.kind <> 'remote' or ws.endpoint is null then raise exception 'no_workspace'; end if;
  delete from public.workspace_tickets t where t.expires_at < now() - interval '1 hour';
  ticket := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into public.workspace_tickets (token_hash, project_id, user_id, audience, expires_at) values (sha256(convert_to(ticket, 'UTF8')), shared, who, ws.endpoint, expires);
  return jsonb_build_object('ticket', ticket, 'endpoint', ws.endpoint, 'project', shared, 'expires_at', expires);
end $$;

revoke all on function public.hosting_workspace_ticket(uuid, text) from public, anon, authenticated;
grant execute on function public.hosting_workspace_ticket(uuid, text) to service_role;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'cloud_worker') then grant execute on function public.hosting_workspace_ticket(uuid, text) to cloud_worker; end if;
end $$;
