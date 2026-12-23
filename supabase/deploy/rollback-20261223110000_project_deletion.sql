-- Takes back 20261223110000_project_deletion.sql. Run it BEFORE the rollback of 20261223100000. It forgets which projects were deleted and which
-- server cleanups remain, so it stops while any remain: finish them first (or remove the rows by hand, knowing that the containers stay).
do $$ begin
  if exists (select 1 from private.hosting_purges where state <> 'done') or exists (select 1 from private.project_deletions where state <> 'deleted') then
    raise exception 'project cleanups remain (private.hosting_purges, private.project_deletions)';
  end if;
end $$;
drop policy if exists "Owners see files of a project they deleted" on storage.objects;
drop policy if exists "Owners delete files of a project they deleted" on storage.objects;
drop trigger if exists teams_owner_changed on public.teams;
drop trigger if exists hosted_projects_gone on public.hosted_projects;
drop trigger if exists hosted_projects_not_deleted on public.hosted_projects;
drop function if exists public.project_deletion_begin(text, text, text), public.project_deletion_acknowledge(uuid), public.project_deletion_cancel(uuid),
  public.project_deletion_confirm(uuid, text), public.project_deletions(), public.deleted_projects(text[]), public.project_deletion_files(uuid), public.project_deletion_retry(uuid), public.delete_empty_team(uuid),
  public.hosting_purge_claim(text, integer), public.hosting_purge_finish(uuid, text, boolean, text);
drop function if exists private.end_deletion_sessions(), private.hosted_project_gone(), private.refuse_deleted_hosting(), private.deleted_project_object(text, text),
  private.project_deletion_target(text, text, text), private.project_deletion_session(uuid, integer), private.project_deletion_settle(uuid), private.project_deletion_objects(private.project_deletions),
  private.hosting_shared_id(text);
drop table if exists private.hosting_purges, private.project_deletion_sessions, private.project_deletions;

-- The status function of 20261221110000, as it was.
create or replace function public.hosting_report(p_owner uuid, p_project text, p_status jsonb, p_url text)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_status is null or jsonb_typeof(p_status) <> 'object' or pg_column_size(p_status) > 20000 then raise exception 'hosting_bad_status'; end if;
  insert into public.hosting_status (owner_id, project_id, status, url) values (p_owner, p_project, p_status, p_url)
  on conflict (owner_id, project_id) do update set status = excluded.status, url = excluded.url, updated_at = now();
end $$;

-- The audit's list of events, as it was (the rows of the event that goes leave with it, as in the rollbacks before this one).
delete from public.hosting_audit where event = 'project_deleted';
alter table public.hosting_audit drop constraint if exists hosting_audit_event_check;
alter table public.hosting_audit add constraint hosting_audit_event_check
  check (event in ('access_changed', 'link_created', 'link_revoked', 'links_revoked_all', 'shared_request', 'secret_set', 'secret_removed'));

-- Deleting directly, without the three steps, as before.
grant delete on public.shared_projects, public.teams to authenticated;
create policy "Owners remove projects" on public.shared_projects for delete to authenticated using (private.is_team_owner(team_id));
create policy "Owners delete their teams" on public.teams for delete to authenticated using (owner_id = (select auth.uid()));
