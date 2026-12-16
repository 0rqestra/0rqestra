-- Trafikskydd på servern (docs/realtime-trafik.md). Ett gammalt eller felaktigt klientprogram ska inte
-- kunna skapa miljontals poster eller Realtime-meddelanden, även om det loopar. Samtidigt får inga
-- viktiga statusuppdateringar försvinna.
--
-- 1. workspace.version-poster (en medlems "jag har nått version N") skickar inte längre någon
--    broadcast. Ingen klient behöver hämta filer för att någon annan nått en version, och utan
--    broadcasten kan en gammal klient inte trigga sig själv i en slinga.
-- 2. Samma medlem i samma projekt får högst en workspace.version-post per 15 sekunder. Ett tätare
--    anrop sparas inte. Svaret säger det (ok = false, stored = false, throttled = true, retry_after_ms)
--    och klienten skickar sin senaste version igen efter väntetiden.
-- 3. append_work_event delar posterna i två slag:
--    - Kritiska: avslutade, misslyckade, blockerade eller stoppade uppgifter och körningar,
--      granskningsresultat och agentstatus (allt utom löpande förlopp). De har ett högt tak, 600 per
--      medlem, projekt och minut. Över taket ger servern felet rate_limited i stället för ett lyckat
--      svar, så att varje klient, även en gammal, behåller posten och skickar den igen senare.
--      Samma operation-id sparas aldrig två gånger, så ett nytt försök skapar ingen dubblett.
--    - Löpande förlopp (task.progress som inte är slutstatus): högst 120 per medlem, projekt och
--      minut. Över taket sparas posten inte. Svaret säger det, med retry_after_ms, och klienten
--      behåller bara det senaste förloppet per uppgift.
-- 4. Broadcasts för arbetsytan och medlemsträd: högst 120 per projekt och minut. Därutöver skickas
--    ingen broadcast. Ändringen finns kvar i loggen, och klienterna hämtar den vid nästa avläsning
--    (senast vid klientens återkommande kontroll).
-- 5. private.traffic_counts räknar per minut vad som släpptes igenom och vad som stoppades, så att
--    onormal trafik syns (private.traffic_report). Rader äldre än 7 dagar rensas bort.
--
-- Ingenting här ändrar vad en riktig ändring gör: filposter, versionsnummer, reservationer och
-- behörigheter fungerar som förut.

create table if not exists private.traffic_counts (
  minute timestamptz not null,
  project_id uuid not null,
  actor uuid,
  kind text not null,
  allowed integer not null default 0,
  dropped integer not null default 0
);
-- actor kan vara null (triggers utan inloggad användare), så unik nyckel med coalesce.
create unique index if not exists traffic_counts_key on private.traffic_counts
  (minute, project_id, coalesce(actor, '00000000-0000-0000-0000-000000000000'::uuid), kind);
create index if not exists traffic_counts_minute on private.traffic_counts (minute);
revoke all on private.traffic_counts from public, anon, authenticated;

-- Räknar ett anrop i aktuell minut och svarar om det ryms inom gränsen. p_limit null: räkna bara.
create or replace function private.traffic_take(p_project_id uuid, p_actor uuid, p_kind text, p_limit integer)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_minute timestamptz := date_trunc('minute', now());
  v_allowed integer;
  v_ok boolean;
