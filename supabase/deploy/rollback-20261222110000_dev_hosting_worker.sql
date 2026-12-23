-- Takes back 20261222110000_dev_hosting_worker.sql (Dev only): the hook, the registry, the check and the role. Turn the hook off in the
-- Dashboard first (Authentication, Hooks), or sign-in keeps calling a function that is gone (it then fails open: claims are unchanged).
drop function if exists public.admin_hosting_worker_revoke(text, text);
drop function if exists public.admin_hosting_worker_register(text, uuid, integer);
drop function if exists public.hosting_access_token_hook(jsonb);
drop function if exists private.cloud_worker_check(text);
drop function if exists private.hosting_worker_id();
drop table if exists private.hosting_workers;
revoke all on schema public from hosting_worker;
revoke all on all functions in schema public from hosting_worker;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'hosting_worker') then
    if exists (select 1 from pg_roles where rolname = 'authenticator') then execute 'revoke hosting_worker from authenticator'; end if;
    -- A role belongs to the whole cluster: if another database there still has something of it, it stays, with nothing granted (it cannot log in).
    begin drop role hosting_worker; exception when dependent_objects_still_exist then raise notice 'hosting_worker is still used in another database and was kept, with nothing granted'; end;
  end if;
end $$;
