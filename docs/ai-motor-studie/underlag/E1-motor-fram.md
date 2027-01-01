# E1: Kritisk kartläggning av AI-motorns främre del (prompt → plan → körstart)

Granskningsagent E1, nattlig studie 1 januari 2027. Gren `Philip`, commit `14edc094`. Underlaget bygger på koden
(fil:rad; sökvägar utan katalog avser `apps/desktop/src/main/`, `ui/` och `main/` avser `apps/desktop/src/ui/` och `apps/desktop/src/main/`) och egna mätningar med skript i
`/tmp/claude-0/s/154889724194/scratchpad/exp/E1/` (`measure.test.ts`, `classifiers.test.ts`; de anropar de riktiga
promptbyggarna och klassificerarna, inga AI-anrop). Befintliga prov kördes: 7 testfiler, 153 prov, alla gröna
(`chat-service`, `prompt-parts`, `tool-plan-rules`, `work-mode`, `triage`, `lead`, `orchestrator`).

Märkning: [Bevisat] = läst i koden eller mätt av mig. [Sannolikt] = min slutsats ur koden. [Hypotes]. [Att testa].
Tokens är uppskattade som tecken/4 (svensk text och JSON ger snarare tecken/3,5, alltså 10–15 % fler tokens).

## 1. Flödet från prompt till körstart

### 1.1 Sekvensdiagram (standardfallet i Dev: Auto, prenumerationer, "Agents use tools" på)

AI-anrop är numrerade **A1–A7**. Allt annat är kod. Vilka anrop som körs beror på fallet (se 1.2).

```mermaid
sequenceDiagram
    autonumber
    actor P as Person
    participant UI as Fönstret (App.jsx, chats.mjs)
    participant IPC as chat-ipc.ts
    participant CS as ChatService.start (chat-service.ts)
    participant R as Router (intelligent-routing.ts, lead.ts)
    participant AI as Claude Code / Codex CLI
    participant TS as TeamService (team-service.ts)
    participant RUN as TeamRun (runner.ts)

    P->>UI: skriver meddelande
    UI->>UI: needsProject() i Chats (chats.mjs:223 → buildIntent, wantsTeam, BUILD_VERBS)
    alt Chats och reglerna ser en produkt
        UI->>UI: promoteChat → nytt projekt med bara Managern
    end
    UI->>UI: accessRequestFor / quickFix (av som standard) / wantsNewRepo
    UI->>IPC: chat.send(team, memory, coordination, lead, agentTools …)
    IPC->>IPC: await providers(false): status() för alla verktyg (cache nollad efter varje svar)
    IPC->>CS: start()
    CS->>CS: PROJECT_NEEDED-kortslutning i Chats (rad 431–435)
    CS->>CS: strict? plansNow = willPlan() (rad 465, 498)
    CS->>R: chooseLead + answerFor / pickTool + autoModelChoice + atPlanFloor (rad 502–535)
    opt Orqestra AI och reglerna osäkra
        CS->>AI: A1 advisor: hur svårt? (rad 644–657)
    end
    opt Fråga om aktuella fakta
        CS->>CS: webbsökning via Orqestra AI-gateway (rad 630–642)
    end
    CS->>AI: A2 Manager: svar ELLER plan direkt (rad 782)
    opt Managern ber om biblioteksfiler / uppgiftsdetaljer
        CS->>AI: A3 samma modell igen (rad 788–803, 835–845)
    end
    opt Svar = PLAN_NEEDED (ordlistan missade arbetet)
        CS->>R: planChoice: Lead / personens modell / autoModelChoice("planning")
        CS->>AI: A4 Manager i planMode (rad 895–908)
    end
    opt Orqestra AI, ej team: korsgranskning eller ensemble
        CS->>AI: A5 peer review / ensemble (rad 705–775, 805–833)
    end
    AI-->>UI: plan (orqestra-plan) eller brief (orqestra-plan-request)
    opt Brief: projektet har en Planner (startteamet)
        UI->>TS: team.plan()
        TS->>AI: A6 "första orkestratorn" betygsätter briefen (LEVEL_PROMPT, team-service.ts:917)
        TS->>AI: A7 Planner skriver planen (team-service.ts:892)
    end
    UI->>UI: autoStart (App.jsx:1284–1297) → teamForPlan skapar agenter och väljer verktyg
    UI->>TS: team.start → prepare() (validering, playbook, ambition, budget)
    TS->>RUN: launch → makeRun eller bestOf (Max quality)
    RUN->>RUN: runWorkMode + chooseRunMode (runner.ts:4900) – läget räknas om
    RUN->>AI: första arbetaranropet (runner.ts:1455, enda anropsstället) = första kodraden
```

### 1.2 Kodvägar som avgör vilka anrop som körs [Bevisat]

