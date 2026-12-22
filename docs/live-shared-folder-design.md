# Live-vy av en delad mapp: undersökning och förslag (del 1)

Status: förslag. Inget är byggt (del 2 väntar på godkännande). Förutsättningen är uppfylld: slingfixen
ligger incheckad (`705e1e2` klienten, `4369f29` databasförslaget som inte är körd, `4a3daa6` mätning av anrop).

Det som är mätt är mätt med `apps/desktop/src/main/teams/live-baseline.test.ts` (två riktiga synkmotorer mot ett
minnesarbetsrum som följer samma regler som databasen). Det som är läst är läst i koden, med fil angiven.

## Kort svar

1. **Idag ser partnern inte bygget live, av två skäl.** (a) Filer som agenterna skriver hamnar i *din
   arbetsmapp*, men Cloud synkar en *annan* mapp (en spegel i appens egen data). De två är olika mappar.
   (b) Det finns ingen vy för "vad ändrades, vem, när": partnerns app skriver bara filerna i sin egen spegel.
2. **Cloud och GitHub krockar inte**, för de rör inte samma filer. `.git` skickas aldrig via Cloud.
3. **Trafiken blir liten**: cirka 2 000 Realtime-meddelanden för ett tretimmarspass med två personer (slingan
   gav 8 000 000 på ett dygn), och designen har tak per minut som gör att den inte kan växa förbi cirka 10 000
   i timmen även om något går fel.
4. **Förhandsvisning**: partnern kör sin egen kopia av appen från den synkade live-kopian. Kräver Docker för
   appar med server. Sidor och dokument visas utan Docker.
5. Databasen behöver **en tabell, en kolumn och tre funktioner**. Förslaget är skrivet och provkört mot en lokal
   PostgreSQL med alla 30 migrationer (körs två gånger utan fel). Det ligger i `supabase/proposed/` och är
   inte körd mot produktion.

## 1. Vad som redan fungerar, och vad som saknas

**Fungerar (bevisat i testet):** om båda har projektet länkat med Cloud (`Keep files in 0rqestra Cloud`) och A sparar
`server/index.js`, laddas filen upp (ett anrop per fil), servern skickar en signal `workspace_changed`, B:s
motor hämtar ändringslistan och skriver filen i B:s spegel inom ett par sekunder (debounce 400 ms + 1 s
"sätta sig" + hämtning; `workspace-sync.ts` `WorkspaceSyncController`). Ändras samma fil på båda sidor blir det
en konflikt och ingen skrivs över (test 3, samma regel som idag).

**Saknas för att partnern ska *se* det:**

| Lucka | Var det syns i koden |
|---|---|
| Cloud synkar spegeln, inte din arbetsmapp. När du slår på Cloud läggs spegeln till som plats med `primary: "if-app"` (`workspace/index.ts:75`): den blir bara primär om projektet saknade en egen mapp. Har du en lokal mapp eller GitHub-mapp som primär (det vanliga) skriver agenterna där, och spegeln får bara en engångskopia (`seedFrom`, `teams-service.ts:1930`). **Det är den främsta förklaringen till "partnern ser inget".** | `resolver.ts:139-156`, `teams-service.ts:1925-1933` |
| Ingen "vad ändrades"-vy: `CycleReport` har bara sökvägar, inte vem/när. Ändringsloggen (`workspace_events`) har path, hash, aktör och tid, men appen visar den inte. | `workspace-sync.ts:106`, `work-log.ts` |
| Innehållet hämtas direkt för *varje* ändrad fil, även om partnern aldrig öppnar den (test 1: 2 ändrade filer = 2 nedladdningar). | `workspace-sync.ts` `download`, `applyPut` |
| Ingen diff, ingen skrivskyddad filvy, inga kommentarer, ingen idékö, inget läge. | saknas |
| Förhandsvisningen läser appens egen projektmapp, inte spegeln (`resolver.ts:119`, `team-ipc.ts:196`). | |

**Hur det är idag per projekttyp (frågan "Cloud, GitHub eller båda?"):**
- *GitHub-projekt utan Cloud:* inga filer synkas live alls. Teams-länken klonar repot (`shared-checkout.ts`) och man delar via commit/push/pull.
  Det är därför partnern får se något först när du "gjort klart och publicerat".
