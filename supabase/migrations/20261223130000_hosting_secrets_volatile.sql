-- Hosting secrets: the worker's read of a project's values is VOLATILE (found on the first real deploy on Dev, 2026-12-23).
-- APPLIED TO DEV (wlwspolislzdkdqukdfd) on 2026-12-23 at Edwin's instruction (his word that Philip has approved the database work for hosting; Philip has not reviewed this change). Not applied to Commercial.
--
--
-- public.hosting_secrets_for_project (20261222120000) was declared STABLE. PostgREST runs a STABLE or IMMUTABLE function in a READ ONLY transaction and a VOLATILE one
-- in a read-write transaction, and this function begins with the worker check (private.cloud_worker_check), which marks the worker as seen with an UPDATE: Dev's own
-- check since 20261222150000, Commercial's since 20261216100000. Called through the API the UPDATE is refused ("cannot execute UPDATE in a read-only transaction",
-- SQLSTATE 25006), so a worker could never read a project's secrets and no hosted project could start: every deploy ended with "The project's secrets could not be
-- read, so it was not started." Called from psql, which is how every test here called it, the function worked, so nothing caught it before a real worker did.
--
-- Only the declaration changes. The body, who may run it (service_role, hosting_worker, cloud_worker) and who may not (public, anon, authenticated) are those of
-- 20261222120000. The other functions a worker calls are VOLATILE already; hosting_check and hosting_workspace_object_readable are STABLE and write nothing.

create or replace function public.hosting_secrets_for_project(p_worker text, p_owner uuid, p_project text)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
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
