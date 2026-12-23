-- Takes back 20261223100000_project_leave_and_transfer.sql. Run it AFTER the rollback of 20261223110000. Open ownership offers are forgotten; ownership
-- that has moved stays moved, and what a member who left gave up stays given up.
drop trigger if exists team_members_end_offer on public.team_members;
drop trigger if exists team_members_left on public.team_members;
drop function if exists public.offer_team_ownership(uuid, uuid), public.cancel_team_ownership_offer(uuid), public.respond_team_ownership(uuid, boolean), public.list_ownership_offers();
drop table if exists private.team_ownership_offers;
drop function if exists private.announce_ownership_offer(), private.end_ownership_offer(), private.member_left();
grant execute on function public.transfer_team_ownership(uuid, uuid) to authenticated;

drop policy if exists hosted_projects_owner on public.hosted_projects;
create policy hosted_projects_owner on public.hosted_projects for select to authenticated using (owner_id = auth.uid());
drop trigger if exists hosted_projects_members_only on public.hosted_projects;
drop policy if exists hosting_links_owner on public.hosting_links;
create policy hosting_links_owner on public.hosting_links for select to authenticated using (owner_id = auth.uid());
drop trigger if exists hosting_links_members_only on public.hosting_links;
drop policy if exists hosting_audit_owner on public.hosting_audit;
create policy hosting_audit_owner on public.hosting_audit for select to authenticated using (owner_id = auth.uid());
drop trigger if exists hosting_audit_members_only on public.hosting_audit;
drop policy if exists hosting_requests_owner on public.hosting_requests;
create policy hosting_requests_owner on public.hosting_requests for select to authenticated using (owner_id = auth.uid());
drop trigger if exists hosting_requests_members_only on public.hosting_requests;
drop policy if exists hosting_status_owner on public.hosting_status;
create policy hosting_status_owner on public.hosting_status for select to authenticated using (owner_id = auth.uid());
drop trigger if exists hosting_status_members_only on public.hosting_status;
drop policy if exists hosting_logs_owner on public.hosting_logs;
create policy hosting_logs_owner on public.hosting_logs for select to authenticated using (owner_id = auth.uid());
drop trigger if exists hosting_logs_members_only on public.hosting_logs;
drop trigger if exists hosting_secrets_members_only on public.hosting_secrets;

-- The access check of 20261221100000, as it was.
create or replace function public.hosting_check(p_owner uuid, p_project text, p_user uuid default null, p_token_hash bytea default null)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  h record;
begin
  select access, shared_project_id, epoch into h from public.hosted_projects where owner_id = p_owner and project_id = p_project;
  if not found then return jsonb_build_object('allow', false, 'epoch', 0, 'reason', 'unknown'); end if;
  if p_user is not null and p_user = p_owner then return jsonb_build_object('allow', true, 'epoch', h.epoch, 'reason', 'owner'); end if;
  if h.access = 'public' then return jsonb_build_object('allow', true, 'epoch', h.epoch, 'reason', 'public'); end if;
  if h.access = 'shared' and p_user is not null and exists (
    select 1 from public.shared_projects sp join public.team_members m on m.team_id = sp.team_id
    where sp.id = h.shared_project_id and m.user_id = p_user
  ) then return jsonb_build_object('allow', true, 'epoch', h.epoch, 'reason', 'member'); end if;
  if p_token_hash is not null and exists (
    select 1 from public.hosting_links l
    where l.owner_id = p_owner and l.project_id = p_project and l.token_hash = p_token_hash and l.revoked_at is null and l.expires_at > now()
  ) then return jsonb_build_object('allow', true, 'epoch', h.epoch, 'reason', 'link'); end if;
  return jsonb_build_object('allow', false, 'epoch', h.epoch, 'reason', 'denied');
end $$;
drop function if exists private.deny_former_hosting_owner(), private.hosting_owner_active(uuid, text);

drop policy if exists "Owners remove members, members leave" on public.team_members;
create policy "Owners remove members, members leave" on public.team_members
  for delete to authenticated using (
    role = 'member' and (user_id = (select auth.uid()) or private.is_team_owner(team_id))
  );
