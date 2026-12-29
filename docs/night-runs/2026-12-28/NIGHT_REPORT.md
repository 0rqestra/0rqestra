# Nattrapport 2026-12-28 till 29

## Sammanfattning
Grenen `claude/gifted-cerf-yhbmf5` innehåller 86 commits med rättelser, förbättringar och tester: 114 filer, cirka 4 900 tillagda
rader under `apps` och `packages`. `main` är inslagen. Inget är mergat till `main`, ingen PR, ingen deploy, inga levande
databaser eller servrar rörda, inga betalda anrop.

**Verifierat på Linux (Node 24.24.0):** `npm run check` 4869 gick igenom, 333 överhoppade, 0 misslyckade.
Smoke och webbygget gick igenom på `cf1d1e7`. **Inte verifierat:** macOS, Windows, riktig Docker, riktiga sandlådor,
riktiga AI-konton, levande tjänster, två riktiga datorer.

## Viktigaste fynden och orsakerna
| Fel | Orsak |
|---|---|
| Synken kunde radera teamets filer | en oläsbar fil eller borttagen mapp tolkades som raderad |
| Filer saknades efter Apply (trolig orsak till `match.js`) | granskningen av hela jobbet sparades bara på sista uppgiften |
| Körningar hängde sig | två uppgifter höll agent och fil och väntade på varandra |
| Arbete byggdes om eller blev aldrig klart efter omstart | återställningen tappade läge, fynd och beroenden |
| Verktyg spärrat för alltid efter slut kvot | en gräns utan sluttid löpte aldrig ut |
| Möjlig betald API-användning | miljövariabler och Codex-inställningar släpptes igenom |
| Filer skrevs över eller nollställdes | läsfel behandlades som tom fil, som sedan sparades |

`match.js` är återskapat i test men **inte bevisat** för den verkliga körningen (NIGHT_LOCAL_FOLLOWUP, punkt 3).
Varje commit beskriver sitt problem och sin orsak.

## Säkerhet
Rättat: läsning och skrivning utanför projektmappen via länkar (moln, verktyg, synk, live), skydd för hemliga filer och
verktygsinställningar, inloggningar i sandlådan, leverantörsnyckel till fel adress, en krasch i Live-servern.
**Live-serverns rättelse bör driftsättas tidigt: grenen är publik.** Orättade säkerhetsfynd står inte här.
`npm audit --omit=dev`: 0 sårbarheter. Hela trädet: 15 i bygg- och utvecklingsverktyg, inget uppgraderat.

## Prestanda och tokens
Se NIGHT_BENCHMARKS.md. Uppmätt före sammanslagningen, inte om efteråt.

## Beslut som behövs
1. Hur grenen delas upp: den är långt över 400 rader. Förslag: en PR per område (Live-servern först).
2. Får verktygsinställningar (`.claude`, `.vscode`, `.mcp.json`) synkas mellan teammedlemmar?
3. Bekräftelse före massradering i synken?
4. Migrering som nekar en fil med namnet `.git` i `private.is_syncable_path`?
5. Ska en upptagen reservagent köas i stället för att uppgiften misslyckas?
6. Ska uppgifter som stoppats av kvotgräns starta själva när den återställts?

## Kvar
- Molnets publicering kan skriva över en ändring som görs mellan kontrollen och uppladdningen (kräver villkorad skrivning).
- `teams-service.ts`: återanslutning hämtar bara filsignalen.
- Första indexsökningen blockerar fortfarande cirka 0,65 s; namndetekteringen i synken är kvadratisk.
- Körningen ser högst 2 000 filer i integrationskontrollerna; lag får högst 6 mappnivåer.
- Kontroller körs inte om appen stängs efter sista uppgiften men före slutkontrollen.
- Namn med `:` eller `\\` stoppar en publicering på macOS och Linux.

## Så testar du lokalt
```bash
git fetch origin claude/gifted-cerf-yhbmf5
```
```bash
git switch claude/gifted-cerf-yhbmf5 && npm ci && npm run check && npm run start
```
Följ sedan NIGHT_LOCAL_FOLLOWUP.md.