- *Cloud-projekt:* filer synkas via Cloud (spegeln). Cloud är valfritt per projekt och sätts på av ägaren eller en workspace-admin.
- Båda kan finnas samtidigt för samma projekt, men som två skilda mappar.

## 2. Hur Cloud och GitHub samsas

Principen du ville ha: **Cloud = live-kopian, GitHub = publicering.** Det stämmer med koden om vi lägger en liten
bro mellan dem, som inte rör synken.

**Bekräftat (test 2 + regler):** `.git` följer aldrig med, på någon nivå (`.git/config`, `sub/.git/HEAD`). Regeln finns
på tre ställen som alla vägrar det: klienten (`builtinExclusion`), arbetsrumsservern och databasen
(`private.is_syncable_path`). `.github/` (workflows) är vanliga spårade filer och följer med; det är avsiktligt, de
behövs för att publicera, och de är inte hemliga. Cloud och git slåss därför inte om filer: git äger `.git`, Cloud
äger arbetsfilerna.

**Förslag, två delar:**

**A. Bron "min mapp → live-kopian" (`LiveOutbox`, ny, enkelriktad).** Den som bygger har sin arbetsmapp (primär plats)
som sanning. Bron bevakar den med `fs.watch`, väntar 2-3 sekunder efter senaste ändringen, och kopierar ändrade
filer till Cloud-spegeln (efter den strängare filtreringen i punkt 7). Spegeln synkas sedan av den *oförändrade*
motorn. Bron kopierar bara om innehållets hash skiljer sig, så en kopia som redan är i fas ger ingen signal.
Den ändrar inte hur synk, konflikter eller Cloud-lagringen fungerar. Den skriver aldrig i din arbetsmapp.
Alternativet att göra Cloud-spegeln till primär plats är sämre: då flyttar agenterna ut ur din mapp och ditt
GitHub-utcheckade läge.

Skyddsregel: om en fil i spegeln skiljer sig från det bron senast skrev och från din mapp (någon annan ändrade den i Cloud)
hoppar bron över filen och visar "krockar", i stället för att skriva över.

Live-vyn är **valfri per projekt**: den som bygger trycker *Starta live-vy*. Före det ändras ingenting för något projekt.

**B. "Publicera till GitHub" (bara när du trycker).** Flödet bygger på det som redan finns: `gitCommit` och
`gitPush` i `access/git.ts` (användarens egna knappar, aldrig en agent, med egen inloggning, ingen force-push).
1. Du trycker *Publicera*. Appen jämför live-kopian med din GitHub-mapp (`git status`) och visar en sammanfattning:
   antal nya/ändrade/borttagna filer, filnamn, och diff per fil. Filer som live-filtret håller undan listas som "ingår inte".
2. Du godkänner (eller avbryter). Ingenting skickas före det.
3. Commit görs av de listade filerna med ditt meddelande, sedan push av den gren du står på. Misslyckas pushen
   (någon annan har pushat först) vägras den, inget går förlorat, och du får samma text som idag.
Eftersom din arbetsmapp *är* din GitHub-mapp (punkt A skriver aldrig tillbaka) behövs ingen kopiering för
publicering: det är samma sak som dagens Commit/Push-knappar, med en bättre sammanfattning. För ett projekt
som bara finns i Cloud (utan git-mapp) visas knappen avstängd med förklaring.

## 3. Trafikbudget

**Vad en "Realtime-meddelande" är här:** varje `realtime.send` räknas som 1 skickat + 1 levererat per lyssnare. Med två
personer på samma ämne: **3 meddelanden per signal**.

**Signalerna i designen, och bara dessa** (alla på det befintliga ämnet `teams:<projekt>:briefs`, inga nya kanaler):

| Signal | Bär | Skickas när | Tak |
|---|---|---|---|
| `workspace_changed` | versionsnummer | en fil laddats upp | en per filändring (nu); förslag: sammanslagen till högst 1 per 2 s |
| `work_changed` (finns i förslaget `…090000`) | versionsnummer | en arbetsloggrad | högst 1 per 5 s per projekt |
| `live_changed` (ny, i `…100000`) | inget | kommentar, idé eller beslut | högst 1 per 5 s per projekt |

**Innehåll skickas aldrig i en signal.** Partnern får "fil X ändrades, version N" (som loggraden redan bär: sökväg, hash,
aktör, tid) och hämtar innehållet först när hen öppnar filen (en Storage-läsning, cachad på hash).

