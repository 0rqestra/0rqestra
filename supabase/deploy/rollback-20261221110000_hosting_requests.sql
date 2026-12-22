-- Takes 20261221110000_hosting_requests.sql out of a project again (the same SQL works in Dev and in Commercial). It drops the request
-- queue, the status table, their functions and the switch; the access tables of 20261221100000 stay. Run it only if Philip asks for
-- it. It is one transaction.
-- Roll back 20261221120000_hosting_files.sql first if it was applied: its storage policy reads the request table dropped here, and a
-- policy that cannot read it would make every storage query of the worker fail.
begin;
drop function if exists public.hosting_report(uuid, text, jsonb, text);
drop function if exists public.hosting_finish(uuid, text, text, text);
drop function if exists public.hosting_claim(text, integer);
drop function if exists public.hosting_request(text, text, jsonb, jsonb);
drop table if exists public.hosting_status;
drop table if exists public.hosting_requests;
drop table if exists private.hosting_settings;
do $$ begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20261221110000';
  end if;
end $$;
commit;
