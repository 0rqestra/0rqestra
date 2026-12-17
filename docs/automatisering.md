# Driftsättning via GitHub Actions

Målet är att Philip så sällan som möjligt ska behöva använda PowerShell och SSH för hand. Status 17 dec 2026: verktygen
är klara och provade lokalt, men **inte installerade på servrarna**. Det första steget kräver en enda körning från
Philips dator.

## Vad som går automatiskt efter engångssteget

| Del | Arbetsflöde | Vad som händer |
|---|---|---|
| Webbappen, hemsidan, admin | `web-deploy.yml` | Varje push till main testas och byggs och går sedan automatiskt till staging. Produktion körs för hand, eller vid push när `WEB_PRODUCTION_ON_PUSH=true`. Före bytet kontrolleras att den nya versionen startar och klarar acceptanskontrollerna. Om den inte gör det återställs den förra automatiskt. Rollback och status finns i samma arbetsflöde |
| Molnworkern | `worker-deploy.yml` (ny) | Testar och bygger `worker.cjs`. Därefter driftsätts den, efter godkännande eller vid push när `WORKER_DEPLOY_ON_PUSH=true`. Kontrollsumman jämförs, versionen byts och starten kontrolleras. Om den nya versionen inte startar återställs den förra automatiskt. Rollback, status och **serverkontrollerna** (`verify`) körs också härifrån |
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

Inget visas på skärmen eller i chatten. En lokal Claude Code kan köra skriptet åt Philip.

Gör sedan detta i GitHub: Settings → Environments → `web-production` och `worker-production` → **Required reviewers**
(Philip, och Edwin om han vill). Därefter väntar varje driftsättning till produktion på ett klick.

## Det som fortfarande görs för hand, och varför

| Vad | Varför det inte automatiseras nu | Förslag |
|---|---|---|
| Webbens första installation (`install.sh`, `domain.sh`) | Installationen frågar efter betans lösenord och den publika nyckeln, och domänen behöver origin-certifikatet. Båda görs en gång | En gång enligt [demo-installation.md](demo-installation.md), steg 2. Därefter sköter `web-deploy.yml` uppdateringarna |
| `worker.env` och origin-certifikatet för förhandsvisningar | Innehåller workerns lösenord och förhandsvisningsnyckeln. Hemligheter skrivs bara direkt på servern | En gång, efter godkänd migrering |
| De sex migreringarna i Commercial | Kräver Philips godkännande. Automatisering skulle kräva databaslösenordet i GitHub | Behålls manuellt (SQL-redigeraren, med förkontroll och provad återställning). Kan automatiseras senare med en miljö som kräver granskare |
| Edge Functions (`ai-gateway`, `billing`, `cloud-preview`) | `supabase functions deploy` i Actions kräver en personlig Supabase-token. Den ger åtkomst till **alla** Philips projekt, även Dev och Tentify, och det finns ingen token som bara gäller ett projekt | **Beslut för Philip.** Antingen en Supabase-användare som bara är medlem i Commercial-organisationen, med en miljö som kräver granskare och projekt-id:t låst i arbetsflödet, eller fortsatt manuellt via en lokal Claude Code |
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
