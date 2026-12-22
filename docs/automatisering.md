# Driftsättning via GitHub Actions

Målet är att Philip så sällan som möjligt ska behöva använda PowerShell och SSH för hand. Status 18 dec 2026: engångssteget
är gjort på båda servrarna via DigitalOceans konsol ([demo-installation.md](https://github.com/SEASTICK/0rqestra-ops/blob/main/docs/demo-installation.md), "Konsolvägen").
- **Webben:** staging driftsätts automatiskt vid push till main. Den första lyckade körningen är
  [50290483046](https://github.com/SEASTICK/0rqestra/actions/runs/50290483046). Produktion har inte driftsatts via Actions än.
- **`billing`:** driftsatt via `supabase-functions.yml`.
- **Workern:** har sin nyckel, men ingen driftsättning har körts. Den väntar på `worker.env`.

Aktuellt läge finns i [driftsattning-logg.md](https://github.com/SEASTICK/0rqestra-ops/blob/main/docs/driftsattning-logg.md).

## Vad som går automatiskt efter engångssteget

| Del | Arbetsflöde | Vad som händer |
|---|---|---|
| Webbappen, hemsidan, admin | `web-deploy.yml` | Varje push till main testas och byggs och går sedan automatiskt till staging. Produktion körs för hand, eller vid push när `WEB_PRODUCTION_ON_PUSH=true`. Före bytet kontrolleras att den nya versionen startar och klarar acceptanskontrollerna. Om den inte gör det återställs den förra automatiskt. Rollback och status finns i samma arbetsflöde |
| Molnworkern | `worker-deploy.yml` (ny) | Testar och bygger `worker.cjs`. Därefter driftsätts den, efter godkännande eller vid push när `WORKER_DEPLOY_ON_PUSH=true`. Kontrollsumman jämförs, versionen byts och starten kontrolleras. Om den nya versionen inte startar återställs den förra automatiskt. Rollback, status och **serverkontrollerna** (`verify`) körs också härifrån |
| Edge Functions i Commercial | `supabase-functions.yml` (ny) | Körs för hand, en funktion i taget, och väntar på Philips godkännande. Testerna körs först. En token som ser andra projekt än Commercial stoppar jobbet. `billing` driftsätts med `--no-verify-jwt`, eftersom Stripe anropar webhooken utan inloggning |
| Tvåanvändartestet och trafikskyddet | `e2e-commercial.yml` | Claude startar testet själv när hemligheterna finns |

Nycklarna kan bara köra ett fast kommando på respektive server: `deploy`, `rollback`, `status` och, för workern, `verify`.
De ger inget skal, ingen tunnel och ingen root-inloggning. Workerns nyckel kommer inte åt webbservern, och tvärtom.
Varje miljö får bara användas från main.

## Engångssteget (Philip, en gång)

Kör i Git Bash (eller WSL) från repots rot på main. Kräver `gh` inloggad och root-SSH till båda servrarna:

```bash
bash tools/deploy/bootstrap-ci.sh
```

Skriptet gör följande:
1. Gör tre nycklar för driftsättning.
2. Installerar de granskade verktygen på båda servrarna.
3. Hämtar servrarnas värdnycklar.
4. Sparar allt som hemligheter i GitHub-miljöerna `web-staging`, `web-production` och `worker-production`.
5. Raderar de privata nycklarna från datorn.

Skriptet stoppar innan någon nyckel skapas eller någon server rörs om:
- en driftsättningsmiljö kan användas av en annan gren än main, även via en taggregel;
- en produktionsmiljö saknar granskare;
- en driftsättningshemlighet ligger på repo-nivå, där alla grenar kan läsa den.

Det är provat med `tools/deploy/bootstrap-ci.test.mjs` (11/11). `bash tools/deploy/bootstrap-ci.sh --github` gör bara GitHub-delen. Utan SSH används `--console` och `--known-hosts`, se [demo-installation.md](https://github.com/SEASTICK/0rqestra-ops/blob/main/docs/demo-installation.md), "Konsolvägen".
Inget visas på skärmen eller i chatten. En lokal Claude Code kan köra skriptet åt Philip.

Skriptet sätter Philip som obligatorisk granskare för `web-production`, `worker-production` och `supabase-commercial`.
Varje driftsättning till produktion väntar alltså på ett klick. Edwin kan läggas till som granskare under Settings → Environments.

## Edge Functions utan en token som når Dev och Tentify

Supabase har **scopade åtkomsttokens**. En sådan token kan begränsas till valda organisationer och projekt, och till
enskilda behörigheter. Supabases dokumentation säger att de "are leaving alpha"
([supabase/supabase#50839](https://github.com/supabase/supabase/pull/50839)). Supabase CLI 2.122.1 anger själv vilka
behörigheter kommandona kräver (`supabase functions deploy --help`):
- `functions deploy` kräver `edge_functions_write` och ibland `edge_functions_read`;
- `secrets set` kräver `edge_functions_secrets_write`, och den behörigheten får **inte** ingå.

**Förslag:**
1. Philip skapar en scopad token i Supabase under Account → Access Tokens:
   - projekt: **bara orqestra-commercial**;
   - behörigheter: `edge_functions_read` och `edge_functions_write`, och inget annat;
   - en utgångstid, till exempel 90 dagar.

   Om sidan inte erbjuder projekt och behörigheter är tokenen inte scopad. Skapa den då inte. Säg till, så används reserven nedan.
2. Philip sparar tokenen själv som `SUPABASE_FUNCTIONS_TOKEN` i GitHub-miljön `supabase-commercial` (Settings →
   Environments). Miljön skapas av `bootstrap-ci.sh`. Bara main får använda den, och varje körning kräver godkännande.
3. Innan något driftsätts **bevisar** arbetsflödet omfånget (`.github/scripts/supabase-token-scope.sh`). Det gör bara
   läsande anrop:
   - Commercial måste svara.
   - Dev och Tentify måste **neka** (401, 403 eller 404). Ett svar 200, eller ett oklart svar som 500, stoppar jobbet.
     Att tokenen inte får lista projekt räcker alltså inte som bevis.
   - Om tokenen får lista projekt måste listan bara innehålla Commercial.
4. **Uttrycklig granskning:** jobbet driftsätter bara med *exakt den token* som Philip har granskat.
   - Den första körningen stoppar och skriver ut tokenens fingeravtryck, de första 16 tecknen av dess SHA-256. Tokenen
     kan inte räknas fram ur avtrycket.
   - Philip kontrollerar på Supabases sida Access Tokens att tokenen gäller bara orqestra-commercial, bara Edge Functions
     och har en utgångstid.
   - Därefter sätter han variabeln `SUPABASE_TOKEN_REVIEWED=<avtrycket>` i miljön `supabase-commercial`.
   - En ny eller bytt token stoppar på samma sätt tills den har granskats.

   Provat med en lokal ersättning för Supabases API (`tools/deploy/supabase-token-scope.test.mjs`, 4/4). Inte provat
   mot Supabase: svarskoderna för en token utan åtkomst till ett projekt är antagna (401, 403 eller 404). Om Supabase
   svarar på annat sätt stoppar kontrollen och driftsätter inte.

Tokenen kan varken nå databasen eller ändra hemligheter. Databaslösenordet omfattas inte av tokens, och det finns aldrig i
GitHub. **Reserv:** en separat Supabase-användare som bara är medlem i den organisation som innehåller Commercial.
Det fungerar bara om Commercial ligger i en egen organisation. Annars görs driftsättningen manuellt med en lokal Claude Code.

**Ordning inför demon:** `ai-gateway` är redan driftsatt i Commercial. `billing` och `cloud-preview` driftsätts **efter**
de sex migreringarna, eftersom de använder tabellerna som migreringarna skapar.

## Det som fortfarande görs för hand, och varför

| Vad | Varför det inte automatiseras nu | Förslag |
|---|---|---|
| Webbens första installation (`install.sh`, `domain.sh`) | Installationen frågar efter betans lösenord och den publika nyckeln, och domänen behöver origin-certifikatet. Båda görs en gång | En gång enligt [demo-installation.md](https://github.com/SEASTICK/0rqestra-ops/blob/main/docs/demo-installation.md), steg 2. Därefter sköter `web-deploy.yml` uppdateringarna |
| `worker.env` och origin-certifikatet för förhandsvisningar | Innehåller workerns lösenord och förhandsvisningsnyckeln. Hemligheter skrivs bara direkt på servern | En gång, efter godkänd migrering |
| De sex migreringarna i Commercial | Kräver Philips godkännande. Automatisering skulle kräva databaslösenordet i GitHub | Behålls manuellt (SQL-redigeraren, med förkontroll och provad återställning). Kan automatiseras senare med en miljö som kräver granskare |
| Function secrets (Stripe, förhandsvisning) | Hemligheter skrivs bara av Philip | Philip lägger in dem i Dashboard (Edge Functions → Secrets). Det är redan gjort för Stripe |
| Cloudflare (DNS, certifikat, Access) | Ändras sällan. En API-token skulle behöva rättigheter i zonerna | Manuellt via Claude i Chrome |

## Provat och inte provat

- Provat lokalt:
  - Workerns CI-verktyg (`apps/cloud/src/deploy-ci.test.ts`, 4/4). Bara rätt fil installeras med sin kontrollsumma, fel
    kontrollsumma, version och tom uppladdning stoppas, och tvångskommandot vägrar andra användare.
  - Webbens motsvarighet (`apps/web/src/deploy-tools.test.mjs`).
- Inte provat:
  - `setup-ci.sh` på riktiga servrar;
  - `bootstrap-ci.sh` från början till slut;
  - en riktig driftsättning via Actions.

  Det sker vid den första körningen. Där stoppar skripten vid första fel, och sshd laddas om först när `sshd -t` har gått igenom.