**Räkneexempel: ett pass på 3 timmar, A bygger, B tittar** (pessimistiska siffror):

| Källa | Antal | Meddelanden (×3) |
|---|---|---|
| Filuppladdningar | 200 | 600 |
| Arbetsloggrader (uppgift startad/klar/granskad), 40 uppgifter × ca 5 | 200 | 600 (utan `…090000`; med den högst lika många, oftast färre) |
| `workspace.version` (högst 1/min, bara när filer flyttats) | ≤ 180 | ≤ 540 |
| Kommentarer, idéer och beslut | 60 | ≈ 180 |
| **Summa** | | **≈ 1 900** |

Slingan gav cirka 8 000 000 på ett dygn, alltså cirka 1 000 000 per tre timmar: **ungefär 500 gånger mer.** Även
värsta fall med taken: 30 fil-signaler + 12 arbetssignaler + 12 live-signaler per minut × 3 = högst ca 160 per minut,
**≤ 10 000 i timmen** per projekt, oavsett vad som händer. Klientsidan har dessutom redan en brytare
(`workspaceChanged`: fler än 20 signaler/min utan att någon fil flyttats = sync högst var 10:e sekund + varning)
och anropsmätaren (`call-meter.ts`, 120 anrop/min).

**Anrop (inte Realtime) för B:** en `workspace_changes`-läsning per signal (debounce 1 s), en nedladdning per öppnad fil,
ingen annan. Utan att filvyn är öppen ändras ingenting.

**Regel: ingen signal får skapa en ny signal.** Så här är det garanterat i designen:
1. *Mottagare läser bara.* `workspace_changed`, `work_changed` och `live_changed` leder till `select`/`rpc` som läser. Ingen
   signalhanterare skriver något.
2. *Skrivningar har bara fyra orsaker:* en fil ändras på disk (människa eller agent), motorn rapporterar en
   uppgiftshändelse (finns, ett idempotent id per händelse), en person klickar (kommentar, idé, beslut, läge), eller
   din Managers utvärdering av en ny idé (se 5).
3. *Utvärderingen reagerar bara på nya idéer och frigjorda reservationer*, aldrig på sina egna skrivningar (hänvisar bort
   rader där aktören är jag), flyttar status bara framåt, och gör högst 5 utvärderingar per idé med minst 15 sekunder
   emellan (kolumnen `evaluations`, kontrollerad i databasen).
4. *Bron kopierar bara vid ändrad hash*; en ändring som kommer från motorn skriver aldrig tillbaka via bron
   (bron ser bara din arbetsmapp, inte spegeln).
5. *Taken ovan sitter i databasen* (en signal per 5 s, 30 anteckningar/min och person), så en trasig äldre app kan inte
   pumpa upp trafiken.
Testet i del 2 bygger exakt den situationen som orsakade slingan (två klienter, alla signaler till båda) med de nya
signalerna och räknar meddelanden för 200 filsparningar, och kräver att talet slutar växa när A slutat skriva.

## 4. Förhandsvisning av den körande appen

Appen körs hos dig. Att strömma den (bild eller proxy) vore trafik hela tiden och kräver att din dator är på och nåbar.
**Förslag: partnern kör sin egen förhandsvisning från live-kopian.** Inget strömmas.

- Knappen *Öppna förhandsvisning* i live-vyn slår på en **skrivskyddad hämtning** av live-kopian till en egen mapp på
  partnerns dator (`WorkspaceSync` med `canWrite: false`, finns redan för läsroll: "Viewers only receive"). Den är av när
  förhandsvisningen är stängd, så ingen extra trafik annars. Sedan visas den med dagens förhandsvisning
  (`main/sandbox/`), som får en ny valfri källmapp (idag läser den bara appens egen projektmapp, `resolver.ts:119`).
- **Docker krävs för appar med server** (idag finns bara det körsättet: låst container, `sandbox/sandbox.ts`).
  **Sidor och dokument kräver inte Docker**: de visas direkt i förhandsvisningens ram (`preview/products.ts`).
  Något annat körsätt utan Docker finns inte i koden idag; det står bara i prompter. Jag bygger inget nytt.
- **Om partnerns dator inte kan köra den** (ingen Docker, för svag): knappen visar samma tydliga besked som idag med
  knappen *Installera/Starta Docker*, och live-vyn (filer, diff, kommentarer) fungerar ändå helt. Du kan i en senare
  version lägga till "Dela en skärmbild" (en bild, på begäran, inte ström); det ingår inte i det här förslaget.