| Beslut | Var | Hur |
|---|---|---|
| Chats → projekt | `ui/chats.mjs:223`, `main/visual-format.ts:90`, `chat-service.ts:431`, prompten `GENERAL_RULE` (`providers/history.ts:397`) | Tre lager: fönstrets regler, samma regler i main, och modellens eget `PROJECT_NEEDED` |
| Strikt Manager eller äldre prompt | `chat-service.ts:465`, `manager-role.ts:19`, `history.ts:567` | Strikt bara om teamet har en agent utöver Managern. **Ett nytt projekt har bara Managern** (`App.jsx:581`), så första bygget får den äldre, längre prompten |
| Planinstruktioner i första anropet | `history.ts:517` `planningPrompt` → `wantsTeamWork` (`:348`) + `isSpecialistWork` | Ordlistan `WORK` (`history.ts:344`). Missar den, svarar modellen `PLAN_NEEDED` och ett andra anrop görs |
| Managern planerar eller Planner | `history.ts:286` `hasWorkingPlanner` | Bara när en Planner finns (startteamet via "Create team", `ui/live-chat.mjs:1993`) |
| Arbetsläge före planering | `chat-service.ts:98/566`, `team-service.ts:888`, `team/work-mode.ts:95` | Ordlistor (`GAME`, `SITE`, `APP`, `LARGE` …). Räknas om vid start (`runner.ts:4900`) |
| Start | `ui/App.jsx:1284–1297` | Planer startar automatiskt om inte projektet valt "Confirm plans" |

## 2. AI-anrop och promptstorlek före första kodraden

### 2.1 Uppmätta promptstorlekar (tecken, uppskattade tokens) [Bevisat, mätt]

Mätt med de riktiga byggarna (`buildPromptParts`, `plannerPromptParts`). "Fast" är den del som Claude Code lägger i sin
systemprompt (`--append-system-prompt-file`, `providers/claude-code.ts:174`) och kan cachas. **Inte medräknat:** Claude
Codes egen standardsystemprompt, som finns kvar i chattläget eftersom Orqestra lägger till i stället för att ersätta
(storlek okänd, ej mätt), samt historik, minne, projektstatus och biblioteksfiler (0 i mätningen: första meddelandet).

| Scenario | Enkel fråga | Liten ändring ("Ändra bakgrundsfärgen …") | Racingspelet |
|---|---|---|---|
| Chats (inget projekt) | 5 149 tkn ≈ 1 290 tok | 5 140 ≈ 1 290 | 5 263 ≈ 1 320 (men går till projekt, se nedan) |
| Nytt projekt, bara Managern (äldre prompt) | 5 628 ≈ 1 410 | **16 767 ≈ 4 190** (planprompt) | **16 890 ≈ 4 220** |
| Samma, verktyg på (arbetsläge `lead`) | 5 628 ≈ 1 410 | 16 116 ≈ 4 030 | 16 239 ≈ 4 060 |
| Projekt med agentteam (strikt Manager) | 3 935 ≈ 980 | 10 227 ≈ 2 560 | 10 350 ≈ 2 590 |
| Startteam med Planner: Managerns brief | 3 972 ≈ 990 | 4 184 ≈ 1 050 | 4 307 ≈ 1 080 |
| + Planner-prompten (läge `lead`) | – | 12 289 ≈ 3 070 | 12 535 ≈ 3 130 |
| + orkestratorns betygsanrop | – | 378 + brief | 378 + brief (≤ 4 000) |

Fasta regler dominerar: i nytt projekt är 16 328 av 16 890 tecken (97 %) fasta regler, och användarens meddelande är
164 tecken. Planregler som skickas för att ändra en bakgrundsfärg är desamma som för ett 3D-spel.

### 2.2 Antal AI-anrop före första kodraden [Bevisat i kod; utdata-tokens ej mätta]

| Fall | Väg | AI-anrop före kod | Inmatning (uppsk.) | Modellnivå för planen |
|---|---|---|---|---|
| **Enkel fråga** "Vad är skillnaden mellan let och const?" | Ingen kod skrivs. Dev: 1 anrop (A2). Commercial/Orqestra AI: reglerna säger `certainty: uncertain` → +A1 advisor | 1 (Dev), 2 (Commercial) | ≈ 1 000–1 400 tok + CC:s systemprompt | – (svar). Bedöms som "code change", score 1, fast det är en fråga |
| **Liten ändring**, verb i listan ("Ändra …", "Lägg till …") | A2 med planprompt → plan med 1 uppgift → autostart | 1 | ≈ 2 600 (team) / 4 200 (nytt projekt) | score 1 → ingen golvnivå |
| **Liten ändring**, verb utanför listan ("Gör knappen större", "Byt färg …", "Öka …", "Flytta …") | A2 utan planregler → modellen måste svara `PLAN_NEEDED` → A4 med planprompt | 2 | ≈ 1 000 + 2 600 | `atLeast(…, 1.5)` (`chat-service.ts:881`) |
| **Liten ändring** med Quick fix på (av som standard, bara Dev) | Ingen Manager: `triageRules` → Builder direkt | 0 | – | – |
| **Racingspelet** från Chats (vanligaste vägen) | Fönstret flyttar till nytt projekt (0 anrop) → A2 planerar direkt, rutad som planering på `xhigh` | 1 | ≈ 4 100–4 200 | `xhigh` (score 4) – G2 är rättad [Bevisat] |
| **Racingspelet** med startteam (Planner) | A2 brief → A6 betyg → A7 Planner | 3 | ≈ 1 080 + ~1 100 + 3 130 ≈ 5 300 | A6/A7 via `chooseOrchestrator` |
| Racingspelet om reglerna i Chats missar | A2 i Chats svarar `PROJECT_NEEDED` → fönstret skickar om → A2 igen | 2 | + ≈ 1 300 | – |

