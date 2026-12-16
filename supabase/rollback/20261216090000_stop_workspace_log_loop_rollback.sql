-- Rollback of supabase/proposed/20261216090000_stop_workspace_log_loop.sql. NOT a migration: run by hand, only if
-- that migration was applied and must be undone. Run supabase/rollback/20261216100000_live_view_rollback.sql FIRST if
-- the live view migration was applied too (it does not depend on this file, but this one is the earlier layer).
--
-- The two functions below are exactly the ones that were live before the migration, read from the project 0rqestra
-- (wlwspolislzdkdqukdfd) with pg_get_functiondef on 2026-12-16 (they match supabase/migrations/20261203220000_workspace_sync.sql).
-- Before running it on orqestra-commercial (pcvfhmoedimxzpvsybkh), compare that project's definitions the same way:
--   select pg_get_functiondef(p.oid) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--   where (n.nspname = 'private' and p.proname = 'append_workspace_event') or (n.nspname = 'public' and p.proname = 'append_work_event');
--
-- What is NOT restored (it cannot be): log rows the rate limits refused while the migration was live, rows older than 7 days that
-- the shorter retention removed, and the signals that were sent as "work_changed". Apps then look at the log as before.
-- Applying it takes a moment; a "workspace_changed" is announced for every file change again, as before.

begin;

create or replace function private.append_workspace_event(p_project_id uuid, p_op_id uuid, p_kind text, p_path text, p_from text, p_sha256 text, p_base text, p_size bigint, p_info jsonb)
 returns bigint
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_seq bigint;
begin
  insert into public.workspace_heads as h (project_id, seq) values (p_project_id, 1)
    on conflict (project_id) do update set seq = h.seq + 1
    returning h.seq into v_seq;
  insert into public.workspace_events (project_id, seq, op_id, kind, path, from_path, sha256, base, size, info, actor)
    values (p_project_id, v_seq, p_op_id, p_kind, p_path, p_from, p_sha256, p_base, p_size, p_info, auth.uid());
  perform realtime.send(jsonb_build_object('seq', v_seq), 'workspace_changed', 'teams:' || p_project_id::text || ':briefs', true);
  if v_seq % 100 = 0 then
    delete from public.workspace_events e where e.project_id = p_project_id
      and (e.seq <= v_seq - 5000 or (e.created_at < now() - interval '30 days' and e.seq < v_seq - 100));
    update public.workspace_heads h set oldest = coalesce((select min(e.seq) from public.workspace_events e where e.project_id = p_project_id), v_seq + 1)
      where h.project_id = p_project_id;
  end if;
  return v_seq;
end;
$function$;
revoke all on function private.append_workspace_event(uuid, uuid, text, text, text, text, text, bigint, jsonb) from public, anon, authenticated;

create or replace function public.append_work_event(p_project_id uuid, p_op_id uuid, p_kind text, p_info jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_done public.workspace_events;
  v_role text := private.project_role(p_project_id);
begin
  if v_role is null then
    raise exception 'not_project_member' using errcode = '42501';
  end if;
  if v_role not in ('owner', 'member') then
    raise exception 'project_read_only' using errcode = '42501';
  end if;
  if p_kind not in ('agent.activity', 'task.progress', 'review.status', 'workspace.version') or not coalesce(private.work_info_ok(p_kind, p_info), false) then
    raise exception 'bad_work_event' using errcode = '22023';
  end if;
  v_done := private.workspace_op(p_project_id, p_op_id);
  if v_done.seq is not null then
    return jsonb_build_object('ok', true, 'seq', v_done.seq, 'replayed', true);
  end if;
  return jsonb_build_object('ok', true, 'seq', private.append_workspace_event(p_project_id, p_op_id, p_kind, null, null, null, null, null, p_info));
end;
$function$;
revoke all on function public.append_work_event(uuid, uuid, text, jsonb) from public, anon;
grant execute on function public.append_work_event(uuid, uuid, text, jsonb) to authenticated;

alter table public.workspace_heads drop column if exists work_signal_at;
alter table public.workspace_heads drop column if exists file_signal_at;

commit;

-- Check afterwards (read-only): the columns are gone and the functions mention no throttle.
--   select column_name from information_schema.columns where table_schema = 'public' and table_name = 'workspace_heads';  -- project_id, seq, oldest
--   select position('work_signal_at' in pg_get_functiondef('private.append_workspace_event(uuid,uuid,text,text,text,text,text,bigint,jsonb)'::regprocedure));  -- 0
