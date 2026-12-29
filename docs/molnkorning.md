# Molnkörning (C0, lokal prototyp)

Status december 2026: **lokal prototyp med automatiska tester.** Inget är driftsatt, inga molnresurser är skapade och
migreringen `20261214100000_cloud_runs.sql` är inte körd mot någon databas. Planen finns i
[plan-ai-arbetsmiljo.md](plan-ai-arbetsmiljo.md) (C0, §3.4).

**Driftsättning, säkerhetsgranskning, testplan och listan över externa resurser:** [molnproduktion.md](molnproduktion.md).

Målet är att webbappen på sikt ska kunna arbeta som desktopappen utan att användaren har installerat något. Personen ger
en uppgift, stänger datorn och ser resultatet senare.

## Vad prototypen gör

Koden ligger i `apps/cloud` (`@0rqestra/cloud`). En worker hämtar körningar från en kö i Supabase och kör dem med
**samma Tool Engine som desktopappen** (`apps/desktop/src/main/tool-engine`). Det innefattar samma verktyg,
behörighetskontroller, Manager och agentteam, kostnadsgränser (`limits.maxMicros`), körjournal och projektminne. Allt
som modellerna kör hamnar i en egen container per körning.

| Förmåga | Hur |
|---|---|
| Skapa och redigera filer | Motorns filverktyg arbetar i körningens mapp, som är monterad som `/work` i containern |
| Terminalkommandon, Python, Node.js | Varje kommando körs med `docker exec` i körningens container (`node:22-bookworm`: Node 22, Python 3.11, git, gcc) |
| Bygga och testa | Som ovan. `npm install`/`pip` når bara paketregistren, och bara efter godkännande |
| GitHub | Workern klonar `repo_url` (bara github.com, bara offentliga repon i prototypen). Git körs i containern. `push` och `gh` är alltid nej |
| Flera agenter | Motorns team: Manager och arbetsagenter delar samma mapp och container, med samma regler som på desktop |
| Spara till projektet | Trevägssammanslagning mot läget vid start. Har personen ändrat en fil under tiden behålls deras version, och körningens version sparas som `<fil>.from-cloud` (`-2`, `-3` … om en tidigare kopia redan finns) |
| Förhandsvisningar | `findProducts` hittar webbprodukter. `PreviewServer` visar dem via slumpade länkar med kort livstid och desktopappens CSP. Den kan också vidarebefordra till en appserver i containern |
| Återuppta | Journalen sparas i kön efter varje steg, tillsammans med en kontrollpunkt av mappen per försök. Tappar en worker körningen (lånet går ut) tar en annan över från journalen |
| Frågor till personen | Det som personen har godkänt i förväg är ja. Push och GitHub är alltid nej. Resten frågas via kön, och utan svar inom 15 minuter blir svaret nej |

## Isolering och gränser

Varje körning får en egen container och ett eget nätverk:

| Skydd | Hur |
|---|---|
| Andra körningar | Ett eget `--internal`-nätverk per körning. Provat: en körning når inte en annan körnings server |
| Internet | Inget, utom via workerns egress-proxy: bara port 443, bara godkända värdar, ett engångspass per kommando som dras in när kommandot slutar, privata adresser, loopback och metadataadresser vägras, och en byte-gräns per körning |
| Värden | `--read-only`, `--cap-drop ALL`, `no-new-privileges`, icke-root-användare, `--init`. Inga nycklar eller variabler från workern i containern |
| CPU, minne, processer | `--cpus`, `--memory` (lika med `--memory-swap`), `--pids-limit` |
| Disk | tmpfs med storleksgräns för `/tmp` och hemmappen. Projektmappen kontrolleras varannan sekund, och körningen stoppas när den går över gränsen |
| Tid | Gräns per kommando (hela processgruppen dödas) och per körning |
| Kostnad | Motorns budget (`maxMicros`). I databasen får körningens budget inte vara större än personens saldo |
| Antal | En körning åt gången per person och ett tak per dygn (`private.cloud_settings`) |

Standardvärden och tak (`limits.ts`). Ber en körning om mer än taket får den taket:

| | Standard | Tak |
|---|---|---|
| CPU | 1 | 2 |
| Minne | 1 GB | 4 GB |
| Processer | 256 | 512 |
| Projektdisk | 1 GB | 4 GB |
| tmp och hem | 256 MB | 1 GB |
| Körtid | 30 min | 2 h |
| Per kommando | 10 min | 15 min |
| Kostnad | 1 USD | 5 USD |
| Nätverk | 300 MB | 1 GB |

