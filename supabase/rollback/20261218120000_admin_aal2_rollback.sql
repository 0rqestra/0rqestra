-- Rollback of 20261218120000_admin_aal2.sql: admins are again checked by membership only (one factor).
-- Use it only if an admin is locked out and cannot enroll a second factor; run it in Commercial with Philip's approval.

create or replace function private.require_admin() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  if me is null or not exists (select 1 from private.admins where user_id = me) then
    raise exception 'not_admin' using errcode = '42501';
  end if;
  return me;
end $$;
revoke all on function private.require_admin() from public, anon, authenticated;

drop function if exists public.admin_session();
