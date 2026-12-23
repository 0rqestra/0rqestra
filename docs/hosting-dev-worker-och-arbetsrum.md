# Hosting: Dev-worker och filer från det delade arbetsrummet

Status: **delvis byggt; två migrationer tillämpade på Dev, inget annat driftsatt** (2026-12-22, Edwin). Det här dokumentet skiljer det som är **verifierat** (jag har sett det själv,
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
   Ligger appen i en egen mapp i projektet planeras, byggs och läggs bara den mappen ut. Fönstret skickar mappens namn med begäran, och samma sak går att
   skriva i projektets `orqestra.json`: `{"root": "shop"}`. Det kräver en worker som är byggd efter `b4424f7`; den som är installerad på Dev 2026-12-23
   bortser från inställningen och läser projektets översta mapp.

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
- Migrationen `20261222100000_hosting_workspace.sql` är **tillämpad på Dev** (2026-12-22, Edwin godkände och sa att Philip också gjort det; jag har inte sett Philips godkännande själv) och **inte på Commercial**. Mot riktiga Dev har jag provat den i en transaktion som rullades tillbaka (inga testdata kvar): claim ger delat projekt och vem som bad, biljetten godtas av `check_workspace_ticket` för rätt server och nekas för en annan, fel worker, en person och anonym nekas, en begärande som blivit läsare eller stängts ute nekas.

## 4. Status per funktion

| Funktion | Status |
|---|---|
| Hosting Controller, gateway, WebSocket, routing | Implementerad, lokalt verifierad (fakedocker och riktiga processer). **Inte på riktig server.** |
| Filer från arbetsrummet till workern | Implementerad, lokalt verifierad mot den riktiga workspace-serverkoden. **Inte på riktig server.** |
| Biljettfunktionen i databasen | Implementerad, lokalt verifierad (sex tester, sex medvetna fel fångade) och **verifierad mot riktiga Dev** i en återrullad transaktion. Tillämpad på Dev, inte på Commercial. Aldrig anropad av en riktig worker. |
| Dev-worker | **Blockerad:** beslut om isolering (samma maskin) och en begränsad Dev-roll (Philip). |
| `hosting-open` i Dev | Implementerad, lokalt verifierad. **Inte driftsatt.** |
| Caddy, brandvägg, gVisor, paketspegel på servern | **Ej testat** (ingen serverkoppling härifrån). `verify-hosting.sh` är skriven men inte körd. |
| Deploy från början till slut | **Ej testat på riktig server.** |
| Öppna från flera datorer och nätverk, Test A–H | **Ej verifierat.** Körda lokalt på en dator. |
| Flygspelet | **Ej testat:** jag har inte sett något projekt med det namnet. |

## 5. Begränsad Dev-roll och Dev-worker på `orqestra-worker-1` (beslut: ingen ny droplet, ingen full nyckel)

**Beslutat av Edwin:** inga nya droplets, ingen uppgradering, 0 USD, ingen Dev-nyckel med full databasåtkomst, en begränsad roll förbereds med
Philip, och en separat Dev-process på `orqestra-worker-1` utvärderas.

**Byggt som förslag, lokalt provat, EJ tillämpat och EJ installerat:**
- `supabase/migrations/20261222110000_dev_hosting_worker.sql` (bara Dev, med återställning i `supabase/deploy/`). Samma principer som Commercials
  `cloud_worker`: rollen `hosting_worker` får köra exakt fem funktioner (`hosting_claim`, `_finish`, `_report`, `_check`, `_workspace_ticket`) och
  ingenting annat, ingen tabell, ingen användning av schemana `private` eller `auth`. Workern är en registrerad Auth-användare (aldrig en person)
  med slutdatum, och dess token får rollen av en åtkomsthook. Den som inte är registrerad, har gått ut eller är återkallad får ingenting, och en
  gammal token slutar fungera direkt. `admin_hosting_worker_register` och `_revoke` kan bara köras med service-rollen, och en återkallning stänger
  även det workern höll.
- **Verifierat lokalt (PostgreSQL 16, inte Supabase):** 8 tester. Jag bröt sju kontroller i migrationen en i taget, och en åttonde som inte fångades
  fick ett eget test (schemaanvändningen); alla fångas nu.
- **Verifierat mot riktiga Dev, bara läsning:** på Dev kan PUBLIC (alltså även den nya rollen) köra **0** funktioner i `public`, har **0**
  tabellrättigheter och ingen användning av `private`. Rollen ärver alltså ingenting. Dev har ingen åtkomsthook och inga worker-roller i dag.
- **Philip måste göra** (inget av det kan jag göra eller ska jag göra): skapa worker-användaren i Auth (eget konto, långt slumpmässigt lösenord som
  bara ligger på maskinen), tillämpa migrationen, registrera workern, slå på hooken (*Authentication, Hooks, Customize Access Token*). Dev har bara
  plats för en sådan hook.
- **Dev-processen:** `apps/cloud/deploy/orqestra-worker-dev.service` och `worker-dev.env.example`, och ett nytt läge `ORQ_MODE=hosting` i workern.
  I det läget görs ingen molnkörning, ingen förhandsvisning och ingen GitHub, token måste ha rollen `hosting_worker`, och `--check-auth` provar att allt
  annat nekas utan att ta något ärende. Allt som en Dev-worker gör märks med sitt id, så att den aldrig städar, listar eller rör Commercial-workerns
  containrar eller nät (jag hittade att städningen annars tog **alla** hostingcontainrar på maskinen; rättat och provat).
- **Separat:** miljöfil, id, arbetsmapp, egress- och mirror-portar (3138 och 3139), gateway-port (8831), tillståndsmapp, loggnamn, databas
  (kön ligger i Dev-databasen, Commercials i Commercial) och ett eget minnes- och CPU-tak för själva processen (`MemoryMax=512M`, `CPUQuota=50%`).
  Projektens egna containrar begränsas av Docker en och en, inte av enheten.
- **Delas med Commercial-workern, och det går inte att komma ifrån på en maskin:** kärnan, Docker-daemonen, gVisor, minnet och disken. Det betyder
  att en flykt ur en container kan nå båda. Jag har **inte** verifierat gVisor-isolering eller att de två workrarnas brandväggsregler (iptables)
  inte krockar, för ingen av dem går att köra härifrån. **Dev-workern ska inte startas förrän Philip har kört `verify-server.sh` och
  `verify-hosting.sh` på maskinen.**

## 6. Mätningar på servrarna

**Inte gjort, blockerat.** Det finns ingen dator ansluten till sessionen och ingen SSH från den här miljön. Den enda godkända, läsande vägen är
arbetsflödet `Deploy cloud worker` med åtgärden `status` (nyckeln kan bara köra `deploy`, `rollback`, `status` och `verify`). Jag startade den
(körning 51044990329), men den **väntar på godkännande** i miljön `worker-production`, och det godkännandet är ditt eller Philips. Utan det har jag
inga mått på CPU, minne, disk, Docker eller trafik. Därför börjar gränserna på det lägsta: ett samtidigt Dev-projekt och en samtidig build, och de
höjs inte förrän belastningsprov på maskinen visar att det är säkert.

## 7. Hemligheter per projekt

**Byggt och verifierat** (migrationen `20261222120000_hosting_secrets.sql`, **tillämpad på Dev** 2026-12-22, inte på Commercial). Supabase Vault
(`supabase_vault` 0.3.2) finns på Dev och återanvänds, så värden krypteras vid lagring utan någon ny tjänst, och Dev och Commercial har varsitt Vault.

- **Lagring:** värdet ligger bara i Vault. Tabellen `hosting_secrets` har namn, version och vem som ändrade, och *ingen roll har läsrätt på den*. Ett
  värde kan sättas, bytas och tas bort av ägaren eller en redaktör av det delade projektet, men kan aldrig läsas tillbaka av någon person.
- **Workern** får värdena för ett projekt den själv har kört (`hosting_secrets_for_project`) och frågar på nytt vid varje start, så ett ändrat eller
  borttaget värde gäller vid nästa start. De hålls i minnet, skrivs aldrig till disk eller tillståndsfil, och går till containern som `-e NAMN` med
  värdet i dockers egen miljö, **aldrig i en kommandorad**. Bygget får aldrig hemligheter (det kör tredjepartsskript).
- **Läckor:** allt projektet skriver ut, status, händelser, kraschlogg och fel scrubbas på värdena. `.env` följer aldrig med arbetsrummet (det vägrar redan).
  Namn som ändrar hur workern eller lådan beter sig (`PATH`, `NODE_OPTIONS`, `LD_*`, `*_PROXY`, `NPM_CONFIG_*`, `ORQ_*`, `DOCKER_*`) vägras både av
  databasen och av workern.
- **Gränssnittet:** en Secrets-panel under hostingraden (namn, lösenordsruta som töms direkt, lista med namn, ta bort). Värdet passerar fönstret en gång.
- **Verifierat mot riktiga Dev (Vault 0.3.2), i en återrullad transaktion:** värdet lagras krypterat och inte i klartext; ingen person, läsare eller
  worker-roll kan läsa Vaults tabell eller vy, eller tabellen; workern får värdet först efter att ha tagit en begäran, inte som en annan worker; revisionen
  har namn men aldrig värden; Vault-raden försvinner när hemligheten tas bort.
- **Verifierat mot riktiga Docker lokalt:** värdet når projektet som miljö, finns i inget argument till docker och inte i `docker inspect` av kommandot,
  loggen scrubbas, och efter att minnesgränsen dödat projektet startar det om med hemligheterna hämtade på nytt.
- **Inte provat:** en riktig worker som läser hemligheter från Dev, och Commercial.
- **Kvar att veta:** en container-ägare med root på maskinen kan läsa miljön med `docker inspect`. Det är den som redan äger maskinen.

## 8. Status-flöde för serveråtkomst (skrivskyddat)

**Förberett, inte installerat.** `.github/workflows/worker-status.yml` startas bara för hand och kan bara köra `status` och `metrics`. Det har en egen nyckel,
en egen GitHub-miljö (`worker-status`) och en egen användare på maskinen (`orqworker-status`); deploy-nyckeln och `worker-production` kan inte nås därifrån.
Nyckeln har ett tvingat kommando (`orqestra-worker-status-ssh`) som godtar exakt de två orden och inget annat, och en insamlare (`orqestra-worker-status-run`)
som bara läser: startar, stoppar, tar bort och ändrar ingenting, läser ingen inställningsfil i `/etc/orqestra` och ingen containers miljö, och skriver ut
inga hemligheter. Installationen (`setup-status.sh`, en nyckel Philip gör) rör inte deploy-nyckeln, workern eller Docker.
**Provat lokalt** (6 tester, fem medvetna fel fångade): att kommandot nekar allt annat (även radbrytningar och skalknep), att insamlaren bara anropar
läskommandon, att sudo-regeln och sshd-regeln är så smala som de ska, och att arbetsflödet inte kan deployas, inte når produktionsmiljön eller deploy-nyckeln
och inte använder någon tredjepartsåtgärd. **Inte körd mot en maskin.** Det kräver Philips installation och att miljön `worker-status` får sina hemligheter.

## 9. TLS utan egen domän

**Slutsatser av sökningen (källor längst ned), inte provat på servern:**
- Let's Encrypt gav **certifikat för IP-adresser** och **6-dagarscertifikat** allmän tillgänglighet i januari 2026. IP-certifikat måste använda profilen
  `shortlived` (cirka 160 timmar), så klienten måste be om den, och förnyelsen är automatisk. Caddy stöder profilvalet och IP-identiteter i nyare
  versioner, men jag har inte kunnat bekräfta från vilken version, och ett tidigt ärende rapporterade ett fel som troligen är rättat. **Vilken Caddy-version
  som körs på worker-1 vet jag inte**; `verify-hosting.sh` skriver nu ut den.
- **Ett IP-certifikat räcker inte för isolerade webbursprung.** Det gäller adressen, inte namn under den. Alla projekt på `https://<ip>:<port>` har olika
  ursprung (port ingår), men *kakor delas mellan portar*, så ett projekt skulle få ett annat projekts kakor. Det bryter isoleringen mellan projekt och är
  därför **inte** lösningen.
- **Det som isolerar är ett eget värdnamn per projekt** (`<namn>.<ip-med-bindestreck>.sslip.io`, redan stött av koden). Det kräver ett certifikat per namn
  (inget jokertecken utan DNS-utmaning). Let's Encrypt tillåter 50 certifikat per registrerad domän och sju dagar. **Om `sslip.io` räknas som en delad
  registrerad domän är jag inte säker på** (jag fann inget som visar att den står i Public Suffix List), och då delar alla sslip.io-användare den kvoten.
  Det avgör om lösningen duger för fler än ett fåtal projekt.
- **Så avgörs det utan kostnad och utan att bryta något:** på maskinen, ett Caddy-block mot Let's Encrypts *staging* (`acme_ca https://acme-staging-v02.api.letsencrypt.org/directory`)
  för ett sslip.io-namn: det visar om Caddy-versionen duger, om TLS-ALPN på 443 når fram och om förnyelsen går, utan att röra de riktiga kvoterna.
- **Ingen TLS- eller inloggningskontroll kringgås.** Utan fungerande TLS startar hosting inte på `https`, och grants och kakor kräver `https`. HTTP-bara är inte ett alternativ.
- **WSS:** går över samma certifikat; gatewayen har WebSocket-stöd provat lokalt, inte genom Caddy.

Källor: [Let's Encrypt: 6day and IP general availability (2026-01-15)](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability.html),
[Caddy: Automatic HTTPS](https://caddyserver.com/docs/automatic-https), [Let's Encrypt: Rate Limits](https://letsencrypt.org/docs/rate-limits/).


## 11. Hostingraden: Open Files, Build log och Runtime log

**Byggt och verifierat så långt det går utan en riktig server** (PR ovanpå #298). Raden visar nu det som är tillgängligt för rollen och läget:
**Open Files**, **Local/Remote**, **Run/Stop/Restart**, **Deploy / Redeploy**, **Previous version**, **Build log**, **Runtime log**, **Secrets**, **Share**,
**Copy link** och **Open App**, plus statusraden.

- **Open Files** öppnar det delade projektets egen filvy (samma dialog som projektets rubrik, `LiveDialog`), med projektets id och samma behörigheter som
  resten av appen. Den visar aldrig en lokal mapp och gör ingen egen kopia. Den finns för varje medlem av ett delat projekt, i vilket läge hostingen än är
  (inte deployad, misslyckad, stoppad), för ett delat appnod. Laddning, tomt projekt ("No files shared yet"), otillgänglig server och ett projekt utan åtkomst
  visas av filvyn själv. **Viktigt att veta:** filvyn är Live-vyn, som visar *byggarens* filer som de ändras. Det som deployas läses av workern från
  arbetsrummet (workspace-servern). Det är samma projekt men inte samma lagring, och jag har inte kunnat visa att de alltid innehåller samma filer.
- **Build log och Runtime log är två skilda källor.** Workern sparar varje bygges log under sitt försöksnummer (de fem senaste, högst 14 dagar) och de sista
  raderna som den körande appen skriver (en rad, ersätts när den skriver, högst var tionde sekund och bara när den ändrats). Båda tvättas på projektets
  hemligheter i workern innan de sparas. Raderna begränsas ytterligare i databasen (200 rader, 400 tecken, 24 000 byte, utan styrtecken) och i fönstret.
  Bygglogg-panelen visar senaste bygget och låter dig välja tidigare; runtime-panelen uppdateras var tredje sekund medan den är öppen och säger tydligt när
  inget kör ("Nothing runs yet. Deploy the project first." och liknande, per läge).
- **Vem som ser loggarna:** ägaren och redaktörerna av det delade projektet. Inte läsare, inte utomstående och aldrig ett annat projekts medlemmar (policyn
  är per hostat projekt). Ändrar någon sin roll eller lämnar projektet slutar nästa läsning fungera direkt (radnivåskyddet läses vid varje fråga).
- **Migrationen `20261222130000_hosting_logs.sql`** är **tillämpad på Dev** (inte på Commercial) och verifierad mot riktiga Dev i en återrullad transaktion:
  redaktören ser båda loggarna, läsaren ingen, ett annat teams ägare bara sin egen, ingen person eller anonym kan skriva eller anropa funktionen, och en annan
  worker än den som kört projektet nekas.
- **Verifierat:** 7 Postgres-tester (sju medvetna fel fångade), 7 klienttester, 7 modelltester, 2 tester i tjänsten, 1 i controllern, och en **riktig
  rendering** av den riktiga `HostingBar.jsx` med appens egen CSS i Chromium (`tools/hosting-render`): en redaktör, en läsare, ett misslyckat deploy,
  inget deployat och en logg som inte kan läsas, med klick på Open Files, Build log (och att välja ett tidigare bygge), Runtime log och Secrets, utan
  ett enda fel i sidan. **Det är inte ett Electron-fönster** och inte mot en riktig worker.

## 12. Open Files och Deploy: samma filer, samma version (kartläggning och åtgärd)

Status: **kartlagt i koden och mot Dev (skrivskyddat)**. Åtgärden är **tillämpad på Dev** (`20261222140000` och `20261222150000`, 2026-12-22, på Edwins uppdrag; inte på Commercial) och provad där som de riktiga rollerna i återrullade
transaktioner (`docs/hosting-verifieringsrapport.md`). Ingen worker finns, och inget är provat mot en riktig worker eller genom Storage-API:t. Det som är läst är läst i koden (filer angivna); det som är provat är provat i lokal PostgreSQL 16 och i testerna, inte i Supabase.

**Var filerna finns.** I ett Cloud-arbetsrum (`project_workspaces.kind = 'managed'`) är filerna rader i `workspace_files` (sökväg, SHA-256, storlek) och innehållen ligger i Storage,
bucketen `workspaces`, under `<projekt>/blobs/<sha256>` och ändras aldrig. Varje ändring får ett löpnummer (`workspace_heads.seq`, händelserna i `workspace_events`). På Dev är
alla 11 arbetsrum av den typen, inga ligger på en arbetsrumsserver. Varje dator har dessutom en speglad mapp (`<data>/files`), och byggaren har sin egen arbetsmapp som en bro
kopierar in i spegeln (`live-service.ts`, `bridge`). Den lokala mappen och spegeln är *kopior*; arbetsrummet är sanningen.

| Fråga | Svar | Källa |
|---|---|---|
| Vad visar Open Files? | Live-vyn läser **ändringsloggen** (`workspace_changes`) och hämtar ett innehåll först när det öppnas, via dess SHA-256. Den visar alltså arbetsrummets filer, inte byggarens mapp. | `live-feed.ts`, `live-service.ts` |
| Vilken version får en deploy? | Idag: ingen på Dev. Biljetten (`20261222100000`) gäller en arbetsrumsserver, och en Cloud-workspace har ingen. En deploy av ett delat projekt kunde därför inte läsa några filer. | `hosting-workspace-managed.pg.test.ts` |
| Hur får andra medlemmar uppdateringar? | Servern skickar `workspace_changed`, och varje dators synkmotor hämtar ändringarna. | `workspace-sync.ts` |
| Samtidiga ändringar | Samma regel som all synk: ändras en fil på båda sidor sparas båda versionerna som en konflikt och ingen skrivs över. En ändring på en gammal version avvisas av databasen. | `workspace-sync.ts`, `commit_workspace_file` |
| Ägaren offline | Inget i filläsningen behöver ägarens dator: filerna ligger i databasen och Storage. | provat i `hosting-workspace-managed.pg.test.ts` |

**Skillnaden som fanns.** Open Files och en deploy läste olika saker, och på Dev kunde en deploy inte läsa något alls. Inget i vyn sa heller vilken version som deployades.

**Åtgärd (förslag, ingen ny källa till koden):**
- **`hosting_workspace_open`** (`20261222140000`): en funktion som för ett Cloud-arbetsrum svarar med fillistan **och** arbetsrumsversionen i *ett* uttalande, så att listan och versionen är samma
  ögonblick. Samma regler som biljetten: bara en deploy som workern håller just nu, bara för den som bad om den och som fortfarande är redaktör och inte avstängd från arbetsrummet, bara ett
  färdigt arbetsrum. Ett projekt på en arbetsrumsserver får sin biljett som förut. Workern får läsa ett lagrat innehåll i Storage bara medan den håller en deploy av just det projektet, och
  inget annat (en policy per roll). **Det ger Dev-rollen en tabellrättighet, `SELECT` på `storage.objects`, begränsad av den policyn.** Det är en uttrycklig lättnad av regeln "ingen
  tabellrättighet alls" (testet säger nu exakt det), och den behöver Philips granskning.
- **Workern** läser varje innehåll på dess SHA-256, kontrollerar hash och storlek en gång till, vägrar sökvägar som lämnar mappen, tar inte med hemligheter eller beroendemappar, och
  börjar om med en ny lista (högst tre gånger) om ett innehåll har tagits bort. Versionen står i bygglogg och status (`workspaceVersion`) och finns kvar efter en omstart och efter en rollback.
- **Raden i appen** jämför versionen som kör med den som den här datorn har läst, och säger det: "Built from the current files", "the files are at N now, redeploy to update" eller
  "this computer has read up to N". Den varnar också för ändringar på den här datorn som inte är i arbetsrummet än (en deploy tar inte med dem) och för filer som ändrats på båda sidor
  (en deploy använder arbetsrummets version). **Begränsning:** antalet osända ändringar kommer från synkmotorn och räknas först vid dess nästa varv, så en ändring som gjordes för några sekunder
  sedan syns inte än. Det går inte att deploya "tyst" en annan version: versionen står alltid i loggen.

**Inte verifierat:** att en riktig worker läser Storage med sin token (policyn är provad som rollen i PostgreSQL, inte genom Supabase Storage-API:t), att Open Files och en deploy visar samma
filer hos två riktiga användare, och allt som kräver en server.

## 13. Det som återstår, och varför

| Del | Läge |
|---|---|
| Tillämpa Dev-rollen, skapa worker-användare, slå på hook | Väntar på Philip |
| Starta Dev-workern och köra `--check-auth`, `verify-server.sh`, `verify-hosting.sh` | Blockerat av ovan, och av att `status`-körningen väntar på godkännande |
| Caddy, brandvägg, riktig gVisor, paketspegel, dependency-installation | Ej testat (ingen serverkoppling). Status-flödet i 8 är förberett för att kunna mäta, inte för att åtgärda. |
| TLS utan egen domän | **Öppet beslut.** `sslip.io` ger namn men inget eget certifikat, och Let's Encrypt begränsar certifikat för `sslip.io` gemensamt. Jag kringgår inte TLS eller inloggning för att få det att fungera. |
| `hosting-open` i Dev | Funktionen är byggd; den kräver hemligheter och att Philip driftsätter den |
| Hemligheter per projekt | Byggt, tillämpad på Dev, verifierad mot riktiga Dev och riktiga Docker (se 7). Inte provat med en riktig worker. |
| Riktiga Docker-tester | **Tillagda och körda lokalt** (7 tester, `docker.real.test.ts`; körs också i CI-jobbet Docker). Gäller Docker, inte gVisor eller servern. |
| Test A–H på riktig infrastruktur, Flygspelet, flera nätverk | Ej verifierat. Jag har inte sett något projekt som heter Flygspelet. |