`RunBox` och `CloudWorker` kan också få `runtime: "runsc"` för gVisor (en egen kärna per container). **Provat 14
december 2026** med gVisor `release-20261207.4` (från gVisors apt-arkiv, SHA-256 kontrollerad mot arkivets index):
alla Docker-tester och workertester går igenom med `ORQ_CLOUD_RUNTIME=runsc`, också brandväggen, den egna disken och
installation via spegeln. En skillnad: `df` visar `none` i stället för `tmpfs` för `/tmp`, men storleksgränsen gäller.
Provat i en testcontainer, inte på en riktig droplet. Det behöver göras en gång till på workermaskinen innan externa
användare släpps in.

### Isolering i drift (C1b)

Allt detta kräver en worker som kör som root. På en testmaskin utan root används bara bevakningen.

| Skydd | Hur | Fil |
|---|---|---|
| Brandvägg | Körningens brygga (`orqb-<hash>`) når workern bara på proxyns och spegelns portar, plus svar på anslutningar som workern själv öppnat (förhandsvisningar). Allt annat från bryggan till workern släpps inte igenom (iptables `INPUT`) | `firewall.ts` |
| Hård diskkvot | Körningens mapp är ett eget ext4-filsystem (loop-enhet) i körningens storlek. Kärnan svarar "No space left" vid gränsen, hur snabbt något än skriver | `disk-quota.ts` |
| Paket utan utförsel | Ett godkänt installationskommando får ingen tunnel. npm, pip och uv pekas mot en skrivskyddad spegel på workern: bara GET och HEAD, ingen frågesträng, inga `/-/`-anrop (inloggning, sökning, granskning), omdirigeringar bara inom samma register. `npm publish` och liknande kan därför inte fungera. Varje byte räknas mot körningens nätverksgräns | `registry-mirror.ts` |
| Kontrollpunkter som inte kan ändras | Innehållsadresserade (`blobs/<sha256>` och ett manifest per kontrollpunkt). Manifestets hash sparas med journalen i databasen. Återupptagning kontrollerar manifest och varje fil, annars börjar körningen om från projektet. En worker som tappat körningen kan inte ändra den kontrollpunkt som journalen pekar på | `project-files.ts` |
| Leverantörsoberoende | `RunEnvironment` (start, kommandon, workerns egna kommandon, adress, förbrukning, stopp). Docker nu, E2B, Daytona eller Fly senare | `environment.ts` |
| Förbrukning | CPU-tid och högsta minne från containerns cgroup, minne och disk som hållits under körningens tid, och nätverksbytes. Skickas som `measured` till `cloud_run_finish` | `environment.ts`, `worker.ts` |

## Databasen

`supabase/migrations/20261214100000_cloud_runs.sql` gäller bara Commercial och är **inte körd**.

Tabeller:
- `cloud_runs`, `cloud_run_events`, `cloud_approvals`;
- `private.cloud_settings`. Molnkörning är avstängd tills `enabled` sätts.

Behörigheter:
- RLS: man ser bara sina egna körningar.
- Journalen och workerns id är inte läsbara för användare.
- Ingen kan skriva direkt i tabellerna.

Personens funktioner:
- `cloud_run_start`, som kräver att personen är testare och att projektet är synkat;
- `cloud_run_stop`;
- `cloud_approval_answer`.

Workerns funktioner (service role):
- `cloud_run_claim`, med `SKIP LOCKED` och lån;
- `cloud_run_heartbeat`, `cloud_run_save`, `cloud_run_event`, `cloud_run_ask`, `cloud_run_answer`, `cloud_run_finish`.

## C1: tokens, budget, kostnader och lagring

`supabase/migrations/20261215100000_cloud_c1.sql` gäller bara Commercial och är **inte körd**.

- **Workerns egen roll `cloud_worker`.** Den får bara workerns funktioner och bucketen `cloud-projects`, inget annat
  (inte service role). PostgREST byter till rollen med en JWT som har `role: cloud_worker`. Workern får den genom att logga in med ett
  eget Supabase-konto, och databasens access token hook sätter rollen (se [molnproduktion.md](molnproduktion.md), avsnitt 4).
