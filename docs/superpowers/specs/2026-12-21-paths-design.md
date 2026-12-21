# Sökvägar med mellanslag och icke-ASCII-tecken: utredning och förslag

Status: **utredning och förslag, inget är byggt.** Underlag för Edwin. Skrivet 2026-12-21.
Markering: **Läst** = jag har läst det i kod eller kört en skrivskyddad fråga mot Dev. **Antagande** = inte verifierat.

## 1. Vad som händer i dag (läst)

Regeln `private.is_repo_path` (`supabase/migrations/20261118192754_teams_run_briefs.sql:49`) kräver att *varje* segment börjar med `[A-Za-z0-9_]` och består av `[A-Za-z0-9_.-]`. Det avvisar alltså mer än mellanslag och åäö. Skrivskyddad kontroll mot Dev:

| Sökväg | `is_repo_path` | `is_syncable_path` |
|---|---|---|
| `Kartor åäö/` | nej | **nej** (se 3: snedstreck på slutet) |
| `Kartor åäö/a b.png` | nej | ja |
| `a b/c.ts` | nej | ja |
| `.github/ci.yml` | **nej** | ja |
| `app/[id]/page.tsx` | **nej** | (ja, `[` är tillåtet) |

Så `.github/`, `@scope/`, `(group)/` och `[id]/` kan inte heller reserveras i dag.

**Vad personen ser (läst, `reservations.ts`, `runner.ts`):**
- *Länkat projekt, uppgiften nämner en sådan fil:* `normalizeRepoPath` ger `null` (`reservations.ts:80`). Vid start släpps sådana filer **tyst** ur reservationen (`reservations.ts:322`). Nämner planen *bara* sådana filer får personen "This plan names no files or folders…" (`no_scope`), vilket är missvisande. När uppgiften sedan ska skriva kastar `authorize` `WriteRefused("Refused a path that is not repository-relative: …")` (`reservations.ts:220`). Uppgiften blir `blocked` med typen `reservation` (`runner.ts:1275` och `:1575`). **Skrivningen nekas alltså, den går inte oskyddad**, men felet säger inte varför och går inte att lösa.
- *Solo-projekt:* ingen vakt, ingenting nekas.
- *Registret:* `task-registry.ts:87` och `shared-tasks.ts:391` släpper sådana sökvägar tyst ur `paths`, så lagkamrater ser aldrig att någon arbetar där. `briefs.ts:79` (egen kopia av regexen) gör likadant.
- *Områden:* `areaPayload` kastar "Folders must be paths inside the project…" (`areas.ts:177`). `area-proposal.ts:56` filtrerar bort toppmappar som `Kartor åäö`, så de föreslås aldrig som område.
- *Live-vyn:* noteringar använder redan `syncablePath` och alltså sökvägar med mellanslag, men jämförs med reservationer som aldrig kan innehålla dem (`live-service.ts:309`, `live-notes.ts:113`). Där finns inget skydd att bryta mot.

## 2. Vad som beror på den smala regeln (läst)

- **SQL, anropar `is_repo_path`:** `publish_run_brief` (`teams_run_briefs`), `acquire_reservation` och `expand_reservation` (`teams_reservations:77`), `register_planned_work` (`live_sync_task_registry:167`), shared_tasks (`:155`), `upsert_project_areas` (`project_areas:147`). Inget `check`-villkor eller index använder funktionen, bara funktionskroppar. Därför kan den bytas ut utan att tabeller berörs.
- **SQL, överlapp:** `private.reservation_path` och `private.paths_overlap` (`teams_reservations:42-52`) använder `lower()` och prefixjämförelse. Ingen Unicode-normalisering.
- **Klient:** `normalizeRepoPath`, `pathsOverlap`, `covered` (`reservations.ts:76-103`); `REPO_PATH` kopierad i `briefs.ts:79`; användare: `areas.ts` (`touches`, `areaPayload`), `area-proposal.ts`, `shared-tasks.ts`, `task-registry.ts`, `teams-service.ts:987`, `live-service.ts`, `live-notes.ts`, `share/cloud-transport.ts`, `share/share-gate.ts`.
- **Tester:** `reservations.test.ts:10` kräver uttryckligen att `"a b"` avvisas; `:170` kräver "not repository-relative". `briefs.test.ts` och `areas`-testerna täcker de smala reglerna indirekt. SQL-testerna (`supabase/tests/*_test.sql`) anropar inte `is_repo_path` direkt (grep gav ingen träff).
- **Redan bred:** `private.is_syncable_path` (`workspace_sync.sql:65`), `share_paths_ok` (`area_shares.sql:19`) och klientens `syncablePath`/`safeRelPath` (`workspace/sync-policy.ts:62-74`) tillåter mellanslag och icke-engelska bokstäver. Det är alltså redan så att *det som delas* kan ha dessa tecken men *det som reserveras* inte kan.

