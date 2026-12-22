-- Project Hosting, access (docs/hosting-plan.md, docs/delbar-forhandsvisning.md): who may open a project that Orqestra hosts.
-- PROPOSAL, not applied anywhere. For both projects (it needs only teams and shared projects, which both have), so hosting can
-- be tried in Dev first. Philip approves it before it is applied to either (supabase/README.md).
--
--   hosted_projects  one row per hosted project: its owner and who may open it. Private unless the owner changes that.
--                    access = private  only the owner
--                             shared   the members of one shared project (team_members), no one else
--                             public   anyone, because the owner said so
--   hosting_links    a link anyone can open until it expires or the owner revokes it. Only the hash of the link's secret is
--                    stored, so the database cannot hand a link out. At most 30 days, at most 20 open at a time.
--   hosting_audit    what changed who can open what (append only; nobody can change or delete a row).
--
-- Owners change access through functions and read their own rows (RLS). The hosting gateway asks hosting_check with the
-- service role; every change to access or to a link raises `epoch`, so the gateway sees at once that open connections must be
-- looked at again.

create table if not exists public.hosted_projects (
  owner_id uuid not null references auth.users (id) on delete cascade,
  project_id text not null check (project_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  access text not null default 'private' check (access in ('private', 'shared', 'public')),
  shared_project_id uuid references public.shared_projects (id) on delete cascade,
  epoch integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_id, project_id),
  check ((access = 'shared') = (shared_project_id is not null))
);

create table if not exists public.hosting_links (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  project_id text not null,
  token_hash bytea not null unique check (octet_length(token_hash) = 32),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (owner_id, project_id) references public.hosted_projects (owner_id, project_id) on delete cascade,
  check (expires_at > created_at)
);
create index if not exists hosting_links_project on public.hosting_links (owner_id, project_id) where revoked_at is null;

create table if not exists public.hosting_audit (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  owner_id uuid not null,
  project_id text not null,
  actor uuid,
  event text not null check (event in ('access_changed', 'link_created', 'link_revoked', 'links_revoked_all')),
  detail jsonb not null default '{}'::jsonb check (jsonb_typeof(detail) = 'object')
);
create index if not exists hosting_audit_project on public.hosting_audit (owner_id, project_id, at desc);

alter table public.hosted_projects enable row level security;
alter table public.hosting_links enable row level security;
alter table public.hosting_audit enable row level security;

drop policy if exists hosted_projects_owner on public.hosted_projects;
create policy hosted_projects_owner on public.hosted_projects for select to authenticated using (owner_id = auth.uid());
drop policy if exists hosted_projects_members on public.hosted_projects;
create policy hosted_projects_members on public.hosted_projects for select to authenticated
  using (access = 'shared' and private.is_project_member(shared_project_id));
drop policy if exists hosting_links_owner on public.hosting_links;
create policy hosting_links_owner on public.hosting_links for select to authenticated using (owner_id = auth.uid());
drop policy if exists hosting_audit_owner on public.hosting_audit;
create policy hosting_audit_owner on public.hosting_audit for select to authenticated using (owner_id = auth.uid());

revoke all on public.hosted_projects, public.hosting_links, public.hosting_audit from public, anon, authenticated;
grant select on public.hosted_projects, public.hosting_audit to authenticated;
-- The link's hash never leaves the server.
grant select (id, owner_id, project_id, expires_at, revoked_at, created_at) on public.hosting_links to authenticated;
revoke update, delete, truncate on public.hosting_audit from service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- For owners (authenticated)

create or replace function public.hosting_set_access(p_project text, p_access text, p_shared uuid default null)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  old record;
  new_epoch integer;