- **Körningstoken för AI-gatewayen.** `cloud_run_token(run, worker, sekunder)` ger workern en token (`orqrun_…`, högst
  en timme) för en körning som den själv håller. Bara en hash sparas. Gatewayen tar emot den i rubriken
  `x-orqestra-run-token` och frågar `gateway_run_token`, som bara service role får anropa. Anropet räknas då mot körningens
  ägare, körningens projekt och körningens budget som hårt tak, oavsett vad anropet själv säger. Token slutar gälla när
  körningen är stoppad, avslutad, har tagits över av en annan worker eller har gått ut. Workern har aldrig personens
  inloggning eller leverantörsnycklar.
- **Flera körningar samtidigt utan att lova mer än kontot har.** `max_concurrent` (standard 1) i `cloud_settings`. Vid
  start räknas det som de andra aktiva körningarna fortfarande får använda (budget minus det som redan är reserverat
  eller debiterat i gatewayen) av från saldot. Bara en körning åt gången per projekt. Två starter i samma ögonblick
  räknas en i taget (advisory lock).
- **Kostnad per körning** i `cloud_run_costs`: AI (från gatewayens bokföring), CPU, minne, lagring, nätverk och totalt,
  med workerns mätvärden och de satser som användes. Satserna i `cloud_settings.rates` är **platshållare** tills en
  riktig worker körs och dess faktura är känd. I dag debiteras personen bara för AI (via gatewayen). De andra
  posterna är underlag för prissättning. Personen ser sina egna rader.
- **`admin_cloud_costs(dagar)`** för adminpanelen: antal körningar per status, summor per kostnadsslag, snitt per
  körning och per dag.
- **Projektlagring** i den privata bucketen `cloud-projects/<user>/<project>/…`. Personen läser sina egna filer, bara
  workerns roll skriver.
  Workern skriver en projektfil bara över den version den läste (`x-metadata`, kontrolleras i databasen av
  `20261229100000_cloud_file_conditional_write.sql`, ett förslag som inte är applicerat). Annars sparas körningens version
  som `.from-cloud`. Workern ska driftsättas före migrationen: en äldre worker märker inte sina borttagningar. Rulla av samma skäl
  tillbaka migrationen före workern.

Test: `cloud-c1.pg.test.ts` (8 tester mot riktig Postgres) och gatewayens `core.test.ts` och `search.test.ts`.

## Tester

| Test | Vad | Kör |
|---|---|---|
| `egress-proxy.test.ts` | Pass, värdar, portar, privata adresser, byte-gräns, gränser | `npx vitest run apps/cloud/src` (även i CI) |
| `project-files.test.ts` | Sammanslagning, konflikter, länkar, kontrollpunkter, frågor | som ovan, utom på Windows |
| `worker.test.ts` | Hela workern med skriptad AI: tre agenter bygger och testar en sida, en fråga till personen, förhandsvisning, sparande. Sedan en tappad worker och återupptagning | som ovan på Linux (med en ersättare för Docker), eller med riktig Docker (se nedan) |
| `run-box.docker.test.ts` | Gränser, inget nätverk, isolering mellan körningar, tidsgräns, diskgräns, git i containern, bara registret via proxyn | `ORQ_CLOUD_DOCKER=1 ORQ_CLOUD_NETWORK=1 npx vitest run apps/cloud/src` |
| `registry-mirror.test.ts` | Spegeln: bara under godkänt kommando, länkar tillbaka till spegeln, ingen publicering eller inloggning, ingen frågesträng, ingen omdirigering bort, byte- och anropsgräns. Brandväggsreglerna och att de tas bort | `npx vitest run apps/cloud/src` (även i CI) |
| `run-box.docker.test.ts`, nya fall | Installation med npm och pip via spegeln, `npm publish` och PUT nekas, ingen tunnel. Brandväggen stänger andra portar på workern men inte förhandsvisningen. Hård diskkvot | `ORQ_CLOUD_DOCKER=1 ORQ_CLOUD_NETWORK=1 ORQ_CLOUD_ROOT=1` (som root), med `ORQ_CLOUD_RUNTIME=runsc` för gVisor |
| `preview.test.ts` | Förhandsvisning på eget origin: inträde med signerad grant, cookie bara för den värden, fel person eller utgången grant nekas | `npx vitest run apps/cloud/src` (även i CI) |
| `github-app.test.ts` | Token för ett repo med bara `contents` och `metadata`, token aldrig i argument, push bara till `orqestra/<körning>` | som ovan |
| `production.test.ts` | Gatewayklienten skickar körningens token. Projektlagringen: hämtning, kontrollpunkter adresserade efter innehåll, återställning bara med rätt digest, konflikter som `.from-cloud` | som ovan |
| `main.test.ts` | Workerns inställningar (saknade namn, gVisor krävs, GitHub-nyckel som fil) och modellistan från gatewayen | som ovan. CI-jobbet `gvisor` bygger också workern och provar att den vägrar starta utan inställningar |
| `cloud-c1.pg.test.ts` | C1: samtidiga körningar och saldo, körningstoken, budgettak i gatewayen, kostnader, adminöversikt, workerns roll, lagring per person | som raden nedan, med `cloud-c1.pg.test.ts` |
| `cloud-e2e.pg.test.ts` | Hela kedjan, se avsnittet C1c och C1d nedan | `ORQ_CLOUD_DOCKER=1 ORQ_CLOUD_ROOT=1 ORQ_CLOUD_RUNTIME=runsc PG_BIN=… PG_PORT=…` som root. Körs också i CI-jobbet `gvisor` |
| `cloud-runs.test.ts` (desktop), `cloud-run.test.mjs` (gränssnitt), `cloud-preview/core.test.ts` | Appens klient för molnkörningar (sökvägar, länkar, vem som får vad), chattkortets sammanslagning och kostnadstext, förhandsvisningslänken och att workerns förhandsvisning tar emot den | `npx vitest run apps/desktop/src/main/cloud supabase/functions/cloud-preview` och `npm test` i desktop |
| `cloud-runs.pg.test.ts` | Hela migreringen mot riktig Postgres: vem får starta, en åt gången, dygnstak, saldo, claim, lån, stopp, frågor, att ingen ser någon annans körning | `PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=<port> npx vitest run apps/cloud/src/cloud-runs.pg.test.ts` |