Slutsatser:
- För ett stort bygge är framänden **billig i tokens**: ett planeringsanrop på ≈ 4 000 tokens in. Kostnaden och tiden
  ligger i körningen efteråt (arbetare med 80 varv, granskare, helhetsgranskning), inte här. [Bevisat för inmatning]
- För en **liten ändring** är framänden oproportionerlig: ett planeringsanrop med alla regler för team, webb, appar,
  dokument, verifiering och scope, sedan en teamkörning med en ny kopia av projektet och granskning. En fristående
  Claude Code gör samma sak i ett enda pass. [Sannolikt]
- Planeringsanropet blockerar allt: ingen kod skrivs förrän planens JSON är klar. På `xhigh` är det den långsammaste
  enskilda punkten före körningen (tid ej mätt). [Att testa]

## 3. Dubblerad logik, överlappande beslut, heuristik och flaskhalsar

### 3.1 Hur många ställen väljer modell, läge och nivå? [Bevisat]

**Modell eller verktyg: minst 17 beslutspunkter före och vid körstart**, med fyra olika algoritmer (`router.choose`,
`chooseLead`, `chooseOrchestrator`, `toolFor` i fönstret). 21 anrop till väljarfunktioner finns i `chat-service.ts` ensamt.

| # | Beslut | Var |
|---|---|---|
| 1 | Personens val (Auto, verktyg, modell, nivå, familj, sparad agent) | `ui/App.jsx` `effectiveTarget`, `chat-service.ts:105` |
| 2 | Vilket verktyg (Auto) | `pickTool`, `chat-service.ts:311` |
| 3 | Vilket verktyg i Work directly | `directTool`, `chat-service.ts:1321` |
| 4 | Vilken modell leder projektet ("Lead") | `chooseLead`, `lead.ts:51` |
| 5 | Vem svarar (billigaste som räcker, annars Lead) | `answerFor`, `chat-service.ts:506` |
| 6 | Auto-modell för svar eller planering | `autoModelChoice`, `chat-service.ts:227` |
| 7 | Nytt val efter advisor | `chat-service.ts:656` |
| 8 | Planens modell i andra anropet (tre grenar) | `chat-service.ts:895–896` |
| 9 | Korsgranskare | `chat-service.ts:705` |
| 10 | Ensemblens tre modeller | `chat-service.ts:720` |
| 11 | Starkare modell när en visual saknas | `chat-service.ts:853` |
| 12 | Gateway-modell efter fel | `chat-service.ts:960` |
| 13 | Nytt verktyg vid kvotgräns + ny modell | `chat-service.ts:977–980` |
| 14 | Planner-orkestrator i två steg | `orchestrator.ts`, `team-service.ts:893–925` |
| 15 | Verktyg för agenter som planen skapar | `toolFor`/`teamForPlan`, `ui/live-chat.mjs:875/2101` |
| 16 | Managern sätter `model` per uppgift i planen | `history.ts` `teamSection`, `COMPACT_PLAN_RULES` |
| 17 | Max quality: två byggen, olika familjer | `team/best-of.ts` `maxQualityChoice` |
| (+) | Körningens egen routning per uppgift | `team/routing.ts`, `runner.ts` (bakre delen, E2) |

**Nivå (reasoning effort): minst 8 regler** som kan ge olika svar för samma anrop: `planningEffortFloor` och
`planningEffort` (`intelligent-routing.ts:374/381`), `planEffortOn` (`chat-service.ts:237`), `atPlanFloor` (`:524`),
`strongWorkEffort` (`intelligent-routing.ts:253`), `retryLevel`, Managerns `TASK_EFFORT_RULE` per uppgift, och
Plannerns egen golvregel (`team-service.ts:882–885`). Leads nivå räknas dessutom "vid medium" för att jämföra styrka
(`lead.ts:59–67`).

**Läge: minst 9 beslut i följd**, fördelade över fönstret, main och modellen:

| Beslut | Regel i kod | Modellen får också avgöra |
|---|---|---|
| Chats eller projekt | `needsProject` (UI) + `buildIntent` (main) | ja, `PROJECT_NEEDED` |
| Svar eller plan | `wantsTeamWork` + `isSpecialistWork` | ja, `PLAN_NEEDED` |
| Quick fix eller Manager | `triageRules` (`team/quick-fix.ts`) | nej |
| Manager planerar eller Planner | `hasWorkingPlanner` | nej |
| Planner: själv eller toppmodell | `chooseOrchestrator` | ja, betyget i A6 |
| Arbetsläge före planen | `workModeFor` / `planningWorkMode` | nej |
| Arbetsläge vid start (kan bli ett annat) | `runWorkMode` (`runner.ts:4900`) | nej |
| Solo eller team | `chooseRunMode` + inställningen `teamSize` | nej |
| Autostart eller bekräfta | `project.autoStart` | nej |

Samma fråga ("ska detta byggas?") avgörs alltså upp till fem gånger med olika regler. Arkitekturdokumentet noterar redan
risken att läget blir ett annat vid start (`docs/ai-arkitektur-rotorsaker.md`, "Risker").

### 3.2 Ordlistor som överlappar och säger emot varandra [Bevisat, mätt]

