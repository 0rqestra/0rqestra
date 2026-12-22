-- Takes back 20261222140000_hosting_workspace_managed.sql: the open function, the storage policy and the grants it made. Run it BEFORE the rollback of the Dev worker role.
do $$
declare
  role_name text;
begin
  foreach role_name in array array['hosting_worker', 'cloud_worker'] loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('drop policy if exists %I on storage.objects', 'Read held project files (' || role_name || ')');
      -- Only the Dev role got its storage grants from this migration; the Commercial worker's belong to its own (20261215100000).
      if role_name = 'hosting_worker' then
        execute format('revoke select on storage.objects from %I', role_name);
        execute format('revoke usage on schema storage from %I', role_name);
      end if;
    end if;
  end loop;
end $$;
drop function if exists public.hosting_workspace_open(uuid, text);
drop function if exists private.hosting_workspace_object_readable(text);
