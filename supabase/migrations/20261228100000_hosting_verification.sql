-- Verified delivery: a failed deploy is tried again once its files change, and a failed version is repaired by one computer only.
--
-- 1. hosting_auto_deploy also takes a hosting that failed, when the files moved past the workspace version of the failed attempt
--    (status.failure.revision, which the worker reports). Before, only a running app followed its files, so a first deploy that failed
--    stayed failed until a person pressed Deploy.
-- 2. hosting_repairs: the app that repairs a failed version claims it first. The claims also count the attempts for everybody, until a
--    version passes and the count starts again.
--
-- Take it back: supabase/deploy/rollback-20261228100000_hosting_verification.sql.
begin;

create or replace function public.hosting_auto_deploy(p_worker text, p_quiet_seconds integer default 20)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  cfg record;
  h record;
  changed timestamptz;
  last record;
  deploy record;
  who uuid;
  n integer := 0;
begin
  if p_worker is null or p_worker !~ '^[A-Za-z0-9_.-]{1,64}$' or p_quiet_seconds is null or p_quiet_seconds not between 0 and 3600 then raise exception 'hosting_bad_claim'; end if;
  if to_regprocedure('private.cloud_worker_check(text)') is not null then execute 'select private.cloud_worker_check($1)' using p_worker; end if;
  select enabled, auto_deploy, max_pending into cfg from private.hosting_settings where private.hosting_settings.id;
  if not coalesce(cfg.enabled and cfg.auto_deploy, false) then return 0; end if;
  for h in
    select p.owner_id, p.project_id, p.shared_project_id
    from public.hosted_projects p
    join public.hosting_status s on s.owner_id = p.owner_id and s.project_id = p.project_id
    join public.project_workspaces w on w.project_id = p.shared_project_id and w.kind = 'managed' and w.status = 'ready'
    join public.workspace_heads head on head.project_id = p.shared_project_id
    -- A running app follows its files; a failed one is tried again once its files moved past the attempt that failed.
    where p.access = 'shared' and s.status->>'state' in ('running', 'failed')
      and case when coalesce(s.status->>'workspaceVersion', s.status->'failure'->>'revision') ~ '^[0-9]{1,15}$'
               then head.seq > coalesce(s.status->>'workspaceVersion', s.status->'failure'->>'revision')::bigint else false end
    for update of p skip locked
  loop
    select max(e.created_at) into changed from public.workspace_events e where e.project_id = h.shared_project_id and e.kind like 'file.%';
    if changed is null or changed > now() - make_interval(secs => p_quiet_seconds) then continue; end if;
    select r.status, r.created_at into last from public.hosting_requests r
      where r.owner_id = h.owner_id and r.project_id = h.project_id order by r.created_at desc limit 1;
    if not found or last.status in ('queued', 'running') then continue; end if;
    -- A deploy, rollback or stop given since the change has decided what runs. A restart or a start runs the version
    -- already built, so it says nothing about newer files.
    if exists (select 1 from public.hosting_requests r where r.owner_id = h.owner_id and r.project_id = h.project_id
               and r.action in ('deploy', 'rollback', 'stop') and r.created_at >= changed) then continue; end if;
    -- How it was deployed last (the app's folder, the limits) is how it is deployed again.
    select r.manual, r.limits, r.requested_by into deploy from public.hosting_requests r
      where r.owner_id = h.owner_id and r.project_id = h.project_id and r.action = 'deploy' order by r.created_at desc limit 1;
    if not found then continue; end if;
    who := coalesce(deploy.requested_by, h.owner_id);
    if not exists (select 1 from public.shared_projects sp join public.team_members m on m.team_id = sp.team_id
                   where sp.id = h.shared_project_id and m.user_id = who and m.role in ('owner', 'member')) then continue; end if;
    if exists (select 1 from public.project_workspace_revocations v where v.project_id = h.shared_project_id and v.user_id = who) then continue; end if;
    if (select count(*) from public.hosting_requests r where r.owner_id = h.owner_id and r.status in ('queued', 'running')) >= cfg.max_pending then continue; end if;
    insert into public.hosting_requests (owner_id, project_id, action, manual, limits, requested_by)
    values (h.owner_id, h.project_id, 'deploy', deploy.manual, deploy.limits, deploy.requested_by);
    n := n + 1;
  end loop;
  return n;
end $$;

create table if not exists public.hosting_repairs (
  project_id text not null check (char_length(project_id) <= 80),
  shared_project_id uuid not null references public.shared_projects (id) on delete cascade,
  attempt integer not null check (attempt >= 1),
  revision bigint not null check (revision >= 0),
  -- What failed, so that the same failure again can be told apart from progress.
  signature text not null check (char_length(signature) between 1 and 200),
  claimed_by uuid not null,
  claimed_at timestamptz not null default clock_timestamp(),
  primary key (project_id, attempt, revision)
);
alter table public.hosting_repairs enable row level security;
revoke all on public.hosting_repairs from public, anon, authenticated;
grant select on public.hosting_repairs to authenticated;
drop policy if exists hosting_repairs_members on public.hosting_repairs;
create policy hosting_repairs_members on public.hosting_repairs for select to authenticated
  using (private.is_project_member(shared_project_id));

-- Takes a failed version on. claimed: false when somebody already has it. recent: the latest claims, newest first.
create or replace function public.hosting_repair_claim(p_shared uuid, p_project text, p_attempt integer, p_revision bigint, p_signature text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := private.require_editor(p_shared);
  mine boolean;
begin
  if p_project is null or p_project !~ ('^' || p_shared::text || '-[0-9a-f]{16}$') then raise exception 'hosting_bad_project'; end if;
  if p_attempt is null or p_attempt < 1 or p_revision is null or p_revision < 0 or p_signature is null or char_length(p_signature) not between 1 and 200 then
    raise exception 'hosting_bad_repair';
  end if;
  if not exists (select 1 from public.hosted_projects where project_id = p_project and shared_project_id = p_shared) then raise exception 'unknown_hosted_project'; end if;
  insert into public.hosting_repairs (project_id, shared_project_id, attempt, revision, signature, claimed_by)
  values (p_project, p_shared, p_attempt, p_revision, p_signature, me)
  on conflict do nothing;
  mine := found;
  -- Only the latest claims are read (ten), so an app keeps at most twenty.
  delete from public.hosting_repairs r where r.project_id = p_project and r.claimed_at < (
    select k.claimed_at from public.hosting_repairs k where k.project_id = p_project order by k.claimed_at desc offset 19 limit 1);
  return jsonb_build_object('claimed', mine, 'recent', coalesce((
    select jsonb_agg(jsonb_build_object('attempt', r.attempt, 'signature', r.signature, 'at', r.claimed_at) order by r.claimed_at desc)
    from (select attempt, signature, claimed_at from public.hosting_repairs where project_id = p_project order by claimed_at desc limit 10) r), '[]'::jsonb));
end $$;

-- A version passed, or a person asked to try again: the count starts over.
create or replace function public.hosting_repair_reset(p_shared uuid, p_project text)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  n integer;
begin
  perform private.require_editor(p_shared);
  delete from public.hosting_repairs where project_id = p_project and shared_project_id = p_shared;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.hosting_repair_claim(uuid, text, integer, bigint, text), public.hosting_repair_reset(uuid, text) from public, anon;
grant execute on function public.hosting_repair_claim(uuid, text, integer, bigint, text), public.hosting_repair_reset(uuid, text) to authenticated;

commit;
