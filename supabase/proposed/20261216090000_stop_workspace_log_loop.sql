-- PROPOSAL, NOT APPLIED. Lives in supabase/proposed/ on purpose, so no tool picks it up by itself.
-- To use it: review, then move it to supabase/migrations/ and apply it to each project
-- (0rqestra wlwspolislzdkdqukdfd, orqestra-commercial pcvfhmoedimxzpvsybkh).
--
-- Why: 2026-12-15, two computers in one shared project kept writing "workspace.version" log rows to each
-- other (about 9 per second, 8 million realtime messages in a day). Every log row took the next number of
-- the file counter (workspace_heads.seq) and was announced as "workspace_changed", which makes every
-- computer sync, and a sync that "reaches a new version" wrote another log row. The app fix (this commit
-- series) breaks the loop on the client. This migration makes the server stop being the amplifier, and
-- protects it against the older apps that are already installed and still send workspace.version.
--
-- What it does, and what it does NOT do:
--  1. "workspace_changed" is sent only for file changes (file.%). Log rows (agent.activity, task.progress,
--     review.status, workspace.version) send "work_changed" instead, at most once per 5 seconds per project.
--     New apps listen to it and only read the work log. Old apps do not know it: their live work log updates
--     when they next catch up (reconnect, or a file change) instead of instantly. Files are unaffected.
--  1b. (added for the live view) "workspace_changed" for file changes is sent at most once per 2 seconds per
--     project. A change inside that window is not announced on its own: the receivers find it with their
--     regular look (every 30 s, and every 20 s while the live view is open) or with the next announcement.
--     Files are never lost, only seen a moment later in a burst. 200 saves in a burst cost a few messages.
--  2. append_work_event is rate limited: more than 30 log rows per user and project in a minute are NOT
--     stored; the call still succeeds with {"ok": true, "limited": true, "reason": "rate_limited"}.
--     (A real error would make every installed app retry the same row forever, which is the very thing
--     we are stopping. New apps also treat a "rate_limited" error as final, if you prefer an error later.)
--  3. Specifically for the old apps' loop: a workspace.version row from a user is dropped (same "limited"
--     answer) when that user already wrote one for the project in the last 60 seconds.
--  4. Retention: log rows (everything that is not file.%) are deleted after 7 days instead of 30.
--
-- NOT done, on purpose: a separate counter for log rows. workspace_heads.seq is both the order of the log
-- and the cursor every installed app keeps; giving log rows their own numbers would change what a cursor
-- means and break old apps. The client fix (a log row never counts as "my version") makes it unnecessary.
-- Gaps in seq are already normal (pruning), and the client moves its cursor over rows that are not files.

-- Throttle state for work_changed.
alter table public.workspace_heads add column if not exists work_signal_at timestamptz;
alter table public.workspace_heads add column if not exists file_signal_at timestamptz;

create or replace function private.append_workspace_event(p_project_id uuid, p_op_id uuid, p_kind text, p_path text, p_from text,
  p_sha256 text, p_base text, p_size bigint, p_info jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_seq bigint;
  v_signal timestamptz;
  v_file_signal timestamptz;
begin
  -- The head row is locked until the transaction ends, so versions are handed out in commit order.
  insert into public.workspace_heads as h (project_id, seq) values (p_project_id, 1)
    on conflict (project_id) do update set seq = h.seq + 1
    returning h.seq, h.work_signal_at, h.file_signal_at into v_seq, v_signal, v_file_signal;
  insert into public.workspace_events (project_id, seq, op_id, kind, path, from_path, sha256, base, size, info, actor)
    values (p_project_id, v_seq, p_op_id, p_kind, p_path, p_from, p_sha256, p_base, p_size, p_info, auth.uid());
  if p_kind like 'file.%' then
    if v_file_signal is null or v_file_signal < now() - interval '2 seconds' then
      perform realtime.send(jsonb_build_object('seq', v_seq), 'workspace_changed', 'teams:' || p_project_id::text || ':briefs', true);
      update public.workspace_heads h set file_signal_at = now() where h.project_id = p_project_id;
    end if;
  elsif v_signal is null or v_signal < now() - interval '5 seconds' then
    perform realtime.send(jsonb_build_object('seq', v_seq), 'work_changed', 'teams:' || p_project_id::text || ':briefs', true);
    update public.workspace_heads h set work_signal_at = now() where h.project_id = p_project_id;
  end if;
  if v_seq % 100 = 0 then
    delete from public.workspace_events e where e.project_id = p_project_id
      and (e.seq <= v_seq - 5000
        or (e.created_at < now() - interval '30 days' and e.seq < v_seq - 100)
        or (e.kind not like 'file.%' and e.created_at < now() - interval '7 days' and e.seq < v_seq - 100));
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
  -- Rate limit: at most 30 log rows per user and project per minute (merged away beyond that).
  if (select count(*) from public.workspace_events e
      where e.project_id = p_project_id and e.actor = (select auth.uid()) and e.kind not like 'file.%'
        and e.created_at > now() - interval '1 minute') >= 30 then
    return jsonb_build_object('ok', true, 'limited', true, 'reason', 'rate_limited');
  end if;
  -- Older apps announce every version they reach: one per minute and user is plenty.
  if p_kind = 'workspace.version' and exists (select 1 from public.workspace_events e
      where e.project_id = p_project_id and e.actor = (select auth.uid()) and e.kind = 'workspace.version'
        and e.created_at > now() - interval '60 seconds') then
    return jsonb_build_object('ok', true, 'limited', true, 'reason', 'rate_limited');
  end if;
  return jsonb_build_object('ok', true, 'seq', private.append_workspace_event(p_project_id, p_op_id, p_kind, null, null, null, null, null, p_info));
end;
$$;
revoke all on function public.append_work_event(uuid, uuid, text, jsonb) from public, anon;
grant execute on function public.append_work_event(uuid, uuid, text, jsonb) to authenticated;

-- Optional, by hand, once (not part of this migration): the loop left about 20 000 workspace.version rows.
--   delete from public.workspace_events where kind = 'workspace.version' and created_at < now() - interval '1 day';
-- then recompute workspace_heads.oldest for those projects.
