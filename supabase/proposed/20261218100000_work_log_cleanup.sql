-- FÖRSLAG, INTE KÖRT. Ligger i supabase/proposed/ så att inget verktyg plockar upp det av sig självt.
-- Kräver godkännande per databas innan det flyttas till supabase/migrations/ och körs.
--
-- Samordning av 20261216090000_stop_workspace_log_loop.sql (Edwins förslag) med trafikskyddet
-- 20261217100000_traffic_guard.sql, som redan är kört i Commercial. Edwins förslag skrevs före
-- trafikskyddet och skriver om samma tre funktioner. Körs det efter trafikskyddet försvinner skyddet,
-- och poster över 30 per minut sparas inte men svaret säger ok: true (tyst förlust). Därför ska det
-- inte köras. Det här förslaget ersätter det. Punkt för punkt:
--
--  1. "workspace_changed" bara för filer, "work_changed" var 5:e sekund för loggposter: INTE med här.
--     Ingen klient på main lyssnar på "work_changed", så alla appar skulle få loggen först vid nästa
--     avläsning. Trafikskyddet stoppar redan slingan (versionsposter skickar ingen broadcast) och har ett
--     tak på 120 broadcasts per projekt och minut. Kan tas upp igen i två steg: först en klient som
--     lyssnar, sedan servern, och med en avslutande signal så att den sista posten i fönstret inte väntar.
--  2. 30 loggposter per minut med svaret ok: true: INTE med här. Trafikskyddet har 120 per minut för
--     löpande förlopp med stored: false och retry_after_ms, och 600 per minut för kritiska poster med
--     felet rate_limited, så att ingen avslutad uppgift, granskning eller agentstatus försvinner tyst.
--  3. En workspace.version per användare och 60 sekunder: täcks av trafikskyddets 15 sekunder, med
--     stored: false så att klienten skickar sin senaste version igen.
--  4. Rensning efter 7 dagar i stället för 30: MED här, men bara för poster som får försvinna
--     (workspace.version och löpande task.progress, samma indelning som private.work_event_critical).
--     Filposter och kritiska poster sparas som förut i 30 dagar (och högst 5 000 per projekt).
--
-- Funktionen nedan är trafikskyddets private.append_workspace_event ordagrant, med en rad tillagd i
-- rensningen. append_work_event, announce_member_tree_change och hjälpfunktionerna ändras inte.
-- tools/traffic-guard/guard.test.mjs kontrollerar att skyddet finns kvar i varje fil som rör funktionerna.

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
      and (e.seq <= v_seq - 5000 or (e.created_at < now() - interval '30 days' and e.seq < v_seq - 100)
        -- Tillagt: poster som får försvinna rensas efter 7 dagar.
        or (e.kind in ('workspace.version', 'task.progress') and not private.work_event_critical(e.kind, e.info)
            and e.created_at < now() - interval '7 days' and e.seq < v_seq - 100));
    update public.workspace_heads h set oldest = coalesce((select min(e.seq) from public.workspace_events e where e.project_id = p_project_id), v_seq + 1)
      where h.project_id = p_project_id;
  end if;
  return v_seq;
end;
$$;
revoke all on function private.append_workspace_event(uuid, uuid, text, text, text, text, text, bigint, jsonb) from public, anon, authenticated;

-- Valfritt, för hand och en gång (inte en del av migreringen): gamla versionsposter från slingan i december.
--   delete from public.workspace_events where kind = 'workspace.version' and created_at < now() - interval '1 day';
-- och räkna sedan om workspace_heads.oldest för de projekten.
