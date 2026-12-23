# Fjärrhosting av projekt: granskning och genomförandeplan

Status: **förslag** (2026-12-21, Edwin). Inget i den här planen är driftsatt av planen. **Rättelse samma dag:** en tidigare version påstod att
worker-dropleten inte fanns och att domänerna inte var köpta. Båda påståendena var fel (se avsnitt 3 och 8). Det som står under "Läst i koden" är läst på `main` (`9ccdf55`). Det som är provat är markerat med vad som kördes.
Bygger på `docs/delbar-forhandsvisning.md` (nivåer och grant) och `docs/molnkorning.md` / `docs/molnproduktion.md`.

## 1. Vad som redan finns (läst i koden)

| Behov | Finns | Var |
|---|---|---|
| Isolerad körning av användarkod | Container per körning: eget `--internal`-nätverk, `--read-only`, `--cap-drop ALL`, `no-new-privileges`, icke-root, CPU, minne, processer, diskkvot, valfri gVisor (`runsc`) | `apps/cloud/src/run-box.ts`, `limits.ts`, `disk-quota.ts` |
| Utgående trafik | Egress-proxy: bara 443, godkända värdar, privata adresser, loopback och metadata nekas. Brandvägg per brygga | `egress-proxy.ts`, `firewall.ts`, `registry-mirror.ts` |
| Förhandsvisning på egen origin per länk | Token, signerad grant, cookie per origin, nu även WebSocket och åtkomst för projektmedlemmar | `apps/cloud/src/preview.ts`, `supabase/functions/cloud-preview` (commit `3009096`) |
| Kö, lån, återupptagning | Worker hämtar körningar från Supabase, journal sparas | `queue.ts`, `worker.ts` |
| Medlemskap och behörighet | `teams`, `team_members`, `shared_projects`, `private.is_project_member(uuid)`, RLS | `supabase/migrations/20261118174731_teams_phase1.sql` |
| Delat arbetsrum och filsynk | Live-servern har arbetsrum (`workspace/`), tabellen `project_workspaces` (`managed` eller `remote`) | `apps/live-server/src/workspace`, `20261203170605_project_workspaces.sql` |
| Realtid för utvecklare | Live Event Server med WebSocket, Caddy framför | `apps/live-server`, `apps/live-server/deploy/Caddyfile` |
| Typ- och startkommando | `detectKind` (web, api, mobile-web …), `appSpec` väljer `dev` eller `start`, lokal Docker-körning med portar på loopback | `apps/desktop/src/main/sandbox/app-kind.ts`, `plan.ts`, `sandbox.ts` |
| Deploymönster | Begränsad SSH-väg, installera-skript, återställning, hälsokontroll | `apps/live-server/deploy`, `apps/web/deploy`, `apps/cloud/deploy` |
| HTTPS utan egen domän | `*.sslip.io`-namn med Let's Encrypt via Caddy används redan för Live och webben | `0rqestra-ops/docs/live-server-handover.md`, `0rqestra-ops/docs/driftsattning.md` |

## 2. Vad som saknas

- **Ett projekt som lever kvar.** En molnkörnings container tas bort när körningen slutar (`revokeHost`). Det finns ingen
  tjänst som håller ett projekt uppe, startar om det eller byter version.
- **Hosting Controller:** deployments, versioner, rollback, hälsokontroll, omstartspolicy, runtime-loggar.
- **Persistent routing** från projekt till intern port, med publika adresser per projekt.
- **Databas för hosting:** deployments, delningslänkar, nivåer, revision. Kräver migration (Philips godkännande).
- **Agentverktyg och gränssnitt:** Run, Stop, Restart, Deploy, Share, Copy Link, status i appen.

## 3. Fynd som ändrar uppdraget

