-- Leaving a project, and handing it over (docs/projektradering.md). For both projects. Applied to Dev 2026-12-23, not to Commercial.
--
-- Leaving. A membership row that goes (the member left, the owner removed them, whatever client did it) takes the person's own things in
-- the team's projects with it, in the same transaction, by a trigger, so no app has to remember to do it:
--   * their file reservations are released and their claimed tasks go back to the open list, so others can take them;
--   * their planned work, agent tree, workspace-admin right and pending requests to the hosting are ended;
--   * links they made to the project's hosting stop working, and they can no longer reach or change that hosting. Until now the member
--     who happened to make the first deploy (hosted_projects.owner_id) kept both after leaving.
-- Nothing shared is touched: the files, the hosting that runs, its secrets and history, and everyone else's work stay as they are.
-- A viewer can now leave too (the policy named only editors).
--
-- Handing over. Ownership moves only when the new owner accepts. The owner offers it to one editor (offer_team_ownership), who accepts
-- or declines (respond_team_ownership); the owner can take the offer back. Accepting checks again that the offer is from the owner of
-- now and to an editor of now, and swaps both in one transaction under a lock on the team, so there is never a team without an owner.
-- transfer_team_ownership, which moved it without asking, can no longer be called by anyone signed in.

-- ---------------------------------------------------------------------------------------------------------------
-- Leaving

drop policy if exists "Owners remove members, members leave" on public.team_members;
create policy "Owners remove members, members leave" on public.team_members
  for delete to authenticated using (
    role <> 'owner' and (user_id = (select auth.uid()) or private.is_team_owner(team_id))
  );

create or replace function private.member_left() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  p uuid;
begin
  for p in select sp.id from public.shared_projects sp where sp.team_id = old.team_id loop
    update public.task_reservations set status = 'released', released_at = now()
      where project_id = p and reserved_by = old.user_id and status = 'active';
    update public.shared_tasks set status = 'open', claimed_by = null, claimed_by_name = null, claim_token = null, claim_run_id = null,
        claimed_at = null, claim_renewed_at = null, claim_expires_at = null, version = version + 1
      where project_id = p and claimed_by = old.user_id and status = 'claimed';
    delete from public.task_registry where project_id = p and owner_id = old.user_id and status in ('planned', 'waiting', 'active');
    delete from public.member_trees where project_id = p and user_id = old.user_id;
    delete from public.project_workspace_admins where project_id = p and user_id = old.user_id;
    -- What they asked of the hosting and nobody has started on. A deploy that runs already is the project's.
    update public.hosting_requests r set status = 'failed', message = 'The person who asked left the project.', finished_at = now()
      from public.hosted_projects h
      where h.shared_project_id = p and r.owner_id = h.owner_id and r.project_id = h.project_id and r.requested_by = old.user_id and r.status = 'queued';
    -- Links are made by the hosting's first owner only, so all of that hosting's links are theirs. The epoch makes the gateway look again.
    update public.hosting_links l set revoked_at = now()
      from public.hosted_projects h
      where h.shared_project_id = p and h.owner_id = old.user_id and l.owner_id = h.owner_id and l.project_id = h.project_id and l.revoked_at is null;
    update public.hosted_projects set epoch = epoch + 1, updated_at = now() where shared_project_id = p;
  end loop;
  return null;
end $$;
revoke all on function private.member_left() from public, anon, authenticated;
drop trigger if exists team_members_left on public.team_members;
create trigger team_members_left after delete on public.team_members for each row execute function private.member_left();

-- Whether this person may act as the first owner of a hosting. For a shared project's hosting they must be able to change the project now:
-- someone who left, or became a viewer, may not (a viewer still opens the project, as a member).
create or replace function private.hosting_owner_active(p_owner uuid, p_project text) returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (
    select 1 from public.hosted_projects h
    where h.owner_id = p_owner and h.project_id = p_project and h.shared_project_id is not null
      and not exists (select 1 from public.shared_projects sp join public.team_members m on m.team_id = sp.team_id
                      where sp.id = h.shared_project_id and m.user_id = p_owner and m.role in ('owner', 'member'))
  );
$$;
revoke all on function private.hosting_owner_active(uuid, text) from public, anon;
grant execute on function private.hosting_owner_active(uuid, text) to authenticated;

-- What the owner of a hosting reads as its owner.
drop policy if exists hosted_projects_owner on public.hosted_projects;
create policy hosted_projects_owner on public.hosted_projects for select to authenticated
  using (owner_id = auth.uid() and private.hosting_owner_active(owner_id, project_id));
