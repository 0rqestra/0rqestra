# Fjärrhosting av projekt: granskning och genomförandeplan

Status: **förslag** (2026-12-21, Edwin). Inget här är driftsatt. Inga resurser är skapade, ingen domän är köpt och ingen migration
är körd. Det som står under "Läst i koden" är läst på `main` (`9ccdf55`). Det som är provat är markerat med vad som kördes.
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
| HTTPS utan egen domän | `*.sslip.io`-namn med Let's Encrypt via Caddy används redan för Live och webben | `docs/live-server-handover.md`, `docs/driftsattning.md` |

## 2. Vad som saknas

- **Ett projekt som lever kvar.** En molnkörnings container tas bort när körningen slutar (`revokeHost`). Det finns ingen
  tjänst som håller ett projekt uppe, startar om det eller byter version.
- **Hosting Controller:** deployments, versioner, rollback, hälsokontroll, omstartspolicy, runtime-loggar.
- **Persistent routing** från projekt till intern port, med publika adresser per projekt.
- **Databas för hosting:** deployments, delningslänkar, nivåer, revision. Kräver migration (Philips godkännande).
- **Agentverktyg och gränssnitt:** Run, Stop, Restart, Deploy, Share, Copy Link, status i appen.

## 3. Fynd som ändrar uppdraget

1. **Användarkod får inte köras på den befintliga dropleten (201.79.3.175).** Den kör Live-servrar (dev och commercial), webben och
   begränsade deploynycklar. Beslutet den 15 december (`docs/driftsattning.md`) är att molnworkern får en egen droplet, eftersom
   workern kräver root och kör kod som modeller skrivit. Uppdragets egen fas 7 kräver samma sak. "Använd befintlig DigitalOcean" kan
   därför bara gälla **Dev-utveckling och tester**, inte att externa användare får köra kod där.
   **Blockerare:** den egna worker-dropleten (cirka 24 USD i månaden) är inte skapad och kräver ditt och Philips godkännande.
2. **URL utan domän: sökvägar på en och samma IP-adress ger ingen isolering.** Om alla projekt ligger på `https://<ip>/p/<id>/` delar de
   origin: ett projekt kan läsa ett annats cookies, `localStorage` och anropa dess API som en inloggad användare. Ramverk som antar att
   de ligger på `/` går dessutom sönder. Det bryter mot den princip som redan gäller för förhandsvisningar (egen origin per
   förhandsvisning). Portar per projekt hjälper inte, eftersom cookies delas mellan portar på samma värd, och du vill inte öppna
   enskilda portar publikt.
3. **Förslag för URL-struktur (inte beslutat): en värd per projekt på `sslip.io`,** `<projekt>.<ip-med-bindestreck>.sslip.io`. Samma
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

1. **Worker-droplet** (cirka 24 USD/mån): kör vi Dev-hosting på den, eller väntar vi? Utan den kan H8 inte genomföras.
2. **URL-läge:** `sslip.io` per projekt för Dev, med egen domän senare. Godkänner du?
3. **Starkare isolering:** gVisor är provat i en testcontainer men inte på en riktig droplet. Ska kunna köras innan externa användare släpps in.

## 7. Ej granskat eller ej verifierat

- Jag har **inte** läst GitHub-förmedlaren (`apps/desktop/src/main/github`), Friends-systemet eller Manager Bridge i detalj, bara deras plats i koden.
- Jag har inte provat något mot DigitalOcean, Supabase eller en riktig droplet (ingen åtkomst härifrån).
- Docker-klienten finns i den här sessionen. Att en Docker-daemon kör har jag inte verifierat.
- Det andra utvecklare arbetar med lokalt och inte pushat kan jag inte se.