- Kostnad: hela live-kopian laddas ner en gång när förhandsvisningen slås på (utan `node_modules`, byggmappar), därefter bara ändringar.

## 5. Idéflödet

```
Partnern (B)               Databasen                        Du (A)                         Din Manager
kommentar/idé  --add_live_note-->  live_notes (+ live_changed, max 1/5 s) -->  läser listan  
   status: noted (Bara titta)  eller  waiting (Samarbeta)
                                                         waiting --> kön --> [Godkänn][Avvisa][Låt Managers]
                                                                              |
                                      Samarbeta: utvärdering (kod, ingen AI) --+--> krockar? ja: blocked + skäl
                                                                                      nej: merged + delad uppgift
```

1. **B skriver** en idé (kort text, valfritt knuten till fil/rad). `add_live_note` lagrar en rad (aldrig filinnehåll eller
   samtal), högst 1 000 tecken, 30 per minut. I **Bara titta** blir statusen `noted`: den syns hos dig men köas, slås
   ihop och tillämpas aldrig av något. I **Samarbeta** blir den `waiting`.
2. **Kön hos dig** visar status: väntar / sammanlagd / avvisad / krockar med fil X. Du kan Godkänna, Avvisa, eller
   Låta Managers lägga in den. En `noted`-idé kan du lyfta in i kön med ett klick.
3. **Automatisk inläggning (Samarbeta).** Din app går igenom nya `waiting`-idéer med *kod, utan AI-anrop*, med samma
   register som används idag:
   - **Hård krock** (idén väntar): en aktiv reservation (`task_reservations`) eller en tagen delad uppgift
     (`shared_tasks` med status `claimed`) täcker en av idéns filer (`private.paths_overlap`). Status `blocked` med skäl, till
     exempel "krockar med server/index.js (du kör: Bygg inloggning)".
   - **Mjuk överlappning** (läggs in med en notering): en *planerad* uppgift i `task_registry` rör samma arbetsområde
     (som dagens `warn`).
   - **Ingen krock:** statusen blir `merged` och en vanlig delad uppgift (`shared_tasks`, nyckel `idea:<id>`) skapas med idéns
     filer. Din Manager plockar den som vilken öppen delad uppgift som helst. Vilka filer en idé *gäller* tolkar din Manager
     om idén saknar fil, men det sker vid planering, inte i utvärderingen.
   - Databasen kontrollerar krocken en gång till i `decide_live_note` och vägrar `merged` om en reservation täcker filen,
     oavsett vad appen tror (samma princip som dagens "path_reserved").
4. **Krock:** idén väntar kvar i kön med skälet. Den prövas om när reservationen släpps (befintlig händelse), högst 5
   gånger per idé, minst 15 s emellan. Du kan godkänna den manuellt ändå först när filen är ledig.
5. **Vid hög belastning** behövs inget extra: ett beslut är en rad och en signal per 5 s.

Gruppchatten kan länka till en fil eller rad som en vanlig text (`orq://file/<sökväg>#L12`) som live-vyn öppnar. Det
kräver ingen databasändring: `team_messages` bär texten.

## 6. Lägen och behörighet

- **Vem växlar:** den som bygger, per projekt: projektets ägare, eller en redaktör som ägaren gjort till workspace-admin
  (samma behörighet som styr Cloud-inställningen idag, `project_workspace_admins`). `set_live_mode` kontrollerar det i databasen.
  Standard är **Bara titta**.
- **Bara titta:** partnern läser filträd, filer och diff, och kan kommentera (även en läsroll). Idéer och förslag på
  redigering sparas som `noted` och rör aldrig bygget. Inget partnern gör ändrar filer, uppgifter, reservationer eller kön.
- **Samarbeta:** redaktörer kan skicka idéer (till kön), kommentera, ge uppgifter till sina egna agenter (de arbetar i
  partnerns egen mapp och påverkar bara din mapp om du godkänner), och föreslå redigeringar. Läsroll kan bara kommentera.
- **Partnerns egen kopia skickar inte upp något.** I ett projekt med live-vy på körs en medlems motor som läs-bara (`canWrite: false`, finns idag
  för läsroll) så länge hen inte är byggare: allt hen vill bidra med går via kommentar, idé eller redigeringsförslag.
  Det är en klientregel (`teams-service.ts` `engine()`); databasen tar fortfarande emot skrivningar från en redaktör. Vill du ha den
  spärren i databasen också (i `sync_put_file`) är det en ändring av grunden som jag bara föreslår, inte gör.