Arbetsflödet `.github/workflows/cloud.yml` kör Docker-testerna på en Linux-runner när `apps/cloud` eller Tool Engine
ändras. Av Postgres-testerna körs bara `cloud-e2e.pg.test.ts` i CI (jobbet `gvisor`, med runnerns egen PostgreSQL); de andra körs lokalt. Bakom en TLS-avlyssnande proxy behövs `ORQ_CLOUD_TEST_CA=<ca-fil>` för
nätverkstestet.

Inget test använder en riktig modell.

## Kvar innan riktiga användare

**Klart i C1b:**

- Workern har en startpunkt för drift (`apps/cloud/src/main.ts`, som byggs till en fil med `npm --prefix apps/cloud run build`).
  Den kopplar ihop följande:
  - kön, med workerns egen JWT och inte service role;
  - projektlagringen i `cloud-projects` (`production.ts`);
  - gatewayen, med körningens token och modellerna som gatewayen listar för körningens ägare;
  - spegeln, brandväggen och disken per körning;
  - gVisor, förhandsvisningar på egna origins och GitHub-appen.
- Gör tillsammans med `ORQ_ISOLATION=on` (standard) så vägrar workern att starta utan `runsc`.
- Driftsättningspaketet för en egen maskin hos DigitalOcean ligger i [apps/cloud/deploy/](../apps/cloud/deploy/README.md).
  Det är inte driftsatt.

**Kvar:**

1. **Philip:**
   - migreringen i Commercial;
   - workerns JWT;
   - en droplet;
   - domänen `orqestra-sites.se` med wildcard-certifikat (`*.orqestra-sites.se`) för förhandsvisningar;
   - en GitHub App.

   Se deploy-README:n.
2. **IPv6.** Körningarnas nät är bara IPv4, och `cloud-init.yaml` stänger av IPv6 på maskinen. Om IPv6 slås på behövs
   samma regler i `ip6tables`.
3. **Kända restrisker:**
   - Medan ett godkänt kommando kör får också andra processer i samma container läsa paket via spegeln (spegeln
     känner igen containern på adressen). De kan läsa, men inte skicka något.
   - Ett paketnamn som läses syns i registrets egna loggar. Ett kommando skulle alltså kunna stava data i namn. Loggarna
     är inte läsbara utifrån, men det är en smal kanal ut.
   - Publika repon klonas fortfarande i containern via proxyn med ett pass. Privata repon klonas av workern med
     GitHub-appens token, som bara gäller för det repot.
