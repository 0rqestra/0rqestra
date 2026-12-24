# Provning: två datorer på olika nät

**Status: inte körd.** Uppdraget räknar inte flödet som fungerande förrän den här har gått igenom. Två fönster på samma
dator, localhost, Docker eller två datorer på samma wifi räknas inte.

## Före provningen

| # | Vad | Vem |
|---|---|---|
| 1 | PR #473 granskad. Provningen kräver ingen sammanslagning: workern och apparna byggs av PR:ens egna CI-körningar | Edwin, Philip |
| 2 | Migrationerna `20261224100000_hosting_testers` och `20261224120000_hosting_auto_deploy` tillämpade på **Dev** | Klart 2026-12-24 |
| 3 | Dev-workern uppdaterad (ett kommando, nedan) | Philip eller den med åtkomst till dropleten |
| 4 | När den nya workern kör: `update private.hosting_settings set testers = true;` på Dev | Philip |
| 5 | Appen från PR:ens körning `Desktop app downloads` (byggd mot Dev), installerad på båda datorerna | Edwin |
| 6 | Två konton (A och B) och ett tredje (C) som aldrig bjuds in | Edwin |

## Uppdatera Dev-workern (root på `orqestra-worker-1`)

Öppna dropletens konsol i DigitalOcean (**Droplets → orqestra-worker-1 → Access → Launch Droplet Console**), eller logga in
med SSH, och kör:

```bash
curl -fsSLo update-dev-worker.sh https://raw.githubusercontent.com/SEASTICK/0rqestra/214c36ce6a3cf32679a985b66446c4ffde72068f/apps/cloud/deploy/update-dev-worker.sh && bash update-dev-worker.sh
```

Skriptet bygger workern ur en låst commit, installerar den bara om den är identisk med CI:s bygge, startar om endast
`orqestra-worker-dev` och går tillbaka till förra versionen om den nya inte startar. Commercial-workern rörs inte.
Arbetsflödet `Deploy cloud worker` ska **inte** användas: det uppdaterar Commercial.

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