| Vad listorna försöker se | Antal oberoende listor | Var |
|---|---|---|
| Småprat | 3 | `chat-service.ts:164` `GREETING`, `intelligent-routing.ts:165` `SMALL_TALK`, `triage.ts:19` `SMALL_TALK` |
| Arbetsverb ("bygg", "ändra") | 6 | `history.ts:344` `WORK`, `triage.ts:22–23` `WORK`/`BUILD`, `visual-format.ts` `MAKE_VERB`/`CHANGE_VERB`, `ui/chats.mjs:202` `BUILD_VERBS`, `ui/live-chat.mjs:2218` `TEAM_WORDS`, `intelligent-routing.ts` `productBuild` |
| Produktord ("app", "spel") | 5 | `triage.ts:24` `PRODUCT`, `visual-format.ts` `HEADS`, `ui/chats.mjs:203` `BUILD_THINGS`, `team/work-mode.ts:53–58`, `intelligent-routing.ts:205–215` |
| Ambition/storlek | 2+ | `intelligent-routing.ts:205` `AMBITION`, `team/work-mode.ts:77` `LARGE` |

Regeluttryck i främre delen (`= /`, `new RegExp(`, `.test(`): `visual-format.ts` 52, `ui/live-chat.mjs` 50,
`work-mode.ts` 19, `intelligent-routing.ts` 18, `chat-service.ts` 17, `triage.ts` 15.

Mätning med 16 vardagliga meddelanden genom alla klassificerare (`classifiers.test.ts`):

| Meddelande | buildIntent | wantsTeamWork (plan i 1:a anropet) | triageRules | assessTask |
|---|---|---|---|---|
| "Gör knappen Start större." | nej | **nej** | **orchestrate 0,9 "a product to build"** | light |
| "Byt färg på knappen till röd." | nej | **nej** | quick_fix 0,9 | light |
| "Öka hastigheten på bilarna lite." | nej | **nej** | orchestrate 0,7 | light |
| "Förbättra grafiken i spelet." | **ja** | **nej** | **answer 0,6** | light |
| "Ändra bakgrundsfärgen i menyn till mörkblå." | nej | ja | quick_fix 0,9 | light |
| "Make the player jump higher" | nej | ja | orchestrate 0,7 | light |
| "Spelet kraschar när jag trycker på start" | nej | **nej** | orchestrate 0,9 (debug) | **light, score 0** |
| "Jag vill ha en bokningssida för min frisörsalong" | **ja** | **nej** | **answer 0,6** | **light** |
| "Vad är skillnaden mellan let och const i JavaScript?" | nej | nej | answer 0,9 | standard, "code change", osäker |
| Racingprompten | ja | ja | orchestrate 0,95 | strong, score 3 |

Konkreta fel:
- **`triage.ts` läser "knappen" som produkten "appen"**: `endings("app|appen|…")` matchar slutet av ordet
  (`triage.ts:16/24`). `visual-format.ts` har en `NOT_PRODUCT`-lista för just "knapp", men `triage.ts` har den inte. Quick
  fix vägrar därför "Gör knappen Start större". [Bevisat, mätt]
- **`WORK` saknar vanliga svenska verb** ("gör", "byt", "öka", "flytta", "förbättra", "jag vill ha"). Av 12 arbetsförfrågningar
  i provet fick bara 5 planreglerna i första anropet; resten kräver att modellen svarar `PLAN_NEEDED` och ett andra
  anrop. Engelskt "Make …" fångas, svenskt "Gör …" inte. [Bevisat för provet; andelen i verklig trafik: Att testa]
- **En ny produkt kan bedömas som "light"**: bokningssidan flyttas till ett projekt (buildIntent ja), men routern ger
  score 0. Planeringen höjs bara till 1,5 av `atLeast` (`chat-service.ts:881`), alltså `standard` och inget
  planeringsgolv. [Bevisat]
- **En krasch bedöms som "light"** (score 0) fast `triage.ts` kallar den specialistarbete. [Bevisat]
- **En faktafråga bedöms som kodändring** ("JavaScript" → taskType code) och som osäker, vilket i Commercial utlöser ett
  extra advisor-anrop. [Bevisat]

Slutsats: ordlistorna är inte ett val mellan rätt och fel i enskilda fall; de **motsäger varandra strukturellt**, och
varje ny lista laddar fler fall att lappa. Modellen läser redan hela meddelandet i A2 och har instruktioner för
`PLAN_NEEDED` och `PROJECT_NEEDED`; reglerna är i praktiken en dyr förhandsgissning. [Sannolikt]

### 3.3 Dubblerade prompter och regler [Bevisat]

- **Två kompletta Manager-promptsystem:** `promptBlocks` (äldre, `PREAMBLE` + `PLANNING` med `PLAN_RULES`, `history.ts:585`)
  och `managerPrompt` (strikt, `STRICT_CORE` + `STRICT_PLAN` med `COMPACT_PLAN_RULES`, `history.ts:536`). Vilket som används
  beror på om teamet har en agent utöver Managern (`history.ts:567`). **Det första och viktigaste anropet i ett nytt
  projekt får alltså det äldre, 60 % större systemet** (16 328 mot 9 460 fasta tecken), och alla följande anrop det andra.
  Planens kvalitet kan skilja mellan första bygget och uppföljningar av ett skäl som ingen har valt. [Bevisat; effekt: Att testa]
