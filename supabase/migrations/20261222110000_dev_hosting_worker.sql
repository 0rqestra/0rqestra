-- A limited database role for the Dev hosting worker (docs/hosting-dev-worker-och-arbetsrum.md). DEV ONLY. PROPOSAL, not applied anywhere.
-- Philip reviews it before it is applied (supabase/README.md). It follows what Commercial already does for its worker
-- (20261215100000_cloud_c1.sql, 20261216100000_cloud_production.sql) and touches none of that.
--
--   hosting_worker role    the worker's own role. It can run the six hosting functions and NOTHING else: no table, no schema but public's
--                          usage, not the service role. What PUBLIC could already run (the same as an anonymous visitor) is the most it
--                          gets besides those six.
--   private.hosting_workers  every worker is a registered Supabase Auth user (never a person) with an end date and a way to revoke it.
--                          Its ordinary session token gets the role from the access token hook below; a worker that is not
--                          registered, has run out or is revoked gets nothing, and an old token stops working at once.
--   private.cloud_worker_check  makes the hosting functions check that the token's worker is the worker the call is made for. The
--                          functions of 20261221110000 and 20261222100000 already call it where it exists (Commercial has its own).
--   admin_hosting_worker_register / _revoke   for Philip, with the service role (SQL editor). Revoking also fails what the worker held.
--
-- After it is applied, Philip: (1) makes the worker's Auth user (Dashboard, Authentication, Users; its own e-mail, a long random password
-- kept only on the machine, never a person's account), (2) registers it with admin_hosting_worker_register, (3) turns the hook on:
-- Authentication, Hooks, Customize Access Token (JWT) Claims, Postgres function public.hosting_access_token_hook. A project has one such
-- hook; Dev has none today (the Commercial one belongs to Commercial only).

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'hosting_worker') then
    -- Two sessions on one cluster may both get here; the second finds the role made and goes on.
    begin create role hosting_worker nologin noinherit; exception when duplicate_object or unique_violation then null; end;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticator') then execute 'grant hosting_worker to authenticator'; end if;
end $$;
grant usage on schema public to hosting_worker;

create table if not exists private.hosting_workers (
  id text primary key check (id ~ '^[A-Za-z0-9_.-]{1,64}$'),
  -- The Supabase Auth user the worker signs in as. One user is one worker, and never a person's account.
  auth_user uuid not null unique,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  revoked_reason text,
  last_seen_at timestamptz,
  created_at timestamptz not null default now()
);
revoke all on private.hosting_workers from public, anon, authenticated, hosting_worker;

-- The worker named in the request's token, when it comes from the hosting worker role; null for a request with no worker token at all
-- (direct SQL). Raises when the token is not the registered, valid one for that worker.
create or replace function private.hosting_worker_id() returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  claims jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  w private.hosting_workers;
begin
  if coalesce(current_setting('role', true), '') <> 'hosting_worker' then return null; end if;
  if claims is null then raise exception 'worker_not_allowed' using errcode = '42501'; end if;
  select * into w from private.hosting_workers
  where id = claims ->> 'worker_id' and auth_user::text = claims ->> 'sub' and revoked_at is null and expires_at > now();
  if not found then raise exception 'worker_not_allowed' using errcode = '42501'; end if;
  return w.id;
end $$;
revoke all on function private.hosting_worker_id() from public, anon, authenticated;

-- The check in front of every hosting worker function (they call it where it exists): the token's worker is the worker the call is for.
-- This is Dev's own. Where a worker check already exists (Commercial's, from 20261216100000) it is left alone.
do $do$ begin
  if to_regprocedure('private.cloud_worker_check(text)') is null then
    execute $f$
      create function private.cloud_worker_check(p_worker text) returns void
      language plpgsql stable security definer set search_path = '' as $b$
      declare
        w text := private.hosting_worker_id();
      begin
        if w is not null and w is distinct from p_worker then raise exception 'worker_not_allowed' using errcode = '42501'; end if;
      end $b$
    $f$;
    execute 'revoke all on function private.cloud_worker_check(text) from public, anon, authenticated';
  end if;
end $do$;

-- Exactly the functions the hosting worker runs.
grant execute on function public.hosting_claim(text, integer), public.hosting_finish(uuid, text, text, text), public.hosting_report(uuid, text, jsonb, text),
  public.hosting_check(uuid, text, uuid, bytea), public.hosting_workspace_ticket(uuid, text) to hosting_worker;

-- The hook: a registered, valid worker's token gets the role. Every other user's claims are returned unchanged, also if anything here
-- fails, so a fault can never stop people signing in or give anyone more than they had.
create or replace function public.hosting_access_token_hook(event jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  claims jsonb := event -> 'claims';
  w private.hosting_workers;
begin
  begin
    select * into w from private.hosting_workers where auth_user = (event ->> 'user_id')::uuid;
    if not found then return event; end if;
    if w.revoked_at is null and w.expires_at > now() then
      claims := claims || jsonb_build_object('role', 'hosting_worker', 'worker_id', w.id, 'worker_until', extract(epoch from w.expires_at)::bigint);
    else
      claims := claims || jsonb_build_object('role', 'anon');
    end if;
    return jsonb_build_object('claims', claims);
  exception when others then
    return event;
  end;
end $$;
revoke all on function public.hosting_access_token_hook(jsonb) from public, anon, authenticated, hosting_worker;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then grant execute on function public.hosting_access_token_hook(jsonb) to supabase_auth_admin; end if;
end $$;

-- Registering and revoking: the service role only (the SQL editor), never a person's or the worker's own session.
create or replace function public.admin_hosting_worker_register(p_worker text, p_auth_user uuid, p_days integer default 30) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if p_worker is null or p_worker !~ '^[A-Za-z0-9_.-]{1,64}$' or p_days is null or p_days not between 1 and 365 then raise exception 'hosting_bad_worker'; end if;
  if not exists (select 1 from auth.users u where u.id = p_auth_user) then raise exception 'hosting_no_such_user'; end if;
  -- Never a person: someone who belongs to a team is a person.
  if exists (select 1 from public.team_members m where m.user_id = p_auth_user) then raise exception 'hosting_user_is_a_person'; end if;
  insert into private.hosting_workers (id, auth_user, expires_at) values (p_worker, p_auth_user, now() + make_interval(days => p_days));
  return jsonb_build_object('worker', p_worker, 'expires_in_days', p_days);
end $$;

-- A revoked worker's token stops working at once (hosting_worker_id raises), and what it held is closed as failed, not handed on.
create or replace function public.admin_hosting_worker_revoke(p_worker text, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  n integer;
  failed integer;
begin
  update private.hosting_workers set revoked_at = now(), revoked_reason = left(p_reason, 200) where id = p_worker and revoked_at is null;
  get diagnostics n = row_count;
  update public.hosting_requests set status = 'failed', message = 'The hosting worker was revoked. Try again.', finished_at = now(), lease_until = null
    where worker = p_worker and status = 'running';
  get diagnostics failed = row_count;
  return jsonb_build_object('revoked', n, 'failed_requests', failed);
end $$;
revoke all on function public.admin_hosting_worker_register(text, uuid, integer), public.admin_hosting_worker_revoke(text, text) from public, anon, authenticated, hosting_worker;
grant execute on function public.admin_hosting_worker_register(text, uuid, integer), public.admin_hosting_worker_revoke(text, text) to service_role;
