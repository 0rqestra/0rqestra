# Provning: två datorer på olika nät

**Status: inte körd.** Uppdraget räknar inte flödet som fungerande förrän den här har gått igenom. Två fönster på samma
dator, localhost, Docker eller två datorer på samma wifi räknas inte.

## Före provningen

| # | Vad | Vem |
|---|---|---|
| 1 | PR #473 granskad. Provningen kräver ingen sammanslagning: workern och apparna byggs av PR:ens egna CI-körningar | Edwin, Philip |
| 2 | Migrationerna `20261224100000_hosting_testers` och `20261224120000_hosting_auto_deploy` tillämpade på **Dev** | Klart 2026-12-24 |
| 3 | Dev-workern uppdaterad (nedan) | Den med åtkomst till dropleten |
| 4 | När den nya workern kör: `update private.hosting_settings set testers = true;` på Dev | Philip |
| 5 | Appen från PR:ens körning `Desktop app downloads` (byggd mot Dev), installerad på båda datorerna | Edwin |
| 6 | Två konton (A och B) och ett tredje (C) som aldrig bjuds in | Edwin |

## Uppdatera Dev-workern nu (tillfällig väg, utan GitHub-inställningar)

DigitalOcean, *Droplets → orqestra-worker-1 → Access → Launch Droplet Console*, som root. Kommandot står i pull request 473
och hämtar `apps/cloud/deploy/update-dev-worker.sh` från en fast commit. Skriptet bygger workern, installerar bara om den är
byte för byte det CI byggde, startar om **bara** `orqestra-worker-dev` och går tillbaka av sig självt om hostingen inte startar.

Backa i efterhand: `bash update-dev-worker.sh rollback`. Slå **först** av testare
(`update private.hosting_settings set testers = false;`): den tidigare workern visar en statisk apps hela mapp.

## Senare: automatisk driftsättning (kräver administratör i GitHub)

**1. GitHub först.** *Settings → Environments → New environment*, namn `worker-dev`. Slå på **Required reviewers**
(Edwin och Philip; lämna *Prevent self-review* av). Under *Deployment branches and tags*, välj `main` och
`claude/cool-rubin-opoum1`.

Granskaren är skyddet: Dev-workern kör som root med Docker på samma maskin som Commercial-workern. Nyckeln nedan kan bara
köra fyra kommandon, men den build som installeras kommer åt hela maskinen. Godkänn bara det du har sett diffen till.

**2. Maskinen.** DigitalOcean, *Droplets → orqestra-worker-1 → Access → Launch Droplet Console*, som root:

```bash
rm -rf /root/orq-dev && mkdir /root/orq-dev && curl -fsSL https://codeload.github.com/SEASTICK/0rqestra/tar.gz/26efe490453fa3308ba7205c42c5e1b9590dd500 | tar xz -C /root/orq-dev --strip-components=1 && bash /root/orq-dev/apps/cloud/deploy/setup-dev-ci.sh
```

Det installerar och startar den nuvarande Dev-workern, sätter upp den begränsade användaren och skriver ut två värden.

**3. GitHub igen.** Lägg de två värdena som hemligheter **i miljön** `worker-dev` (inte som repohemligheter):
`DEV_WORKER_DEPLOY_KEY` och `DEV_WORKER_KNOWN_HOSTS`. Klistra aldrig in nyckeln någon annanstans. Rensa konsolen efteråt.

**Sedan:** en ändring av första raden i `apps/cloud/deploy/dev-release` (`deploy`, `rollback`, `status` eller `verify`)
startar `Deploy Dev hosting worker`, som väntar på godkännande i GitHub. Arbetsflödet `Deploy cloud worker` rör Commercial
och används inte för Dev.

Dev kör **ett** projekt åt gången (`ORQ_HOSTING_MAX_PROJECTS=1`). Stoppa de andra hostade projekten före provningen.

Dator A på hemmets wifi, dator B på mobilens internetdelning. Ingen VPN, portöppning eller lokal adress någonstans.
Anteckna klockslag vid varje steg, så får vi tiderna på köpet.

## Stegen

| # | Gör | Godkänt när | Resultat |
|---|---|---|---|
| 1 | A skapar ett projekt av typen ”Multiplayer lobby game” i 0rqestra Cloud | Projektet och arbetsytan finns | |
| 2 | A lägger in `apps/cloud/examples/lobby-game/` och trycker Deploy en gång | Appen visas som körande | |
| 3 | A bjuder in B (vän + medlem) | B ser inbjudan | |
| 4 | B accepterar | B når projektet utan att välja mapp, klona eller ange adress | |
| 5 | Båda trycker Open App | Samma app | |
| 6 | A ändrar en rubrik i `public/index.html` och rör sedan ingenting | Ny version köas själv inom cirka en minut | |
| 7 | B laddar om | B ser rubriken utan GitHub och utan att någon tryckt Deploy | |
| 8 | Båda går in i samma lobby och spelar en omgång | Samma spelläge på båda, topplistan uppdateras | |
| 9 | B slår av nätet i 30 s och slår på det | B får tillbaka sin plats | |
| 10 | Stäng alla appfönster i 20 minuter | Status visar ”Paused to save resources” | |
| 11 | B trycker Open App | Appen startar själv och visas. Obs: lobbyer i minnet är borta | |
| 12 | A tar bort B som medlem och bjuder in B som Tester | B ser bara appen: inga filer, chattar, loggar, hemligheter eller knappar | |
| 13 | B som Tester spelar en omgång; B provar `/server.mjs`, `/package.json`, `/.env` | Spelet fungerar; adresserna ger inget privat | |
| 14 | A tar bort Testern medan spelet är öppet | B:s anslutning stängs; anteckna hur lång tid | |
| 15 | C provar att öppna projektet | Nekas | |

Mät dessutom: tid från inbjudan till öppet projekt, tid från filändring till ny version hos B, väckningstid efter paus.

## Om något går fel

Slå av det som är nytt utan att backa något:

```sql
update private.hosting_settings set testers = false;      -- alla testare stängs ute direkt
update private.hosting_settings set auto_deploy = false;  -- inget driftsätts av sig självt
```

Pausen stängs av med `ORQ_HOSTING_IDLE_MINUTES=0` i workerns miljö.
