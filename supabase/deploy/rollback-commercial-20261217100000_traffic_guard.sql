-- Återställning av 20261217100000_traffic_guard.sql för Commercial (pcvfhmoedimxzpvsybkh). Skrivs för hand och
-- provas av supabase/tests/local/traffic-guard-rollback.local.mjs; ändra inte utan att köra det.
-- Kör den bara om trafikskyddet ställer till problem. Den återställer de tre funktioner som migreringen ändrade till
-- exakt sina tidigare versioner (från 20261203220000_workspace_sync.sql och 20261201202041_member_trees.sql), tar bort
-- det migreringen lade till, och raden i migreringshistoriken. Inga rader i workspace_events eller andra tabeller rörs.
-- Allt är en transaktion: allt eller inget.
begin;

create or replace function private.append_workspace_event(p_project_id uuid, p_op_id uuid, p_kind text, p_path text, p_from text,
  p_sha256 text, p_base text, p_size bigint, p_info jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_seq bigint;
begin
  -- The head row is locked until the transaction ends, so versions are handed out in commit order.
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
$$;
revoke all on function private.append_workspace_event(uuid, uuid, text, text, text, text, text, bigint, jsonb) from public, anon, authenticated;

create or replace function public.append_work_event(p_project_id uuid, p_op_id uuid, p_kind text, p_info jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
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
$$;

create or replace function private.announce_member_tree_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform realtime.send(
    jsonb_build_object('user_id', coalesce(new.user_id, old.user_id), 'version', coalesce(new.version, 0)),
    'member_tree_changed',
    'teams:' || coalesce(new.project_id, old.project_id)::text || ':briefs',
    true
  );
  return null;
end;
$$;
revoke all on function public.append_work_event(uuid, uuid, text, jsonb) from public, anon;
grant execute on function public.append_work_event(uuid, uuid, text, jsonb) to authenticated;

drop function if exists private.traffic_report(integer);
drop function if exists private.ms_to_next_minute();
drop function if exists private.work_event_critical(text, jsonb);
drop function if exists private.send_limited(uuid, jsonb, text, text, integer);
drop function if exists private.traffic_take(uuid, uuid, text, integer);
drop index if exists public.workspace_events_actor_kind;
drop table if exists private.traffic_counts;

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20261217100000';
  end if;
end
$history$;

commit;