- **Redigera filer utan att skriva över ditt arbete.** Partnerns redigering sparas inte i din mapp. Den lagras som ett *förslag*
  (`kind = 'edit'`): ny version som vanligt Cloud-innehåll (hash) plus versionen den gjordes från. Du ser en diff. Det
  tillämpas bara om filen hos dig fortfarande har samma version som förslaget utgick från (annars: krock, båda
  versionerna visas, som dagens konfliktregler) och ingen reservation täcker filen. Tillämpningen skriver du i din
  mapp med samma granska-och-tillämpa-väg som agenternas ändringar (`access-service.ts`). Ingen automatisk överskrivning, någonsin.

## 7. Hemligheter och det som aldrig delas

Det finns redan ett första lager (`sync-policy.ts`, spegel i servern och databasen): `.env` och `.env.*`, nycklar
(`*.pem`, `*.key`, `id_rsa` ...), `credentials*`, `.npmrc`, `.ssh/` m.fl., `node_modules`, cacher, `.git`. Det vägrar både vid sändning och mottagning.

**Mätt lucka (test 2):** `notes/`, `dist/`, `build/` och `logs/` följer idag med om de ligger i en Cloud-mapp, för de är inte
uteslutna. Och en fil som *heter* något vanligt men innehåller en nyckel stoppas inte.

**Förslag: ett andra, strängare lager, `liveExclusion(rel, innehåll)`**, som används på tre ställen: (1) bron (filerna når aldrig
Cloud), (2) live-vyns API (filen listas eller öppnas aldrig), (3) innehållsläsning. Det lägger till:
- Mappar: `notes/`, `logs/`, `build/`, `dist/`, `out/`, `coverage/`, `.orqestra*`, `tmp/`, `temp/`.
- Filnamn som *liknar* hemligheter: innehåller `secret`, `credential`, `token`, `password`, `apikey`, `api-key`, `service-account`,
  slutar på `.env`, `.envrc`, `.keystore`, `.sqlite`, `.db`, `.log`.
- Innehåll (de första 8 kB av textfiler): `-----BEGIN … PRIVATE KEY-----`, `AKIA…`, `sk-ant-`, `ghp_`, `xox[bp]-`, `AIza…`, rader
  som `SECRET=…`/`API_KEY=…` med värde. En träff håller undan *filen* ("hålls inne: ser ut att innehålla en nyckel").
  Falska träffar döljer en fil, de läcker inget. Du ser listan över undanhållna filer med skäl.
- Agenternas samtal och minne lagras i appens egen data, aldrig i projektmappen, och arbetsloggen bär bara korta titlar
  (`work-log.ts`). Inget av det kan nå live-vyn. Testet bevisar det genom att lägga både `.env`, nyckelfiler, `notes/` och en
  agentkonversation (där de lagras) och kräva att B aldrig ser dem.

Valet **hur strängt**: lagret ovan gäller *bara live-vyn och bron* (ändrar inte hur Cloud-synk av en Cloud-primär mapp
fungerar). Ett Cloud-projekt vars primära mapp redan är spegeln kan fortfarande ha `notes/` i Cloud; då visar live-vyn dem inte,
och jag visar en varning till ägaren. Vill du att filtret också ska gälla i själva synken (databasens `is_syncable_path`)
är det en separat ändring av grunden som du i så fall måste besluta om.

## 8. Databasen

Förslaget är `supabase/proposed/20261216100000_live_view.sql` (flyttad 2026-12-20 till `supabase/migrations/20261218143256_live_view.sql`, se `live-view-rollout.md`; inte körd mot Supabase när det här skrevs; provkörd två gånger på en
tillfällig lokal PostgreSQL med alla 30 migrationer, som sedan stängdes).

- `shared_projects.live_mode` (`watch` | `collaborate`, standard `watch`) och `live_signal_at` (för taket 1 signal/5 s).
- **En ny tabell** `live_notes` för kommentarer, idéer och redigeringsförslag med status, skäl och krockfiler. Jag hittade ingen
  befintlig tabell att återanvända: `team_messages` är chatten, `project_notes` är 280-teckens vännoteringar mellan två
  personer, `checklist_items` är en lista, `shared_tasks` är Managers uppdrag med ägarlås. Däremot **återanvänds**
  `shared_tasks`, `task_reservations`, `task_registry` och Cloud-lagringen för det som sker *efter* att en idé godkänts.
