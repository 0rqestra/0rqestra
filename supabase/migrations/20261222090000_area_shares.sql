-- 0rqestra Share, S2 (docs/superpowers/specs/2026-12-20-share-cloud-design.md, section 5): the announcement of a Share, and the "what changed" list.
--
-- * area_shares: one row per Share: project, area key, who, the optional note (at most 200 characters), the names of the files that arrived (at most 50,
--   relative project paths, spaces allowed), how many were removed or held back (numbers only: no names or reasons for teammates), and how the files travel:
--   transport 'cloud' (nothing to fetch) or 'github' (a ref and a commit to fetch). Also whether the shared work was verified and at most 5 shared task keys
--   (Edwin, 2026-12-20: the safety nets use them later). No file contents, no prompts, no local paths. Members read; nobody writes directly. The 50 newest per
--   project are kept.
-- * record_area_share: any editor (not a viewer). The area must exist (project_areas). The note and the paths are checked again here (length, no local path, no
--   key-like text, valid repository paths). 30 writes per person and minute, shared with the area functions (private.area_write_ok).
-- * Every Share is announced as "area_shared" on the project's briefs topic with only the row's id, at most once per 5 s per project. A Share inside that window
--   is found at the next read (this is stated in the design, not hidden).
-- Depends on 20261221090000_project_areas.sql. Not on the live view.

-- Every name in a list is a relative project path that the sync engine would accept (private.is_syncable_path: spaces and non-English letters are fine; no "..", no
-- absolute path, no backslash or colon, nothing under .git or similar, no keys or .env files), is at most 300 characters, and does not start with "~". The same
-- rule the app uses for what it names. Not private.is_repo_path: that one is shared with reservations and areas and does not allow a space.
create function private.share_paths_ok(p text[]) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(bool_and(char_length(x) <= 300 and x !~ '^~' and private.is_syncable_path(x)), true) from unnest(p) as x;
$$;
revoke all on function private.share_paths_ok(text[]) from public, anon, authenticated;

create table public.area_shares (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.shared_projects (id) on delete cascade,
  area_key text not null check (area_key ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  user_id uuid references auth.users (id) on delete set null,
  user_name text not null default '' check (char_length(user_name) <= 80),
  note text not null default '' check (char_length(note) <= 200),
  -- At most 50 names, each a relative project path of at most 300 characters (private.share_paths_ok), so one long path cannot make a row large: 15 KB at the most.
  files text[] not null default '{}' check (cardinality(files) <= 50 and private.share_paths_ok(files)),
  removed_count integer not null default 0 check (removed_count between 0 and 1000),
  held_count integer not null default 0 check (held_count between 0 and 1000),
  -- Files that arrived but are not named above: a path over 300 characters or one that is not a plain relative project path.
  unnamed_count integer not null default 0 check (unnamed_count between 0 and 1000),
  transport text not null default 'cloud' check (transport in ('cloud', 'github')),
  ref text check (ref is null or char_length(ref) <= 160),
  commit text check (commit is null or commit ~ '^[0-9a-f]{7,64}$'),
  verified boolean not null default false,
  task_keys text[] not null default '{}' check (cardinality(task_keys) <= 5),
  created_at timestamptz not null default now(),
  check ((transport = 'cloud' and ref is null and commit is null) or (transport = 'github' and ref is not null))
);
create index area_shares_project_idx on public.area_shares (project_id, created_at desc);
create index area_shares_user_idx on public.area_shares (user_id);

alter table public.area_shares enable row level security;
create policy "Project members read shares" on public.area_shares
  for select to authenticated using (private.is_project_member(project_id));
revoke all on public.area_shares from anon;
revoke insert, update, delete on public.area_shares from authenticated;
grant select on public.area_shares to authenticated;

create table private.area_share_signal_state (
  project_id uuid primary key references public.shared_projects (id) on delete cascade,
  last_at timestamptz not null
);

create function private.announce_area_share() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_send boolean;
begin
  insert into private.area_share_signal_state as s (project_id, last_at) values (new.project_id, now())
    on conflict (project_id) do update set last_at = now() where s.last_at <= now() - interval '5 seconds'
    returning true into v_send;
  if v_send then
    perform realtime.send(jsonb_build_object('id', new.id), 'area_shared', 'teams:' || new.project_id::text || ':briefs', true);
  end if;
  return null;
end;
$$;
revoke all on function private.announce_area_share() from public, anon, authenticated;
create trigger area_shares_announce after insert on public.area_shares
  for each row execute function private.announce_area_share();

create function public.record_area_share(
  p_project_id uuid, p_area_key text, p_note text, p_files text[], p_removed integer default 0, p_held integer default 0, p_unnamed integer default 0,
  p_transport text default 'cloud', p_ref text default null, p_commit text default null, p_verified boolean default false, p_task_keys text[] default '{}')
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_project_editor(p_project_id);
  v_files text[] := coalesce(p_files, '{}');
  v_keys text[] := coalesce(p_task_keys, '{}');
  v_id uuid;
  v_at timestamptz;
begin
  if not exists (select 1 from public.project_areas a where a.project_id = p_project_id and a.key = p_area_key) then raise exception 'unknown_area' using errcode = '22023'; end if;
  perform private.area_write_ok(p_project_id, v_uid);
  if cardinality(v_files) > 50 or not private.share_paths_ok(v_files) then raise exception 'invalid_files' using errcode = '22023'; end if;
  if coalesce(p_removed, 0) not between 0 and 1000 or coalesce(p_held, 0) not between 0 and 1000 or coalesce(p_unnamed, 0) not between 0 and 1000 or cardinality(v_files) + coalesce(p_unnamed, 0) + coalesce(p_removed, 0) = 0 then raise exception 'invalid_share' using errcode = '22023'; end if;
  if cardinality(v_keys) > 5 or exists (select 1 from unnest(v_keys) k where not private.is_task_key(k)) then raise exception 'invalid_task_keys' using errcode = '22023'; end if;
  if p_transport not in ('cloud', 'github') or (p_transport = 'cloud' and (p_ref is not null or p_commit is not null))
     or (p_transport = 'github' and (p_ref is null or p_ref !~ '^[A-Za-z0-9][A-Za-z0-9/_.-]{0,159}$' or p_ref like '%..%' or p_commit is null or p_commit !~ '^[0-9a-f]{7,64}$')) then
    raise exception 'invalid_transport' using errcode = '22023';
  end if;
  insert into public.area_shares (project_id, area_key, user_id, user_name, note, files, removed_count, held_count, unnamed_count, transport, ref, commit, verified, task_keys)
    values (p_project_id, p_area_key, v_uid, left(coalesce(private.username_of(v_uid), 'teammate'), 80), private.area_text(p_note, 200), v_files,
            coalesce(p_removed, 0), coalesce(p_held, 0), coalesce(p_unnamed, 0), p_transport, p_ref, p_commit, coalesce(p_verified, false), v_keys)
    returning id, created_at into v_id, v_at;
  delete from public.area_shares where id in (select id from public.area_shares where project_id = p_project_id order by created_at desc, id offset 50 limit 50);
  return jsonb_build_object('status', 'ok', 'id', v_id, 'at', v_at);
end;
$$;
revoke all on function public.record_area_share(uuid, text, text, text[], integer, integer, integer, text, text, text, boolean, text[]) from public, anon;
grant execute on function public.record_area_share(uuid, text, text, text[], integer, integer, integer, text, text, text, boolean, text[]) to authenticated;