1. **Användarkod ska inte köras på Live-dropleten (201.79.3.175).** Den kör Live-servrar (dev och commercial), webben och begränsade
   deploynycklar. Beslutet den 15 december (`0rqestra-ops/docs/driftsattning.md`) är att workern kör på en egen droplet, eftersom den kräver root och kör
   kod som modeller skrivit. **Den dropleten finns redan:** `orqestra-worker-1` (FRA1, 2 vCPU, 4 GB, 80 GB, 24 USD i månaden, skapad
   2026-12-17, publik IP 161.35.194.152, status `active`; läst via DigitalOcean API 2026-12-21, bara läsning). Driftloggen (19 dec) säger att den är
   driftsatt och serververifierad. Dev-hosting behöver alltså **ingen ny droplet**. Se avsnitt 8 för jämförelsen och mätvärden.
2. **URL utan domän: sökvägar på en och samma IP-adress ger ingen isolering.** Om alla projekt ligger på `https://<ip>/p/<id>/` delar de
   origin: ett projekt kan läsa ett annats cookies, `localStorage` och anropa dess API som en inloggad användare. Ramverk som antar att
   de ligger på `/` går dessutom sönder. Det bryter mot den princip som redan gäller för förhandsvisningar (egen origin per
   förhandsvisning). Portar per projekt hjälper inte, eftersom cookies delas mellan portar på samma värd, och du vill inte öppna
   enskilda portar publikt.
