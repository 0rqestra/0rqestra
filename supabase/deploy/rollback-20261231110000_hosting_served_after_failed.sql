-- Takes back 20261231110000_hosting_served_after_failed.sql: only 'running' and 'done' requests count again, as before. A project whose only deploys ended
-- as failed (a version that runs although it failed its checks) can then not be started again by itself. Grants are unchanged.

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
  if not exists (select 1 from public.hosting_requests r where r.owner_id = p_owner and r.project_id = p_project and r.worker = p_worker and r.status in ('running', 'done')) then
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
