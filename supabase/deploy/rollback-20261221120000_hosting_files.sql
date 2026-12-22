-- Takes 20261221120000_hosting_files.sql out of Commercial (pcvfhmoedimxzpvsybkh) again: the policy and the function. A deploy can
-- then no longer read a project's files; nothing else changes. Run it only if Philip asks for it. It is one transaction.
begin;
drop policy if exists "Cloud workers read hosted project files" on storage.objects;
drop function if exists private.hosting_worker_may_read(text);
do $$ begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20261221120000';
  end if;
end $$;
commit;
