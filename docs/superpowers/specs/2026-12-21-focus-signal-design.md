# "Focus here" synligt för lagkamrater: utredning och förslag

Status: **utredning och förslag, inget är byggt.** Underlag för Edwin. Skrivet 2026-12-21.
**Läst** = läst i kod eller design. **Antagande** = inte verifierat. Ingen databas har ändrats eller lästs för den här utredningen.

## 1. Nuläge (läst)

- "Focus here" sparas bara i appens minne: `teams-service.ts:1059` (`setAreaFocus`, en `Map` som går förlorad när appen stängs). Det styr endast Managerns brief (`areas.ts:236`, `teams-service.ts:1017`).
- Pricken för andra byggs av `activities()` (`areas.ts:100-114`) från tre källor: registret (`task_registry`), reservationer och delade uppgifter. `touches()` (`areas.ts:98`) matchar på sökväg eller på etiketten `area:<nyckel>`. Fokus är ingen av dem, så ingen annan ser det.

## 2. Kan registret bära en "focusing"-rad utan migration? Ja (läst)

- `register_planned_work` (`20261203122145_live_sync_task_registry.sql:135`) tar uppgifter med `id`, `title`, `paths`, `areas`. Etiketten `area:characters` godkänns av `private.is_area` (`^[a-z0-9][a-z0-9 _./:-]{0,79}$`), och `paths` får vara tom.
- Livslängden sätts av `p_ttl_seconds` (60 till 86400). `7200` ger exakt 2 timmar i databasen (`expires_at`).
- `set_registry_status(…, 'stopped')` sätter `expires_at = now()`, så en rad kan avslutas direkt.
- En rad per person och projekt: `run_id = "focus"`, `task_id = "focus"` (unik nyckel `project, owner, run, task`). Att byta område är en upsert av samma rad, så raderna hopar sig inte.
- Båda funktionerna släpps redan igenom av klientens tillåtelselista (`teams-service.ts:715`). Läsare är alla medlemmar; en viewer kan inte registrera (`deny_viewer_writes` och uttryckligt fel).
- **Begränsning:** `status` måste vara `planned` (CHECK: planned, waiting, active, done, failed, stopped). "Focusing" skiljs därför från "planned" av en klientkonvention (`run_id` och `task_id` är `"focus"`), inte av databasen.
- **Biverkning (läst, `registry_overlaps` rad 105):** två rader med samma `area:`-etikett ger varandra en `area`-varning i svaret från `register_planned_work`. Det är användbart (Per ser att Sara redan fokuserar där). **Antagande:** i övrigt sätter ingen planeringskod `area:`-etiketter i dag (grep i `task-registry.ts` och `shared-tasks.ts` gav ingen träff), så andra varningar uppstår inte.

## 3. Realtime-kostnad (läst)

- Triggern `task_registry_announce` (rad 73) skickar en `registry_changed` per ändrad rad på projektets briefs-ämne. **Den har inget tak**; taken "högst 1 per 5 s" i `docs/live-shared-folder-design.md:93-96` gäller `work_changed` och `live_changed`, inte registret.
- Kostnaden är antalet lyssnande medlemmar per signal (designen räknar "3 meddelanden per signal" för tre personer, rad 88).
- Ett fokus är: tryck (1 signal), byte av område (1 per byte), lämna (1). **Uppskattning, inte mätt:** 3 till 6 signaler per person och dag, alltså högst cirka 30 meddelanden per dag i ett team på fem. En körning ger fler (en rad per uppgift plus statusbyten).
- Ingen automatisk förnyelse (inget hjärtslag), så ingen trafik medan personen bara jobbar kvar.
- Klienten slår redan ihop signaler (`presence.ts:509`, första direkt, en skur blir en uppdatering). Risken är snabb växling mellan områden. Åtgärd i klienten, utan databasändring: vänta 3 s innan skrivning och högst en skrivning per 10 s.

## 4. Utgång (förslag, inte beslut)

Visas som **"focusing"**, skild från "working". Slutar när något av detta inträffar först:
1. 2 timmar efter senaste tryck (databasens `expires_at`, ingen förnyelse; efter 2 h trycker personen igen);
2. personen byter eller lämnar området ("Focus here" av, eller annat område): `set_registry_status` till `stopped`;
3. appen stängs eller personen loggar ut (best effort).