4. **Inte provat:**
   - Workern mot ett riktigt Supabase-projekt.
   - Caddy med wildcard-certifikat.
   - `cloud-init.yaml` på en riktig droplet. Delar av den är provade här:
     - skriptet för nätverksreglerna;
     - syntaxen i systemd-tjänsten;
     - gVisor-installationen, som är samma som i CI.
5. **Inte kopplat än:** ett agentverktyg som startar en appserver för förhandsvisning medan körningen pågår.
6. **Funktionen `cloud-preview`** (förhandsvisningslänkar) är inte driftsatt. Den behöver hemligheterna
   `ORQ_PREVIEW_DOMAIN` och `ORQ_PREVIEW_SECRET` (samma som workerns) i Commercial. Det gör Philip.

## C1c och C1d: molnet i appen, och hela kedjan provad

**I appen (Commercial, desktop och webb).** Inga nya menyer:

- Projektets befintliga dialog **Environment** har fått valet **Local / Cloud** under Workspace. Webbappen har
  Cloud som standard (Local går inte att välja där, eftersom webbläsaren inte har någon dator att köra på).
  Desktopappen har Local som standard.
- När en plan startar i ett Cloud-projekt startas en molnkörning i stället (`cloud_run_start` med personens
  egen inloggning, under RLS). Budgeten är det som är kvar av kedjans budget.
- I chatten visas körningen som ett kort med samma utseende som teamkortet: status, frågor med Allow/Don't allow,
  Stop, Open preview, kostnad (AI, beräkning, lagring, nätverk och totalt) och Details (agenter, steg och filer).
  Kortet läser bara från databasen, så det går att stänga webbläsaren och öppna kortet igen på en annan enhet.
- Filer läses bara om körningen listar dem, och bara under personens egen mapp i `cloud-projects`.
- **Open preview** ber funktionen `cloud-preview` om en länk. Den ger en signerad länk med två minuters livstid,
  bara till ägaren av körningen och bara för en förhandsvisning som körningen listar. Länken leder till
  förhandsvisningens egen sida.

**Hela kedjan (`apps/cloud/src/cloud-e2e.pg.test.ts`).** Testet går igenom följande:

1. En person startar en uppgift med appens egen klient (`CloudRuns` över `SupabaseApi`, samma som webbappen).
2. Tre agenter (Lead, Builder, Designer) bygger en modul, ett test och en sida i molnet, med gVisor, brandväggen och
   en egen disk.
3. Personen slutar titta (som när webbläsaren stängs).
4. Workerns process dödas mitt i körningen, precis innan testerna. Workern startar om med samma id. Den tar bort det
   som den dödade processen lämnade (container, nätverk, brandväggsregler, monterad disk) och fortsätter från
   journalen (försök 2). Testerna körs och går igenom.
5. Personen öppnar körningen från en annan enhet och svarar Allow på körningens fråga.
6. Resultatet, filerna och förhandsvisningen finns där.
7. Kostnaden har dragits från rätt konto:
   - AI-kostnaden i `cloud_run_costs` är lika med det som gatewayen debiterade för körningen;
   - saldot minskade med exakt det beloppet;
   - anropet som avbröts när workern dog debiterades inte;
   - den andra personens saldo är oförändrat.

Den andra personen kan inte se körningen, svara på frågan, stoppa körningen, läsa filerna eller öppna
förhandsvisningen, inte ens med en egen giltig länk. Den andra personens egen körning går att stoppa. Efteråt finns
ingenting kvar på workern.

**Det som är äkta i testet:**

- Postgres med alla migreringar bakom den riktiga PostgREST (roller och RLS som i Supabase);
- gatewayens egen kod och bokföring;
- workern som den levereras (`dist/worker.cjs`);
- Docker med gVisor;
- appens klient.

**Det som är ersatt:**

- Supabase Storage är en liten ersättare som frågar Postgres om varje läsning och skrivning i anroparens roll (bucketens riktiga regler avgör), men håller byten i minnet;
- inloggningen är JWT:er signerade i testet i stället för Supabase Auth;
- AI-företaget är en skriptad modell;
- förhandsvisningens domän (`preview.test`) anropas direkt på workerns port, utan Caddy och TLS.

**Fel som e2e-testet hittade och som är rättade:**

