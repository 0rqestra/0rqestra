# Molnproduktion: från testmiljö till en privat molnprodukt

Status 14 december 2026: **förberett och provat lokalt, inte driftsatt.** Ingen droplet, domän, nyckel eller betald
resurs är skapad. Ingen migrering är körd mot Dev eller Commercial. Ingen riktig AI-körning i molnet är gjord. Allt nedan
som kräver pengar, konton eller produktionsdata väntar på Philips godkännande (sista avsnittet).

Körplanen för driftsättningen, steg för steg: [driftsattning.md](https://github.com/SEASTICK/0rqestra-ops/blob/main/docs/driftsattning.md).

Bakgrund: [molnkorning.md](molnkorning.md) (hur molnkörningen fungerar) och [apps/cloud/deploy/](../apps/cloud/deploy/README.md)
(filerna för servern).

## 1. Ordningen när molnet slås på

Gör stegen i den här ordningen. Varje steg går att stanna efter.

| # | Steg | Vem | Kostar |
|---|---|---|---|
| 1 | Kontrollera vilka migreringar Commercial har (frågan i avsnitt 2) | Philip | – |
| 2 | Driftsätt den nya `ai-gateway` (den förstår `run_busy`). Den fungerar med och utan migreringarna nedan | Philip | – |
| 3 | Kör SQL-blocken för molnet i ordning (avsnitt 2) | Philip | – |
| 4 | Lägg in Philip och Edwin som testare. Molnet är avstängt tills `cloud_settings.enabled` sätts på | Philip | – |
| 5 | Skapa dropleten (avsnitt 3), kör `verify-server.sh` | Philip | droplet |
| 6 | Skapa workerns konto, registrera det och slå på hooken (avsnitt 4), driftsätt workern med `deploy.sh` | Philip | – |
| 7 | Förhandsvisningar: domän, DNS och TLS (avsnitt 5), funktionen `cloud-preview` och dess två hemligheter | Philip | domän |
| 8 | Slå på molnet med en låg testbudget och kör testplanen (avsnitt 8) | Philip och Claude | AI-budget |

Stegen 2 och 3 i fel ordning är inte farliga, men med en gammal gateway och den nya databasen visas "Not enough
Orqestra AI left" i stället för att agenten väntar, när flera agenter arbetar samtidigt.

## 2. Migreringarna i Commercial

Commercial ska ha alla migreringar som `supabase/migration-environments.json` listar för `commercial`, i versionsordning.
De som byggts sedan den senaste kända synkningen (6 december), med färdiga SQL-block i `supabase/deploy/`:

| Version | Fil | Bygger på |
|---|---|---|
| 20261211120000 | `commercial-20261211120000_account_sync.sql` | – |
| 20261212100000 | `commercial-20261212100000_billing_stripe.sql` | gatewayens tabeller |
| 20261213100000 | `commercial-20261213100000_beta_guard.sql` | billing |
| 20261214100000 | `commercial-20261214100000_cloud_runs.sql` | beta_guard (testare), account_sync (projekten) |
| 20261215100000 | `commercial-20261215100000_cloud_c1.sql` | cloud_runs, gatewayens run cap |
| 20261216100000 | `commercial-20261216100000_cloud_production.sql` | cloud_c1 |

**Först:** se vad som redan är kört. Frågan läser bara:

```sql
select version, name from supabase_migrations.schema_migrations where version >= '20261211000000' order by version;
```

Kör sedan bara de block som saknas, ett i taget och i ordning. Varje block är en transaktion med migreringen och raden i
historiken. Antingen går båda in eller ingenting. Ett block som redan är kört avbryts med ett fel och ändrar ingenting.

Provat lokalt: de tre molnblocken i ordning ovanpå alla andra migreringar, historiken efteråt, ett block kört två gånger
(nekas utan ändring), och avstängningen från SQL-redigeraren efteråt (PostgreSQL 16 med Supabase-ersättaren).

## 3. Servern

### Storlek: 2 vCPU och 4 GB räcker för att börja

Dokumentationen nämnde både 2 vCPU/4 GB och 4 vCPU/8 GB. Det som faktiskt bestämmer storleken:

- **En worker gör en körning åt gången** (`worker.ts`), och `cloud_settings.max_concurrent` är 1 från början.
- En körning får som standard **1 CPU, 1 GB minne, 256 MB minnesbaserad /tmp och 1 GB egen disk** (`limits.ts`).
- Runt körningen behövs ungefär 1–1,5 GB: workern (Node), Docker, gVisor och systemet.
- **Taket följer nu maskinen** (`ceilingFor`). En körning får aldrig mer CPU än maskinen har, och inte mer minne än
  maskinen har minus 1,5 GB. På 4 GB blir taket cirka 2,4 GB för en körning, även om någon ber om mer.

| Maskin | Räcker till | När |
|---|---|---|
| **2 vCPU / 4 GB / 80 GB disk** | En körning åt gången med standardgränserna, med god marginal. En tung körning (2 CPU, 2,4 GB) får plats ensam | **Start: Philip och Edwin** |
| 4 vCPU / 8 GB / 160 GB | Två körningar samtidigt (två workers på samma maskin, `max_concurrent` 2), eller tunga byggen | När ni ofta väntar på varandra |

**Isoleringen är densamma på båda.** Varje körning har gVisor, eget nät, egen brandvägg, egen disk och egna CPU- och
minnesgränser, oavsett maskinens storlek. En större maskin ger bara fler körningar samtidigt. En droplet kan
förstoras senare, både CPU och minne, utan att något byggs om.

**Pris (kontrollera på digitaloceans prissida, den gick inte att nå härifrån).** Basic Regular 2 vCPU/4 GB: ungefär
24 USD i månaden. 4 vCPU/8 GB: ungefär 48 USD. Trafik upp till 4 TB ingår. Monitoring ingår. Backup behövs inte:
workern sparar ingenting på maskinen som inte finns i Supabase (journal, kontrollpunkter och resultat).

**Region:** samma region som Supabase-projektet eller nära den, till exempel Amsterdam eller Frankfurt, eftersom varje
steg sparar journalen och kontrollpunkten.

### Uppsättning

1. Skapa dropleten med Ubuntu 24.04, SSH-nyckel (inget lösenord) och `apps/cloud/deploy/cloud-init.yaml` som
   användardata. Slå på Monitoring.
2. Lägg in `/etc/orqestra/worker.env` (mode 600) utifrån `worker.env.example`. Token i avsnitt 4.
3. Från en dator med repot:

   ```bash
   apps/cloud/deploy/deploy.sh root@<droplet>
   ```

   Det kör molntesterna, bygger workern och kopierar den som en ny version med kontrollsumma. Det installerar också
   tjänsterna och hälsokontrollen, startar workern och väntar tills den säger att den är redo.
4. Kontrollera maskinen:

   ```bash
   ssh root@<droplet> orqestra-verify
   ```

   `verify-server.sh` prövar följande på maskinen och slutar med fel om något brister:
   - gVisor (en container ska svara med gVisors kärna, inte värdens);
   - att IPv6 är avstängt;
   - värdbrandväggen (bara SSH in, och 443 bara med förhandsvisningar), och att proxyn, spegeln och förhandsvisningens
     backend inte är öppna utåt;
   - reglerna mot metadatatjänsten och privata nät;
   - riktiga prov från gVisor-containrar: en körning når inte en annan körning, inte internet direkt och inte
     metadatatjänsten;
   - att en egen disk stoppar skrivningar vid sin gräns;
   - workerns inställningar: inloggning med eget konto, och mot Supabase att token är `cloud_worker` och inte når mer än en workers funktioner, inga AI-nycklar, ingen servicenyckel och filrättigheter.

   Kör om den efter varje ändring av maskinen.

   Provat här i en container: gVisor-provet, nätproverna (positiv kontroll, mellan körningar och ut på internet) och
   diskprovet går igenom. Brandväggs- och IPv6-kontrollerna fallerar som de ska, eftersom den här containern saknar
   ufw och reglerna. Provet mot metadatatjänsten slog larm här: utan regeln når en container adressen. Det är just det
   som reglerna i `cloud-init.yaml` stänger på dropleten.

### Driftsättning och återställning

- `deploy.sh root@<droplet>` gör en ny version (`<tid>-<commit>`) av en commit utan ändringar, aldrig av lösa filer.
- `install-release.sh` på servern kontrollerar kontrollsumman och lägger versionen i `/opt/orqestra-worker/releases/`.
  Den byter `current` atomiskt och startar om workern. Workern gör först färdigt körningen den håller på med, i högst
  15 minuter (`TimeoutStopSec`). En körning som inte hinner bli klar avbryts och fortsätter från sin journal.
- **Startar den nya versionen inte rent** (inget "ready" inom 90 sekunder, eller ett fel inom 30 sekunder efter start),
  går den tillbaka till föregående version och tar bort den trasiga.
- `deploy.sh root@<droplet> rollback` går tillbaka till versionen innan, och `status` visar historiken. De fem senaste
  versionerna som har startat sparas.
- **Maskinen förlorad:** skapa en ny droplet med samma `cloud-init.yaml`, ett nytt lösenord för workerns konto (avsnitt 4) och `deploy.sh`.
  Körningar som var igång tas över från sina journaler när deras lån går ut.

Provat här med låtsade `systemctl` och `journalctl`: installation, fel kontrollsumma (ingenting installeras), en version
som inte startar (automatiskt tillbaka, och den trasiga tas bort), rollback två steg och att de fem senaste behålls.
Inte provat på en riktig droplet.

Automatisk driftsättning från GitHub Actions är **inte** uppsatt med avsikt. En nyckel som kan driftsätta workern kan också
köra vilken kod som helst som root på maskinen. Den ska därför inte ligga i GitHub. `deploy.sh` körs från Philips eller
Edwins dator, med deras egen SSH-nyckel.

### Övervakning

- **Hälsokontrollen** (`orqestra-health.timer`, var femte minut) kontrollerar:
  - att workern kör;
  - upprepade fel, till exempel en återkallad worker eller en nekad inloggning;
  - en registrering som går ut inom 7 dagar;
  - disk och minne;
  - containrar äldre än tre timmar;
  - att gVisor och metadataregeln finns.

  Den skriver till journalen (`journalctl -t orqestra-health`). Med `ORQ_ALERT_WEBHOOK` i `/etc/orqestra/health.env`
  skickar den också problemen till en chattwebhook. **Vid 95 % full disk stoppar den workern på maskinen.**
- **I databasen:** `select public.admin_cloud_status();` visar om molnet är på, varför det stängdes av, och varje worker
  med när den senast hördes av och hur många körningar den har.
- **DigitalOcean Monitoring** (ingår): larm på CPU, minne och disk till Philips e-post.

## 4. Workerns inloggning

**Commercial signerar med asymmetriska nycklar (ES256)**, kontrollerat 14 december: projektets nyckellista har en
ES256-nyckel och användarnas tokens signeras med den. Den gamla delade JWT-hemligheten (HS256) ska därför inte användas
till något nytt. En egen token signerad med den skulle tvinga projektet att fortsätta lita på hemligheten, och vem som
helst med den kan göra sig till vilken användare som helst. Supabase avråder från den, och hemligheten går inte att
plocka ut ur det nya nyckelsystemet.

Därför loggar workern in som en vanlig Supabase-användare som är gjord bara för den:

1. **Konto:** ett eget konto i Supabase Auth per worker (Authentication → Users → Add user, med "Auto Confirm"),
   till exempel `worker-do-fra1-1@workers.orqestra.se`, och ett slumpat lösenord på minst 24 tecken som inte används någon
   annanstans (`openssl rand -base64 33`). Lösenordet skrivs bara in i Supabase och i `worker.env` på servern.
2. **Registrering** i SQL-redigeraren. Funktionen vägrar administratörer och konton som har krediter eller körningar:

   ```sql
   select public.admin_cloud_worker_register('do-fra1-1', 'worker-do-fra1-1@workers.orqestra.se', 30);
   ```

3. **Hooken:** Authentication → Hooks → Customize Access Token (JWT) Claims → Postgres → `public.cloud_access_token_hook`.
   Den ger en registrerad, giltig workers token rollen `cloud_worker`, workerns id och slutdatum. En återkallad eller
   utgången worker får rollen `anon`. Alla andras tokens lämnas exakt som de var, även om något i hooken skulle gå fel.
4. **Kontroll** på servern: `verify-server.sh` loggar in som workern och kontrollerar att token är `cloud_worker` för
   rätt worker, att workerns egen funktion svarar, att den inte kan agera som en annan worker, och att en persons
   funktion och adminfunktionerna nekas. Workern själv vägrar starta om token inte är `cloud_worker`.

**Säkerheten jämfört med en egen token:**
- Token signeras med projektets aktuella nyckel, gäller en timme och förnyas med en refresh-token.
- Den gamla hemligheten kan vara återkallad.
- Databasen kontrollerar registreringen vid varje anrop, så en token som återkallas slutar gälla direkt, även om dess
  timme inte har gått ut.

**Förnya** (var 30:e dag; hälsokontrollen varnar 7 dagar innan): kör registreringen igen med samma e-post. Workern behöver
inte startas om. Byt gärna lösenordet samtidigt: ändra det i Supabase och i `worker.env`, och starta om workern med
`systemctl restart orqestra-worker`. Den gör först färdigt körningen den håller på med.

**Återkalla** (om maskinen kan vara komprometterad):

```sql
select public.admin_cloud_worker_revoke('do-fra1-1', 'Möjligen komprometterad');
```

- Registreringen återkallas och workerns sessioner raderas, så den kan inte förnya sin token.
- Token den redan har nekas av databasen vid nästa anrop.
- Dess pågående körningar avslutas som misslyckade, i stället för att lämnas över: en komprometterad worker kan ha
  ändrat deras journaler.
- Körningarnas AI-tokens tas bort, så gatewayen nekar dem.

Spärra också kontot i Supabase (Authentication → Users → Ban user) och byt lösenordet.

## 5. Förhandsvisningar: domän, DNS och HTTPS

Varje förhandsvisning har ett eget origin, `<token>.orqestra-sites.se`. Den nås bara av körningens ägare, via en
signerad länk som gäller i två minuter och sedan blir en cookie för just det originet.

**Använd en egen registrerbar domän, inte en underdomän till appen.** Förhandsvisningar kör kod som modellerna har
skrivit. På `x.preview.orqestra.<tld>` kan den koden sätta cookies för hela `orqestra.<tld>`, alltså för webbappen.
Slutligt val (17 dec): appen ligger på `orqestra.se` och förhandsvisningarna på `orqestra-sites.se`, på samma sätt som
Googles `googleusercontent.com`. Varje förhandsvisning får `<token>.orqestra-sites.se` (wildcard `*.orqestra-sites.se`),
så `ORQ_PREVIEW_DOMAIN=orqestra-sites.se`. Workern, funktionen `cloud-preview` och `preview-cloudflare.sh` vägrar
`orqestra.se` och dess underdomäner, och `apps/web/deploy/domain.sh` vägrar `orqestra-sites.se` för appen.

Fler skydd som behålls:
- Cookien `orq_preview` har inget Domain-attribut och gäller bara sitt eget origin. Den är signerad med HMAC.
- Port 443 på workern öppnas bara för Cloudflares adresser.
- Rekommendation: anmäl `orqestra-sites.se` till Public Suffix List (privata delen). Då räknar webbläsarna varje
  förhandsvisning som en egen webbplats, så en förhandsvisning kan inte heller sätta cookies för en annan. Det är
  gratis men tar veckor, och skydden ovan gäller redan utan det.

Två sätt att få HTTPS med wildcard. Jag rekommenderar A:

- **A. Cloudflare framför (gratisplanen).**
  - Förhandsvisningsdomänen läggs hos Cloudflare, med en proxad wildcard-post `*` som pekar på dropleten.
  - Cloudflares gratiscertifikat täcker `*.orqestra-sites.se`.
  - På dropleten används ett Cloudflare Origin-certifikat (wildcard, gratis, länge giltigt) i Caddy, utan någon
    DNS-token på maskinen.
  - Brandväggen öppnar 443 bara för Cloudflares adresser.
  - Det döljer också maskinens adress.
- **B. Caddy med DNS-utmaning hos DigitalOcean** (`Caddyfile.example`).
  - Caddy måste byggas med DNS-modulen.
  - En DNS-token som bara når zonen ligger på maskinen.

**Inställningar som behövs:**
- `ORQ_PREVIEW_DOMAIN` och `ORQ_PREVIEW_SECRET` (minst 32 tecken) i workerns `worker.env`.
- Samma två värden som hemligheter för funktionen `cloud-preview` i Commercial, och funktionen driftsatt.

Inte provat mot en riktig domän.

## 6. Central avstängning

| Vad | Hur | Verkan |
|---|---|---|
| Stäng av hela molnet | `select public.admin_cloud_kill('Orsak');` i SQL-redigeraren, eller som admin i appen | Köade körningar avbryts. Pågående körningar stoppas vid nästa hjärtslag (inom cirka 30 sekunder). Gatewayen nekar körningarnas AI-anrop direkt. Inga nya körningar startar |
| Slå på igen | `select public.admin_cloud_resume();` | – |
| Läget | `select public.admin_cloud_status();` | – |
| Återkalla en worker | `select public.admin_cloud_worker_revoke('id', 'Orsak');` | Se avsnitt 4 |
| Stoppa på maskinen | `systemctl stop orqestra-worker` (hälsokontrollen gör det vid full disk) | Bara den maskinen |
| Allt AI i Orqestra | Gatewayens befintliga spärrar (`GATEWAY_ENABLED`, månadstaket) | Även desktop och webb |

Avstängningen fungerar från SQL-redigeraren även när appen, administratörernas konton eller workern inte fungerar. Det är
provat i `cloud-production.pg.test.ts`. Servicerollen och workers kan inte använda den.

## 7. Säkerhetsgranskning: vad en komprometterad worker kan göra

Antagandet är att någon tar över dropleten helt, till exempel genom en sårbarhet i gVisor.

**Det angriparen kommer åt:**

| Tillgång | Kan | Kan inte |
|---|---|---|
| Workerns token | Ta köade körningar. Läsa och skriva **bara** de körningarnas projektfiler och kontrollpunkter så länge de pågår. Be om AI-tokens för dem | Läsa andra personers projekt, körningar som andra workers håller, kontoinformation, betalningar eller chattar. Agera som en annan worker. Använda token efter återkallning eller utgång |
| En körnings AI-token | Använda AI för just den körningen upp till dess budget (högst 5 USD, standard 1 USD), i högst en timme | Mer än körningens budget eller personens saldo. Något efter att körningen slutat eller molnet stängts av |
| Förhandsvisningsnyckeln | Göra giltiga länkar till förhandsvisningar på den maskinen | Nå webbappen. Förhandsvisningar ligger på en egen domän (avsnitt 5) |
| GitHub-appens nyckel (senare) | Läsa repon som appen är installerad på | Skriva. Appen har bara `contents: read` och `metadata` |

**Inte på maskinen:**
- servicenyckeln;
- AI-leverantörernas nycklar;
- Stripes nycklar;
- Resends nyckel;
- personers inloggningar.

**Det som begränsar skadan:**
- kortlivade körningstokens;
- en körningsbudget per körning;
- `runs_per_day` och testarlistan;
- återkallning och central avstängning.

**Kvarvarande risker:**

1. En komprometterad worker kan ta varje körning som köas tills den återkallas, och läsa de projekten. Det är vad en
   worker måste kunna. Hälsokontrollen och `admin_cloud_status` visar ovanlig aktivitet, men det finns inget
   automatiskt larm i databasen. Förslag till senare: larm vid många körningar per timme.
2. **Paketregister.** Spegeln läser bara från npm och PyPI, och bara medan ett godkänt kommando kör. Den skickar inget
   ut. Ett paketnamn syns dock i registrets loggar och är därför en smal kanal ut. Skadliga paket körs i gVisor, utan
   nycklar i miljön.
3. **Nätet.** Allt utgående går genom proxyn, som bara släpper port 443 till godkända värdar. Privata adresser och
   metadataadresser nekas, och det finns en bytegräns. IPv6 är avstängt på maskinen.
4. **Privata repon** väntar, enligt Philips beslut. Koden finns (GitHub-appen med läsrätt per repo, klonad av workern
   och utanför agenternas räckhåll), men den är inte påslagen.
5. **Förhandsvisningar** kör modellernas kod i personens webbläsare, på en egen domän. Den största återstående risken är
   nätfiske: en sida som ser ut som Orqestra. Länken gäller bara för ägaren, så sidan når bara den som startade körningen.

## 8. Riktiga körningar: testplan och budget

Inget av detta är gjort. Det kräver steg 1–6 och Philips godkända budget.

**Föreslagen budget:** 5 USD totalt i AI. Budgeten per körning sätts i appen när körningen startas, och gatewayens
månadstak ligger kvar som extra skydd. Avbryt om summan närmar sig 5 USD.

| # | Scenario | Hur | Budget | Det som ska stämma |
|---|---|---|---|---|
| 1 | En enkel Python-app | "Skriv ett Python-skript som räknar ord i en fil, med tester" | 0,30 USD | Filerna och testerna går igenom. Kostnaden syns i kortet |
| 2 | En webbapp med flera agenter | "Bygg en att göra-app med en sida och ett API, med flera agenter" | 1,50 USD | Flera agenter i kortet. Förhandsvisningen öppnas. Inga falska "budget slut" (`run_busy` väntar) |
| 3 | En uppgift som kräver paket | "Gör en Express-server med ett test" (npm install) | 0,50 USD | Frågan om nätet kommer. Paket hämtas bara via spegeln. Egress-loggen visar bara npm |
| 4 | En lång körning som avbryts | Som 2, och `systemctl restart orqestra-worker` mitt i | 1,00 USD | Försök 2 fortsätter från journalen, och filerna finns kvar. Det avbrutna AI-anropet debiteras inte |
| 5 | Personens godkännande | En uppgift som kör tester. Svara från en annan enhet efter att ha stängt webbläsaren | 0,30 USD | Frågan syns på den andra enheten. Allow och Don't allow gör det de ska |
| 6 | Kostnader och budgetgränser | En körning med 0,05 USD i budget och en stor uppgift. Därefter `admin_cloud_kill` under en körning | 0,10 USD | Körningen slutar med `limit`. Avstängningen stoppar körningen och AI-anropen inom en halv minut |

**Efteråt:** kör `apps/cloud/deploy/verify-costs.sql` i SQL-redigeraren. Den läser bara, och varje rad den ger är ett
fel. Den kontrollerar att:
- varje AI-anrop debiterades personen som startade körningen och ingen annan;
- kostnadsposten är lika med gatewayens debitering;
- ingen körning gick över sin budget;
- ingen reservation är öppen efter att körningen slutat;
- anrop som inte besvarades inte debiterades;
- varje avslutad körning har en kostnadspost;
- kontots förbrukning täcker alla debiteringar.

Den slutar med en kostnadsrad per körning för rapporten. Provat lokalt: en riktig körning ger inga rader, och en
körning med sex planterade fel ger sex rader.

Dubbla och återupptagna anrop är redan provade automatiskt:
- varje AI-anrop har en egen reservation, som bara kan avräknas en gång (`ai_usage.hold_id` är unik);
- ett anrop som avbryts när workern dör avräknas som `expired` och debiteras inte (e2e-testet);
- ett återupptaget försök gör nya anrop med egna reservationer.

## 9. Användarupplevelsen

Det här finns redan och ändras inte här:
- webbappen startar en molnkörning (Cloud är standard där);
- kortet i chatten följer agenterna;
- **Open preview** öppnar förhandsvisningen;
- kortet läser bara från databasen. Därför går det att stänga webbläsaren och fortsätta från en annan enhet.

Det minimalistiska gränssnittet är oförändrat.

**Saknas för att Philip och Edwin ska kunna arbeta i samma molnprojekt:** molnkörningar gäller i dag personens egna
projekt (kontosynken). Ett gemensamt projekt (Friends och team) går inte att köra i molnet än. Var och en kan köra i
sina egna projekt, och dela via de befintliga teamfunktionerna.

## 10. Externa konton, resurser och kostnader att godkänna

Priser är ungefärliga och måste kontrolleras. Jag har inte kunnat nå leverantörernas sidor härifrån.

| # | Vad | Varför | Kostnad (ungefär) | Status |
|---|---|---|---|---|
| 1 | **DigitalOcean-droplet** 2 vCPU/4 GB (Ubuntu 24.04), Monitoring på | Molnworkern | ca 24 USD/mån | Väntar på godkännande |
| 2 | **Förhandsvisningsdomän** `orqestra-sites.se`, separat från appens | Säkra förhandsvisningar | högst 15 USD/år | Vald 17 dec, väntar på köp |
| 3 | **Cloudflare**, gratisplan, för förhandsvisningsdomänen (alternativ A) | Wildcard-HTTPS utan DNS-token på servern | 0 | Väntar |
| 4 | **Commercial-migreringar**: account_sync, billing, beta_guard (om de saknas), cloud_runs, cloud_c1, cloud_production | Molnet, krediter, synk | 0 | Philip kör dem |
| 5 | **Edge Functions**: ny `ai-gateway` (före migreringarna), `cloud-preview` | `run_busy`, förhandsvisningslänkar | 0 | Philip |
| 6 | **Hemligheter i Commercial**: `ORQ_PREVIEW_DOMAIN`, `ORQ_PREVIEW_SECRET` | `cloud-preview` | 0 | Philip |
| 7 | **Workerns konto** och access token hooken (avsnitt 4). Ingen delad JWT-hemlighet behövs | Workern | 0 | Philip |
| 8 | **AI-testbudget** för de sex scenarierna | Första riktiga körningarna | 5 USD | Väntar på godkännande |
| 9 | **Webbhosting** för webbappen ([webbhosting.md](webbhosting.md)): Edwins droplet (0), egen droplet (ca 7 USD/mån) eller App Platform (ca 5 USD/mån) | Öppna Orqestra i webbläsaren | 0–7 USD/mån | Väntar |
| 10 | **Appens domän** `orqestra.se` | Webbappen, e-post | ca 10–15 USD/år | Vald 17 dec, väntar på köp |
| 11 | **Stripe** i testläge ([betalning.md](betalning.md)): nycklar från Philip, webhook | Krediter. Inga riktiga betalningar | 0 i testläge | Väntar |
| 12 | **Resend** ([epost.md](epost.md)): konto, domänverifiering (DNS) | Inloggnings- och kontomejl | 0 i gratisnivån (cirka 3 000 brev/mån) | Väntar |
| 13 | **Supabase Commercial**: nuvarande plan räcker för två personer. Lagring i `cloud-projects` växer med projekten | Allt | Oförändrat | – |
| 14 | **GitHub App** för privata repon | Väntar enligt beslut | 0 | Senare |
| 15 | **Chattwebhook för larm** (valfri) | Hälsokontrollen | 0 | Valfri |

**Löpande, ungefär:** 24 USD i månaden för workern, plus 0–7 USD för webbhosting, plus domäner på cirka 2–3 USD i
månaden. AI betalas med testkrediter. Inga riktiga betalningar och inga officiella releaser ingår.