## Nästa steg
1. Philip: granska och driftsätt Live-serverns rättelse.
2. Prova punkterna på Macen. 3. Dela upp i PR:er så att Windows- och macOS-CI körs.

## Varför natten slutade
Uppdragets större fynd är rättade och oberoende granskade. Det som återstår kräver beslut, Macen, levande tjänster
eller är små. Mer kod skulle mest öka granskningsbördan. En 5-timmarsgräns slog till en gång (återställd 03:00 UTC)
och arbetet återupptogs.

## Commits
| Commit | Vad |
|---|---|
| `ec596c6` | Granskningen: hela jobbets godkännande gäller filerna i alla uppgifter |
| `5b9166d` | Körmotorn: en återställd version går att lägga till i projektet |
| `b44ecb2` | Hosting: en fil som inte går att läsa stoppar publiceringen i stället för att hoppas över |
| `76a5c0e` | Arbetsytan: en avbruten kopiering låser inte teamets filer vid en gammal version |
| `a619441` | Förhandsvisningen: en fil med äldre datum kopieras också till den körande appen |
| `8a0611d` | Filer: en mapp bland de släppta filerna stoppar inte de andra |
| `fde9555` | Filer: en avbruten import lämnar ingen halv fil efter sig |
| `c18d13a` | Arbetsytan: en låst fil eller en försvunnen mapp raderar inte teamets filer |
| `e150e5a` | AI-motorn: två uppgifter som tar över varandras agent väntar inte längre på varandra för alltid |
| `950b861` | AI-motorn: Stop under helhetsgranskningen avslutar körningen som stoppad och går att återuppta |
| `e290173` | AI-motorn: granskarens fynd finns kvar när agenten först ber om en fil |
| `cbba5aa` | AI-motorn: en rättning faller tillbaka på uppgiftens egen agent när nästa agent har slut på användning |
| `765c73e` | AI-motorn: felande tester och filer som inte passar ihop skickas tillbaka även med en byggare |
| `3c617a9` | AI-motorn: en uppgift faller inte när agenten den frågar inte kan svara |
| `2c6af60` | AI-motorn: kostnadstaket som nås vid en granskning visas som kostnadstaket |
| `aa089f8` | AI-motorn: arbete två steg efter en underkänd uppgift står inte som klart |
| `0622c98` | AI-motorn: två oberoende granskningar görs aldrig av samma granskare |
| `df34e5c` | AI-motorn: stresstest med många uppgifter och agenter som felar |
| `4ad2fe2` | Leverantörer: en gräns utan sluttid spärrar i en timme, inte för alltid |
| `ff2d827` | Codex: återställningstiden följer med när användningsgränsen är nådd |
| `fba646e` | Claude Code: skilj slut kvot från andra fel, och läs när den fylls på |
| `b874ad2` | Leverantörer: tre vägar till betald API-användning stängs |
| `bb24f38` | Live-servern: en avbruten anslutning fäller inte servern |
| `14615af` | Live-servern: förnyad session överlever ett sent svar om den gamla |
| `b549e93` | Live-servern: återkontrollerna staplas inte när Supabase är långsamt |
| `2af895a` | Arbetsytans server: ett oläsbart index nollställer inte projektet |
| `cf85d9c` | Livevyn: bryggan tar bara bort filer som verkligen är borta |
| `c413e10` | Livevyn: ändringar under pågående läsning missas inte |
| `7fa87a3` | Livevyn: ett nätavbrott stänger inte av livevyn |
| `237632e` | Livevyn: en omdöpt fil går att publicera |
| `8d98acc` | Arbetsytan: ett svar som bryts halvvägs hämtas igen |
| `1131bd7` | Arbetsytan: hela fillistan läses i projekt med över tusen filer |
| `5541614` | Granskningen: en utlånad startfil som läggs tillbaka räknas inte som granskad |
| `9ceb6df` | Arbetsmapp: filer skrivs via en egen ny temporärfil |
| `964a007` | Tool Engine: filverktygen kontrollerar sökvägen även när den används |
| `f8a61c6` | Molnet: en sparpunkt innehåller bara körningens egna filer |
| `0a5e2e0` | Tool Engine: skyddade namn och verktygsinställningar jämförs likadant överallt |
| `290e352` | Tool Engine: verktygsinställningar återställs även när de inte går att läsa |
| `e18d7f9` | Livevyn: ett föreslaget ändringsförslag håller sig i projektmappen |
| `39df942` | Anslutningar: modeller hämtas bara från leverantörens egen adress |
| `8a1bf40` | Sandlådan: inloggningar i verktygsmappar hålls stängda |
| `cc504c1` | Synk: gits egna data delas inte heller när de är en fil |
| `e141889` | Resursindexet: slår upp beroenden och tester bara för träffarna som visas |
| `4d69b41` | Körhistoriken: varje händelse skriver inte längre om alla körningars loggar |
| `8c13166` | Teamet: projekt med fler än 200 filer nekas inte längre filer som finns |
| `dd92b6e` | Sökning i stora projekt: hittar allt, och låser inte fönstret |
| `fcfc526` | Agenternas read_file: hela rader, och vilken rad som kommer härnäst |
| `8900d56` | Planeraren: fillistan i prompten skriver varje mapp en gång |
| `49a54b9` | Delade projekt: läser bara filer som ändrats när körmappen uppdateras |
| `a5a32f8` | Synken: ignoreringsregler provas tillsammans, inte en i taget per fil |
| `dd9e399` | Leverantörer och AI-motorn: fem fel kring slut kvot, hittade i oberoende granskning |
| `f758072` | Tool Engine: skydd håller för länkade inloggningar, kolon i namn och stängda mappar |
| `409dd80` | Körhistoriken och synken: skriver aldrig över en logg som inte gick att läsa |
| `e8b2cba` | Live Sync: en anslutning som aldrig godkänns byts ut efter 15 sekunder |
| `f3fd014` | Molnkörning: en ny konflikt skriver inte över den förra kopian |
| `cafd356` | Molnkörning: en fil som inte går att läsa stoppar starten i stället för att hoppas över |
| `2a96307` | Live-vyn: publiceringens förhandsvisning visar alla filer |
| `cd3b80c` | Live-vyn: ett förslag på en fil som heter "Why?.md" går att godkänna på macOS och Linux |
| `abecaa3` | Molnkörning: en fil som inte går att läsa skrivs inte över när arbetet sparas |
| `b15b10e` | Biblioteket: ett namnbyte skriver aldrig över en annan fil |
| `2527686` | Förhandsvisningen: säger till när delar av appen inte kopierades |
| `43bdb6b` | Lagringen: en fil som inte går att läsa skrivs aldrig över som om den vore tom |
| `bc525d8` | Livekopian: en kollegas ändring skrivs aldrig över när protokollet inte går att läsa |
| `f900dc8` | Lagringen: fem små filer skrivs helt eller inte alls |
| `f89fe2a` | Kontosynken: ett läge som inte går att läsa är inte en första synk |
| `b0a3be3` | Förmågor: en ny import tar bort den gamla kopian sist |
| `c9e4bb7` | Molnprojekt: andras ändringar når teamets mapp även efter en låst fil |
| `87c8447` | Live-vyn: förhandsvisningens godkännande ändras inte av ordningen på gits svar |
| `969bf0c` | Lagringen: en misslyckad skrivning av anslutningar ändrar inte vad appen visar |
| `98dfd94` | Körningen: en ledig plats hos AI:n går till den som väntar |
| `5e50db8` | Körningen: en uppgift som väntar på en fil håller inte kvar sin agent |
| `e61296d` | Körningen: en AI vars gräns återställts används igen i samma körning |
| `ea0d534` | Testerna: panelens samtidiga granskningar mäts utan klocka |
| `fab53a9` | Körningen: en rättning efter omstart når det som byggts på den gamla versionen |
| `c1a91e8` | Körningen: det som ska rättas försvinner inte vid omstart eller fel hos AI:n |
| `f2e3fc7` | Körningen: levererat arbete byggs inte om när appen startas om |
| `a520ce6` | Körningen: uppgifter som väntar på slutgranskningen lämnas inte kvar |
| `e5bb676` | Körningen: kontrollen av helheten täcker arbetet från före en omstart |
| `cbcdd00` | Testerna: körningar som avbryts när som helst och startas om |
| `b30aa0c` | Biblioteket: .GIT och andra skyddade namn stoppas oavsett skiftläge |
| `77fd12e` | Git: en fil som heter "Why?.md" går att publicera på macOS och Linux |
| `4ab1bba` | Dela: en fil som heter "Why?.md" går att hämta till den egna mappen på macOS och Linux |
| `d7b9a0b` | Live: ett skadat register skriver inte över en kollegas ändring |
| `6f171ab` | Dela: en pausfil som inte går att läsa just nu avslutar inga pauser |
| `cf1d1e7` | Appen: uppdateringsval, Canvas-inloggning och fönsterplats skrivs helt eller inte alls |
| `d57fd01` | Körningen: varje uppgift får ett slutligt läge efter Stopp eller omstart |

