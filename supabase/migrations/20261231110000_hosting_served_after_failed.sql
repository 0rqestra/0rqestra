-- Hosting: a worker has served a project also when its request ended as failed (found on Dev, 2026-12-31).
-- NOT APPLIED to any database. Apply only with Philip's approval.
--
-- A first deploy whose version fails its checks is put in place and serves, but the request is finished as 'failed'. hosting_secrets_for_project and
-- hosting_log_put counted only requests that were 'running' or 'done', so such a project had no row that counted: once it was paused for being idle (or
-- stopped on its own) the worker was refused its secrets ("hosting_no_such_project") and could not start it again, until someone asked for a restart.
-- A 'failed' request with this worker's name on it was claimed by this worker, which could read the same values while it ran. A request no worker took
-- has no name on it and still counts for nothing.
--
-- Only that condition changes in the two functions. Who may run them is unchanged (create or replace keeps the grants).

create or replace function public.hosting_secrets_for_project(p_worker text, p_owner uuid, p_project text)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  out jsonb := '{}'::jsonb;
begin
  if p_worker is null or p_worker !~ '^[A-Za-z0-9_.-]{1,64}$' or p_project is null or p_project !~ '^[A-Za-z0-9_-]{1,64}$' then raise exception 'hosting_bad_claim'; end if;
  if to_regprocedure('private.cloud_worker_check(text)') is not null then execute 'select private.cloud_worker_check($1)' using p_worker; end if;
  if not exists (select 1 from public.hosting_requests r where r.owner_id = p_owner and r.project_id = p_project and r.worker = p_worker and r.status in ('running', 'done', 'failed')) then
    raise exception 'hosting_no_such_project';
  end if;
  select coalesce(jsonb_object_agg(s.name, d.decrypted_secret), '{}'::jsonb) into out
  from public.hosting_secrets s join vault.decrypted_secrets d on d.id = s.vault_id
  where s.owner_id = p_owner and s.project_id = p_project;
  return jsonb_build_object('runtime', out);
end $$;

create or replace function public.hosting_log_put(p_worker text, p_owner uuid, p_project text, p_kind text, p_attempt integer, p_ok boolean, p_lines jsonb)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  cleaned jsonb;
begin
  if p_worker is null or p_worker !~ '^[A-Za-z0-9_.-]{1,64}$' or p_project is null or p_project !~ '^[A-Za-z0-9_-]{1,64}$' then raise exception 'hosting_bad_claim'; end if;
  if p_kind not in ('build', 'runtime') or (p_kind = 'runtime' and p_attempt <> 0) or (p_kind = 'build' and p_attempt not between 1 and 1000000) then raise exception 'hosting_bad_log'; end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then raise exception 'hosting_bad_log'; end if;
  if to_regprocedure('private.cloud_worker_check(text)') is not null then execute 'select private.cloud_worker_check($1)' using p_worker; end if;
  if not exists (select 1 from public.hosting_requests r where r.owner_id = p_owner and r.project_id = p_project and r.worker = p_worker and r.status in ('running', 'done', 'failed')) then
    raise exception 'hosting_no_such_project';
  end if;
  -- The last 200 text lines, 400 characters each, without control characters.
  select coalesce(jsonb_agg(t.line order by t.n), '[]'::jsonb) into cleaned from (
    select left(regexp_replace(x.v, '[[:cntrl:]]', '', 'g'), 400) as line, x.n
    from jsonb_array_elements_text(p_lines) with ordinality as x(v, n) where jsonb_typeof(p_lines -> (x.n::int - 1)) = 'string' order by x.n desc limit 200
  ) t;
  -- And at most 24 000 bytes: the oldest lines go first.
  while jsonb_array_length(cleaned) > 1 and octet_length(cleaned::text) > 24000 loop cleaned := cleaned - 0; end loop;
  insert into public.hosting_logs as l (owner_id, project_id, kind, attempt, ok, lines) values (p_owner, p_project, p_kind, p_attempt, p_ok, cleaned)
  on conflict (owner_id, project_id, kind, attempt) do update set ok = excluded.ok, lines = excluded.lines, updated_at = now();
  if p_kind = 'build' then
    delete from public.hosting_logs l where l.owner_id = p_owner and l.project_id = p_project and l.kind = 'build'
      and (l.updated_at < now() - interval '14 days' or l.attempt not in (select b.attempt from public.hosting_logs b where b.owner_id = p_owner and b.project_id = p_project and b.kind = 'build' order by b.attempt desc limit 5));
  end if;
end $$;
