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

**Storage-API:t över HTTPS, 2026-12-23, med hooken på och en registrerad worker-token (`role: hosting_worker`, `worker_id`, livslängd 3600 s):** 32 kontroller gick igenom, i transaktioner och mot de riktiga API:erna (Auth, PostgREST, Storage). Nätverket mot
Dev-värden är öppet för en enda värd i den personliga miljön `0rqestra`. Allt provades med syntetiska data (ett team, två projekt, en byggare och en worker) som sedan togs bort.

| Kontroll över HTTPS | Utfall |
|---|---|
| Token kommer från Dev:s Auth (`iss`) och har `role: hosting_worker` + `worker_id`; byggarens token är en vanlig användare | ja |
| Byggaren lagrar tre filer genom de riktiga API:erna (`begin_workspace_upload`, Storage-uppladdning, `commit_workspace_file`) | ja |
| Workern öppnar projektet (`hosting_workspace_open`) och får exakt projektets två filer med rätt hash | ja |
| Workern läser båda filerna genom Storage; **hash och storlek stämmer med listan** | ja |
| Workern nekas det andra projektets fil, samma nyckel i en annan bucket, listning av den andras mapp och listning av andra buckets | ja (`NoSuchKey`, 0 poster, `400`) |
| Workern nekas att skriva, skriva över och ta bort (och filen finns kvar) | ja (`AccessDenied`) |
| Workern nekas att namnge en annan worker i parametern, och att läsa registertabellen | `403 42501` / nekad |
| `tools/hosting-storage-check.mjs` mot riktiga Dev | 4 av 4 |
| Efter avslutad deploy (via `hosting_finish`): läsning och öppning nekas | ja, på en ny URL; **inte** på samma URL (se nedan) |
| Med utgången lease: läsning och öppning nekas | ja |
| Med återkallad worker och en token som fortfarande gäller: läsning, öppning och att hämta arbete nekas | ja (`AccessDenied`, `403 42501`) |
| Anon och en användare utan roll får inte det cachade svaret | ja (`400`, `Vary: Authorization, apikey`) |

**Fynd:** Supabase edge-cachar ett autentiserat svar per URL och token. Efter att deployen avslutats gav **samma URL med samma token fortfarande 200** (`cf-cache-status: HIT`), medan en ny URL nekades. Det är inget fel i policyn (den nekade i databasen och på en ny URL) och
ingen läcka mellan användare (nyckeln innehåller token), men en återkallelse eller ett avslut gäller inte omedelbart för en fil som redan lästs med samma token. Åtgärd: workerns läsningar av Cloud-arbetsrummet och kontrollskriptet använder en egen URL varje gång (`?fresh=`),
och token går ut efter högst en timme. **Åtgärden är provad i enhetstester, inte mot riktiga Dev efter att den lades till.**

**Hooken:** den tog inte effekt vid de första fyra inloggningarna och gjorde det vid nästa. Orsaken kunde inte läsas ut (se `docs/hosting-dev-worker-registrering.md`); funktion och behörigheter var hela tiden rätt.

**Städat:** användare, identiteter, sessioner, registrering, team, projekt, begäran, filer, Storage-innehåll, testbucketen (borttagen genom Storage-API:t) och alla tillfälliga policyer; inga lösen- eller tokenfiler kvar. Dev har bara bucketen `workspaces`, 0 workers och hostingbrytaren av.

## Verifierat i Electron

| Vad | Resultat |
|---|---|
| Appen startar med OS-sandbox som en vanlig användare (inte root), i en virtuell skärm | **Ja.** `electron . --smoke` som användaren `nobody` under `xvfb-run`, **utan** `--no-sandbox`: "SMOKE PASSED", renderaren är sandboxad och kontextisolerad, inga Node-globaler, sändarkontrollerad IPC, `window.open` nekas, navigering bort blockeras |
| HostingBar, Open Files, Build log, Runtime log och Secrets i ett riktigt Electron-fönster | **Inte gjort.** Smoke prövar bara att fönstret öppnas och att den smala förladdningen finns; den loggar inte in och öppnar inget delat projekt. Raden är bara renderad i Chromium med ett stubbat API |

## Verifierat mot riktig worker

**Ingen workerprocess.** Det finns ingen Dev-worker, och ingenting har körts på en server: deploy från början till slut, Caddy, gVisor, brandvägg, paketspegel, `verify-server.sh`, `verify-hosting.sh`, heartbeat och återanslutning
mot en riktig process, en url som en annan dator kan öppna, WebSocket över nätverk. (Det en worker får göra mot Auth, PostgREST och Storage är provat med en tillfällig identitet, ovan.)

## Blockerat

| Blockerare | Vem | Varför |
|---|---|---|
| Tillämpa `20261222140000` på Dev (och beslut om Commercial) | Philip | utan den kan en deploy av ett delat projekt inte läsa några filer på Dev; ger Dev-rollen en tabellrättighet (`SELECT` på `storage.objects`, begränsad av en policy) |
| Tillämpa `20261222150000` (heartbeat, bara Dev) | Philip | |
| Skapa den riktiga Dev-worker-identiteten och registrera den | Philip eller den med Dashboard-åtkomst | `docs/hosting-dev-worker-registrering.md`; inget lösenord får passera chatten. Hooken på Dev är på och fungerar |
| Serverkontrollerna och att starta `orqestra-worker-dev` | Philip, med serveråtkomst | status-flödet i `worker-status.yml` väntar på godkännande i miljön `worker-production` (körning 51044990329) |
| TLS utan egen domän | beslut | `sslip.io`-kvoten hos Let's Encrypt är inte verifierad (`docs/hosting-dev-worker-och-arbetsrum.md`, avsnitt 9) |
| Paketspegeln för `npm ci` i bygget | Philip/Edwin | bygget har inget nätverk tills spegeln är kopplad |

## Ej testat

Hela flödet Edwin trycker Deploy, Kevin och Philip öppnar samma app från olika nätverk, WebSocket och multiplayer över nätverk, att Edwin stänger sin dator och projektet lever vidare,
koduppdatering utan push till GitHub, och Test A–H (`docs/hosting-acceptance.md`). De kräver en driftsatt Dev-worker.
