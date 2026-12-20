# Live-vyn och slingfixen: testmiljö, återställning och körordning

> **Flyttad 2026-12-20 (Edwin, för Philip).** Live-vyns migration ligger nu i `supabase/migrations/20261218143256_live_view.sql`
> (var `supabase/proposed/20261216100000_live_view.sql`, innehållet oförändrat) och dess återställning i
> `supabase/rollback/20261218143256_live_view_rollback.sql`. Skälet: Edwin säger att Dev har den som migration `20261218143256`, och
> `20261216100000` var redan upptaget av `cloud_production`. Versionsnumret är Edwins uppgift, **inte kontrollerat mot Dev av mig**.
> Den är deklarerad för `dev` och `commercial` men **inte körd i Commercial** (så vitt jag vet; Philip bestämmer). Stegen och
> sökvägarna i det här dokumentet är från före flytten: läs `supabase/proposed/20261216100000_live_view.sql` som den nya sökvägen.

> **Samordning med trafikskyddet (Claude Code, 17 dec).** Trafikskyddet `20261217100000_traffic_guard.sql` är kört i
> orqestra-commercial sedan 16 dec. Steg 2 nedan (090000 i orqestra-commercial) ska **inte** köras: filen skriver om
> samma funktioner och skulle ta bort skyddet. md5-kontrollen i steg 2 stoppar det också, eftersom Commercials
> funktioner nu är skyddets. I Commercial ersätts 090000 av `supabase/proposed/20261218100000_work_log_cleanup.sql`.
> Se [realtime-trafik.md](realtime-trafik.md#samordning-med-förslaget-20261216090000). 2 s-sammanslagningen av
> filsignaler (punkt 1b) kan läggas till där ovanpå skyddet, med en avslutande signal så att den sista filen i en
> skur inte väntar på kontrollen var 30:e sekund. Dev beslutar du och Edwin om.

Inget i det här dokumentet har körts mot Supabase. De enda frågor jag ställt mot projektet 0rqestra
(`wlwspolislzdkdqukdfd`) är läsande `select`-frågor (funktionsdefinitioner, kolumner, migrationslistan, antal rader).
Filerna det handlar om:

| Fil | Vad |
|---|---|
| `supabase/proposed/20261216090000_stop_workspace_log_loop.sql` | stoppar att servern förstärker loggrader; tak per minut; 2 s-sammanslagning av filsignaler |
| `supabase/proposed/20261216100000_live_view.sql` | live-vyn: `live_notes`, läge per projekt, tre funktioner, en signal |
| `supabase/rollback/20261216090000_stop_workspace_log_loop_rollback.sql` | tillbaka till dagens funktioner |
| `supabase/rollback/20261216100000_live_view_rollback.sql` | tar bort allt live-vyn la till |

## 1. Testmiljö

Två vägar. **Jag rekommenderar lokal Supabase** (A), och en gren (B) bara om du vill se hosted Realtime.

### A. Lokal Supabase (`supabase start`, med Docker). Kostar inget.

Docker finns på den här datorn (Docker 29.10.1). Det som behövs: Docker Desktop igång, några GB disk, och
`supabase/config.toml`, som repot **inte har** (jag har inte skapat den; `init` gör det och du väljer om den ska checkas in).
Allt nedan körs i repots rotmapp, och bara mot den lokala databasen (port 54322).

```powershell
npx supabase@latest init
```
```powershell
npx supabase start
```
```powershell
npx supabase status
```
`status` visar API-adress (`http://127.0.0.1:54321`), databasadress och nycklarna. Spara inget av det i filer som checkas in.

Bygg databasen från repots migrationer (nollställer **bara den lokala** databasen):
```powershell
npx supabase db reset
```
Kör förslagen, ett i taget, i den ordning som gäller för produktion (se 5):
```powershell
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" "postgresql://postgres:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -f supabase/proposed/20261216090000_stop_workspace_log_loop.sql
```
```powershell
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" "postgresql://postgres:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -f supabase/proposed/20261216100000_live_view.sql
```
(Studio på `http://127.0.0.1:54323` fungerar också: SQL Editor, klistra in filen.)

Prova återställningen: kör rollback-filerna i omvänd ordning (100000 först, sedan 090000) med samma `psql`-rad, och kör sedan förslagen
igen. Det går; jag har gjort det på en vanlig PostgreSQL 18 med alla migrationer (se 2).

**Prova appen mot den lokala databasen** (två konton på en dator). Appen tar adressen och den publika nyckeln från miljövariabler, och `http` är tillåtet
för `127.0.0.1`. Inloggningskoderna hamnar i den lokala brevlådan på `http://127.0.0.1:54324`.
```powershell
$env:ORQESTRA_SUPABASE_URL = "http://127.0.0.1:54321"; $env:ORQESTRA_SUPABASE_PUBLISHABLE_KEY = "<publishable key från supabase status>"; npm run start
```
För en andra person på samma dator: en andra instans med en egen datamapp (kör i ett nytt PowerShell-fönster med samma två variabler):
```powershell
cd apps\desktop; npx electron . --user-data-dir="$env:TEMP\orq-anna"
```
Stoppa och städa när du är klar (raderar den lokala testdatan):
```powershell
npx supabase stop --no-backup
```

Skillnader mot produktion att veta om: (1) repots migrationer och produktionens historik är inte identiska. Produktion har
`20261206182342 shared_orchestration_resources` som inte finns som fil i repot (jag har inte sett dess innehåll), och repot har
`projects_without_repo` och tre `ai_gateway`-filer som inte står i 0rqestras historik. Förslagen rör inget av det (jag har läst att de
tabeller och kolumner de använder finns i produktion), men en lokal databas är därför inte en exakt kopia. (2) Realtime-meddelanden räknas inte lokalt.

### B. Supabase-gren av 0rqestra-projektet (hosted)

- **Kostnad:** grenar kräver betalplanen Pro (25 USD/månad, om du inte redan har den). En gren har ingen fast avgift; den kostar bara det den
  använder, från 0,01344 USD per timme på den minsta datorstorleken, cirka 0,32 USD per dygn eller 10 USD i månaden om den står på hela tiden.
  Grenar täcks inte av utgiftstaket (spend cap), så radera den när du är klar. Källa: Supabases sida "Manage Branching usage".
- **Steg (i dashboarden, eller `supabase branches create` om CLI:n är kopplad):** Branches → Create branch, ge den namnet `live-test`. Den får egen databas,
  egna nycklar och egen Realtime. Kör förslagen i grenens SQL Editor, i samma ordning som ovan, och peka appen på grenens adress
  och publika nyckel med de två miljövariablerna. En gren innehåller schemat men **inte** produktionens data.
- **Återställning:** radera grenen och skapa en ny (det är grenens "reset").
- **När den är värd det:** om du vill se riktiga Realtime-meddelanden räknas i dashboarden (Reports → Realtime) medan två konton arbetar,
  eller testa mot de hosted Auth-inställningarna. Annars är lokal enklare, gratis och lika bra för reglerna.

**Rekommendation:** A först. Gå till B bara om A ser bra ut och du vill ha en timme med riktig Realtime-mätning.

## 2. Återställningsfiler

Båda ligger i `supabase/rollback/`. De är inte migrationer: de körs för hand, bara om förslaget körts och måste ångras.

- **090000-återställningen** sätter tillbaka `private.append_workspace_event` och `public.append_work_event` exakt som de är i
  0rqestra idag (hämtade med `pg_get_functiondef` 2026-12-16), med samma rättigheter, och tar bort kolumnerna `work_signal_at` och
  `file_signal_at`. **Kontrollerat:** efter förslag + återställning på en lokal databas har båda funktionerna samma md5 som i 0rqestra
  (`append_work_event` 2c50e02d…, `append_workspace_event` 9af4e2e6…), kolumnerna och rättigheterna är som före, och förslaget går att köra
  igen efteråt. Det som inte kan återställas: loggrader som taken vägrade medan förslaget var på, och rader äldre än 7 dagar som den kortare
  retentionen tog bort.
- **100000-återställningen** tar bort de fem funktionerna, tabellen `live_notes` och de två kolumnerna på `shared_projects`. Alla kommentarer,
  idéer och förslag i `live_notes` försvinner (filen säger hur du exporterar dem först). Filer, synk, uppgifter och reservationer berörs inte.
  Körd två gånger utan fel.
- Jag har bara läst funktionerna ur 0rqestra. Innan du kör 090000-återställningen på **orqestra-commercial** (`pcvfhmoedimxzpvsybkh`): jämför
  `md5(pg_get_functiondef(...))` där med siffrorna ovan (frågan står överst i filen). Är de olika ska filen inte köras där utan att jag ser den projektets versioner.

## 3. Äldre appar: vad händer när 090000 körs medan ni har 0.2.8

Kort: **inget går sönder, och slingan i 0.2.8 dör ut på serversidan.** Det ni märker är att teamets aktivitet uppdateras långsammare i 0.2.8.

Orsaken till slingan: 0.2.8 skickar en `workspace.version`-rad varje gång dess version flyttar sig (kontrollerat i taggen `v0.2.8`: ingen
spärr på en minut, ingen `filesMoved`). Det har inte ändrats.

Vad 090000 gör med den appen:
1. **`workspace.version`-rader:** en användare får högst en per minut och projekt; fler vägras tyst. `append_work_event` svarar ändå `{"ok": true, "limited": true}`, så
   0.2.8 tar det som lyckat, tar bort raden ur sin kö och försöker inte igen. Ingen felruta, inga omförsök. Slingan faller från cirka 9 rader i sekunden till cirka en i
   minuten per person, och eftersom en loggrad inte längre ger `workspace_changed` väcker den inte heller den andra datorn.
2. **Aktivitet och uppgiftsrader:** högst 30 per minut och användare (långt över normalt arbete). Fler slås ihop bort utan fel.
3. **Signalen `work_changed`:** loggrader annonseras nu med den. 0.2.8 känner inte till den och lyssnar bara på `workspace_changed`. Därför
   läser 0.2.8 teamets arbetslogg först vid nästa filändring (som ger `workspace_changed`), vid återanslutning eller när du öppnar vyn, i stället för direkt.
   **Du märker:** "vad teamet gör nu" och aktivitetsraden i 0.2.8 kan ligga efter tills någon sparar en fil. Filer synkas som förut.
4. **Filsignaler (2 s):** i en skur av filändringar får 0.2.8 en signal per 2 sekunder, inte en per fil. Den sista filen i en skur kan, om ingen ny
   signal följer, ses först vid appens egen kontroll som sker var 30:e sekund. Det är den enda fördröjning av *filer* ni kan märka: som mest ungefär en halv minut i sista fil
   i en skur, inte förlorade filer. (Jag skrev tidigare att det blev "ett par sekunder"; det stämde inte för sista filen.)
5. **Retention:** loggrader som inte är filändringar sparas 7 dagar i stället för 30. Produktionen har idag 20 785 loggrader, varav 20 691 är `workspace.version` från slingan
   (läst nu). De städas automatiskt efter 7 dagar; vill du bli av med dem direkt finns en handrad längst ned i `…090000`.

Det går inte sönder av att `workspace_heads` får två nya kolumner (ingen app läser dem), och `append_work_event` har samma namn, argument och rättigheter.
100000 påverkar inga installerade appar alls: inget anropar de nya funktionerna, och `shared_projects` får två extra kolumner som appen inte
läser (den väljer sina kolumner).

Rekommendation: uppdatera dig och seastick till en version med slingfixen (`705e1e2` eller senare) så snart ni kan, eftersom det tar bort loopen vid källan.
090000 är skyddsnätet för dem som inte hunnit.

## 4. Granskning av 100000: begränsningar (nu inlagda i filen)

| Gräns | Värde | Var |
|---|---|---|
| `edit_text` | högst **50 000** tecken (var 200 000). Större filer går inte att föreslå som redigering; de kan kommenteras. UI:t döljer knappen "Propose an edit" då | tabellen, `LiveView.jsx` |
| Öppna anteckningar per projekt | **300** (`noted`, `waiting`, `blocked`) | `add_live_note` |
| Öppna redigeringsförslag per projekt | **20** (alltså högst cirka 1 MB text per projekt) | `add_live_note` |
| Per person | 30 per minut (som förut) | `add_live_note` |
| Städning av beslutade anteckningar | efter **14 dagar** (`merged`, `rejected`) | `add_live_note` |
| Städning av aldrig köade anteckningar och kommentarer | efter **30 dagar** | `add_live_note` |
| Text i ett beslutat förslag | tas bort direkt (`edit_text` blir `null`) | `decide_live_note` |

Städningen sker i samma anrop som lägger till en anteckning (högst 50 rader per gång), utan schemalagt jobb. Ett projekt som aldrig får en ny anteckning
städas alltså inte, men växer då heller inte. Att spara bara skillnaden övervägde jag och valde bort: en diff mot en version som sedan städats bort går inte
att tillämpa säkert, medan hela texten kan jämföras mot din fils version (som idag). Tester: `live-view.pg.test.ts` (kör mot riktig PostgreSQL när `PG_BIN` är satt) täcker alla gränser.

## 5. Körordning

Princip: **090000 först. 100000 först efter att 090000 körts en dag utan problem.** 090000 ändrar hur loggen fungerar för alla appar; 100000 lägger bara till.
Ordning inom varje steg: lokalt, sedan 0rqestra, sedan orqestra-commercial. Avbryt vid första felet och kör återställningen för det steget.

Förberedelse (en gång per projekt): databasens adress finns i dashboarden under Connect, "Direct connection". Lägg den i en miljövariabel i det PowerShell-fönster du kör i
(sätt den aldrig i en fil, och klistra den inte i chatten):
```powershell
$env:DB_URL = "postgresql://postgres:<lösenord>@db.<projekt-ref>.supabase.co:5432/postgres"
```
`<projekt-ref>` är `wlwspolislzdkdqukdfd` för 0rqestra och `pcvfhmoedimxzpvsybkh` för orqestra-commercial. Byt `DB_URL` mellan projekten.

**Steg 0: lokalt (se 1A).** Kör 090000, prova appen med två konton, kör återställning och förslag igen. Sedan 100000 på samma sätt. Fortsätt först när det ser rätt ut.

**Steg 1: 090000, 0rqestra.**
```powershell
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" $env:DB_URL -c "select p.proname, md5(pg_get_functiondef(p.oid)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.proname in ('append_workspace_event','append_work_event') order by 1"
```
Ska ge `2c50e02d8c8cff94d96a4b747aa0c948` och `9af4e2e686ce6e5b45bb74b04850c7b8` (annars: stopp, så vet vi att något ändrats). Kör sedan:
```powershell
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" $env:DB_URL -v ON_ERROR_STOP=1 -f supabase/proposed/20261216090000_stop_workspace_log_loop.sql
```
Kontroll: `select column_name from information_schema.columns where table_name = 'workspace_heads'` ska nu även visa `work_signal_at` och `file_signal_at`.
Kolla i dashboarden (Reports → Realtime) att meddelandetakten är låg, och att du och seastick kan spara en fil och se den hos varandra.
Återställning vid problem:
```powershell
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" $env:DB_URL -v ON_ERROR_STOP=1 -f supabase/rollback/20261216090000_stop_workspace_log_loop_rollback.sql
```

**Steg 2: 090000, orqestra-commercial.** Byt `DB_URL`, kör samma md5-kontroll (jämför med siffrorna ovan; avvikelse = stopp), sedan samma `-f`-rad.

**Steg 3: vänta ett dygn.** Titta på Realtime-rapporten, på `select count(*) from public.workspace_events where created_at > now() - interval '1 hour'`
(ska vara lågt) och att inga appar klagar. Sluta med steg 3 om något ser konstigt ut.

**Steg 4: 100000, 0rqestra** (efter ett dygn utan problem):
```powershell
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" $env:DB_URL -v ON_ERROR_STOP=1 -f supabase/proposed/20261216100000_live_view.sql
```
Kontroll: `select to_regclass('public.live_notes')` ska ge `live_notes`, och `select live_mode from public.shared_projects` ska ge `off` överallt.
Återställning: `…/supabase/rollback/20261216100000_live_view_rollback.sql` med samma `-f`-rad.

**Steg 5: 100000, orqestra-commercial.** Samma som steg 4 med byte av `DB_URL`.

**Steg 6: gör det officiellt i repot** (först när allt ovan är klart): flytta filerna med `git mv supabase/proposed/20261216090000_stop_workspace_log_loop.sql supabase/migrations/`
(och likadant för 100000), så att en ny miljö byggs rätt. Eftersom du kört med `psql` och inte `supabase db push` står de inte i `supabase_migrations.schema_migrations`;
säg till så skriver jag en rad som registrerar dem (jag kör den inte själv).

Allt här är förslag. Jag kör inget av det.