Två avvikelser som utredningen hittade (läst): (a) `is_syncable_path` avvisar avslutande `/` (`is_workspace_path`, `project_workspaces.sql:156`), så den kan inte användas direkt för mappar som `Kartor åäö/`; (b) klientens `safeRelPath` avvisar segment som slutar på mellanslag eller punkt samt Windows-reserverade namn (`CON`, `NUL` …), men SQL-versionen gör inte det.

## 3. Förslag på bredare regel

**Beslut att fatta (förslag, inte beslut):** en gemensam strukturregel, inte hela synk-regeln. Synk-regeln utesluter också `node_modules`, nycklar och `.env`; det är rätt för *innehåll* men fel för *namn som bara reserveras*.

En sökväg är giltig om, efter att *ett* avslutande `/` tagits bort (markerar mapp):
1. 1 till 300 tecken, ingen styrtecken, ingen `\`, inget `:`;
2. börjar inte med `/` eller `~`, innehåller inte `//`;
3. inget segment är `.` eller `..`;
4. inget segment är `.git` eller `.orqestra` (utan skiftläge);
5. är i Unicode **NFC** (`normalize(p, NFC) = p` i SQL, `p.normalize("NFC") === p` i klienten).

Klienten *omvandlar* till NFC innan den skickar; servern *avvisar* allt som inte är NFC. Skälet: macOS visar ofta NFD (`a` + `U+030A`), Windows NFC, så "Kartor åäö" kan annars bli två olika mappar. Kontrollen mot Dev bekräftade risken: `paths_overlap('Kartor åäö/', NFD-varianten + 'a.png')` ger i dag **false**.

Skiftlägesregel: jämförelse sker som i dag utan skiftläge (`lower()` i SQL, `toLowerCase()` i JS). Dev har `en_US.UTF-8` och `lower('ÅÄÖ')` ger `åäö` (läst). **Antagande:** Commercial har samma kollation; jag har inte läst den (jag får bara läsa Dev). Måste kontrolleras innan Commercial.

**Kan det vara en funktion?** Ja, på klientsidan: en funktion `normalizeScopePath` (föreslagen plats `apps/desktop/src/main/teams/scope-path.ts`) som ersätter `normalizeRepoPath` och den kopierade regexen i `briefs.ts`, och som delar `safeRelPath`-delarna. I SQL en funktion med samma namn som i dag (`private.is_repo_path`), så alla fem anropare följer med. Ett delat TypeScript-paket för SQL och klient går inte; paritet säkras med en testtabell (samma sökvägar mot båda, se 5).

## 4. Minimal ändring och migration