begin
  insert into private.traffic_counts as c (minute, project_id, actor, kind, allowed, dropped)
    values (v_minute, p_project_id, p_actor, p_kind, 0, 0)
    on conflict (minute, project_id, coalesce(actor, '00000000-0000-0000-0000-000000000000'::uuid), kind) do nothing;
  select c.allowed into v_allowed from private.traffic_counts c
    where c.minute = v_minute and c.project_id = p_project_id and c.kind = p_kind
      and coalesce(c.actor, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce(p_actor, '00000000-0000-0000-0000-000000000000'::uuid)
    for update;
  v_ok := p_limit is null or v_allowed < p_limit;
  update private.traffic_counts c
    set allowed = c.allowed + case when v_ok then 1 else 0 end, dropped = c.dropped + case when v_ok then 0 else 1 end
    where c.minute = v_minute and c.project_id = p_project_id and c.kind = p_kind
      and coalesce(c.actor, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce(p_actor, '00000000-0000-0000-0000-000000000000'::uuid);
  -- Städar ibland bort gamla minuter (ungefär var 500:e anrop).
  if random() < 0.002 then
    delete from private.traffic_counts c where c.minute < now() - interval '7 days';
  end if;
  return v_ok;
end;
$$;
revoke all on function private.traffic_take(uuid, uuid, text, integer) from public, anon, authenticated;

-- Broadcast till ett projekts kanal, högst p_limit per projekt och minut och händelsetyp.
create or replace function private.send_limited(p_project_id uuid, p_payload jsonb, p_event text, p_topic text, p_limit integer)
returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if not private.traffic_take(p_project_id, null, 'broadcast:' || p_event, p_limit) then
    return false;
  end if;
  perform realtime.send(p_payload, p_event, p_topic, true);
  return true;
end;
$$;
revoke all on function private.send_limited(uuid, jsonb, text, text, integer) from public, anon, authenticated;

-- Som tidigare, men workspace.version skickar ingen broadcast och övriga broadcasts har ett tak.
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
  if p_kind <> 'workspace.version' then
    perform private.send_limited(p_project_id, jsonb_build_object('seq', v_seq), 'workspace_changed', 'teams:' || p_project_id::text || ':briefs', 120);
  end if;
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

create index if not exists workspace_events_actor_kind on public.workspace_events (project_id, actor, kind, seq desc);

-- En post som aldrig får försvinna: allt utom löpande förlopp och versionsposter.
create or replace function private.work_event_critical(p_kind text, p_info jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select case
    when p_kind = 'workspace.version' then false
    when p_kind = 'task.progress' then coalesce(p_info->>'status', '') in ('done', 'unverified', 'failed', 'blocked', 'stopped')
    else true
  end;
$$;
revoke all on function private.work_event_critical(text, jsonb) from public, anon, authenticated;

-- Millisekunder tills nästa minut börjar (då räknas taken om).
create or replace function private.ms_to_next_minute() returns integer
language sql volatile set search_path = '' as $$
  select greatest(1000, ceil(extract(epoch from (date_trunc('minute', now()) + interval '1 minute' - now())) * 1000)::integer);
$$;
revoke all on function private.ms_to_next_minute() from public, anon, authenticated;

create or replace function public.append_work_event(p_project_id uuid, p_op_id uuid, p_kind text, p_info jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_done public.workspace_events;
  v_last public.workspace_events;
  v_role text := private.project_role(p_project_id);
  v_me uuid := auth.uid();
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
  -- Samma operation sparas en gång; ett nytt försök svarar med den sparade posten.
  v_done := private.workspace_op(p_project_id, p_op_id);
  if v_done.seq is not null then
    return jsonb_build_object('ok', true, 'stored', true, 'seq', v_done.seq, 'replayed', true);
  end if;
  -- Högst en versionspost per medlem och 15 sekunder. Klienten skickar sin senaste version igen.
  if p_kind = 'workspace.version' then
    select * into v_last from public.workspace_events e
      where e.project_id = p_project_id and e.actor = v_me and e.kind = 'workspace.version'
      order by e.seq desc limit 1;
    if v_last.seq is not null and v_last.created_at > now() - interval '15 seconds' then
      perform private.traffic_take(p_project_id, v_me, 'work:' || p_kind, 0);
      return jsonb_build_object('ok', false, 'stored', false, 'throttled', true, 'last_seq', v_last.seq,
        'retry_after_ms', greatest(1000, ceil(extract(epoch from (v_last.created_at + interval '15 seconds' - now())) * 1000)::integer));
    end if;
  end if;
  if private.work_event_critical(p_kind, p_info) then
    -- Kritiska poster sparas inte tyst bort: över taket blir det ett fel som alla klienter försöker igen efter.
    if not private.traffic_take(p_project_id, v_me, 'work:critical', 600) then
      raise exception 'rate_limited' using errcode = 'P0001', hint = 'retry_after_ms=' || private.ms_to_next_minute();
    end if;
  elsif not private.traffic_take(p_project_id, v_me, 'work', 120) then
    return jsonb_build_object('ok', false, 'stored', false, 'throttled', true, 'retry_after_ms', private.ms_to_next_minute());
  end if;
  return jsonb_build_object('ok', true, 'stored', true, 'seq', private.append_workspace_event(p_project_id, p_op_id, p_kind, null, null, null, null, null, p_info));
end;
$$;
revoke all on function public.append_work_event(uuid, uuid, text, jsonb) from public, anon;
grant execute on function public.append_work_event(uuid, uuid, text, jsonb) to authenticated;

-- Medlemsträd: samma tak för broadcasts.
create or replace function private.announce_member_tree_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.send_limited(
    coalesce(new.project_id, old.project_id),
    jsonb_build_object('user_id', coalesce(new.user_id, old.user_id), 'version', coalesce(new.version, 0)),
    'member_tree_changed',
    'teams:' || coalesce(new.project_id, old.project_id)::text || ':briefs',
    120
  );
  return null;
end;
$$;

-- Översikt för den som driftar tjänsten (service role i SQL-editorn): de senaste minuterna med mest
-- trafik och allt som stoppats. Ingen klient kan läsa den.
create or replace function private.traffic_report(p_minutes integer default 60)
returns table (minute timestamptz, project_id uuid, actor uuid, kind text, allowed integer, dropped integer)
language sql stable security definer set search_path = '' as $$
  select c.minute, c.project_id, c.actor, c.kind, c.allowed, c.dropped from private.traffic_counts c
  where c.minute >= date_trunc('minute', now()) - make_interval(mins => greatest(1, least(p_minutes, 10080)))
  order by c.dropped desc, c.allowed desc, c.minute desc
  limit 200;
$$;
revoke all on function private.traffic_report(integer) from public, anon, authenticated;
