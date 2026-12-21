-- Takes 20261221100000_project_hosting.sql out of a project again (the same SQL works in Dev and in Commercial). It drops the hosting access tables and
-- functions, and with them every hosted project's access settings and links; Run it only if
-- Philip asks for it. It is one transaction.
-- Roll back 20261221110000_hosting_requests.sql first if it was applied: its status table depends on these tables.
begin;
drop function if exists public.hosting_check(uuid, text, uuid, bytea);
drop function if exists public.hosting_revoke_all(text);
drop function if exists public.hosting_revoke_link(uuid);
drop function if exists public.hosting_create_link(text, integer, bytea);
drop function if exists public.hosting_set_access(text, text, uuid);
drop table if exists public.hosting_audit;
drop table if exists public.hosting_links;
drop table if exists public.hosted_projects;
do $$ begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20261221100000';
  end if;
end $$;
commit;