drop policy if exists hosting_links_owner on public.hosting_links;
create policy hosting_links_owner on public.hosting_links for select to authenticated
  using (owner_id = auth.uid() and private.hosting_owner_active(owner_id, project_id));
drop policy if exists hosting_audit_owner on public.hosting_audit;
create policy hosting_audit_owner on public.hosting_audit for select to authenticated
  using (owner_id = auth.uid() and private.hosting_owner_active(owner_id, project_id));
drop policy if exists hosting_requests_owner on public.hosting_requests;
create policy hosting_requests_owner on public.hosting_requests for select to authenticated
  using (owner_id = auth.uid() and private.hosting_owner_active(owner_id, project_id));
drop policy if exists hosting_status_owner on public.hosting_status;
create policy hosting_status_owner on public.hosting_status for select to authenticated
  using (owner_id = auth.uid() and private.hosting_owner_active(owner_id, project_id));
drop policy if exists hosting_logs_owner on public.hosting_logs;
create policy hosting_logs_owner on public.hosting_logs for select to authenticated
  using (owner_id = auth.uid() and private.hosting_owner_active(owner_id, project_id));

-- What the owner of a hosting changes as its owner: every such function writes one of these four tables, so the rule stands on the tables
-- and covers functions made later. Only a write the person makes as the owner of the row is judged here; the functions for editors
-- (hosting_request_shared, hosting_secret_set with a shared project) check the project themselves.
create or replace function private.deny_former_hosting_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  o uuid;
  p text;
begin
  if tg_op = 'DELETE' then o := old.owner_id; p := old.project_id; else o := new.owner_id; p := new.project_id; end if;
  -- Only a person's own call, and only as the row's owner: not the worker, and not a delete that comes with the project.
  if auth.uid() is not null and auth.uid() = o and pg_trigger_depth() = 1 and not private.hosting_owner_active(o, p) then
    raise exception 'hosting_not_a_member' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
revoke all on function private.deny_former_hosting_owner() from public, anon, authenticated;
do $$
declare
  t text;
