-- 0rqestra Areas, PR 1 (docs/superpowers/specs/2026-12-20-areas-design.md): named sub-projects of a shared project.
--
-- * project_areas: per shared project, the catalogue of areas: key, name, purpose, repository-relative folders (no
--   wildcards), a fixed status, "needs help", a hand-off note, an interface note, a short list of decisions, the
--   label of an optional check, and which other areas it depends on. Coordination metadata only: never prompts,
--   chat, file contents, local paths or commands (a check's command stays on each computer; only its label is here).
--   Members read; nobody writes directly.
-- * upsert_project_areas / delete_project_area: the structure. Team owner and workspace admins only
--   (private.can_configure_workspace). A batch is all or none (the owner approves a whole proposal at once).
-- * update_project_area_notes: status, needs help, hand-off, interface and decisions. Any editor, checked against
--   the area's version so two people never overwrite each other silently.
-- * Text is checked here as well as in the app: length, no local paths, nothing that looks like a key.
-- * 30 writes per person and minute (rate_limited), 30 areas per project, 10 decisions per area.
-- * Every change is announced as "areas_changed" on the project's briefs topic, carrying only a version, at most once
--   per 10 s per project. A change inside that window is found at the next read (the same rule as the file signal).
-- The dots are not stored: the app derives them from runs, claims and reservations that already exist.

create function private.area_text(p text, p_max integer, p_multiline boolean default false) returns text
language plpgsql immutable set search_path = '' as $$
declare
  v text := btrim(coalesce(p, ''));
begin
  v := case when p_multiline then regexp_replace(v, '[\x01-\x09\x0b-\x1f\x7f]', ' ', 'g') else regexp_replace(v, '[[:cntrl:]\s]+', ' ', 'g') end;
  if char_length(v) > p_max then raise exception 'text_too_long' using errcode = '22023'; end if;
  if v ~ '(^|[\s"''(])[A-Za-z]:[\\/]' or v ~ '(^|[\s"''(])/(Users|home)/\S' then raise exception 'local_path_in_text' using errcode = '22023'; end if;
  if v ~ '-----BEGIN [A-Z ]*PRIVATE KEY-----|sk-ant-|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[bp]-' then raise exception 'secret_in_text' using errcode = '22023'; end if;
  return v;
end;
$$;
revoke all on function private.area_text(text, integer, boolean) from public, anon, authenticated;

create table public.project_areas (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.shared_projects (id) on delete cascade,
  key text not null check (key ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  name text not null check (char_length(name) between 1 and 60),
  purpose text not null default '' check (char_length(purpose) <= 300),
  folders text[] not null default '{}' check (cardinality(folders) <= 20),
  depends_on text[] not null default '{}' check (cardinality(depends_on) <= 10),
  position integer not null default 0,
  status text not null default 'planned' check (status in ('planned', 'active', 'stable', 'paused')),
  needs_help boolean not null default false,
  needs_help_reason text not null default '' check (char_length(needs_help_reason) <= 160),
  handoff_text text not null default '' check (char_length(handoff_text) <= 1000),
  handoff_by uuid references auth.users (id) on delete set null,
  handoff_by_name text check (handoff_by_name is null or char_length(handoff_by_name) <= 80),
  handoff_at timestamptz,
  interface_text text not null default '' check (char_length(interface_text) <= 600),
  interface_version integer not null default 0,
  decisions jsonb not null default '[]'::jsonb check (jsonb_typeof(decisions) = 'array' and jsonb_array_length(decisions) <= 10),
  check_label text not null default '' check (char_length(check_label) <= 40),
  version bigint not null default 1,
  created_by uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, key)
);
create index project_areas_handoff_by_idx on public.project_areas (handoff_by);
create index project_areas_created_by_idx on public.project_areas (created_by);

alter table public.project_areas enable row level security;
create policy "Project members read areas" on public.project_areas
  for select to authenticated using (private.is_project_member(project_id));
revoke all on public.project_areas from anon;
revoke insert, update, delete on public.project_areas from authenticated;
grant select on public.project_areas to authenticated;

create trigger project_areas_no_viewers before insert or update on public.project_areas
  for each row execute function private.deny_viewer_writes();
create trigger project_areas_touch before update on public.project_areas
  for each row execute function private.touch_updated_at();

-- Private bookkeeping: writes per person and minute, and the last signal per project.
create table private.area_write_counts (
  project_id uuid not null references public.shared_projects (id) on delete cascade,
  user_id uuid not null,
  window_start timestamptz not null,
  n integer not null default 0,
  primary key (project_id, user_id, window_start)
);
create table private.area_signal_state (
  project_id uuid primary key references public.shared_projects (id) on delete cascade,
  last_at timestamptz not null
);

create function private.area_write_ok(p_project_id uuid, p_uid uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_n integer;
begin
  insert into private.area_write_counts as c (project_id, user_id, window_start, n)
    values (p_project_id, p_uid, date_trunc('minute', now()), 1)
    on conflict (project_id, user_id, window_start) do update set n = c.n + 1
    returning c.n into v_n;
  if v_n > 30 then raise exception 'rate_limited' using errcode = '54000'; end if;
  delete from private.area_write_counts where ctid in (select ctid from private.area_write_counts where window_start < now() - interval '1 hour' limit 50);
end;
$$;
revoke all on function private.area_write_ok(uuid, uuid) from public, anon, authenticated;

create function private.announce_area_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_row public.project_areas%rowtype;
  v_send boolean;
begin
  if tg_op = 'DELETE' then v_row := old; else v_row := new; end if;
  insert into private.area_signal_state as s (project_id, last_at) values (v_row.project_id, now())
    on conflict (project_id) do update set last_at = now() where s.last_at <= now() - interval '10 seconds'
    returning true into v_send;
  if v_send then
    perform realtime.send(jsonb_build_object('version', v_row.version), 'areas_changed', 'teams:' || v_row.project_id::text || ':briefs', true);
  end if;
  return null;
end;
$$;
revoke all on function private.announce_area_change() from public, anon, authenticated;
create trigger project_areas_announce after insert or update or delete on public.project_areas
  for each row execute function private.announce_area_change();

-- p_areas: [{ "key": "map", "name": "Map", "purpose": "…", "folders": ["world/maps/"], "depends_on": ["engine"],
--             "position": 1, "check_label": "tests" }, …]. Only these keys; notes are never touched here.
create function public.upsert_project_areas(p_project_id uuid, p_areas jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_project_editor(p_project_id);
  v_area jsonb;
  v_keys text[] := '{}';
  v_key text;
  v_folders text[];
  v_deps text[];
begin
  if not private.can_configure_workspace(p_project_id) then raise exception 'not_area_admin' using errcode = '42501'; end if;
  if jsonb_typeof(p_areas) is distinct from 'array' or jsonb_array_length(p_areas) not between 1 and 30 then raise exception 'invalid_areas' using errcode = '22023'; end if;
  perform private.area_write_ok(p_project_id, v_uid);
  for v_area in select * from jsonb_array_elements(p_areas) loop
    if jsonb_typeof(v_area) is distinct from 'object'
       or exists (select 1 from jsonb_object_keys(v_area) k where k not in ('key', 'name', 'purpose', 'folders', 'depends_on', 'position', 'check_label')) then
      raise exception 'invalid_areas' using errcode = '22023';
    end if;
    v_key := v_area ->> 'key';
    if v_key is null or v_key !~ '^[a-z0-9][a-z0-9-]{0,39}$' or v_key = any (v_keys) then raise exception 'invalid_areas' using errcode = '22023'; end if;
    v_keys := v_keys || v_key;
    select coalesce(array_agg(distinct f), '{}') into v_folders
      from jsonb_array_elements_text(case when jsonb_typeof(v_area -> 'folders') = 'array' then v_area -> 'folders' else '[]'::jsonb end) f;
    if cardinality(v_folders) > 20 or exists (select 1 from unnest(v_folders) f where not private.is_repo_path(f)) then raise exception 'invalid_folders' using errcode = '22023'; end if;
    select coalesce(array_agg(distinct d), '{}') into v_deps
      from jsonb_array_elements_text(case when jsonb_typeof(v_area -> 'depends_on') = 'array' then v_area -> 'depends_on' else '[]'::jsonb end) d;
    if cardinality(v_deps) > 10 or v_key = any (v_deps) then raise exception 'invalid_areas' using errcode = '22023'; end if;
    insert into public.project_areas as a (project_id, key, name, purpose, folders, depends_on, position, check_label, created_by)
      values (p_project_id, v_key, private.area_text(v_area ->> 'name', 60), private.area_text(v_area ->> 'purpose', 300), v_folders, v_deps,
              coalesce((v_area ->> 'position')::integer, 0), private.area_text(v_area ->> 'check_label', 40), v_uid)
      on conflict (project_id, key) do update
        set name = excluded.name, purpose = excluded.purpose, folders = excluded.folders, depends_on = excluded.depends_on,
            position = excluded.position, check_label = excluded.check_label, version = a.version + 1;
  end loop;
  if (select count(*) from public.project_areas where project_id = p_project_id) > 30 then raise exception 'too_many_areas' using errcode = '54000'; end if;
  if exists (select 1 from public.project_areas a, unnest(a.depends_on) d
             where a.project_id = p_project_id and not exists (select 1 from public.project_areas b where b.project_id = p_project_id and b.key = d)) then
    raise exception 'unknown_area' using errcode = '22023';
  end if;
  return jsonb_build_object('status', 'ok', 'count', cardinality(v_keys), 'server_now', now());
end;
$$;
revoke all on function public.upsert_project_areas(uuid, jsonb) from public, anon;
grant execute on function public.upsert_project_areas(uuid, jsonb) to authenticated;

create function public.delete_project_area(p_project_id uuid, p_key text)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_project_editor(p_project_id);
  v_gone integer;
begin
  if not private.can_configure_workspace(p_project_id) then raise exception 'not_area_admin' using errcode = '42501'; end if;
  perform private.area_write_ok(p_project_id, v_uid);
  delete from public.project_areas where project_id = p_project_id and key = p_key;
  get diagnostics v_gone = row_count;
  update public.project_areas set depends_on = array_remove(depends_on, p_key), version = version + 1 where project_id = p_project_id and p_key = any (depends_on);
  return v_gone > 0;
end;
$$;
revoke all on function public.delete_project_area(uuid, text) from public, anon;
grant execute on function public.delete_project_area(uuid, text) to authenticated;

-- p_patch keys (all optional): status, needs_help (boolean), needs_help_reason, handoff_text, interface_text,
-- add_decision (text), remove_decision (id). Answer: { status: updated | stale | not_found, area }.
create function public.update_project_area_notes(p_project_id uuid, p_key text, p_base_version bigint, p_patch jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_project_editor(p_project_id);
  v_name text := left(coalesce(private.username_of(v_uid), 'teammate'), 80);
  a public.project_areas%rowtype;
  v_status text;
  v_help boolean;
  v_reason text;
  v_handoff text;
  v_interface text;
  v_decisions jsonb;
begin
  if jsonb_typeof(p_patch) is distinct from 'object'
     or exists (select 1 from jsonb_object_keys(p_patch) k where k not in ('status', 'needs_help', 'needs_help_reason', 'handoff_text', 'interface_text', 'add_decision', 'remove_decision')) then
    raise exception 'invalid_patch' using errcode = '22023';
  end if;
  perform private.area_write_ok(p_project_id, v_uid);
  select * into a from public.project_areas where project_id = p_project_id and key = p_key for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if a.version <> p_base_version then return jsonb_build_object('status', 'stale', 'area', to_jsonb(a)); end if;
  v_status := coalesce(p_patch ->> 'status', a.status);
  if v_status not in ('planned', 'active', 'stable', 'paused') then raise exception 'invalid_patch' using errcode = '22023'; end if;
  v_help := coalesce((p_patch ->> 'needs_help')::boolean, a.needs_help);
  v_reason := case when not v_help then '' when p_patch ? 'needs_help_reason' then private.area_text(p_patch ->> 'needs_help_reason', 160) else a.needs_help_reason end;
  v_handoff := case when p_patch ? 'handoff_text' then private.area_text(p_patch ->> 'handoff_text', 1000, true) else a.handoff_text end;
  v_interface := case when p_patch ? 'interface_text' then private.area_text(p_patch ->> 'interface_text', 600, true) else a.interface_text end;
  v_decisions := a.decisions;
  if p_patch ? 'remove_decision' then
    select coalesce(jsonb_agg(d), '[]'::jsonb) into v_decisions from jsonb_array_elements(v_decisions) d where d ->> 'id' is distinct from (p_patch ->> 'remove_decision');
  end if;
  if p_patch ? 'add_decision' then
    if jsonb_array_length(v_decisions) >= 10 then raise exception 'too_many_decisions' using errcode = '54000'; end if;
    v_decisions := v_decisions || jsonb_build_array(jsonb_build_object('id', gen_random_uuid(), 'text', private.area_text(p_patch ->> 'add_decision', 300), 'by', v_name, 'at', now()));
  end if;
  update public.project_areas set
      status = v_status, needs_help = v_help, needs_help_reason = v_reason, decisions = v_decisions,
      handoff_text = v_handoff, interface_text = v_interface,
      interface_version = a.interface_version + case when v_interface is distinct from a.interface_text then 1 else 0 end,
      handoff_by = case when v_handoff is distinct from a.handoff_text then v_uid else a.handoff_by end,
      handoff_by_name = case when v_handoff is distinct from a.handoff_text then v_name else a.handoff_by_name end,
      handoff_at = case when v_handoff is distinct from a.handoff_text then now() else a.handoff_at end,
      version = a.version + 1
    where id = a.id returning * into a;
  return jsonb_build_object('status', 'updated', 'area', to_jsonb(a));
end;
$$;
revoke all on function public.update_project_area_notes(uuid, text, bigint, jsonb) from public, anon;
grant execute on function public.update_project_area_notes(uuid, text, bigint, jsonb) to authenticated;