3. **Domänerna `orqestra.se` och `orqestra-sites.se` är köpta (17 dec, enligt driftloggen, ej verifierat av mig).** Då kan varje projekt få
   `<projekt>.orqestra-sites.se` utan extra kostnad, och sslip.io behövs bara som reserv. Resten av punkten gäller reservläget.
   **Reservläge: en värd per projekt på `sslip.io`,** `<projekt>.<ip-med-bindestreck>.sslip.io`. Samma
   mönster används redan för Live och webben. Det ger egen origin per projekt, rot-routing och HTTPS utan köpt domän.
   Begränsningar som är kända eller **inte verifierade**:
   - Let's Encrypt ger högst 50 certifikat per registrerad domän och 7 dagar, och 5 per exakt identifierarmängd
     ([Let's Encrypt, rate limits](https://letsencrypt.org/docs/rate-limits/)). Om `sslip.io` räknas som en gemensam registrerad
     domän delar vi kvoten med alla andra som använder tjänsten. Min slutsats är en tolkning, inte en källa om `sslip.io`.
   - Inget wildcard-certifikat går att få för `sslip.io` (DNS-01 kräver att vi styr DNS). Varje projekt får ett eget certifikat.
   - Vi är beroende av en tredjeparts DNS-tjänst. Det är acceptabelt för Dev och privata tester, **inte** som permanent lösning för
     externa användare.
4. **IP-certifikat** finns: Let's Encrypt gjorde IP-certifikat och sexdagarscertifikat allmänt tillgängliga i januari 2026
   ([Let's Encrypt](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability.html)). De är korta (cirka 160 timmar) och ger
   bara en origin, nämligen IP-adressen själv. De passar styrplanet (hälsokontroll, API), inte isolering per projekt. Ett tidigt
   Caddy-ärende rapporterade fel med IP-identifierare ([Caddy #7399](https://github.com/caddyserver/caddy/issues/7399)). Jag har inte
   kontrollerat vilken Caddy-version som är installerad på dropleten.
5. **Tillfälliga tunnlar** (Cloudflare Tunnel, ngrok) används inte som lösning. Det är i linje med ditt krav.
6. **Slutsats för URL-strukturen:** bygg en konfigurerbar URL-funktion (`urlFor(projekt)`) med lägena `sslip` (Dev och test) och `domain`
   (framtida egen domän, redan beslutad som `orqestra-sites.se` men inte köpt). Då byts domän med en inställning, utan ombyggnad.

## 4. Arkitektur (förslag)

- **Hosting Controller** i `apps/cloud/src/hosting/`, bredvid befintlig worker, med samma `Docker`-gränssnitt (`docker.ts`) så att den
  testas med `fake-docker.ts`. Den återanvänder `RunBox`-isoleringen, `limits.ts`, `firewall.ts` och `preview.ts`.
- **Deterministisk kod, inga AI-anrop:** `detect.ts` (ramverk, bygg- och startkommando, port, manuell överskrivning), `restart-policy.ts`
  (omstart med backoff och tak), `deployments.ts` (tillståndsmaskin: Queued, Building, Starting, Running, Updating, Stopped, Failed),
  versioner med rollback till senast fungerande.
- **Routing:** en central Caddy (befintligt mönster) som släpper in `<projekt>.<värd>` och vidarebefordrar till projektets interna
  adress. Projektportar exponeras aldrig publikt.
- **Åtkomst:** återanvänd grant och cookie från `preview.ts` (nivåerna privat, delad, publik enligt `delbar-forhandsvisning.md`).
- **Projektens egen realtid** (spelserver, WebSocket) går genom proxyn och hålls skild från Live Event Server och Manager Bridge.
- **Filer till hosting:** via befintligt arbetsrum (`project_workspaces`) eller Git-integrationen. Agenter pushar aldrig själva.

## 5. Uppdelning i pull requests (varje under cirka 400 rader)

| PR | Innehåll | Rör annans område |
|---|---|---|
| H1 | Detektering av ramverk, kommandon och port, manuell konfiguration, omstartspolicy (ren kod och tester) | Kevin (återanvänder `app-kind.ts`) |
| H2 | Hosting Controller: tillståndsmaskin, deploy, versioner, rollback, hälsokontroll, loggar (med `fake-docker`) | Philip (`apps/cloud`) |
| H3 | Routing och URL-funktion (`sslip` och `domain`), Caddy-mall, validering | Philip (Caddy) |
| H4 | Databas: deployments och delningslänkar, RLS (**kräver Philips godkännande, inte tillämpad**) | Philip |
| H5 | Åtkomst: nivåer, tidsbegränsade och återkallningsbara länkar, avbrott av aktiva sessioner | Philip (säkerhet) |
| H6 | Gränssnitt: Run, Stop, Restart, Deploy, Share, Copy Link, status | Edwin |
| H7 | Kostnads- och missbruksskydd: kvoter, hastighetsgränser, audit-logg, idle shutdown | Philip |
| H8 | Verifiering A–H på riktig infrastruktur (kräver worker-droplet) | Philip |

## 6. Beslut som behövs från dig eller Philip

1. **Vilken maskin kör Dev-hosting?** Rekommendation: `orqestra-worker-1` (avsnitt 8, alternativ 3). Ingen ny droplet, ingen extra kostnad.
2. **Ska molnet få användas för hosting medan det är avstängt för körningar?** Driftloggen (steg 9) säger att molnet hålls avstängt tills
   Philip fattat ett uttryckligt ägarbeslut. Hosting på worker-1 kräver hans besked.
3. **URL-läge:** `<projekt>.orqestra-sites.se` (domänen är köpt) med `sslip.io` som reserv. Konfigurerbart, så att läget byts utan ombyggnad.
4. **Starkare isolering:** gVisor är provat i en testcontainer, och `verify-server.sh` rapporteras godkänd på worker-1. Det jag inte har sett är
   en provkörning av ett hostat, långlivat projekt där.

## 7. Ej granskat eller ej verifierat

- Jag har **inte** läst GitHub-förmedlaren (`apps/desktop/src/main/github`), Friends-systemet eller Manager Bridge i detalj, bara deras plats i koden.
- Jag har inte provat något mot DigitalOcean, Supabase eller en riktig droplet (ingen åtkomst härifrån).
- Docker-klienten finns i den här sessionen. Att en Docker-daemon kör har jag inte verifierat.
- Jag har **inte** kunnat titta in på någon av dropletarna (ingen SSH, inga nycklar). Containrar, tjänster, Caddy-konfiguration och brandvägg på
  dropletarna är därför inte observerade. Siffrorna i avsnitt 8 kommer från DigitalOceans mätvärden och från enhetsfilerna i repot.
- Det andra utvecklare arbetar med lokalt och inte pushat kan jag inte se.

## 8. Kapacitet och alternativ (mätt 2026-12-21)

Mätvärden hämtade via DigitalOcean API (Insights, PromQL, bara läsning). De visar droplet-nivå, inte vilka processer som använder resurserna.
"Tillgängligt minne" inkluderar sidcache som kan frigöras, så toppanvändningen är en övre gräns för vad tjänsterna behöver.

| Mått | Live-droplet `614839584` (201.79.3.175) | Worker-droplet `630879543` (161.35.194.152) |
|---|---|---|
| Storlek, pris | 2 vCPU, 4 GB, 120 GB, **32 USD/mån** (+ backup, enligt loggen cirka 6,40) | 2 vCPU, 4 GB, 80 GB, **24 USD/mån** |
| Tillgängligt minne nu | 3,30 GB | 3,48 GB |
| Lägsta tillgängliga minne senaste 7 dygn | 3,01 GB (topp ca 1,29 GB använt, cirka 30 %) | 3,28–3,33 GB (topp ca 1 GB) |
| Belastning (5 min), 7 dygn: medel, topp | 0,014 och 0,39 | 0,003–0,15 och 0,15–0,92 (två serier, se nedan) |
| Högsta CPU-användning, 7 dygn | 24,8 % | 9,8 % och 51,8 % (två serier) |
| Ledigt disk | 118,1 GB av 123,7 GB | 77,2 GB av 82,1 GB |
| Känd minnestak i tjänstefilerna | Live dev 512 MB, Live commercial 384 MB, webben 192 MB (summa 1 088 MB, inklusive pids-gränser 256, 192, 64) | Workerns containrar: upp till 4 GB per körning enligt `CLOUD_CEILING` |

Worker-droplet gav två mätserier för några mått (troligen omstart eller ny agent). Jag vet inte vilken som är vilken, så båda redovisas.

### Alternativ 1: återanvänd Live-dropleten (0 USD extra)

- **Kapacitet (min uträkning, antaganden anges):** topp ca 1,3 GB använt av 4,3 GB. Med minst 1 GB reserv för Live och systemet återstår cirka 1,8 GB, alltså
  ungefär tre projekt på 512 MB, och bara om hosting begränsas till 1 av 2 vCPU. Det är en uppskattning, inte ett prov.
- **Prestanda:** nuvarande last är mycket låg (medelbelastning 0,014), men all Live-trafik (vänner, multiplayer, Manager Bridge, filsynk) delar CPU, nätverk och
  Docker-demon med hostade projekt. Jag har inte mätt vad ett hostat projekt skulle göra med Live-fördröjningen.
- **Säkerhet (stor nackdel):** Docker körs som root på samma värd som Live commercial och webben, deras miljöfiler under `/etc/orqestra/` och de begränsade
  deploynycklarna. En container som bryter sig ut når dem. gVisor finns enligt dokumenten inte installerat där (ej kontrollerat).
  Containergränser (`--memory`, `--cpus`, `--pids-limit`, `--read-only`, `--cap-drop ALL`) skyddar mot resursmissbruk och vanliga rättighetsfel, inte mot kärnsårbarheter.
- **Begränsningar:** strider mot beslutet 15 dec. En oväntad minnestopp eller en full Docker-demon slår mot Live och därmed Friends, multiplayer, Manager Bridge och synk.
- **Kan göras säkrare med:** hård gräns på antal projekt (högst 2–3), `--cpus` 1 totalt, `--memory` 512 MB och `--pids-limit` per projekt, eget Docker-nätverk utan
  väg till värden, ingen `host`-nätverksläge, egen användare, gVisor installerat, och `MemoryMax` på hela hostingtjänsten. Allt detta kräver ändringar på produktionsservern.

### Alternativ 2: uppgradera Live-dropleten

- **Kostnad (DigitalOceans prislista, API):** `s-2vcpu-8gb-160gb-intel` 48 USD/mån (+16), `s-4vcpu-8gb-intel` 56 USD/mån (+24), jämfört med 32 idag. Backupen följer priset.
- **Kapacitet:** dubbelt minne, och med 4 vCPU dubbel CPU.
- **Säkerhet:** oförändrad nackdel. Mer kapacitet gör inte isoleringen bättre, bara att fler projekt får plats på samma värd som Live.
- **Begränsningar:** en storleksändring av en droplet kräver normalt att den stängs av en stund (allmän kunskap om DigitalOcean, ej verifierad för just den här), så Live
  går ner. Disken kan inte krympas igen om den ökas. Kräver ditt och Philips godkännande, och en ändring av produktion.

### Alternativ 3: separat worker-droplet

- **Kostnad:** **0 USD extra.** `orqestra-worker-1` finns och kostar redan 24 USD/mån (godkänd 15 dec). En ny droplet skulle kosta ytterligare cirka 24 USD/mån.
- **Kapacitet:** 3,3–3,5 GB tillgängligt minne, belastning nära noll mellan topparna. Samma 4 GB-ram måste delas med framtida molnkörningar (upp till 4 GB var enligt
  `CLOUD_CEILING`), så hosting behöver en egen minnesbudget (förslag: högst 2 GB för hostade projekt).
- **Säkerhet:** bäst av de tre. Maskinen innehåller bara workerns egna uppgifter (workerns Supabase-konto, ev. GitHub-appens nyckel, förhandsvisningens nyckel) och inga
  Live-hemligheter. gVisor ingår i dess uppsättning (`cloud-init.yaml`) och `verify-server.sh` rapporteras godkänd (driftloggen, ej verifierat av mig). Ett hostat projekt som bryter sig ut
  når workerns uppgifter men inte Live eller webben.
- **Prestanda:** Live påverkas inte. Hostade projekt konkurrerar bara med molnkörningar, som är avstängda tills Philip beslutat annat.
- **Begränsningar:** molnet är avstängt (driftloggen steg 9). Långlivade projekt är ett nytt arbetssätt för en worker som byggts för körningar som tar slut. Hosting behöver
  alltså ett eget livscykelspår, utgående trafik för hostade backends (egress-proxyn är byggd för installationer) och en gräns som skyddar körningarna.

### Rekommendation

**Alternativ 3, men på `orqestra-worker-1`, inte en ny droplet.** Skälen är mätvärdena: båda maskinerna har gott om minne och nästan ingen belastning, men bara worker-1 saknar Live-hemligheter och
deploynycklar. Alternativ 1 är tekniskt möjligt för 2–3 interna projekt, men riskerar den enda server som bär Friends, multiplayer och synk, och bryter mot ett fattat beslut. Alternativ 2
löser inget av isoleringsproblemet.

### Förberedd för flytt senare

Hosting Controller byggs mot `Docker`-gränssnittet (`apps/cloud/src/docker.ts`) och en konfigurerad målvärd, så att den kan köras på vilken maskin som helst. URL-funktionen och
minnes- och projektgränserna är inställningar, inte kod. Då är en flytt mellan worker-1, en uppgraderad droplet eller en ny maskin en konfigurationsändring.

### Läsning som kan göras på dropletarna (read-only, körs av Philip eller Edwin, inte av mig)

```bash
free -m; df -h /; uptime; nproc
docker ps --format '{{.Names}} {{.Image}} {{.Status}}'; docker stats --no-stream
systemctl list-units --type=service --state=running | head -30
ss -ltnp | head -30; ufw status 2>&1 | head -5
docker info --format '{{.Runtimes}}'
```

Resultatet bekräftar eller motsäger avsnittets uppskattningar. Ingen av dessa ändrar något.

## 9. Status per steg (2026-12-21)

Vad som är byggt och provat, och vad som inte är det. "Provat" betyder en körning i den här sessionen, med Node 24. Inget är driftsatt.

| Steg | Byggt | Provat hur | Återstår |
|---|---|---|---|
| H1 detektering, omstartspolicy | Ja | Enhetstester | Koppla till projektfiler från arbetsrummet |
| H2 container-argument, Hosting Controller | Ja | Skriptad docker, 31 tester | Riktig docker och gVisor på worker-1 |
| H3 omstartsbevakning, loggar, routing | Ja | Skriptad docker, rena funktioner | Caddy på riktig maskin, `supervise()` startad av en tjänst |
| H4 databas för åtkomst | **Förslag**, tillämpad ingenstans | Lokal PostgreSQL 16 (inte Supabase), 8 tester inklusive rollback | **Philips godkännande**, sedan tillämpning och fingeravtrycksjämförelse |
| H5 gateway, åtkomstnivåer | Ja | Riktiga sockets mot riktiga testservrar, 13 tester, säkerhetskontroller provade genom att bryta dem | Backend-funktion som signerar grant (som `cloud-preview`), länkflöde i appen |
| H6 gränssnitt | Ja: klient och IPC i huvudprocessen, förladdning, `HostingBar.jsx` under förhandsvisningens rubrik, avstängd om man inte är inloggad i Commercial | Tester för klienten (11), modellen (12) och förladdningen, appen bygger (`npm run build`). **Inte provad i ett riktigt fönster** | Se till att `smoke` går i CI, titta på det i en riktig app, "Project members" som delningsval (kräver delat projekt-id), öppna för medlemmar (kräver grant-funktionen) |
| H7 kvoter och audit | Delvis: projektgränser, antal projekt, hastighetsgräns, anslutningstak, tomgångsstopp, städning, audit i databasen och som händelser | Som ovan | Hemligheter per projekt, utgående trafik för hostade backends, dygnstak |
| H8 Test A–H | **Inte gjort** | | Kräver driftsättning på worker-1 (Philips godkännande) |

**Vägen från appen (steg 10, byggd som förslag):** migreringen `20261221110000_hosting_requests.sql` (kö, status och en brytare som är **av** tills Philip slår på den, rollback
`supabase/deploy/rollback-20261221110000_hosting_requests.sql`, provad mot lokal PostgreSQL 16 med 10 tester, ej tillämpad) och `apps/cloud/src/hosting/service.ts` (workerns loop:
tar begäranden, kör dem på controllern, rapporterar status och adress, sparar och tar tillbaka tillstånd efter omstart, städar okända containrar; 11 tester).

**Steg 11 (byggt som förslag och kod): workerns startfil och lagringspolicy.**
- `apps/cloud/src/hosting/start.ts` kopplar ihop begäranslinga, controller och gateway på workern. **Avstängd om inte `ORQ_HOSTING=1`**, så en worker som får den här koden men inte inställningen hostar ingenting. Inställningar: `apps/cloud/deploy/worker.env.example`. Caddy-mall: `apps/cloud/deploy/Caddyfile.hosting.example`.
- `supabase/migrations/20261221120000_hosting_files.sql` (**förslag, ej tillämpad, bara Commercial**): workern får läsa, aldrig skriva, filerna under `<ägare>/<projekt>/` medan den håller en pågående deploy-begäran för just det, och bara så länge lånet gäller. Provad mot lokal PostgreSQL 16 med fem tester, och fyra medvetet trasiga versioner av policyn gav röda tester.
- Workerns claim och finish binds nu till workerns egen token där workerregistret finns, och workerns roll får `hosting_check` för gatewayen (och inget annat av åtkomstfunktionerna).
- **Ordning vid återställning (omvänd mot tillämpning):** `20261221120000`, sedan `20261221110000`, sedan `20261221100000`. Policyn läser begärantabellen, så att ta bort tabellen först skulle få varje lagringsfråga från workern att misslyckas.

**Steg 12 (byggt som förslag och kod, provat lokalt):**
- **Byggbox** (`hosting/builder.ts`): install och build körs i samma sorts box som en körnings kommandon (eget internt nätverk, brandvägg som bara öppnar paketspegeln, skrivskyddat system, inga capabilities, aldrig root). Bara `npm ci`/`npm install` får nå paketspegeln; inget annat steg får nätverk. Startas av `start.ts` när workerns isolering är på.
- **`hosting-open`** (`supabase/functions/hosting-open`): en funktion som frågar databasen (`hosting_check`) om personen får öppna projektet och signerar en kort grant för just det namnet, så att medlemmar kan öppna. Ägaren har kvar femminuterslänken om funktionen inte är påslagen. **Inte driftsatt**, kräver `ORQ_HOSTING_SECRET` och `ORQ_HOSTING_DOMAIN` som funktionens hemligheter (aldrig i git).
- **Delade appnoder och medlemmars styrning** (`20261221130000_shared_artifacts.sql`, **förslag, ej tillämpad**): en gemensam lista över ett delat projekts appnoder med nyckel ur mappen och startfilen (aldrig en sökväg från någons dator), borttagning som når alla, och att redaktörer får be om deploy, stop, start, restart och rollback med högst ett kommando åt gången per projekt. Ändringar skickas till projektets medlemmar genom trafikskyddet (högst 120 per minut).
- **Skrivbordet:** appnoder slås ihop med de lokala (`artifacts.ts`, `shared-products.ts`), fönstret läser om vid `artifact_changed` och `hosting_changed`, och hosting-raden fungerar för delade noder.
- **Acceptans:** `docs/hosting-acceptance.md`, riktiga testprojekt i `tools/hosting-acceptance/fixtures/` och `apps/cloud/deploy/verify-hosting.sh` för servern. Provet hittade och rättade ett fel där gatewayen inte bad ett projekt om en WebSocket.

**Saknas fortfarande:**
- **Filer från det delade arbetsrummet till workern** (se `docs/hosting-acceptance.md`): ett beslut för dig och Philip och en ändring i Live-servern.
- **Grant-funktionen** är byggd men inte driftsatt, och medlemmar kan inte öppna förrän den är det.
- **Caddy, DNS, riktiga docker och gVisor** på worker-1, och brandväggen (443 öppen, gatewayens port stängd). `verify-hosting.sh` kontrollerar det, men är inte körd på en maskin.
- **Test A–H på servern** och de tio stegen från olika nätverk: körda lokalt på en dator, inte på worker-1.
- **Driftsättning.** `worker-deploy.yml` driftsätter workern automatiskt när något under `apps/cloud/**` når `main`, via miljön `worker-production`.
- **Äldre fel som inte är mina:** tre Postgres-testfiler som bara körs lokalt (`cloud-c1.pg`, `cloud-production.pg`, `beta-guard.pg`) har tolv röda tester redan utan mina migreringar. Misstänkt orsak för åtminstone sju: admin-funktionerna kräver sedan `20261218120000_admin_aal2.sql` en andra faktor (`aal2`) som testerna inte skickar med.

## 10. Bara i appen: ingen domän och ingen publik adress (2026-12-23)

**Beslut (Edwin, 2026-12-23):** ett hostat projekt ska inte ligga på nätet. Det hostas för att projektets medlemmar ska se det inne i 0rqestra, tills vidare bara i Dev.
Därmed faller domänen, Cloudflare och öppningen av port 443 (avsnitt 3 och 6) bort för Dev. Inget köps.

**Lösning (byggd som kod, inte driftsatt):**

```
appens fönster -> dörr på 127.0.0.1 -> tunnel -> Live-servern (/v1/hosting) <- tunnel <- hostingworkern -> gatewayen -> projektets container
```

- **Reläet** (`apps/live-server/src/hosting-relay.ts`): appen och workern ansluter båda utåt till Dev:s Live-server och möts där. Workern öppnar ingen port. Reläet kontrollerar med
  Supabase vem som ansluter och för sedan vidare byte utan att läsa dem. Det startar bara i miljön `dev`; Commercials Live-server har inte sökvägen.
- **Tunneln** (`apps/desktop/src/main/hosting/tunnel.ts`): många förbindelser över en, med ett fönster på 256 KB per ström så att en långsam sida aldrig fyller någons minne. HTTP/2 valdes bort:
  Electron 44:s version skickar fel byte när ett svar skrivs i flera delar (100 av 100 svar i prov, 0 av 100 i Node 24).
- **Vem som får öppna** avgör databasen (`hosting_check`) för varje begäran, precis som förut. Reläet säger vem personen är, appen säger bara vilket projekt. Den som tas bort ur projektet nekas inom några sekunder,
  även på en öppen WebSocket.
- **Workern** slår på det med en rad i sin inställningsfil: `ORQ_HOSTING_RELAY=wss://<Dev:s Live-server>/v1/hosting` (finns i `worker-dev.env.example`). Då rapporterar den ingen adress, så det finns ingen länk att
  dela. Utan raden är allt som förut. `verify-hosting.sh --after-start` kontrollerar att workern är ansluten.
- **Appen** (bara Orqestra Dev) öppnar projektet i ett eget fönster (`apps/desktop/src/main/hosting/hosted-windows.ts`). Fönstret når projektet genom en dörr på 127.0.0.1 (`door.ts`) som bara det fönstret har nyckeln
  till. Share och Copy link visas inte, för det finns ingen adress att ge bort.
- **Sidan är projektets egen kod**, ofta skriven av en annan medlems agenter. Därför är fönstret en webbläsare och inget mer: sandlåda, ingen koppling till appen, inga behörigheter till mikrofon, kamera, plats eller
  urklippets innehåll. Det kan läsa https-adresser på nätet men inget på datorn eller i dess nätverk, och det kan inte gå vidare till en annan sida. Fönstret stängs när personen loggar ut.

**Gränser i reläet:** 40 appar samtidigt, 4 per person, 5 GB per dygn. Trafiken ryms i det som redan ingår i dropletarna.

**För Philip att känna till:** workerns inloggning (en token som gäller en kort tid) visas nu även för Dev:s Live-server, över TLS, eftersom servern måste fråga Supabase om den är giltig. Den loggas inte.

**Uppdelning:** (1) Live-serverns kontroll av workern, (2) reläet, (3) tunneln, (4) dörren, (5) gatewayen och workern, (6) fönstret och gränssnittet, (7) hela vägen i test.

**Ordning vid driftsättning:** PR:erna till `main` (Dev:s Live-server uppdateras då av sig själv), sedan en ny workerrelease med raden ovan, sedan en ny Dev-release av appen.

**Provat lokalt (2026-12-23, Linux):**

- `tools/lifecycle-window`: två riktiga appfönster med Electrons sandlåda på, den riktiga Live-serverns kod och workerns riktiga gateway. Kontot och bygget är påhittade. Två medlemmar öppnar samma körande spel och ser
  varandras drag. Sidan når varken appen, datorn, mikrofonen eller en annan sida, och inget annat program på datorn kommer in. Den som lämnar projektet kopplas ner. Ett stoppat projekt säger det och kommer tillbaka av sig självt.
- `apps/live-server/src/hosting.e2e.test.mjs`: hela vägen från dörren till ett spel, med HTTP och WebSocket. En utomstående nekas och en borttagen medlem kopplas ner.
- `apps/cloud/src/dev-hosting-worker.pg.test.ts`: Live-serverns fråga om workern, mot en riktig PostgreSQL.

**Inte provat ännu:** den riktiga Dev-servern med reläet, den riktiga workern med raden ovan, och två personer på olika nätverk.
