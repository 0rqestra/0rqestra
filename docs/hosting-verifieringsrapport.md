# Hosting: verifieringsrapport (2026-12-22)

Status: **rapport**. Den skiljer mellan vad som är verifierat var. "Verifierat" betyder en körning med utfall som går att länka till eller upprepa; allt annat står som
blockerat eller ej testat. Ingenting här är verifierat mot en riktig worker, för det finns ingen Dev-worker.

Kostnader: **0 USD**. Inga nya droplets, inga uppgraderingar, ingen ny databas, ingen domän, inga betalda tjänster, inga betalda LLM-anrop. Commercial är oförändrat.

## Lokalt verifierat (Node 24, lokal PostgreSQL 16, riktig Docker där det står)

| Vad | Hur |
|---|---|
| Deploy och filvyn läser samma filer på samma arbetsrumsversion (efter ändring, borttagning, flytt, av två medlemmar) | `hosting-workspace-managed.pg.test.ts`, mot en databas med alla migrationer |
| Bara redaktörer får deploya; avstängd från arbetsrummet, avstängt arbetsrum, fel worker, utgången deploy och anon/authenticated nekas | samma fil, sex medvetna fel fångade (varje kontroll bröts en gång) |
| Workern får läsa ett lagrat innehåll bara medan den håller en deploy av projektet, och ingenting annat; kan inte skriva, ändra eller ta bort | samma fil |
| Ägaren kan vara borta | samma fil (ingenting i funktionen frågar efter ägaren) |
| Workern kopierar exakt listan, kontrollerar hash och storlek, vägrar sökvägar som lämnar mappen, tar inte med hemligheter, börjar om vid borttaget innehåll | `managed-source.test.ts`, fem medvetna fel fångade |
| Versionen en deploy byggdes från sparas, överlever omstart och rollback | `service.test.ts`, tre medvetna fel fångade |
| Raden säger om den körande versionen är byggd från de aktuella filerna, och varnar för osända ändringar och konflikter | `hosting-ui.test.mjs`, och en riktig rendering i Chromium (`tools/hosting-render`) |
| Live-vyn för vidare synkmotorns läge utan att fråga servern | `live-view.test.ts` |
| Dev-workerns heartbeat: bara den egna raden, bara med dess token, inte för en återkallad, kan tas bort | `dev-hosting-worker.pg.test.ts`, två medvetna fel fångade |
| Alla hostingmigrationer och deras återställningar, i ordning, två gånger | 85 tester i 10 filer |
| Riktig Docker (isolering, gränser, hemligheter, omstart) | `docker.real.test.ts`, 7 tester, tidigare körning, ej om-körd i dag |

Äldre fel som **inte** kommer från detta arbete: 8 tester i `cloud-c1`, `cloud-production` och `beta-guard` fallerar på `admin_needs_second_factor` (admin-funktionerna kräver en andra
faktor som testerna inte skickar med). De fallerar likadant på `main` utan något av det här (körda på en ren kopia av `main`).

## Verifierat mot riktig Dev-databas

| Vad | Hur | När |
|---|---|---|
| Migrationerna `100000` till `130000`: tabeller, funktioner, radnivåskydd, Dev-rollens rättigheter, Vault, loggarna | återrullade transaktioner mot Dev, efter godkännande | tidigare i sessionen |
| Skrivskyddat i dag: 0 registrerade workers, hostingbrytaren av, 4 av 4 hostingmigrationer tillämpade, `140000` ej tillämpad, 11 Cloud-arbetsrum och 0 på arbetsrumsserver, 0 hostade projekt | `select`-frågor | 2026-12-22 |

**`20261222140000` (öppna ett Cloud-arbetsrum) och `20261222150000` (heartbeat) är tillämpade på Dev 2026-12-22** på Edwins uppdrag (han uppgav att Philip godkänt; det har jag inte sett) och provade där som de riktiga rollerna
`hosting_worker`, `authenticated`, `anon` och `service_role`, i transaktioner som rullades tillbaka (inga testrader kvar, inga workers registrerade, hostingbrytaren av):