- Funktioner: `add_live_note` (partner), `decide_live_note` (bygget; versionskontroll, framåtriktad status, krockkontroll),
  `set_live_mode`. Läsning via vanlig RLS (projektmedlemmar).
- Signalen `live_changed` på det befintliga ämnet, max 1 per 5 s.
- **Rekommenderat men separat (inte med här):** ändra `append_workspace_event` i det redan föreslagna
  `20261216090000_stop_workspace_log_loop.sql` så att `workspace_changed` slås ihop till högst 1 per 2 s. Båda filerna definierar om samma
  funktion, så det ska göras i en fil, inte i två. Live-vyn fungerar utan det; taket i punkt 3 blir bara högre.

## Det jag behöver att du bestämmer

1. **Bron (2A)**: godkänner du att live-kopian matas från din arbetsmapp med en enkelriktad bro, i stället för att göra Cloud-spegeln primär?
2. **Hur strängt filtret (7)**: bara live-vyn och bron (mitt förslag), eller också i själva synken?
3. **Databasförslaget**: ok att jag bygger del 2 mot den (jag kör inget mot Supabase; du granskar och kör)? Och vill du ha 2 s-sammanslagningen av `workspace_changed` i `…090000`?
4. **Standardläge** **Bara titta** för nya projekt, ok?

## Så bygger jag del 2 (kort)

- Main: `live/live-filter.ts` (undantag), `live/live-outbox.ts` (bron), `live/live-feed.ts` (ändringsflöde ur `workspace_changes`, lazy
  innehåll + cache, diff), `live/live-notes.ts` (kommentar/idé/kö/utvärdering), `live/publish.ts` (sammanfattning, commit, push). IPC + preload.
- UI: `LiveView.jsx` (rubrik "Edwin bygger · Live", filträd, filvy, diff, aktivitetsrad, kö, lägesväxlare), ljust/mörkt, tangentbord, skärmläsare, Motion-inställningen.
- Tester med fake-Supabase och två klienter enligt din lista, inklusive meddelanderäkning för 200 filsparningar.

## Del 2: vad som byggdes (och avvikelser från ovan)

Byggt enligt designen, med mina rekommendationer som svar på de fyra frågorna (bro, filter bara för live-vyn, databasförslaget
som du kör själv, **Bara titta** som läge när du startar live-vyn).

- `main/live/`: `live-filter` (strängare filter), `live-outbox` (bron), `live-feed` (ändringsflöde, innehåll hämtas vid öppning), `live-diff`,
  `live-notes` (kommentar/idé/redigering, kö och utvärdering), `live-publish` (sammanfattning, commit, push), `live-service` (allt samlat).
  Kopplat via `teams-service.ts` (`liveContext`, partnerns kopia blir skrivskyddad medan live-vyn är på), `teams-ipc.ts`, `presence.ts`
  (`live_changed`), `preload.ts` (`teams.live`) och `sandbox-ipc.ts` (`live:preview-start`).
- UI: `LiveView.jsx`, `live-ui.mjs`, `live-view.css`; knappen **Live** i projektets huvud och **Live view…** i projektmenyn (bara för projekt med Cloud).
- Avvikelser: (1) redigeringsförslag lagras som text i `live_notes.edit_text` (högst 200 000 tecken), inte som Cloud-innehåll: ett Cloud-innehåll som
  inte blivit en filversion städas bort efter ett dygn. (2) `live_mode` har även värdet `off` (standard), så inget ändras för projekt som inte startat live-vyn.
  (3) "Öppna förhandsvisning" hämtar en skrivskyddad kopia av live-filerna och kör appen i Docker på partnerns dator, och öppnar den i webbläsaren;
  den visas inte i förhandsvisningsrutan. Sidor och dokument utan server har ingen separat förhandsvisning än. (4) Sammanslagningen av `workspace_changed`
  till högst 1 per 2 s ligger nu i förslaget `…090000` (kolumnen `file_signal_at`), provkörd lokalt: 20 filhändelser i en följd gav 2 signaler.
  En ändring inom fönstret annonseras inte själv; mottagarna hittar den vid nästa läsning (var 30:e s, var 20:e s med live-vyn öppen).
