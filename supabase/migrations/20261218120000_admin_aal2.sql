-- Admins need two factors, checked by the database (AUTH-SEC-01).
--
-- Until now private.require_admin() only checked that auth.uid() is in private.admins. Every admin_* function
-- (admin panel, cloud costs, worker registry, kill switch) could therefore be called straight at the Supabase API
-- with a token from a password alone: the Cloudflare Access gate in front of the admin panel does not protect the
-- API. From this migration an admin's token must also be AAL2, that is the session was verified with a second
-- factor (Supabase MFA, TOTP). Supabase puts the level in the token's "aal" claim and refreshes keep it.
--
-- Regular users are not affected: nothing else reads "aal". Before this is applied, every admin enrolls a TOTP factor
-- in the admin panel (docs/auth-sakerhet.md), otherwise they are refused until they do. Rollback:
-- supabase/rollback/20261218120000_admin_aal2_rollback.sql.

create or replace function private.require_admin() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  if me is null or not exists (select 1 from private.admins where user_id = me) then
    raise exception 'not_admin' using errcode = '42501';
  end if;
  if coalesce(auth.jwt() ->> 'aal', 'aal1') <> 'aal2' then
    raise exception 'admin_needs_second_factor' using errcode = '42501';
  end if;
  return me;
end $$;
revoke all on function private.require_admin() from public, anon, authenticated;

-- Lets the admin panel tell "sign in with your second factor" apart from "not an admin" without calling an admin
-- function. Says nothing about anyone else.
create or replace function public.admin_session() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'admin', exists (select 1 from private.admins where user_id = auth.uid()),
    'aal', coalesce(auth.jwt() ->> 'aal', 'aal1'))
$$;
revoke all on function public.admin_session() from public, anon;
grant execute on function public.admin_session() to authenticated;
