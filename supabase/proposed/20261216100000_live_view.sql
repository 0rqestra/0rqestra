-- PROPOSAL, NOT APPLIED. Lives in supabase/proposed/ on purpose, so no tool picks it up by itself.
-- To use it: review, then move it to supabase/migrations/ and apply it to each project
-- (0rqestra wlwspolislzdkdqukdfd, orqestra-commercial pcvfhmoedimxzpvsybkh). Needs the workspace sync
-- (…_workspace_sync.sql) and multiplayer coordination (…_multiplayer_coordination.sql) migrations.
--
-- Live view of a shared project (docs/live-shared-folder-design.md). What it adds, and nothing more:
--  1. shared_projects.live_mode: 'off' (default: nothing changes for the project), 'watch' or
--     'collaborate', set only by the project's owner or a workspace admin (the people who build).
--  2. live_notes: ONE table for what a partner leaves in the live view: a comment on a file or line, an
--     idea for the agents, or a proposed edit of a file (its new text, at most 50,000 characters, and the
--     version it was made from). A larger file cannot be proposed as an edit; it can still be discussed in a
--     comment or an idea. It carries the idea queue's status.
--  3. Three functions: add_live_note (partner), decide_live_note (the builder, or the builder's Manager
--     with the builder's session), set_live_mode (builder).
--  4. One signal, "live_changed", on the project's existing private briefs topic: at most once per 5
--     seconds per project, carrying nothing but a counter. A receiver only READS (select on live_notes).
--
-- What it does not do: no file content, no chat and no agent notes are stored here; no change to how files
-- are synchronized, to conflicts, to reservations or to the task register (it only READS reservations and
-- shared_tasks to decide whether an idea collides). No model calls, no scheduled job. Safe to run again.
--
-- Rules that keep it from looping (see the design, section 3): the functions write one row and send at
-- most one throttled signal; nothing in the database reacts to live_notes by writing live_notes; a status
-- only moves forward (waiting -> merged | rejected | blocked, blocked -> merged | rejected); at most 30
-- notes per user and project per minute, 300 open notes and 20 open edits per project; decided notes are
-- removed after 14 days, never-queued ones after 30, and a decided edit loses its text at once.

alter table public.shared_projects add column if not exists live_mode text not null default 'off' check (live_mode in ('off', 'watch', 'collaborate'));
alter table public.shared_projects add column if not exists live_signal_at timestamptz;

create table if not exists public.live_notes (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.shared_projects (id) on delete cascade,
  author_id uuid not null references auth.users (id) on delete cascade,
  author_name text not null default '' check (char_length(author_name) <= 80),
  kind text not null check (kind in ('comment', 'idea', 'edit')),
  -- Where it points: a file of the shared workspace and, for a comment, a line. sha is the version of the
  -- file the author was looking at (so a later change is visible, never silently mixed in).
  path text check (path is null or (char_length(path) between 1 and 400 and private.is_syncable_path(path))),
  line integer check (line is null or line between 1 and 1000000),
  sha text check (sha is null or sha ~ '^[0-9a-f]{64}$'),
  body text not null check (char_length(btrim(body)) between 1 and 1000),
  -- kind 'edit': the proposed new text of the file; sha (above) is the version it was made from.
  edit_text text check (edit_text is null or char_length(edit_text) <= 50000),
  -- noted: kept for the builder, never queued (watch mode, and comments). waiting: in the idea queue.
  status text not null default 'noted' check (status in ('noted', 'waiting', 'merged', 'rejected', 'blocked')),
  -- Why it waits (blocked): the paths in the way, and a short reason the builder sees.
  blocked_paths text[] not null default '{}' check (cardinality(blocked_paths) <= 20),
  reason text check (reason is null or char_length(reason) <= 300),
  task_key text check (task_key is null or task_key ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$'),
  decided_by uuid references auth.users (id) on delete set null,
  evaluations integer not null default 0 check (evaluations between 0 and 5),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- The text of a decided edit is dropped (decide_live_note), so it does not keep taking space.
  check (kind <> 'edit' or (path is not null and sha is not null and (edit_text is not null or status in ('merged', 'rejected')))),
  check (kind <> 'comment' or status = 'noted')
);
create index if not exists live_notes_project_idx on public.live_notes (project_id, status, created_at desc);
create index if not exists live_notes_author_idx on public.live_notes (author_id);
create index if not exists live_notes_decided_by_idx on public.live_notes (decided_by);

alter table public.live_notes enable row level security;
revoke all on public.live_notes from anon, authenticated;
grant select on public.live_notes to authenticated;
drop policy if exists "Project members read live notes" on public.live_notes;
create policy "Project members read live notes" on public.live_notes
  for select to authenticated using (private.is_project_member(project_id));

drop trigger if exists live_notes_touch on public.live_notes;
create trigger live_notes_touch before update on public.live_notes
  for each row execute function private.touch_updated_at();

-- The builders of a project: its owner, and the editors the owner made workspace admins.
create or replace function private.is_live_builder(p_project_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.project_role(p_project_id) = 'owner'
    or exists (select 1 from public.project_workspace_admins a where a.project_id = p_project_id and a.user_id = (select auth.uid()));
$$;
revoke all on function private.is_live_builder(uuid) from public, anon;
grant execute on function private.is_live_builder(uuid) to authenticated;

-- One "live_changed" signal at most every 5 seconds per project. It carries no data.
create or replace function private.announce_live_change(p_project_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_at timestamptz;
begin
  update public.shared_projects p set live_signal_at = now()
    where p.id = p_project_id and (p.live_signal_at is null or p.live_signal_at < now() - interval '5 seconds')
    returning p.live_signal_at into v_at;
  if v_at is not null then
    perform realtime.send('{}'::jsonb, 'live_changed', 'teams:' || p_project_id::text || ':briefs', true);
  end if;
end;
$$;
revoke all on function private.announce_live_change(uuid) from public, anon, authenticated;

create or replace function public.set_live_mode(p_project_id uuid, p_mode text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_live_builder(p_project_id) then
    raise exception 'not_live_builder' using errcode = '42501';
  end if;
  if p_mode not in ('off', 'watch', 'collaborate') then
    raise exception 'bad_live_mode' using errcode = '22023';
  end if;
  update public.shared_projects set live_mode = p_mode where id = p_project_id and live_mode <> p_mode;
  perform private.announce_live_change(p_project_id);
  return jsonb_build_object('ok', true, 'mode', p_mode);
end;
$$;

-- A partner's comment, idea or proposed edit. Everyone in the project may comment (viewers too); ideas and
-- edits need an editor and a live view that is on. In watch mode an idea or edit is only 'noted': it is kept for the builder and
-- never queued, merged or applied by anything.
create or replace function public.add_live_note(p_project_id uuid, p_kind text, p_path text, p_line integer, p_sha text, p_body text, p_edit_text text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_role text := private.project_role(p_project_id);
  v_mode text;
  v_name text;
  v_id uuid;
  v_status text;
begin
  if v_role is null then
    raise exception 'not_project_member' using errcode = '42501';
  end if;
  if p_kind not in ('comment', 'idea', 'edit') then
    raise exception 'bad_live_note' using errcode = '22023';
  end if;
  if p_kind <> 'comment' and v_role = 'viewer' then
    raise exception 'project_read_only' using errcode = '42501';
  end if;
  if (select count(*) from public.live_notes n where n.project_id = p_project_id and n.author_id = (select auth.uid()) and n.created_at > now() - interval '1 minute') >= 30 then
    raise exception 'live_rate_limited' using errcode = '54000';
  end if;
  -- Housekeeping, a few rows at a time, by the same call that adds one (no scheduled job): decided notes
  -- go after 14 days, comments and notes that were never queued after 30.
  delete from public.live_notes d where d.id in (
    select n.id from public.live_notes n where n.project_id = p_project_id
      and ((n.status in ('merged', 'rejected') and n.updated_at < now() - interval '14 days') or (n.status = 'noted' and n.created_at < now() - interval '30 days'))
    limit 50);
  -- Caps per project: 300 open notes in all, 20 of them proposed edits (an edit carries up to 50,000 characters).
  if (select count(*) from public.live_notes n where n.project_id = p_project_id and n.status in ('noted', 'waiting', 'blocked')) >= 300 then
    raise exception 'live_project_full' using errcode = '54000';
  end if;
  if p_kind = 'edit' and (select count(*) from public.live_notes n where n.project_id = p_project_id and n.kind = 'edit' and n.status in ('noted', 'waiting', 'blocked')) >= 20 then
    raise exception 'live_too_many_edits' using errcode = '54000';
  end if;
  select live_mode into v_mode from public.shared_projects where id = p_project_id;
  if v_mode = 'off' and p_kind <> 'comment' then
    raise exception 'live_view_off' using errcode = '55000';
  end if;
  v_status := case when p_kind = 'comment' or v_mode = 'watch' then 'noted' else 'waiting' end;
  select coalesce(nullif(btrim(m.username), ''), '') into v_name from public.profiles m where m.user_id = (select auth.uid());
  insert into public.live_notes (project_id, author_id, author_name, kind, path, line, sha, body, edit_text, status)
    values (p_project_id, (select auth.uid()), left(coalesce(v_name, ''), 80), p_kind, p_path, p_line, p_sha, p_body, p_edit_text, v_status)
    returning id into v_id;
  perform private.announce_live_change(p_project_id);
  return jsonb_build_object('ok', true, 'id', v_id, 'status', v_status);
end;
$$;

-- The builder (or the builder's Manager, with the builder's own session) moves an idea or edit on:
--   merged   it was put into the shared structure (p_task_key names the shared task made for it);
--   rejected the builder said no;
--   blocked  it collides with files in use: p_paths and p_reason say which, and it waits;
--   waiting  the builder lifts a 'noted' idea into the queue.
-- p_version is the version the caller saw: a decision made on an older row is answered with the current
-- one and changes nothing. 'merged' for an idea that collides is refused here too: the database checks
-- the active reservations and claimed tasks itself, whatever the app believes.
create or replace function public.decide_live_note(p_note_id uuid, p_version integer, p_status text, p_reason text default null, p_paths text[] default '{}', p_task_key text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_note public.live_notes%rowtype;
  v_hit text;
begin
  select * into v_note from public.live_notes where id = p_note_id for update;
  if not found then
    raise exception 'unknown_live_note' using errcode = 'P0002';
  end if;
  if not private.is_live_builder(v_note.project_id) then
    raise exception 'not_live_builder' using errcode = '42501';
  end if;
  if v_note.version <> p_version then
    return jsonb_build_object('ok', false, 'current', v_note.version, 'status', v_note.status);
  end if;
  if v_note.kind = 'comment' or p_status not in ('merged', 'rejected', 'blocked', 'waiting') then
    raise exception 'bad_live_note' using errcode = '22023';
  end if;
  -- Only forward: noted -> waiting -> blocked/merged/rejected; merged and rejected are final.
  if v_note.status in ('merged', 'rejected') or (p_status = 'waiting' and v_note.status <> 'noted') or (p_status = 'blocked' and v_note.status = 'blocked' and coalesce(p_reason, '') = coalesce(v_note.reason, '')) then
    return jsonb_build_object('ok', true, 'unchanged', true, 'status', v_note.status, 'version', v_note.version);
  end if;
  if p_status = 'merged' then
    select theirs into v_hit from (
      select unnest(r.paths) as theirs from public.task_reservations r
        where r.project_id = v_note.project_id and r.status = 'active' and r.expires_at > now()
      union all
      select unnest(t.paths) from public.shared_tasks t where t.project_id = v_note.project_id and t.status = 'claimed' and t.claim_expires_at > now()
    ) held
    where v_note.path is not null and private.paths_overlap(v_note.path, theirs) limit 1;
    if v_hit is not null then
      return jsonb_build_object('ok', false, 'blocked_by', v_hit, 'status', v_note.status, 'version', v_note.version);
    end if;
  end if;
  update public.live_notes set status = p_status, reason = left(p_reason, 300), blocked_paths = coalesce(p_paths, '{}'),
      task_key = p_task_key, decided_by = (select auth.uid()), version = version + 1, evaluations = least(evaluations + 1, 5),
      edit_text = case when p_status in ('merged', 'rejected') then null else edit_text end
    where id = p_note_id;
  perform private.announce_live_change(v_note.project_id);
  return jsonb_build_object('ok', true, 'status', p_status, 'version', v_note.version + 1);
end;
$$;

revoke all on function public.set_live_mode(uuid, text), public.add_live_note(uuid, text, text, integer, text, text, text),
  public.decide_live_note(uuid, integer, text, text, text[], text) from public, anon;
grant execute on function public.set_live_mode(uuid, text), public.add_live_note(uuid, text, text, integer, text, text, text),
  public.decide_live_note(uuid, integer, text, text, text[], text) to authenticated;
