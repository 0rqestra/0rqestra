-- Takes back 20261223130000_hosting_secrets_volatile.sql: the function is STABLE again, as 20261222120000 made it.
-- Note what that means: where the worker check writes a heartbeat (Dev since 20261222150000, Commercial's own check), PostgREST runs the function read only and
-- the worker can no longer read a project's secrets, so no hosted project starts. Take this back only together with the heartbeat, or not at all.

create or replace function public.hosting_secrets_for_project(p_worker text, p_owner uuid, p_project text)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  out jsonb := '{}'::jsonb;
begin
  if p_worker is null or p_worker !~ '^[A-Za-z0-9_.-]{1,64}$' or p_project is null or p_project !~ '^[A-Za-z0-9_-]{1,64}$' then raise exception 'hosting_bad_claim'; end if;
  if to_regprocedure('private.cloud_worker_check(text)') is not null then execute 'select private.cloud_worker_check($1)' using p_worker; end if;
  if not exists (select 1 from public.hosting_requests r where r.owner_id = p_owner and r.project_id = p_project and r.worker = p_worker and r.status in ('running', 'done')) then
    raise exception 'hosting_no_such_project';
  end if;
  select coalesce(jsonb_object_agg(s.name, d.decrypted_secret), '{}'::jsonb) into out
  from public.hosting_secrets s join vault.decrypted_secrets d on d.id = s.vault_id
  where s.owner_id = p_owner and s.project_id = p_project;
  return jsonb_build_object('runtime', out);
end $$;

revoke all on function public.hosting_secrets_for_project(text, uuid, text) from public, anon, authenticated;
grant execute on function public.hosting_secrets_for_project(text, uuid, text) to service_role;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'hosting_worker') then grant execute on function public.hosting_secrets_for_project(text, uuid, text) to hosting_worker; end if;
  if exists (select 1 from pg_roles where rolname = 'cloud_worker') then grant execute on function public.hosting_secrets_for_project(text, uuid, text) to cloud_worker; end if;
end $$;
