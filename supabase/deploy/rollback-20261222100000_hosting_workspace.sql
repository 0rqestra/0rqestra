-- Takes back 20261222100000_hosting_workspace.sql: the ticket function goes, and hosting_claim is what 20261221110000 made it. Run it BEFORE the
-- rollback of 20261221130000 and the earlier ones (reverse order).
drop function if exists public.hosting_workspace_ticket(uuid, text);
create or replace function public.hosting_claim(p_worker text, p_lease_seconds integer)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r record;
begin
  if p_worker is null or p_worker !~ '^[A-Za-z0-9_.-]{1,64}$' or p_lease_seconds not between 10 and 3600 then raise exception 'hosting_bad_claim'; end if;
  if to_regprocedure('private.cloud_worker_check(text)') is not null then execute 'select private.cloud_worker_check($1)' using p_worker; end if;
  update public.hosting_requests set status = 'failed', message = 'The hosting worker stopped before it finished. Try again.', finished_at = now()
    where status = 'running' and lease_until < now();
  select * into r from public.hosting_requests where status = 'queued' order by created_at for update skip locked limit 1;
  if not found then return null; end if;
  update public.hosting_requests set status = 'running', worker = p_worker, lease_until = now() + make_interval(secs => p_lease_seconds) where id = r.id;
  return jsonb_build_object('id', r.id, 'owner_id', r.owner_id, 'project_id', r.project_id, 'action', r.action, 'manual', r.manual, 'limits', r.limits);
end $$;
