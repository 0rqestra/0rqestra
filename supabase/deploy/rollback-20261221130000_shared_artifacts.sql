-- Takes 20261221130000_shared_artifacts.sql out of a project again (the same SQL works in Dev and in Commercial): the shared app nodes
-- with their functions and triggers, and the members' control of hosting. Requests that members made stay (as the owner's) and lose only
-- who asked. Roll it back before the migrations it builds on (20261221120000, 20261221110000, 20261221100000). Run it only
-- if Philip asks for it. It is one transaction.
begin;
drop trigger if exists hosting_status_announce on public.hosting_status;
drop function if exists private.announce_hosting_status();
drop function if exists public.hosting_request_shared(uuid, text, text, jsonb);
drop function if exists public.artifact_set_hosting(uuid, text, text);
drop function if exists public.artifact_remove(uuid, text);
drop function if exists public.artifact_upsert(uuid, text, text, text, text, text, text, text);
drop table if exists public.project_artifacts;
drop function if exists private.announce_artifact_change();
drop function if exists private.require_editor(uuid);
drop policy if exists hosting_requests_members on public.hosting_requests;
drop index if exists public.hosted_projects_shared_once;
-- Audit rows of the new kind go, so the old list of kinds can come back.
delete from public.hosting_audit where event = 'shared_request';
alter table public.hosting_audit drop constraint if exists hosting_audit_event_check;
alter table public.hosting_audit add constraint hosting_audit_event_check check (event in ('access_changed', 'link_created', 'link_revoked', 'links_revoked_all'));
alter table public.hosting_requests drop column if exists requested_by;
do $$ begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20261221130000';
  end if;
end $$;
commit;