begin
  if me is null then raise exception 'not_signed_in'; end if;
  if p_access not in ('private', 'shared', 'public') then raise exception 'hosting_bad_access'; end if;
  if (p_access = 'shared') <> (p_shared is not null) then raise exception 'hosting_shared_project_required'; end if;
  -- Only a member of a shared project may point a hosted project at it.
  if p_shared is not null and not private.is_project_member(p_shared) then raise exception 'hosting_not_a_member'; end if;
  select access, shared_project_id into old from public.hosted_projects where owner_id = me and project_id = p_project;
  insert into public.hosted_projects as h (owner_id, project_id, access, shared_project_id)
  values (me, p_project, p_access, p_shared)
  on conflict (owner_id, project_id) do update
    set access = excluded.access, shared_project_id = excluded.shared_project_id, updated_at = now(),
        epoch = case when (h.access, h.shared_project_id) is distinct from (excluded.access, excluded.shared_project_id) then h.epoch + 1 else h.epoch end
  returning epoch into new_epoch;
  insert into public.hosting_audit (owner_id, project_id, actor, event, detail)
  values (me, p_project, me, 'access_changed', jsonb_build_object('from', old.access, 'to', p_access));
  return new_epoch;
end $$;

-- `p_token_hash` is the SHA-256 of a secret the app made; the secret itself is never sent here.
create or replace function public.hosting_create_link(p_project text, p_ttl_minutes integer, p_token_hash bytea)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  id uuid;
begin
  if me is null then raise exception 'not_signed_in'; end if;
  if p_ttl_minutes is null or p_ttl_minutes < 5 or p_ttl_minutes > 43200 then raise exception 'hosting_bad_ttl'; end if;
  perform 1 from public.hosted_projects where owner_id = me and project_id = p_project for update;
  if not found then raise exception 'unknown_hosted_project'; end if;
  if (select count(*) from public.hosting_links where owner_id = me and project_id = p_project and revoked_at is null and expires_at > now()) >= 20 then
    raise exception 'hosting_too_many_links';
  end if;
  insert into public.hosting_links (owner_id, project_id, token_hash, expires_at)
  values (me, p_project, p_token_hash, now() + make_interval(mins => p_ttl_minutes)) returning hosting_links.id into id;
  insert into public.hosting_audit (owner_id, project_id, actor, event, detail)
  values (me, p_project, me, 'link_created', jsonb_build_object('link', id, 'minutes', p_ttl_minutes));
  return id;
end $$;

create or replace function public.hosting_revoke_link(p_link uuid)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  l record;
begin
  if me is null then raise exception 'not_signed_in'; end if;
  update public.hosting_links set revoked_at = now() where id = p_link and owner_id = me and revoked_at is null
    returning owner_id, project_id into l;
  if not found then return false; end if;
  update public.hosted_projects set epoch = epoch + 1, updated_at = now() where owner_id = l.owner_id and project_id = l.project_id;
  insert into public.hosting_audit (owner_id, project_id, actor, event, detail)
  values (l.owner_id, l.project_id, me, 'link_revoked', jsonb_build_object('link', p_link));
  return true;
end $$;

create or replace function public.hosting_revoke_all(p_project text)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  n integer;
begin
  if me is null then raise exception 'not_signed_in'; end if;
  update public.hosting_links set revoked_at = now() where owner_id = me and project_id = p_project and revoked_at is null;
  get diagnostics n = row_count;
  update public.hosted_projects set epoch = epoch + 1, updated_at = now() where owner_id = me and project_id = p_project;
  insert into public.hosting_audit (owner_id, project_id, actor, event, detail)
  values (me, p_project, me, 'links_revoked_all', jsonb_build_object('revoked', n));
  return n;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- For the hosting gateway (service role only): may this person, or whoever holds this link, open the project?
-- Answers {allow, epoch, reason}. A project with no row, or any doubt, is a no.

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

revoke all on function public.hosting_set_access(text, text, uuid), public.hosting_create_link(text, integer, bytea),
  public.hosting_revoke_link(uuid), public.hosting_revoke_all(text), public.hosting_check(uuid, text, uuid, bytea)
  from public, anon, authenticated;
grant execute on function public.hosting_set_access(text, text, uuid), public.hosting_create_link(text, integer, bytea),
  public.hosting_revoke_link(uuid), public.hosting_revoke_all(text) to authenticated;
grant execute on function public.hosting_check(uuid, text, uuid, bytea) to service_role;