- **Tre varianter av planregler:** `PLAN_RULES`, `COMPACT_PLAN_RULES`, `PLANNER_RULES` (härledd ur den kompakta med radfilter,
  `team/planner.ts:16`). Dessutom skriver `toolPlanRules` (`history.ts:257`) om texterna med **exakta strängersättningar och
  regex**: ändras en regel någonstans "stays" den gamla meningen kvar tyst (kommentaren på `history.ts:255` säger det).
  Bara passager som proven namnger skyddas (`tool-plan-rules.test.ts`). [Bevisat]
- **Motstridiga instruktioner i samma prompt:** `TEAM_RULES` ("One Developer per part … so several AIs work at once",
  "A Tester when there is logic", "Always one Reviewer") står kvar bredvid arbetslägets regel "Put one Developer and one
  Reviewer" (`work-mode.ts:165`) i de delar som regex-ersättningen inte täcker. `PREAMBLE` (svarsformat med `### Example`,
  `stats`-block, `> [!TIP]`) skickas även i planeringsanropet, där svaret ska vara en mening och en JSON-plan. [Bevisat i text]
- **Arbetsläget i ett läge `lead` planeras ändå som flera uppgifter** ("a few tasks in the order it is built, each depending on
  the one before", `work-mode.ts:161–166`). Managern lägger alltså tid och tokens på att dela upp arbete som en och samma
  utvecklare sedan gör i följd. Se 5. [Bevisat]
- **Fyra namn för planeringsrollen** med var sin modellväljare: Manager, Lead (`lead.ts`), Planner (`planner.ts`) och
  Orchestrator (`orchestrator.ts`). "Lead" betyder dessutom två olika saker: modellen som leder chatten (`lead.ts`) och
  huvudutvecklaren i arbetsläget (`work-mode.ts`). [Bevisat]

### 3.4 Onödiga eller tveksamma AI-anrop [Bevisat i kod; frekvens: Att testa]

| Anrop | Varför tveksamt |
|---|---|
| `PLAN_NEEDED`-rundan (A2 → A4) | Finns bara för att ordlistan gissar fel. Modellen har redan läst meddelandet och beslutat att det är arbete |
| `PROJECT_NEEDED` i Chats | Samma mönster: ett helt svar som bara säger "flytta mig" |
| Orkestratorns betygsanrop (A6) | Ett modellanrop vars enda uppgift är att betygsätta 1–5 för att välja planeringsmodell; planeraren kunde planera direkt på den starkaste modellen (Philips beslut 3) |
| Managerns brief + Planner (A2 + A7) | Två modeller skriver samma sak i två steg (brief, sedan plan). Philip har beslutat kvalitet före kostnad; uppdelningen ger mer överföring och risk för tappad ambition, som G9 visade |
| Advisor (A1) och dess andra varv (`chat-service.ts:883–888` kan fråga advisorn en gång till i samma svar) | Ett extra anrop och upp till några sekunder för att välja modell, utlöst av reglernas osäkerhet |
| Korsgranskning av chattsvar (A5) | Dubblar kostnaden för "komplexa" chattsvar (score ≥ 2,5, `quality-policy.ts:26`); effekten är inte mätt |
| Planering + teamkörning för en liten ändring | Ett planeringsanrop, en ny kopia av projektet, en arbetare och granskning, för en färgändring |

### 3.5 Flaskhalsar och tillförlitlighet [Bevisat i kod; tider ej mätta]

- **Statusläsning före varje meddelande efter ett svar:** `statusCache` nollas i `finally` efter varje svar
  (`chat-service.ts:992`), och `chat-ipc.ts:96` väntar på `providers(false)` före `start`. Det betyder `--version` och
  `auth status` (två processer) per verktyg (`providers/claude-code.ts:347–352`) innan nästa meddelande börjar. [Bevisat; tid: Att testa]
- **En metod på cirka 580 rader:** `ChatService.start` (`chat-service.ts:415–996`) gör validering, routning, Lead,
  advisor, webbsökning, bibliotek, detaljer, ensemble, korsgranskning, visuell rättning, plan, telemetri och kvotbyte i en
  enda `while(true)`. Tillståndet (`selectedModel`, `selectedEffort`, `leadDecision`, `answering`, `routeChoice`, `filter`)
  muteras från många grenar. Det är den främsta källan till fel av G2-typ (en gren glömmer planeringsflaggan). [Sannolikt]
- **Planeringen är seriell och blockerande** och kan inte strömmas till körningen: ingen uppgift startar förrän hela
  JSON-planen är parsad (`team/planner.ts` säger det själv: "nothing starts until the plan is written"). [Bevisat]
- **Kvotbyte i chatten startar om från början** med ett annat verktyg och en ny modell (`chat-service.ts:974–983`); inget
  av det halvfärdiga svaret återanvänds (till skillnad från Work directly, som skickar med "Previous AI's partial output",
  `chat-service.ts:1101`). [Bevisat]
- **Routerns grund är uppskattningar:** kvalitetstalen i `model-profiles.ts` är enligt egna kommentarer "provisional
  estimates, not measured performance" (`model-profiles.ts:111–125`), och valen avgörs av skillnader på 0,1–0,3 på en
  1–5-skala (`SWITCH_MARGIN = 0.3`, `lead.ts:36`). Tröskeln `qualityForScore` och nivågolven är också handsatta.
  Routern är alltså ett detaljerat maskineri ovanpå omätta tal. [Bevisat]
- **Budget:** en kedjas kostnadstak är `CHAIN_MICROS = 2 000 000` ($2, `ui/live-chat.mjs:1111`). Det binder bara för
  debiterade anrop (Orqestra AI, API), men där står det i direkt konflikt med beslut 3 (xhigh-planering och starka
  arbetare på 80 varv) för ett stort bygge. [Sannolikt; Att testa i Commercial]

### 3.6 Projektminne: många kanaler, ingen gemensam [Bevisat i kod där inte annat sägs]

| Kanal | Vem läser den | Var |
|---|---|---|
| Sparade fakta (`<orqestra-remember>`, högst 40) | Bara Managern och chatten | `history.ts` `memorySection`, `MAX_MEMORY` |
| Projektets "about"-rad | Managern, och läggs i planens `rules` vid start | `ui/App.jsx:452/1362` |
| Beslut och playbook | Managern, Planner, uppgifter (`applyPlaybook`) | `projectDecisions`, `orchestration-context.ts` |
| Projektstatus från körningar (`coordination`) | Strikt Manager | `manager-context.ts` |
| Workspace Library (filnamn, filer på begäran) | Manager (extra anrop när den ber om filer) | `chat-library.ts`, `workspace/manager-library.ts` |
| Verifierade resultat ("memory" i körningen) | Agenter i körningen | `runner.ts:1054`, `:4516` |
| Claude Code-session för huvudutvecklaren | Huvudutvecklaren, uppgift till uppgift | `claude-code.ts:153` |
| Kontrollpunkter | Återupptagning efter omstart | `team/checkpoint.ts` |

Arbetarna får inte de 40 sparade fakta direkt; de når fram bara om Managern skriver in dem i planen. [Sannolikt:
`team/prompts.ts` nämner inte `memory`, och `startPlan` lägger bara till "about"-raden.] Det finns ingen projektfil av
typen `CLAUDE.md`/`AGENTS.md` som Orqestra själv skriver och som alla modeller läser; Claude Code körs med
`--setting-sources user` (`claude-code.ts:139/165`). Om Claude Code då läser projektets `CLAUDE.md` är inte verifierat här. [Att testa]

## 4. Storlek per modul och testtäckning [Bevisat, räknat med `wc -l`]

Radräkning av källa och testfil med samma namn. Ingen täckningsmätning (inget `@vitest/coverage`-paket installerat), så
"testfiler som importerar" anges i stället.

| Modul | Rader | Egen testfil (rader) | Kommentar |
|---|---|---|---|
| `main/chat-service.ts` | 1 337 | 1 512 | `start()` ≈ 580 rader i en metod; 6 testfiler importerar |
| `main/team/team-service.ts` | 1 047 | 224 | `prepare`, `plan`, `orchestrate`; tunt testad i förhållande till storlek |
| `main/team/runner.ts` (bakre delen) | 5 378 | flera | enda AI-anropsstället `runner.ts:1455` |
| `main/intelligent-routing.ts` | 656 | 436 | bedömning, golv, telemetri, router |
| `main/providers/history.ts` | 623 | ingen egen; 11 testfiler importerar | all prompttext för Manager |
| `main/team/best-of.ts` | 588 | 241 | Max quality |
| `main/team/plan.ts` | 506 | 30 | men 22 testfiler importerar |
| `main/visual-format.ts` | 301 | 219 | buildIntent + visuals, 52 regex |
| `main/manager-context.ts` | 230 | 200 | |
| `main/model-profiles.ts` | 205 | **ingen**; 0 testfiler importerar direkt | kvalitetstalen som routern bygger på |
| `main/team/request-budget.ts` | 203 | 68 | |
| `main/team/work-mode.ts` | 191 | 136 | |
| `main/chat-ensemble.ts` | 143 | **ingen**; 0 testfiler importerar | ensemble för visuals |
| `main/orchestrator.ts` | 125 | 91 | |
| `main/manager-role.ts` | 119 | 349 | |
| `main/lead.ts` | 114 | 170 | |
| `main/triage.ts` | 111 | 78 | modellvägen `triage()` används inte i produktion |
| `main/team/team-mode.ts` | 108 | 197 | |
| `main/team/planner.ts` | 94 | ingen egen; 5 testfiler importerar | |
| `main/quality-policy.ts` | 28 | ingen | |

Främre delen (exklusive runner och UI) är ≈ 6 500 rader, varav ≈ 2 000 rader enbart beslutar modell, nivå eller läge.
Hela `apps/desktop/src/main` har 269 testfiler.

Två observationer om proven:
- Proven låser beteendet i detalj (t.ex. exakta passager i `tool-plan-rules.test.ts`), men **inget prov mäter utfallet**:
  ingen kontroll att ett visst val ger en bättre produkt. Det är samma lucka som G13. [Bevisat]
- **Död kod:** `triage()` med modellanrop (`triage.ts:92`) anropas inte någonstans i produktion; bara `triageRules` används
  (`team/quick-fix.ts:1`). [Bevisat med sökning]

## 5. Vad som kan förenklas eller tas bort utan kvalitetsförlust

Förslag, inte beslut. Inget ska genomföras innan Philip granskat och den nuvarande versionen är mätt (studiereglerna).

| Förslag | Vad det ersätter | Varför det inte bör kosta kvalitet | Evidens |
|---|---|---|---|
| **F1. Ett klassificeringsanrop i stället för ordlistorna** för "svar / liten ändring / bygge / fråga tillbaka": Managerns första anrop får alltid en kort beslutsregel och svarar antingen direkt eller med en tagg (`<plan-needed/>`, `<quick-fix/>`). Ordlistorna behålls bara som snabbväg för småprat | 6 verblistor, 5 produktlistor, `PLAN_NEEDED`- och `PROJECT_NEEDED`-logiken i tre lager | Modellen läser redan meddelandet; reglerna missar 7/12 vardagliga ändringar i provet och säger emot varandra | [Sannolikt]; [Att testa] med en märkt uppsättning meddelanden (50–100) |
| **F2. En enda promptbyggare** för Managern: ta bort den äldre `promptBlocks`-vägen för projekt, låt nya projekt använda den kompakta | `PREAMBLE`+`PLANNING` (16 k tecken) | Den kompakta är redan standard efter första bygget; att första bygget får en annan prompt är oavsiktligt | [Bevisat] skillnaden; effekten [Att testa] |
| **F3. Planregler som data, inte textersättningar**: en regeluppsättning per arbetsläge (`lead`, `lead_specialists`, `team`) i stället för `toolPlanRules` regex | `toolPlanRules`, `PLAN_RULES`/`COMPACT`/`PLANNER_RULES` | Tar bort risken för tysta motsägelser; inget innehåll försvinner | [Bevisat] risken |
| **F4. I läget `lead`: ingen uppgiftsplan**, bara en brief (vision, kvalitetsmål, scope, startkommando, acceptans). Huvudutvecklaren planerar själv i sin session, som Claude Code gör | Managerns uppdelning i sekventiella uppgifter | Samma agent gör ändå allt i följd; en förhandsuppdelning ger överlämningar och granskning per del utan ny information | [Sannolikt]; [Att testa] A/B på racingprompten |
| **F5. Liten ändring utan Manager och utan planering**: quick fix som standard när ett verktyg kan arbeta direkt, med Orqestras kontroller efteråt | Planering + teamkörning + granskning för en färgändring | Motsvarar Claude Codes normala arbetssätt; granskning kan finnas kvar som billig efterkontroll | [Sannolikt]; [Att testa] |
| **F6. En planeringsväg**: Manager (eller Planner) planerar direkt på den starkaste tillgängliga modellen på `high`/`xhigh` enligt Philips beslut 3. Ta bort orkestratorns betygsanrop (A6) och briefsteget när ingen människa behöver briefen | `orchestrator.ts`, A6, dubbla brief/plan-anrop | Beslutet "kvalitet före kostnad" gör betygsanropet meningslöst: svaret ska ändå bli den starkaste modellen | [Sannolikt] |
| **F7. En modellväljare med en enkel policy** i stället för 17 beslutspunkter: (a) planering och kärnbygge: starkaste modellen, golvnivå high; (b) granskning: annan familj; (c) svar i chatt: billigaste som räcker; (d) kvotgräns: nästa i en fast ordning. Lead-konceptet (`lead.ts`) behövs inte när planeringen alltid får den starkaste | `chooseLead`, `answerFor`, `planChoice`, `planEffortOn`, `atPlanFloor`, `strongWorkEffort`, advisor-logiken | Kvalitetstalen som den fina routningen bygger på är omätta; en grov policy ger samma val i de fall som spelar roll | [Sannolikt]; [Att testa] med routingbenchmarken när talen är mätta |
| **F8. Läget bestäms en gång** och följer med planen; runnern räknar inte om det | `runWorkMode` + `chooseRunMode` vid start | Tar bort risken att planens form och körningens läge skiljer sig | [Bevisat] risken (egen risklista i rotorsaksdokumentet) |
| **F9. Dela upp `ChatService.start`** i rena steg: `route()`, `answer()`, `plan()`, `fallback()` med ett uttryckligt tillståndsobjekt | en metod på 580 rader | Ren omstrukturering, samma beteende; minskar risken för nya G2-fel | [Sannolikt] |
| **F10. Ta bort död och omätt kod** eller ställ den bakom flagga: `triage()` med modell, `chat-ensemble.ts` (otestad), korsgranskning av chattsvar tills effekten är mätt | — | Ingen produktväg använder `triage()`; de andra saknar mätning | [Bevisat] död kod; övrigt [Att testa] |
| **F11. Hämta status en gång per minut, inte efter varje svar**; uppdatera gränser från svarens egna `limits`-händelser | `statusCache = null` i `finally` | Gränserna kommer redan med varje svar (`limits` i `completed`) | [Sannolikt]; latens [Att testa] |
| **F12. Gemensamt projektminne som en fil** (t.ex. `ORQESTRA.md` i projektmappen) som Orqestra skriver och alla agenter och modeller läser | 8 kanaler, fakta som inte når arbetarna | Samma mönster som Claude Codes `CLAUDE.md` och Codex `AGENTS.md`; leverantörsoberoende | [Hypotes]; [Att testa] |

Vad som **inte** bör tas bort: säkerhetsvakterna (agent-guard, nyckelrensning), `orqestra.json`/startkommandot, att
personens egna ord (`request`, `ambition`) går fram till arbetare och granskare, och Max quality som valbart läge. De
är enkla och riktar sig mot bevisade problem (G8–G12).

## Viktigaste slutsatser (max 10 punkter)

1. **Före första kodraden görs för ett stort bygge bara 1 AI-anrop** (Managern planerar direkt på `xhigh`, ≈ 4 100–4 200
   tokens in), eller 3 med startteamets Planner. Framänden är inte kostnadsproblemet; körningen efteråt är det. G2 är
   rättad i koden. [Bevisat, mätt inmatning]
2. **För en liten ändring är framänden oproportionerlig:** fulla planregler (≈ 2 600–4 200 tokens), en plan, en ny
   projektkopia, en arbetare och granskning, där Claude Code gör ett pass. Quick fix finns men är av och bara i Dev. [Bevisat]
3. **Samma beslut fattas på för många ställen:** minst 17 beslutspunkter för modell, 8 regler för nivå och 9 lägesbeslut i
   följd, med fyra olika väljaralgoritmer och fyra namn på planeringsrollen. [Bevisat]
4. **Ordlistorna motsäger varandra och missar vanlig svenska:** 3 småpratslistor, 6 verblistor, 5 produktlistor. I ett prov
   med 12 ändringsförfrågningar fick bara 5 planreglerna i första anropet; "knappen" läses som "appen". [Bevisat, mätt]
5. **Första bygget i ett nytt projekt får en annan och 60 % större Manager-prompt** än alla uppföljningar, bara för att
   teamet ännu bara består av Managern. [Bevisat; effekt Att testa]
6. **Routerns finmaskiga val vilar på omätta kvalitetstal** (kommentarerna säger själva "not measured"). Att mäta eller
   förenkla till en grov policy ger mer än fler regler. [Bevisat]
7. **I läget `lead` planerar Managern ändå uppgifter** som en och samma utvecklare sedan gör i följd; en brief räcker. [Sannolikt]
8. **`ChatService.start` (≈ 580 rader, muterat tillstånd) är den största risken för nya fel av G2-typ.** [Sannolikt]
9. **Projektminnet är splittrat i 8 kanaler**, och de sparade fakta når inte arbetarna direkt. [Sannolikt]
10. **Inget prov mäter utfall:** proven låser texter och val, inte att valen ger bättre produkter. Det som ska förenklas
    bör förenklas mot en mätning, inte mot fler regler. [Bevisat]

## Vad som behöver testas

- **Ordlistor mot ett klassificeringsanrop (F1):** märk 50–100 verkliga meddelanden (svenska och engelska) med rätt väg och
  jämför träffsäkerhet, antal anrop och latens. Kan göras med fakes för reglerna och ett litet antal riktiga anrop (kräver Philips ja).
- **Äldre mot kompakt Manager-prompt (F2):** samma racingprompt och två mindre byggen, plan-kvalitet bedömd blint
  (uppgifternas täckning av kraven, scope, startkommando).
- **`lead` med uppgiftsplan mot `lead` med bara brief (F4):** racingprompten × 3, produktbedömning med benchmarkens
  Playwright-prov; mät tid till första körbara version.
- **Liten ändring: Manager + team mot quick fix mot fristående Claude Code (F5):** tid, tokens, om ändringen blev rätt och
  om något annat gick sönder.
- **Latens före första token:** statusläsningen (`chat-ipc.ts:96`) och planeringsanropet på `xhigh`, mätt på Windows.
- **Om Claude Code läser projektets `CLAUDE.md` med `--setting-sources user`** och hur stor Claude Codes egen systemprompt är
  i chattläget (den räknas inte i tabellerna ovan).
- **Kostnadstaket $2 per kedja** mot ett stort bygge med Orqestra AI (Commercial).
- **Routerns kvalitetstal:** kalibrera `model-profiles.ts` mot verkliga utfall (routingbenchmarken) innan mer logik läggs på.

## Osäkerheter

- Tokenuppskattningen är tecken/4. Claude Codes och Codex egna systemprompter, verktygsdefinitioner och tänkande
  (reasoning) på `xhigh` är inte medräknade och kan vara större än Orqestras egen prompt.
- Utdata-tokens för planen (JSON med brief, team, uppgifter) är inte mätta; inga riktiga anrop gjordes.
- Klassificeraprovet är 16 handvalda meddelanden, inte ett urval av verklig trafik; andelarna är illustrationer.
- Att arbetarna inte får de sparade fakta bygger på sökning i `team/prompts.ts` och `App.jsx`; en väg via
  orchestration-context kan ha missats.
- Bakre delen (runner, granskning, arbetare med verktyg) är bara berörd där den påverkar starten; den granskas av E2.
- Philips faktiska inställningar (Quick fix, Confirm plans, startteam) och vilka verktyg som är anslutna avgör vilken väg
  i tabell 2.2 som körs; standardvärdena i `ui/ai-settings.mjs:11` är antagna.