begin
  foreach t in array array['hosted_projects', 'hosting_links', 'hosting_requests', 'hosting_secrets'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_members_only', t);
    execute format('create trigger %I before insert or update or delete on public.%I for each row execute function private.deny_former_hosting_owner()', t || '_members_only', t);
  end loop;
end $$;

-- As in 20261221100000, except: the first owner of a shared project's hosting opens it as a member, like everyone else.
create or replace function public.hosting_check(p_owner uuid, p_project text, p_user uuid default null, p_token_hash bytea default null)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  h record;
begin
  select access, shared_project_id, epoch into h from public.hosted_projects where owner_id = p_owner and project_id = p_project;
  if not found then return jsonb_build_object('allow', false, 'epoch', 0, 'reason', 'unknown'); end if;
  if p_user is not null and p_user = p_owner and private.hosting_owner_active(p_owner, p_project) then return jsonb_build_object('allow', true, 'epoch', h.epoch, 'reason', 'owner'); end if;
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

-- ---------------------------------------------------------------------------------------------------------------
-- Handing over

revoke execute on function public.transfer_team_ownership(uuid, uuid) from public, anon, authenticated;

create table if not exists private.team_ownership_offers (
  -- One open offer per team; a new one takes the place of the old.
  team_id uuid primary key references public.teams (id) on delete cascade,
  from_user uuid not null references auth.users (id) on delete cascade,
  to_user uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  check (from_user <> to_user)
);
create index if not exists team_ownership_offers_from on private.team_ownership_offers (from_user);
create index if not exists team_ownership_offers_to on private.team_ownership_offers (to_user);
alter table private.team_ownership_offers enable row level security;
revoke all on private.team_ownership_offers from public, anon, authenticated;

-- Both people's apps read their offers again (the private topic each person already listens to).
create or replace function private.announce_ownership_offer() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  u uuid;
begin
  foreach u in array array[coalesce(new.from_user, old.from_user), coalesce(new.to_user, old.to_user)] loop
    perform realtime.send('{}'::jsonb, 'friends_changed', 'friends:' || u::text, true);
  end loop;
  return null;
end $$;
revoke all on function private.announce_ownership_offer() from public, anon, authenticated;
drop trigger if exists team_ownership_offers_announce on private.team_ownership_offers;
create trigger team_ownership_offers_announce after insert or update or delete on private.team_ownership_offers for each row execute function private.announce_ownership_offer();

create or replace function public.offer_team_ownership(p_team_id uuid, p_new_owner uuid) returns timestamptz
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  v_expires timestamptz := now() + interval '7 days';
begin
  perform private.current_email();
  perform 1 from public.teams t where t.id = p_team_id and t.owner_id = me for update;
  if not found then raise exception 'not_team_owner' using errcode = '42501'; end if;
  if p_new_owner is null or p_new_owner = me then raise exception 'invalid_new_owner' using errcode = '22023'; end if;
  -- An editor: a viewer is made an editor first, so nobody goes from reading to owning in one step.
  if not exists (select 1 from public.team_members m where m.team_id = p_team_id and m.user_id = p_new_owner and m.role = 'member') then
    raise exception 'not_an_editor' using errcode = 'P0002';
  end if;
  insert into private.team_ownership_offers (team_id, from_user, to_user, expires_at) values (p_team_id, me, p_new_owner, v_expires)
    on conflict (team_id) do update set from_user = excluded.from_user, to_user = excluded.to_user, created_at = now(), expires_at = excluded.expires_at;
  return v_expires;
end $$;

create or replace function public.cancel_team_ownership_offer(p_team_id uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  delete from private.team_ownership_offers o using public.teams t where o.team_id = p_team_id and t.id = o.team_id and t.owner_id = auth.uid();
  return found;
end $$;

-- The person it was offered to answers. Answers 'accepted' or 'declined'.
create or replace function public.respond_team_ownership(p_team_id uuid, p_accept boolean) returns text
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  v_owner uuid;
  o private.team_ownership_offers%rowtype;
begin
  perform private.current_email();
  -- The team is locked first, as a deletion and an offer do, so the three are one after the other.
  select t.owner_id into v_owner from public.teams t where t.id = p_team_id for update;
  select * into o from private.team_ownership_offers x where x.team_id = p_team_id and x.to_user = me for update;
  if v_owner is null or o.team_id is null then raise exception 'offer_not_found' using errcode = 'P0002'; end if;
  if not coalesce(p_accept, false) then
    delete from private.team_ownership_offers where team_id = p_team_id;
    return 'declined';
  end if;
  if o.expires_at <= now() or o.from_user <> v_owner
     or not exists (select 1 from public.team_members m where m.team_id = p_team_id and m.user_id = me and m.role = 'member') then
    raise exception 'offer_expired' using errcode = 'P0001';
  end if;
  -- One owner row per team (team_members_one_owner_idx): step down first, then promote.
  update public.team_members set role = 'member' where team_id = p_team_id and user_id = v_owner;
  update public.team_members set role = 'owner' where team_id = p_team_id and user_id = me;
  update public.teams set owner_id = me where id = p_team_id;
  delete from private.team_ownership_offers where team_id = p_team_id;
  return 'accepted';
end $$;

-- The caller's open offers, made and received.
create or replace function public.list_ownership_offers()
returns table (team_id uuid, team_name text, direction text, user_id uuid, username text, expires_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select o.team_id, t.name, case when o.to_user = auth.uid() then 'incoming' else 'outgoing' end, x.other, coalesce(private.username_of(x.other), 'unknown'), o.expires_at
  from private.team_ownership_offers o join public.teams t on t.id = o.team_id
  cross join lateral (select case when o.to_user = auth.uid() then o.from_user else o.to_user end as other) x
  where auth.uid() in (o.from_user, o.to_user) and o.expires_at > now()
  order by o.created_at desc;
$$;

revoke all on function public.offer_team_ownership(uuid, uuid), public.cancel_team_ownership_offer(uuid), public.respond_team_ownership(uuid, boolean),
  public.list_ownership_offers() from public, anon, authenticated;
grant execute on function public.offer_team_ownership(uuid, uuid), public.cancel_team_ownership_offer(uuid), public.respond_team_ownership(uuid, boolean),
  public.list_ownership_offers() to authenticated;

-- An offer to someone who is no longer an editor ends at once.
create or replace function private.end_ownership_offer() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' or new.role <> 'member' then
    delete from private.team_ownership_offers where team_id = old.team_id and to_user = old.user_id;
  end if;
  return null;
end $$;
revoke all on function private.end_ownership_offer() from public, anon, authenticated;
drop trigger if exists team_members_end_offer on public.team_members;
create trigger team_members_end_offer after delete or update of role on public.team_members for each row execute function private.end_ownership_offer();
