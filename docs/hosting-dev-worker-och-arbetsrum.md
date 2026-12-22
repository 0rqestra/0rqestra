# Hosting: Dev-worker och filer från det delade arbetsrummet

Status: **delvis byggt, inget driftsatt** (2026-12-22, Edwin). Det här dokumentet skiljer det som är **verifierat** (jag har sett det själv,
med datum och källa) från **förslag** och från det som **inte är provat**. Kostnaden för det här arbetet är **0 USD**: inga droplets,
databaser, domäner eller betaltjänster har skapats eller ändrats, och Commercial är orört.

## 1. Befintlig infrastruktur

**Verifierat** (DigitalOceans API, läst 2026-12-22, bara läsning):

| | Live-droplet | Worker-droplet |
|---|---|---|
| Namn | `ubuntu-s-2vcpu-4gb-120gb-intel-fra1` | `orqestra-worker-1` |
| Storlek | 2 vCPU, 4 GB, 120 GB disk | 2 vCPU, 4 GB, 80 GB disk |
| Pris per månad | 32 USD (plus säkerhetskopior, pris syns inte i API:t) | 24 USD |
| Region, IP | Frankfurt 1, 201.79.3.175 | Frankfurt 1, 161.35.194.152 |
| Skapad | 2026-11-01 | 2026-12-17 |
| Tjänster (ur repot, **inte sett på servern**) | Live-servrarna (Dev och Commercial) och webben | Molnworkern (avstängd för körningar enligt driftloggen) |

Två droplets, 56 USD i månaden plus säkerhetskopior. **Ingen ny droplet och ingen storleksändring föreslås.**

**Inte mätt:** CPU, minne, disk och nätverkstrafik just nu. API:t för mätvärden (Insights) gav inga användbara serier, och kontosaldot
nekades (403). Jag gissar inte. Det som kan mätas på servrarna med läskommandon står i `docs/hosting-plan.md`, avsnitt 8. Supabase-användning
är inte mätt heller.

## 2. Varför workern sitter på Commercial, och en Dev-worker

**Verifierat i repot:** molnkörningarnas register och workerns databasroll (`cloud_worker`, migrationerna `cloud_runs`, `cloud_c1` och
`cloud_production`) är deklarerade bara för Commercial i `supabase/migration-environments.json`. Workern loggar in med en egen roll som bara
finns där, och `worker.env` pekar på Commercials URL. Dev har ingen sådan roll, och därför ingen worker. Inget av detta ändrades.

**Förslag (inte byggt, inte beslutat): en andra workerprocess på `orqestra-worker-1`, inte en ny droplet.**
- Egen systemd-enhet (`orqestra-worker-dev.service`) av samma release, men med egen `EnvironmentFile` (`/etc/orqestra/worker-dev.env`,
  chmod 600), eget tillståndsmapp (`ORQ_WORK_ROOT`), eget Docker-namnprefix, egen gateway-port och eget Caddy-block. Delar **inga**
  inloggningsuppgifter med Commercial-workern.
- Dev-workern gör bara hosting. Molnkörningar mot Dev-databasen ska vara avstängda (det finns **ingen sådan inställning i koden ännu**, den
  behövs).
- **Credentials är beslutet som blockerar:** Dev har ingen begränsad worker-roll. Alternativen är (a) en Dev-nyckel med full åtkomst, vilket
  jag avråder från, eller (b) en migration som ger Dev en roll som bara får köra de hostingfunktioner som behövs, med samma inloggningsmetod som
  Commercial. (b) är Philips område (auth och databas) och kräver hans godkännande. Jag har inte byggt den.
- **Ärlig säkerhetsbedömning:** två workerprocesser på samma maskin delar kärna, Docker-daemon och 4 GB minne. gVisor och egna interna nät
  minskar risken, men en flykt ur en container skulle nå båda. Det är en lägre isolering än en separat maskin, och det beslutet är ditt och
  Philips. Minne är den knappa resursen: förslaget är högst 2 GB för all hosting tillsammans, vilket ger ungefär tre projekt på 512 MB
  (min uppskattning, inte ett mått).

