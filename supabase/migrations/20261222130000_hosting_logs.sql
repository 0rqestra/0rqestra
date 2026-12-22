-- Build logs and runtime logs for hosted projects (docs/hosting-dev-worker-och-arbetsrum.md). PROPOSAL, not applied anywhere. For both projects.
-- Philip approves it before it is applied (supabase/README.md).
--
--   public.hosting_logs  what a project's build and its running application printed, as the hosting worker last saw it, SEPARATELY:
--                        kind 'build'    one row per build attempt (its version number), whether it succeeded, and its lines; the last five are kept
--                        kind 'runtime'  one row, the last lines of what the running application printed, replaced as it prints
--                        At most 200 lines of 400 characters and 24 000 bytes a row; control characters are taken out. A build row older than 14 days is
--                        removed. The worker has already taken the project's secret values out (the controller redacts before it reports).
--   who reads            the owner of the hosted project, and the editors of the shared project it belongs to: not viewers and not outsiders, and never
--                        another project's members (the policy is per hosted project). Nobody writes except the hosting worker, through hosting_log_put.

create table if not exists public.hosting_logs (
  owner_id uuid not null,
  project_id text not null,
  kind text not null check (kind in ('build', 'runtime')),
  attempt integer not null default 0 check (attempt between 0 and 1000000),
  ok boolean,
  lines jsonb not null default '[]'::jsonb check (jsonb_typeof(lines) = 'array' and jsonb_array_length(lines) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_id, project_id, kind, attempt),
  foreign key (owner_id, project_id) references public.hosted_projects (owner_id, project_id) on delete cascade,
  check ((kind = 'runtime') = (attempt = 0))
);
alter table public.hosting_logs enable row level security;
revoke all on public.hosting_logs from public, anon, authenticated;
grant select on public.hosting_logs to authenticated;

drop policy if exists hosting_logs_owner on public.hosting_logs;
create policy hosting_logs_owner on public.hosting_logs for select to authenticated using (owner_id = auth.uid());
drop policy if exists hosting_logs_editors on public.hosting_logs;
create policy hosting_logs_editors on public.hosting_logs for select to authenticated using (
  exists (select 1 from public.hosted_projects h join public.shared_projects p on p.id = h.shared_project_id join public.team_members m on m.team_id = p.team_id
          where h.owner_id = hosting_logs.owner_id and h.project_id = hosting_logs.project_id and h.access = 'shared'
            and m.user_id = (select auth.uid()) and m.role in ('owner', 'member'))
);

-- For the hosting worker: saves one log of a project it has served (a request of its own for it, running or done). Lines are cut to what the table
-- allows, so a worker cannot fill the database, and the last five builds are all that is kept.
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

revoke all on function public.hosting_log_put(text, uuid, text, text, integer, boolean, jsonb) from public, anon, authenticated;
grant execute on function public.hosting_log_put(text, uuid, text, text, integer, boolean, jsonb) to service_role;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'hosting_worker') then grant execute on function public.hosting_log_put(text, uuid, text, text, integer, boolean, jsonb) to hosting_worker; end if;
  if exists (select 1 from pg_roles where rolname = 'cloud_worker') then grant execute on function public.hosting_log_put(text, uuid, text, text, integer, boolean, jsonb) to cloud_worker; end if;
end $$;