- En worker som dödades lämnade körningens nätverk kvar. Nästa försök på samma maskin misslyckades då med "network
  already exists". Nu tar ett nytt försök bort sina egna rester först. En worker som startar tar också bort det som
  den själv lämnade (bara det som har dess id som etikett), plus brandväggsregler och monterade diskar.
- Gamla brandväggsregler för en körnings brygga kunde ligga kvar med andra portar. Nu tas alla regler för bryggan
  bort innan nya läggs in.
- Länken **Open preview** ledde alltid till `/`. En sida i `web/index.html` gav därför "Not a project file". Nu leder
  länken till förhandsvisningens egen sida (bara en enkel sökväg inne i projektet).
- Workerns logg sa bara "failed". Nu står orsaken med.

**Inte provat:**

- gränssnittet i en riktig webbläsare mot ett riktigt Supabase-projekt (kortet och valet är provade med enhetstester
  och bygget);
- Storage, Auth och Edge Functions på riktigt;
- Caddy;
- en riktig AI-modell i molnet.

## Driftsättning: jämförelse

Priserna är listpriser enligt leverantörernas sidor och sammanställningar, hämtade 11 december 2026. De ändras ofta:
Hetzner höjde två gånger under 2026 och Fly aviserade nya priser från 1 oktober 2026. **Kontrollera priserna innan något
beslutas.** Inget konto och ingen resurs har skapats.

Räkneexempel: en körning på 30 minuter med 1 vCPU och 1 GB minne.

| Alternativ | Pris (ungefär) | Per körning | Passar arkitekturen |
|---|---|---|---|
| Egen VM med Docker (+ gVisor), till exempel en droplet hos DigitalOcean | Fast månadskostnad. Kontrollera priset för en VM med 2 vCPU och 4 GB (två körningar samtidigt) | 0 kr extra | **Ja, som den är.** Sämre isolering än microVM utan gVisor. Betalar även när inget körs |
| Google Cloud Run Jobs | 0,000018 USD/vCPU-s + 0,000002 USD/GiB-s. 240 000 vCPU-s och 450 000 GiB-s gratis per månad | ca 0,036 USD (cirka 130 körningar/månad ryms i gratisnivån) | **Dåligt.** Ingen `exec` in i ett jobb, så motorn och kommandona skulle hamna i samma sandlåda, med modellåtkomsten bredvid agentens kod |
| Fly.io Machines | Per sekund. Delad CPU är billig men strypt till cirka 6 % i grunden, och 2026 års prisändring är inte läst | varierar | Ja: en Machine per körning, `exec` via API:t |
| E2B | 0,000014 USD/vCPU-s, 0,0000045 USD/GiB-s, bara medan den kör | ca 0,033 USD | Ja: microVM, `exec`- och fil-API, betalning per sekund |
| Daytona | Uppgivet ca 0,05 USD/vCPU-h + 0,016 USD/GiB-h (tredjepartskällor) | ca 0,033 USD | Ja, som E2B |
| Hetzner | Kraftiga höjningar 2026 (CCX +113–169 %) | – | Ja, som egen VM. Inte längre det billiga alternativet för dedikerad CPU |

**Rekommendation:**
- **Privat beta:** en liten VM med Docker och gVisor, på samma leverantör som webbhostingen. Den kör workern som den är,
  med en körning åt gången. Kostnaden blir fast och känd, utan överförbrukning.
- **Senare, när volymen växer:** gör `RunBox` till ett gränssnitt med en andra implementation mot E2B eller Daytona.
  Båda kostar cirka 0,03 USD per halvtimmeskörning, med microVM-isolering och skalning till noll. Workern, kön, journalen
  och proxyidén följer med oförändrade.
- **Cloud Run Jobs:** avstå, trots gratisnivån, av säkerhetsskälet i tabellen.

Allt detta kräver Philips godkännande, eftersom det är nya betaltjänster.

Källor:
- [Fly.io pricing](https://fly.io/docs/about/pricing/), [Fly.io 2026 Pricing Update](https://fly.io/pricing-update/)
- [Cloud Run pricing](https://cloud.google.com/run/pricing)
- [E2B pricing](https://e2b.dev/pricing), [Daytona pricing](https://www.daytona.io/pricing)
- [Hetzner price adjustment](https://docs.hetzner.com/general/infrastructure-and-availability/price-adjustment/)