Kraschar appen gäller ändå 1, så en rad blir **aldrig tyst kvar för alltid**. Klienten döljer redan utgångna rader (`live()`, `areas.ts:96`). Rader städas inte bort i databasen, men det finns högst en per person och projekt. Om samma person också arbetar i området vinner "working" (som `planned` redan gör i `state()`).

## 5. Integritet

Raden bär bara metadata: användarens id och namn (satt av servern, `username_of`), områdets nyckel, en **fast** titel "Focus: <områdesnamn>" (aldrig fritext) och tid. Inga sökvägar, ingen chatt, inga filer. Alla projektmedlemmar läser redan registret. Knappen blir en medveten handling med tydlig text, eftersom dagens text säger att den bara ändrar Managern (`Areas.jsx:159`). En viewer kan inte skriva raden: för dem förblir fokus lokalt och gränssnittet säger det.

## 6. Vad som ändras

- `areas.ts`: `activities()` får `kind: "focusing"` (`RegistryView` har redan `runId` och `taskId`); `AreaState` får `focusing`; "whole" räknar inte med fokusrader.
- `areas-ui.mjs` (`marksFor`): ny markering `focusing`, text "Sara is focusing here", hovertext "chose to focus on this area at 10:12. Not a reservation: nothing is blocked. Ends after 2 hours or when they leave." Ordning: working, focusing, planned, free. Ny CSS `.area-mark.is-focusing`.
- `teams-service.ts` (`setAreaFocus`) och `task-registry.ts`: nya `focus()` och `unfocus()` som anropar de två befintliga funktionerna, med väntetid och stopp vid byte, stängning och utloggning. `Areas.jsx`: ny hjälptext.
- **Tester:** `areas.test.ts` (fokus syns; utgången rad syns inte; working slår focusing; egen fokus är `you`; tom `paths` ändrar inte "whole"), `areas-ui.test.mjs`, ett test med falsk `rpc` för rätt payload (`run_id` focus, `areas ["area:<nyckel>"]`, ttl 7200, stopp, fel ändrar inget lokalt) och ett för väntetiden. Allt med falsk leverantör, inga modellanrop.
- **Storlek (uppskattning):** cirka 300 rader, en PR.

## 7. Alternativ

| | Vad | Migration | Bedömning |
|---|---|---|---|
| **A (rekommenderas)** | Registerrad som ovan | Nej | Minst arbete; klientkonvention i stället för databasgaranti |
| B | Ny status `focusing` i registret | **Ja:** ändrad CHECK på `task_registry.status`, `set_registry_status`, `registry_overlaps` (statuslistan), ev. tak per person; Dev och Commercial, Philips godkännande | Tydligare i databasen och möjligt att sätta tak; välj om A visar sig för bräckligt |
| C | Realtime presence (`presence.ts`, i dag `{session, state}`) | Troligen nej | Försvinner av sig själv, men innehållet styrs av klienten (namn kan förfalskas, registret sätter namnet på servern), ingen historik för den som öppnar senare. **Antagande:** auktoriseringen för presence-ämnet är inte läst |
| D | Delad uppgift (claim) | Nej | Avvisas: ett claim betyder "working" och blockerar andra |

**Rekommendation: A.** Gå till B bara om vi vill att databasen ska kunna skilja fokus från plan (till exempel tak eller rapporter).

## 8. Öppna frågor till Edwin

1. 2 timmar fast, eller förnyas den medan personen är aktiv i appen?
2. Ska viewers kunna fokusera (kräver B, eller att de skriver fokus lokalt som i dag)?
3. Ska en lagkamrats Manager också få veta ("Team right now")? Jag har inte läst om `teamNow` listar `planned`-rader, så de kan redan göra det.
4. Hur ska "focusing" se ut mot "planned" (hålrund) och "working" (grön)? Förslag: streckad ring.
5. Ska en person som trycker "Focus" i ett område där någon redan arbetar eller fokuserar få en varning direkt?
6. Räcker en tydlig knapptext som samtycke, eller ska första trycket visa en engångsruta?

*Ej gjort:* inga tester eller `npm run check` kördes (bara dokument ändrat); ingen databas lästes eller ändrades.
