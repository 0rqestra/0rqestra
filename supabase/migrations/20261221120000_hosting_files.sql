-- Project Hosting, files (docs/hosting-plan.md): how the hosting worker reads a project's files for a deploy. PROPOSAL, not applied
-- anywhere. Commercial only, because the bucket, the worker registry and the cloud_worker role are. Philip approves it before it is
-- applied (supabase/README.md).
--
-- Since 20261216100000_cloud_production.sql a worker may touch a project's files only while it holds a RUN of that project. A hosting
-- request is no run, so a deploy could not read anything. This lets a worker READ (never write, never delete) the files of
-- <owner>/<project>/ while it holds a running DEPLOY request for exactly that owner and project, and its lease has not run out.
-- It reads nothing of anyone else's, nothing for a stop, start, restart or rollback, and nothing once the request is finished.
-- A call with no worker token at all (direct SQL) gets nothing from this policy.

create or replace function private.hosting_worker_may_read(p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  w text := private.cloud_worker_id();
begin
  if w is null then return false; end if;
  return exists (
    select 1 from public.hosting_requests r
    where r.worker = w and r.status = 'running' and r.action = 'deploy' and r.lease_until > now()
      and starts_with(p_name, r.owner_id::text || '/' || r.project_id || '/')
  );
end $$;

revoke all on function private.hosting_worker_may_read(text) from public, anon, authenticated;
grant execute on function private.hosting_worker_may_read(text) to cloud_worker;

drop policy if exists "Cloud workers read hosted project files" on storage.objects;
create policy "Cloud workers read hosted project files" on storage.objects for select to cloud_worker
  using (bucket_id = 'cloud-projects' and private.hosting_worker_may_read(name));