## 3. Filer från det delade arbetsrummet till hosting-workern

**Byggt, provat lokalt, inte driftsatt.** Det delade projektets filer ligger på workspace-servern (Live), och bara en medlems egen biljett
släpper in. Workern får därför en biljett i den begärandes namn, i stället för att få en kopia av filerna eller en ny källa:

1. En redaktör trycker Deploy. `hosting_request_shared` köar begäran (en i taget per projekt).
2. Workern tar begäran. `hosting_claim` säger nu även vilket delat projekt det gäller och vem som bad.
3. Workern ber om en biljett (`hosting_workspace_ticket`). Databasen ger den bara för **en deploy som just den här workern håller just nu**,
   bara åt personen som bad, bara medan hen fortfarande är redaktör och inte avstängd från arbetsrummet, bara för det projektets
   workspace-server, i tio minuter. Biljetten sparas aldrig i begäran.
4. Workern läser filerna med den (`workspace-source.ts`): arbetsrummets version, filförteckningen med SHA-256, varje fil, versionen igen. Ändras
   versionen under tiden börjar kopian om (tre försök). Varje fil kontrolleras mot sin SHA-256 och serverns ETag, och skrivs bara i deployens
   egen mapp. Misslyckas något, deployas ingenting, och den version som redan körs fortsätter (controllerns rollback).
5. Därefter som förut: installation i byggboxen, bygge, start, hälsokontroll, adress.

**Skydd som är provade:** sökvägar som lämnar mappen, absoluta, dubbla eller med `\`; fil som inte är det förteckningen sa; biljett för
fel projekt; avslutad åtkomst; arbetsrumsadress som inte är HTTPS på port 443; adresser som pekar in i det privata nätet (provat även när ett
vanligt namn slås upp till en intern adress); för stort projekt innan någon fil läses; `.env`, nycklar, `node_modules`, `.git` och appens
egna mappar följer aldrig med, även om en server listade dem.

**Inte löst:**
- **Hemligheter per projekt** (miljövariabler) finns inte. Arbetsrummet lagrar aldrig `.env`, så ett projekt som behöver en hemlighet
  kan inte få den ännu.
- Biljetten ger läsning av projektet i tio minuter åt den som bad. Den kan inte användas till annat, men den är ett bärarbevis under den tiden.
- **Inte provat mot Philips riktiga Live-server**, bara mot den riktiga serverkoden i ett test. Jag vet inte vilka projekt i Dev som har ett
  arbetsrum (`project_workspaces`).
- Migrationen `20261222100000_hosting_workspace.sql` är **ett förslag, inte tillämpad** någonstans.

## 4. Status per funktion

| Funktion | Status |
|---|---|
| Hosting Controller, gateway, WebSocket, routing | Implementerad, lokalt verifierad (fakedocker och riktiga processer). **Inte på riktig server.** |
| Filer från arbetsrummet till workern | Implementerad, lokalt verifierad mot den riktiga workspace-serverkoden. **Inte på riktig server.** |
| Biljettfunktionen i databasen | Implementerad, lokalt verifierad (lokal PostgreSQL, sex tester, sex medvetna fel fångade). **Inte tillämpad.** |
| Dev-worker | **Blockerad:** beslut om isolering (samma maskin) och en begränsad Dev-roll (Philip). |
| `hosting-open` i Dev | Implementerad, lokalt verifierad. **Inte driftsatt.** |
| Caddy, brandvägg, gVisor, paketspegel på servern | **Ej testat** (ingen serverkoppling härifrån). `verify-hosting.sh` är skriven men inte körd. |
| Deploy från början till slut | **Ej testat på riktig server.** |
| Öppna från flera datorer och nätverk, Test A–H | **Ej verifierat.** Körda lokalt på en dator. |
| Flygspelet | **Ej testat:** jag har inte sett något projekt med det namnet. |