1. **Migration behövs:** en fil, `create or replace function private.is_repo_path(p text)` med samma signatur och nya kroppen. Inga tabeller ändras. Deklareras för `dev` och `commercial` i `supabase/migration-environments.json`. Rollback: en fil i `supabase/rollback/` som återställer den gamla kroppen.
2. Befintliga rader är giltiga även efter ändringen (nya regeln är i huvudsak en supermängd; undantag: om vi även lägger in Windows-reserverade namn och avslutande punkt/mellanslag i SQL, se fråga 3).
3. **Ordning:** (a) migration till **Dev**, Philips godkännande först; kör `schema-fingerprint.sql` och SQL-testerna; (b) appen mot Dev (reservera `Kartor åäö/`, båda NFC/NFD); (c) **Commercial**, efter ägarens godkännande, samma fingerprint-kontroll; (d) *sist* appversionen. Databasen först är säkert åt båda håll: en gammal app skickar bara smalare sökvägar; en ny app mot en gammal databas får `invalid_paths` från RPC:t.
4. Klient: `scope-path.ts`, byt anropare, ersätt kopian i `briefs.ts`, och byt det missvisande `no_scope`/"not repository-relative" mot ett meddelande som nämner vilken fil som nekades.

Storlek (**uppskattning**, inte mätt): ungefär 250 ändrade rader, alltså en PR. Om testtabellen och UI-texterna blir större delas den i migration + SQL-test, och klient.

## 5. Risker

- **Reservationer och överlapp (störst):** utan NFC-regeln kan två personer reservera "samma" mapp med olika stavning och aldrig kollidera; det är exakt det felet reservationerna finns för att förhindra. Därför är NFC-kravet inte valfritt.
- **Skiftläge:** `lower()` följer databasens kollation, `toLowerCase()` följer JS. För `İ` ger båda `i̇` (två tecken, läst på Dev), men det är inte bevisat för alla bokstäver. Jämförelsen i klient och server kan därför skilja sig i sällsynta fall. Skulle det ske blir följden att klienten *tror* att det inte överlappar medan servern vägrar, och då vinner servern.
- **Synk-motorn normaliserar inte heller** (ingen NFC i `workspace-sync.ts`; **läst**: ingen träff på `normalize("NFC")` där). Den risken finns redan; ändringen gör den inte värre, men vi bör nämna den.
- **Bredare regel betyder fler namn i Realtime och registret.** Längdgränsen (300 tecken, 50 sökvägar) är oförändrad, men multibyte-tecken kan göra raderna större i byte. Antagande: försumbart.
- **Namn kan avslöja något** ("Kartor åäö/hemliga-kunden/"): det gäller redan i dag och är oförändrat.
- **Testerna som ska ändras:** `reservations.test.ts:10` (`"a b"` ska nu godkännas, `"a/../b"`, `"C:\\x"`, NFD ska fortfarande normaliseras/avvisas), nya testfall för åäö, mellanslag, `.github/`, NFC/NFD, `.git/`, och en paritetstabell som körs mot både `normalizeRepoPath` och Dev-funktionen.

## 6. Öppna frågor till Edwin

1. **Ska `.github/`, `@scope/`, `(group)/` och `[id]/` också bli giltiga nu** (de nekas i dag av samma regel)? Jag föreslår ja, eftersom regeln ändå skrivs om.
2. **Avvisa icke-NFC på servern, eller normalisera på servern?** Förslag: avvisa (servern ska aldrig tyst skriva om det klienten bett om).
3. **Ska SQL också avvisa Windows-reserverade namn (`CON`, `NUL`…) och segment som slutar på punkt/mellanslag**, som klientens `safeRelPath` gör? Det gör regeln striktare än den gamla för sådana namn.
4. **Får jag kontrollera Commercials kollation** (skrivskyddad `select`), eller gör Philip det?
5. **Namnet:** behålla `is_repo_path`, eller ny funktion `is_scope_path` och låta den gamla ligga kvar en tid (säkrare rollback, mer kod)? Jag föreslår att behålla namnet.
6. **Ska `Share` (G1 till G3) vänta på detta?** Share använder redan `syncablePath`, så den påverkas inte, men områden med mellanslag i mappnamn kan fortfarande inte skapas.

*Ej gjort:* ingen migration har körts, inget skrivits till Supabase, inga tester eller `npm run check` har körts (bara dokument ändrat). Dev lästes med en enda `select`-fråga.