## Ändrade filer
- `apps/cloud/src/hosting/source.test.ts`
- `apps/cloud/src/hosting/source.ts`
- `apps/cloud/src/production.test.ts`
- `apps/cloud/src/production.ts`
- `apps/cloud/src/project-files.test.ts`
- `apps/cloud/src/project-files.ts`
- `apps/desktop/src/main/access/access-service.ts`
- `apps/desktop/src/main/access/access.test.ts`
- `apps/desktop/src/main/access/change-ledger.test.ts`
- `apps/desktop/src/main/access/change-ledger.ts`
- `apps/desktop/src/main/access/discovery-read.test.ts`
- `apps/desktop/src/main/access/git.test.ts`
- `apps/desktop/src/main/access/git.ts`
- `apps/desktop/src/main/access/paths.ts`
- `apps/desktop/src/main/canvas/canvas-ipc.test.ts`
- `apps/desktop/src/main/canvas/canvas-ipc.ts`
- `apps/desktop/src/main/capabilities/profile-store.ts`
- `apps/desktop/src/main/capabilities/skill-store.ts`
- `apps/desktop/src/main/capabilities/skills.test.ts`
- `apps/desktop/src/main/chat-ipc.ts`
- `apps/desktop/src/main/connections/connections.test.ts`
- `apps/desktop/src/main/connections/store.ts`
- `apps/desktop/src/main/github/broker.ts`
- `apps/desktop/src/main/live/live-feed.test.ts`
- `apps/desktop/src/main/live/live-feed.ts`
- `apps/desktop/src/main/live/live-outbox.test.ts`
- `apps/desktop/src/main/live/live-outbox.ts`
- `apps/desktop/src/main/live/live-publish.ts`
- `apps/desktop/src/main/live/live-service.test.ts`
- `apps/desktop/src/main/live/live-service.ts`
- `apps/desktop/src/main/live/live-sim.fixture.ts`
- `apps/desktop/src/main/live/live-view.test.ts`
- `apps/desktop/src/main/main.ts`
- `apps/desktop/src/main/providers/claude-code.ts`
- `apps/desktop/src/main/providers/codex.ts`
- `apps/desktop/src/main/providers/limits-store.test.ts`
- `apps/desktop/src/main/providers/limits-store.ts`
- `apps/desktop/src/main/providers/process.ts`
- `apps/desktop/src/main/providers/providers.test.ts`
- `apps/desktop/src/main/providers/reset-time.test.ts`
- `apps/desktop/src/main/providers/reset-time.ts`
- `apps/desktop/src/main/providers/test-fixtures/fake-claude-chat.mjs`
- `apps/desktop/src/main/providers/test-fixtures/fake-codex-chat.mjs`
- `apps/desktop/src/main/providers/text-cli.ts`
- `apps/desktop/src/main/sandbox/desktop-launch.ts`
- `apps/desktop/src/main/sandbox/sandbox-ipc.ts`
- `apps/desktop/src/main/sandbox/sandbox.test.ts`
- `apps/desktop/src/main/sandbox/sandbox.ts`
- `apps/desktop/src/main/sandbox/sync.ts`
- `apps/desktop/src/main/share/apply-incoming.test.ts`
- `apps/desktop/src/main/share/apply-incoming.ts`
- `apps/desktop/src/main/share/incoming-pause.test.ts`
- `apps/desktop/src/main/share/incoming-pause.ts`
- `apps/desktop/src/main/stored-json.test.ts`
- `apps/desktop/src/main/stored-json.ts`
- `apps/desktop/src/main/sync/account-sync.test.ts`
- `apps/desktop/src/main/sync/account-sync.ts`
- `apps/desktop/src/main/team/checkpoint.ts`
- `apps/desktop/src/main/team/context-request.ts`
- `apps/desktop/src/main/team/execution.test.ts`
- `apps/desktop/src/main/team/execution.ts`
- `apps/desktop/src/main/team/handoff.ts`
- `apps/desktop/src/main/team/history.ts`
- `apps/desktop/src/main/team/large-project.test.ts`
- `apps/desktop/src/main/team/mission.ts`
- `apps/desktop/src/main/team/orchestration-stress.test.ts`
- `apps/desktop/src/main/team/orchestration.ts`
- `apps/desktop/src/main/team/panel.test.ts`
- `apps/desktop/src/main/team/planner.ts`
- `apps/desktop/src/main/team/recovery-stress.test.ts`
- `apps/desktop/src/main/team/reviewed-delivery.test.ts`
- `apps/desktop/src/main/team/runner.ts`
- `apps/desktop/src/main/team/settle.test.ts`
- `apps/desktop/src/main/team/team-service.ts`
- `apps/desktop/src/main/team/workspace.test.ts`
- `apps/desktop/src/main/team/workspace.ts`
- `apps/desktop/src/main/teams/live-sync.test.ts`
- `apps/desktop/src/main/teams/live-sync.ts`
- `apps/desktop/src/main/tool-engine/engine.ts`
- `apps/desktop/src/main/tool-engine/file-tools.test.ts`
- `apps/desktop/src/main/tool-engine/git-escape.test.ts`
- `apps/desktop/src/main/tool-engine/guard.ts`
- `apps/desktop/src/main/tool-engine/isolation.test.ts`
- `apps/desktop/src/main/tool-engine/isolation.ts`
- `apps/desktop/src/main/tool-engine/large-files.test.ts`
- `apps/desktop/src/main/tool-engine/tool-engine.test.ts`
- `apps/desktop/src/main/tool-engine/tools.ts`
- `apps/desktop/src/main/update/index.ts`
- `apps/desktop/src/main/update/update-ipc.test.ts`
- `apps/desktop/src/main/window-place.test.ts`
- `apps/desktop/src/main/workspace/library.test.ts`
- `apps/desktop/src/main/workspace/library.ts`
- `apps/desktop/src/main/workspace/managed-workspace.ts`
- `apps/desktop/src/main/workspace/registry.ts`
- `apps/desktop/src/main/workspace/remote-mirror.test.ts`
- `apps/desktop/src/main/workspace/remote-workspace.test.ts`
- `apps/desktop/src/main/workspace/remote-workspace.ts`
- `apps/desktop/src/main/workspace/resource-index.test.ts`
- `apps/desktop/src/main/workspace/resource-index.ts`
- `apps/desktop/src/main/workspace/run-folder.test.ts`
- `apps/desktop/src/main/workspace/run-folder.ts`
- `apps/desktop/src/main/workspace/sync-policy.test.ts`
- `apps/desktop/src/main/workspace/sync-policy.ts`
- `apps/desktop/src/main/workspace/workspace-sync.test.ts`
- `apps/desktop/src/main/workspace/workspace-sync.ts`
- `apps/desktop/src/ui/Preview.jsx`
- `apps/desktop/src/ui/library-ui.mjs`
- `apps/desktop/src/ui/library-ui.test.mjs`
- `apps/desktop/src/ui/livechat.css`
- `apps/live-server/src/server.test.ts`
- `apps/live-server/src/server.ts`
- `apps/live-server/src/workspace/store.ts`
- `apps/live-server/src/workspace/sync-policy.ts`
- `apps/live-server/src/workspace/workspace.test.ts`
- `docs/molnkorning.md`