| Kontroll mot riktig Dev | Utfall |
|---|---|
| `storage.objects` har bara `authenticated`-policyer sedan förut och ingen för PUBLIC; `hosting_worker` är medlem i inget och ärver inget | ja, innan tillämpning |
| Workern öppnar ett riktigt Cloud-arbetsrum med sin token för en deploy den håller | `kind: managed`, 1 fil, versionsnummer |
| Workern ser i Storage exakt 2 objekt: de två innehållen i projektet den håller; ett annat projekts innehåll och en annan bucket syns inte (0) | ja |
| Workerns namn förfalskat i parametern | `worker_not_allowed` |
| Workern kan inte skriva, ändra eller ta bort i Storage, och inte läsa `private` | `permission denied` |
| När deployen är klar ser workern 0 objekt och kan inte öppna igen | ja |
| Inloggad person och anon kan inte anropa funktionen; anon ser 0 objekt | `permission denied` |
| Heartbeat: egen rad flyttar sig, en annan workers rad rörs inte, direkt SQL som service-rollen markerar ingen, tillbaka efter en timme syns, en återkallad worker nekas och markeras inte | ja, alla |
| Ett befintligt Cloud-arbetsrum fungerar för en medlem (`workspace_usage`, `workspace_changes`); policyerna för medlemmar är oförändrade | ja |
| Dev-rollens rättigheter efter: 8 hostingfunktioner, ingen tabellrättighet utom `SELECT` på `storage.objects`, use på `public` och `storage` men inte `private` eller `auth` | ja |

**Storage-API:t över HTTP, bara delvis.** Nätverket mot Dev-värden är nu öppet (en enda värd, `wlwspolislzdkdqukdfd.supabase.co`, i den personliga miljön `0rqestra`). En tillfällig registrerad identitet loggade in
genom det riktiga Auth-API:t, men dess token fick rollen `authenticated`, inte `hosting_worker`: **åtkomsthooken är inte påslagen på Dev.** Därför är det positiva provet (workern läser rätt innehåll, nekas andra projekt och
buckets, nekas efter avslutad eller återkallad deploy) **inte gjort över HTTP**, och `tools/hosting-storage-check.mjs` är **inte körd**. Det som provades över HTTP är att en registrerad identitet utan roll inte får något: se
`docs/hosting-dev-worker-registrering.md`. Identiteten och dess registrering är borttagna och token- och lösenordsfilerna raderade.


## Verifierat i Electron

| Vad | Resultat |
|---|---|
| Appen startar med OS-sandbox som en vanlig användare (inte root), i en virtuell skärm | **Ja.** `electron . --smoke` som användaren `nobody` under `xvfb-run`, **utan** `--no-sandbox`: "SMOKE PASSED", renderaren är sandboxad och kontextisolerad, inga Node-globaler, sändarkontrollerad IPC, `window.open` nekas, navigering bort blockeras |
| HostingBar, Open Files, Build log, Runtime log och Secrets i ett riktigt Electron-fönster | **Inte gjort.** Smoke prövar bara att fönstret öppnas och att den smala förladdningen finns; den loggar inte in och öppnar inget delat projekt. Raden är bara renderad i Chromium med ett stubbat API |

## Verifierat mot riktig worker

**Inget.** Det finns ingen Dev-worker. Ingenting av detta har körts på en server: deploy från början till slut, att workern läser Storage med sin token, Caddy, gVisor, brandvägg,
paketspegel, `verify-server.sh`, `verify-hosting.sh`, heartbeat och återanslutning, en url som en annan dator kan öppna, WebSocket över nätverk.

## Blockerat

| Blockerare | Vem | Varför |
|---|---|---|
| Tillämpa `20261222140000` på Dev (och beslut om Commercial) | Philip | utan den kan en deploy av ett delat projekt inte läsa några filer på Dev; ger Dev-rollen en tabellrättighet (`SELECT` på `storage.objects`, begränsad av en policy) |
| Tillämpa `20261222150000` (heartbeat, bara Dev) | Philip | |
| Slå på åtkomsthooken på Dev (Dashboard, Authentication, Hooks, eller en Management-API-token som sessionen inte har) och skapa den riktiga identiteten | Philip eller den med Dashboard-åtkomst | `docs/hosting-dev-worker-registrering.md`; inget lösenord får passera chatten. **Utan hooken går Storage-kontrollen över HTTP inte att göra** |
| Serverkontrollerna och att starta `orqestra-worker-dev` | Philip, med serveråtkomst | status-flödet i `worker-status.yml` väntar på godkännande i miljön `worker-production` (körning 51044990329) |
| TLS utan egen domän | beslut | `sslip.io`-kvoten hos Let's Encrypt är inte verifierad (`docs/hosting-dev-worker-och-arbetsrum.md`, avsnitt 9) |
| Paketspegeln för `npm ci` i bygget | Philip/Edwin | bygget har inget nätverk tills spegeln är kopplad |

## Ej testat

Hela flödet Edwin trycker Deploy, Kevin och Philip öppnar samma app från olika nätverk, WebSocket och multiplayer över nätverk, att Edwin stänger sin dator och projektet lever vidare,
koduppdatering utan push till GitHub, och Test A–H (`docs/hosting-acceptance.md`). De kräver en driftsatt Dev-worker.
