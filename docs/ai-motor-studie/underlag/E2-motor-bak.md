# E2: Motorns bakre del, från körningens start till granskad produkt

Granskningsagent E2, 1 januari 2027. Gren `Philip`, commit `14edc094`. Underlag för den nattliga studien.

**Metod.** Läst koden (fil:rad nedan) och mätt antal AI-anrop med simulerade AI:er. Skriptet
`/tmp/claude-0/s/154889724194/scratchpad/exp/E2/calls.test.ts` kör `TeamRun` och `BestOfRun` med en egen fake (mönster från
`team/lead-team.test.ts`, `team/visual-run.test.ts`, `team/best-of.test.ts`) och räknar varje anrop efter slag. Resultaten
ligger i `.../exp/E2/results.json`. Inga riktiga modeller, ingen kod i repot ändrad.

**Märkning:** [Bevisat] = läst i koden eller mätt med fakes här. [Sannolikt] = min slutsats. [Hypotes] / [Att testa].
Fakes mäter *antal och ordning* av anrop, aldrig kvalitet, tid eller tokens med riktiga modeller.

## 1. Tillståndsmaskiner

### 1.1 Hur läget väljs (fyra plus ett)

Det finns i praktiken fem körformer, valda av två lager regler ovanpå varandra [Bevisat]:

- `team-mode.ts:79-90` (`chooseMode`): verktyg av → `solo` eller `team` efter planens form (≥3 delar eller bredd ≥3 ger team).
- `work-mode.ts:108-124` (`chooseWorkMode`) + `team-mode.ts:96-108` (`chooseRunMode`): verktyg på → `lead` (kodas som
  `mode: "solo"`) eller `lead_specialists` (kodas som `mode: "team"`).
- `best-of.ts:296` (`BestOfRun`): Max quality, ett skal som startar tre separata `TeamRun` (två byggen och en förbättring).
- Utan `o.mode` (bara i tester och `fps-incident.scenario.ts`) blir `this.mode` null: granskning per uppgift men ingen
  helhetsgranskning (`runner.ts:4899`, `4024-4026`). En sjätte, oavsiktlig form.

```mermaid
flowchart TD
  P[Godkänd plan] --> MQ{Max quality?}
  MQ -- ja --> BO[BestOfRun: 2 x TeamRun solo/lead<br/>+ 1-2 domare + 1 TeamRun förbättring]
  MQ -- nej --> T{agentTools && minst en verktygsagent?}
  T -- nej --> S{planens form:<br/>delar>=3 eller bredd>=3?}
  S -- ja --> TEAM[mode=team, textsvar<br/>granskning per uppgift + helhet]
  S -- nej --> SOLO[mode=solo, textsvar<br/>kedja + en helhetsgranskning]
  T -- ja --> K{productKind + regex:<br/>kopplad? liten? befintlig?<br/>toolAgents>=2? requests>=40?}
  K -- kopplad, t.ex. spel/sajt --> LEAD[mode=solo, work=lead<br/>en kopia, en session]
  K -- separerbar --> SPL{leadSplit: en rot,<br/>>=2 specialister, avslutning?}
  SPL -- ja --> LS[mode=team, work=lead_specialists]
  SPL -- nej --> LEAD
```

**Följd för racingspelet [Bevisat, mätt]:** `GAME`-regexen (`work-mode.ts:49`) gör varje spel "kopplat", så med verktyg
på blir det alltid `lead`. Även en plan med exakt specialistformen gav `solo/lead` i auto (`specialistPlan-auto`).
`lead_specialists` nås för ett spel bara om personen väljer "team" *och* planen har formen (`team-mode.ts:100-101`).

### 1.2 En uppgift (`runTaskSteps`, `runner.ts:1956-2722`)

```mermaid
stateDiagram-v2
  [*] --> waiting
  waiting --> queued: agent upptagen / filkrock / beroende underkänt
  queued --> working: schedule() tilldelar (runner.ts 5142)
  waiting --> blocked: saknad kontext, reservation, ingen agent, ogiltigt uppdrag
  working --> working: kontextfråga (textläge), kvot/tekniskt fel byter AI,<br/>leveranskontroll, oförändrat svar, filkonflikt, egen kontroll (selfCheck)
  working --> waiting_context: fråga till personen / väntar på ägare
  working --> done: risknivå 0 (ingen granskning, rad 2627)
  working --> reviewing: solo/lead: levererad, väntar på helhetsgranskning (rad 2644)
  working --> reviewing: team/lead_specialists: 1-2 granskare (rad 2712)
  reviewing --> done: alla som svarade godkände
  reviewing --> unverified: ingen granskare / granskning kunde inte köras
  reviewing --> working: underkänd (nästa försök, max 3)
  working --> failed: försöken slut (efter ett återhämtningsvarv om andra väntar, rad 2719)
  done --> waiting: skickas tillbaka: omkontroll (beroende ändrat), integration,<br/>koppling, bygge, tester, helhet, visuellt, gränssnittsdelning
  unverified --> waiting: samma
  reviewing --> blocked: kvot slut hos granskaren (pendingReview sparas)
  working --> stopped: Stop / omstart
```

Ett försök i detalj, i kodens ordning [Bevisat]:

1. Agent väljs och hålls (`hold`, rad 1862); byte vid kvot (`onUsageLimit`, rad 3031) eller tekniskt fel (`standIn`).
2. Verktygskopia (`toolCopyFor`, rad 1903): lead får en bestående kopia och fortsatt session, övriga en egen kopia.
3. Ett anrop (`ask`, rad 2190 med verktyg, 2191 i text). Textläget kan först ställa kontextfrågor (`parseNeeds`, rad 2264),
   verktygsläget aldrig.
4. Leverans läses (`toolDelivery`, rad 2301-2320, eller `parseFiles`) → leveranskontroll → oförändrat mot underkänd
   version? → reservationsvakt → filkrock/merge3 mot nyare version (rad 2457-2540) → skrivning (rad 2557).
5. Egen kontroll (`selfCheck`, rad 2589): typkontroll och tester om projektet har kontroller; fel tillbaka max 2 gånger.
6. Risknivå (`reviewLevel`, `review.ts:123`): 0 = klar utan granskning; solo/lead = vänta på helhet; annars 1 eller 2
   granskare parallellt (`reviewDelivery`, rad 2758, `Promise.all` rad 2918).

### 1.3 Hela körningen (`schedule`, `runner.ts:5059-5253`)

```mermaid
stateDiagram-v2
  [*] --> start: splitForTeam, lägesval, chainInOrder i solo (rad 4869-4920)
  start --> loop
  loop --> loop: starta redo uppgifter (max 4 parallellt, filkrockar köas)
  loop --> slutslinga: inget körs längre
  state slutslinga {
    [*] --> integrate: importkontroll i kod (rad 3345)
    integrate --> connect: oanvända nya filer (rad 3404)
    connect --> tests: bygge + tester i Docker/lokalt (rad 3264, 3310)
    tests --> helhet: finalReview (rad 4048)
    helhet --> visuellt: checkVisual (rad 4198)
    visuellt --> [*]
  }
  slutslinga --> loop: något steg öppnade uppgifter igen (continue)
  slutslinga --> finish: done / failed / paused / stopped (rad 5282)
```

Varje steg i slutslingan kan öppna uppgifter igen; då körs hela kedjan om från början. En visuell anmärkning i
lead-läget leder alltså till: fix → ny helhetsgranskning → ny visuell granskning (mätt: `lead:realistic`).

### 1.4 Max quality (`best-of.ts:345-372`)

```mermaid
stateDiagram-v2
  [*] --> building: 2 x TeamRun(mode solo, agentTools) i egna kopior, parallellt
  building --> judging: båda klara (eller bara en: den väljs utan domare)
  judging --> applying: 1 domare (tredje familj) eller 2 (var familj dömer båda)
  applying --> improving: vinnaren skrivs med snapshot (Undo)
  improving --> [*]: ny TeamRun(solo) med EN uppgift: domarens punkter + hela slutslingan
```

Varje bygge är en fullständig lead-körning, med egen helhetsgranskning och egen visuell granskning, fast domaren sedan
kör båda produkterna med verktyg. Förbättringsrundan kör slutslingan en tredje gång [Bevisat, `best-of.ts:382-388`, 514-557].

## 2. AI-anrop per uppgift och per körning

### 2.1 Beräknat från koden, per uppgift [Bevisat]

| Steg | Anrop | Var |
|---|---|---|
| Bygg (ett försök) | 1 (verktyg: en session med upp till 80 varv, `claude-code.ts:94,151`) | `runner.ts:2190` |
| Kontextfrågor, bara textläge | +1 per runda, max 2 rundor | `runner.ts:2264-2299`, `answerNeeds` |
| Granskning per uppgift, bara team/lead_specialists | 1 (risknivå 1) eller 2 (nivå 2: server, `fetch(`, `localStorage`, `eval`…) | `review.ts:103-121`, `runner.ts:3601` |
| Granskarens följdfrågor | +1 per runda, max 2 | `runner.ts:2858` |
| Omförsök | varje försök = bygg + granskning; max 3 försök (`DEFAULT_LIMITS`, rad 209) + 1 återhämtningsvarv om andra väntar (rad 2725) | |
| Egen kontroll (typ/test) | 0 AI, men max 2 extra byggförsök | `MAX_SELF_FIXES`, rad 2589-2607 |
| Omkontroll när en uppgift den bygger på ändrats | +1 bygg (+ granskning om filerna ändras) per beroende | `markStaleDependents` rad 3212 |

### 2.2 Beräknat från koden, per körning [Bevisat]

| Steg | Anrop | Tak |
|---|---|---|
| Helhetsgranskning (`finalReview`) | 1, med egen verktygskopia | 3 granskningar (`MAX_FINAL_ROUNDS = 2` fixrundor, rad 441) |
| Fix efter helhet | 1 bygg per uppgift vars filer nämns (annars den sista) | |
| Visuell granskning | 1 per produkt och runda | `VISUAL_ROUNDS = 2` (`visual-check.ts:15`), **nollställs vid omstart** |
| Integration/koppling/bygge/tester | 0 AI; fix = 1 bygg per ansvarig uppgift | en runda vardera |
| Max quality-domare | 1 (tredje familj) eller 2 (två familjer) | `best-of.ts:110` |

### 2.3 Mätt med fakes: typiskt racingspel [Bevisat, fakes]

Planer: lead = 4 uppgifter i kedja (så som `workModeRule("lead")` ber om); lead_specialists = skelett + 4 specialister +
avslutning; team (verktyg av) = 7 uppgifter (kontrakt, 5 delar, huvudslinga) enligt `WEB_PLAN_RULE`. "Lycklig" = allt
godkänns direkt. "Realistisk" = varje uppgifts första granskning underkänner en gång, helheten en gång, visuellt en gång.

| Läge | Scenario | **Anrop totalt** | Bygg | Granskn. per uppgift | Helhet | Visuell | Domare |
|---|---|---|---|---|---|---|---|
| lead (verktyg, auto) | lycklig | **6** | 4 | 0 | 1 | 1 | 0 |
| lead | realistisk | **13** | 8 | 0 | 3 | 2 | 0 |
| lead_specialists (personen valde team) | lycklig | **14** | 6 | 6 | 1 | 1 | 0 |
| lead_specialists | realistisk | **34** | 15 | 14 | 3 | 2 | 0 |
| lead_specialists | lycklig, men en ny fil ej inkopplad | **25** | 12 | 11 | 1 | 1 | 0 |
| team (verktyg av) | lycklig | **16** | 7 | 7 | 1 | 1 | 0 |
| team | realistisk | **36** | 17 | 14 | 3 | 2 | 0 |
| team | lycklig, `localStorage` i HUD | **17** | 7 | 8 | 1 | 1 | 0 |
| Max quality (2 familjer) | lycklig | **17** | 9 | 0 | 3 | 3 | 2 |
| Max quality | realistisk (avslag bara i första bygget) | **24** | 13 | 0 | 5 | 4 | 2 |

Plus den främre delen (Manager/planering, 1-2 anrop), som E1 mäter. Alla anrop i verktygslägena är agentsessioner med upp
till 80 varv, också granskningarna.

**Vad mätningen visar:**

- **Lead är 2,3-2,6 gånger billigare i anrop än båda teamlägena** (6 mot 14-16, 13 mot 34-36) [Bevisat, fakes]. Skillnaden
  är granskning per uppgift plus kaskader.
- **Kaskaden är den stora kostnaden i lead_specialists.** En enda fix av skelettet (från `connect()`: en ny fil som ingen
  importerar) gav omkontroll av *alla* fyra specialister och avslutningen: 14 → 25 anrop (+79 %). Orsak: `connect()`
  skickar tillbaka uppgiften som äger startfilen (`runner.ts:3422-3423`), dvs. skelettet, och `markStaleDependents`
  (rad 3212) öppnar varje beroende som läst en ändrad fil, också för en ändring som inte rör dem. Texten till agenten
  säger dessutom felaktigt "because a review found" när det var kopplingskontrollen.
- **En visuell anmärkning i lead kostar 3 anrop** (fix, ny helhetsgranskning, ny visuell), inte 2: fixen läggs i
  `soloPending` igen (rad 2644-2664) och helheten körs om.
- **Max quality ≈ 2,8 × lead** (17 mot 6), inte 2 × som dokumentet säger. Av 17 anrop är 8 bedömningar: 3 helhets-
  granskningar, 3 visuella, 2 domare. Bygg-körningarnas egna helhets- och visuella granskningar dubblerar domaren, som
  ändå startar båda produkterna med verktyg.
- **Två domare ger dubbelt arbete som delvis kastas**: var domare bedömer båda byggena, men bara poängen från den familj
  som *inte* byggde räknas (`best-of.ts:436`) [Bevisat].
- **Nivå 2 utlöses av regex**: en rad `localStorage.setItem` (topplista i ett spel) ger två granskare för den uppgiften
  (+1 anrop) [Bevisat, fakes].

## 3. Kritisk analys

### 3.1 Komplexitet: `runner.ts` (5378 rader, 146 privata fält, 163 metoder) [Bevisat]

| Ansvar | Rader ca | Kommentar |
|---|---|---|
| Importer, typer, konstanter, hjälpfunktioner (rad 1-482) | 480 | 60 importrader |
| Tillståndsfält (rad 483-716) | 235 | 146 fält, de flesta `Map<taskId, …>` som måste hållas i takt |
| Uppgiftens slinga (`runTaskSteps` 770 rader, `recover`, `onUsageLimit`, `hold`) | 900 | en metod med 14 olika `continue`/`return`-vägar |
| Kontext: handoff, graf, resurser, kapabiliteter, mappar, bibliotek, minne, sessioner, webb, dator | 690 | mest för textläget och Teams; lite används med verktyg |
| Schemaläggning, start, slut, retry, krockar, omkontroller | 580 | |
| AI-anrop, budget, kvoter, pool, routning (`ask`, `askNow`, `seat`) | 540 | |
| Kommunikation (uppföljningar, delningar, frågor, `answerNeeds`) | 390 | `answerNeeds` används inte i verktygsläget (rad 2264) |
| Granskning per uppgift (`reviewDelivery`, `reviewersFor`) | 360 | |
| Tillstånd, checkpoint, restore, persist, stop | 355 | |
| Slutslinga: integration, koppling, bygge, tester, `sendBack` | 325 | |
| Helhetsgranskning | 175 | |
| Visuell granskning | 140 | |
| **Verktygsläget självt** (`toolCopyFor`, `widenLeadTask`, `isLeadTask`) | **60** | Fas 1:s kärna är liten; resten är arv från textläget |

Slutsats [Sannolikt]: den del som ger verktygslägets värde (kopia, session, leverans, en granskare med verktyg) är några
hundra rader. Över 3000 rader finns för att kompensera att agenterna tidigare var blinda: kontextfrågor, delleveranser,
`SEARCH/REPLACE`-redigeringar, tre-vägs-merge, omkontroller, uppföljningsförslag, delningar.

### 3.2 Dubblerad logik [Bevisat]

- **Åtta sätt att skicka tillbaka en uppgift**, var och en med eget tak och egen räknare: `sendBack` (3286, bygge och
  tester), `integrate` (3383-3393), `connect` (3425-3460), `finalReview` (fix-slingan i slutet av metoden), `sendVisual`
  (4318), `reopenRechecks` (3231), gränssnittsdelning i `receiveShares` (1196-1204) och `recover` (2725). Alla gör samma sak:
  `carryBack` + `followUpRedo` + `reviewedFiles` + `set(waiting)`.
- **Kvotgräns hanteras på fem ställen**: i uppgiftens slinga (rad 2210-2232), `onUsageLimit` (3031), granskningens `runSlot`
  och efter `Promise.all` (2893-2931), `finalReview` och `checkVisual`. Budgetslut (`RESOURCE_LIMIT`, `holdForBudget`) på
  sex ställen.
- **Två promptvägar i varje försök**: `workerPromptParts` + `missionHeader…` (rad 2176) och `toolWorkerPromptParts` + samma
  tillägg igen (rad 2188). Granskningsprompten säger "You have no tools" och verktygsläget byter texten med
  strängersättning (`tool-prompts.ts:104-108`): skört.
- **Två lägesuppräkningar för samma sak**: `TeamMode` (`solo|team`) och `WorkMode` (`lead|lead_specialists|team`), där
  lead lagras som `solo` och lead_specialists som `team` (`team-mode.ts:105-107`).
- **Två implementationer av huvudutvecklare + specialister**: `lead_specialists` i `TeamRun` (planstyrd, delar i förväg)
  och Tool Engines `delegate` med `areas.ts` (`tool-engine/`, 4493 rader, agenten delar själv). Rotorsaksdokumentet
  rekommenderade att återanvända `delegate` (steg 7); det gjordes inte.
- **Max quality räknar användning själv** (`best-of.ts` `count`, seq-förskjutning 100 000/200 000) vid sidan av `UsageLedger`.

### 3.3 Statiska regler utan mätning [Bevisat att de finns; inget av dem är mätt]

| Regel | Värde | Var |
|---|---|---|
| Produktslag och kopplad/separerbar | regex (`GAME`, `SITE`, `SEPARATE_AREAS`, `LARGE`) | `work-mode.ts:46-86` |
| Specialister kräver | ≥40 anrop kvar, ≥2 områden, ≥2 verktygsagenter | `work-mode.ts:41-43` |
| Team vid | ≥3 delar eller bredd ≥3 ("mätt på padel", N=1) | `team-mode.ts:17` |
| Risknivå för granskning | regex på sökväg och innehåll | `review.ts:82-121` |
| Försök / egna fixar / helhetsrundor / visuella rundor | 3 / 2 / 2 / 2 | `runner.ts:209, 451, 441`, `visual-check.ts:15` |
| Parallella uppgifter | 4 (upp till 8 med pool) | `runner.ts:209, 736` |
| Helhetsgranskningens storlek | 160 000 tecken | `runner.ts:443` |
| Anropsbudget | 100, växer i segment | `request-budget.ts:17` |
| Kopia för stor | 400 MB / 20 000 filer → tillbaka till textläget | `tool-workspace.ts:26-28` |

Ordet "advanced" eller "komplett" ändrar storleken (`LARGE`, rad 73) och därmed läget. Samma produkt beskriven med
andra ord kan få ett annat läge [Sannolikt]. Att fallet "för stor kopia" tyst faller tillbaka till blinda textsvar
(rad 1920-1924) betyder att ett stort befintligt repo får den gamla, svagare motorn [Bevisat].

### 3.4 Onödiga AI-anrop [Bevisat i kod, mätt med fakes där det står]

1. **Omkontroller vid ändring av en rot**: varje beroende som läst filen får en full agentsession, också när ändringen
   inte rör det (mätt: +11 anrop av 25). Ingen gräns per körning.
2. **Bygg-körningarnas egna helhets- och visuella granskningar i Max quality**: domaren gör samma sak med verktyg
   (mätt: 4 av 17 anrop).
3. **Två domare** där hälften av bedömningen kastas (`best-of.ts:436`).
4. **Granskning per uppgift + helhet + visuell i lead_specialists**: samma kod granskas tre gånger, två gånger av en
   agent med verktyg som kan köra produkten (mätt: 8 av 14 anrop är bedömningar).
5. **Visuell fix i lead kör om helhetsgranskningen** fast bara utseendet ändrats (mätt).
6. **Textlägets kontextfrågor** (upp till 2 rundor per försök) och delleveranser (`continuations`, rad 2370-2378) finns
   kvar för verktygslösa agenter; med verktyg behövs de inte.

### 3.5 Flaskhalsar

**Seriellt som kunde vara parallellt:**
- Helhetsgranskning och visuell granskning körs efter varandra (rad 5189-5197) fast de är oberoende [Bevisat]. Att köra dem
  samtidigt och ge fixen båda listorna sparar ett helt varv per runda [Sannolikt].
- Lead-läget delar en sammanhängande session i 4 uppgifter med var sin prompt och leveransgräns ("Deliver exactly these
  files"). Varje gräns är en ny prompt och en ny leveranskontroll; en fristående Claude Code gör samma sak i en
  session [Hypotes: en uppgift med högre varvtak ger samma kvalitet till lägre kostnad; Att testa].

**Parallellt som borde vara seriellt eller spärras:**
- Beroende uppgifter startar medan roten granskas (`provisional`, rad 2768). Underkänns roten görs de om (mätt:
  realistisk lead_specialists 34 anrop, varav en stor del omkontroller). Det vinner tid bara när granskningen godkänner.

**Resurser:**
- Varje kopia utom leadens saknar `node_modules` (`GENERATED_DIRS`, `tool-workspace.ts:22`). Varje specialist, varje
  granskare med verktyg och varje domarkopia måste köra `npm install` själv [Bevisat i kod; tidskostnaden: Att testa].
- 1-2 granskare för 4 parallella specialister ger kö ("Review queued", syns i händelserna i mätningen) [Bevisat, fakes].
- Visuell granskning av en app kräver Docker (`capture.ts` `startApp`); utan Docker hoppas den över med skäl [Bevisat].

### 3.6 Felhantering och återupptagning

| Överlever en omstart [Bevisat, `runner.ts:852-889`] | Överlever inte [Bevisat] |
|---|---|
| Status, utdata, checkpoint per uppgift (steg, fynd, förslag), skrivna filer och skrivare | **Leadens kopia och session** (temp-mapp och `sessions`-map): leadens påbörjade arbete i kopian och hela samtalskontexten försvinner |
| Läge, helhetens rundor och anteckningar, pausorsak, förbrukad budget | **Visuella rundor** (`this.visual`): nollställs, så upp till 2 nya rundor efter omstart |
| Vilka kontroller som redan skickat tillbaka (`redone`) | `reviewNotes` (tidigare granskningsfynd till nästa granskare), `rejectedVersion`, `selfFixes`, `recovered` (återhämtningsvarvet kan ges igen), `finalSeen` (helheten granskas i sin helhet igen) |
| Väntande granskning (`pendingReview`) | **Max quality**: ingenting, ingen persistens alls (dokumenterat i rotorsaksdokumentet) |
| | Temporära kopior städas inte vid krasch (`os.tmpdir()/orqestra-tool-copies`, ingen städning vid start) |

Felvägarna i övrigt är genomtänkta [Bevisat]: tekniskt fel räknas inte som försök (max 2 byten, rad 2237-2252), kvotgräns
byter till reserv utan att förbruka försök, budgetslut pausar i stället för att misslyckas, ett oförändrat svar stoppas i
kod utan granskning. Priset är komplexiteten i 3.1-3.2.

### 3.7 Var fler agenter riskerar att inte tillföra värde

- **Specialister för en kopplad produkt**: koden vet detta redan (spel → lead), men personens val "team" tvingar fram
  specialister om planen har formen. Mätt: 2,3-2,6 gånger fler anrop [Bevisat, fakes]; kvalitetsvinst: okänd.
- **Granskare av samma familj som författaren**: med två granskare och fyra parallella uppgifter hamnar granskningar hos
  samma verktyg ("same tool as the author" i mätningen). Oberoendet, som är skälet till granskningen, försvinner.
- **Dubbelgranskning på nivå 2** för en `localStorage`-rad i ett spel.
- **Andra domaren i Max quality** och byggenas interna granskningar (3.4).
- **Textläget (verktyg av)** med 7 blinda delar + 7 blinda granskare: rotorsaksdokumentets G1 gäller fortfarande där,
  och det är standard i Commercial ("av i Commercial", rotorsaksdokumentet steg 6).

## 4. Hur de tre strategierna faktiskt skiljer sig i kod

| Egenskap | Lead Builder | Lead + Specialists | Max quality |
|---|---|---|---|
| Kodväg | `TeamRun`, `mode=solo, work=lead` | `TeamRun`, `mode=team, work=lead_specialists` | `BestOfRun` → 2 + 1 `TeamRun` |
| Kopior | en bestående (`leadCopy`) | leadens + en per specialistuppgift | en per bygge, plus domarkopior |
| Session fortsätter | ja (`session: tool.lead`, rad 2190) | bara leadens uppgifter | inom varje bygge |
| Vem väljer uppdelningen | planen (Managern) | planen, måste ha formen skelett/områden/avslutning (`leadSplit`) | planen, samma för båda |
| Granskning per uppgift | nej (risknivå > 0 väntar på helheten) | ja, 1-2 per uppgift | nej |
| Helhetsgranskning | 1 granskare med verktyg | 1 med verktyg, annan familj än byggarna | 1 per bygge + 1 i förbättringen |
| Visuell granskning | ja | ja | ja, tre gånger |
| Parallellism | ingen (`chainInOrder`) | specialister, max 4 | två byggen samtidigt |
| Val mellan kandidater | – | – | domare med poäng räknade i kod |
| Skillnad i prompt | `TOOL_LEAD` (4 rader) | `TOOL_SPECIALIST` (1 rad) | domarprompt + förbättringsplan |

**Kan det vara EN mekanism? Ja [Sannolikt].** Alla tre är samma sak: *en huvudutvecklare med verktyg i en bestående
kopia, som får dela ut avgränsade områden, följd av ett verifieringssteg, valfritt gjort K gånger med ett urval.*

```
RunStrategy {
  candidates: 1 | 2          // Max quality = 2 (olika familjer)
  delegation: "off" | "lead-decides" | "planned"   // specialister; "lead-decides" = Tool Engines delegate + areas
  verify: { final: "one-reviewer-with-tools", visual: boolean, perTask: "off" | "risk" }
  select: "none" | "judge"   // bara när candidates = 2
}
```

- Lead Builder = `{candidates:1, delegation:"off", verify:{perTask:"off"}}`.
- Lead + Specialists = `{candidates:1, delegation:"lead-decides"}`: leaden startar specialister med `delegate` när den
  själv ser separerbara delar, i stället för att planen delar i förväg och `leadSplit` gissar formen.
- Max quality = `{candidates:2, select:"judge"}` där kandidaternas körningar hoppar över helhet och visuell granskning
  (domaren gör det), och förbättringen följs av *en* verifiering.

Då försvinner `chooseMode`/`jobShape`/`leadSplit`/`TeamMode`, slutslingan körs en gång per kandidat eller en gång totalt,
och `BestOfRun` blir en loop runt samma körning i stället för en egen klass med egen budget och egen
användningsräkning [Sannolikt]. Textläget (verktyg av) är ett sjätte fall som bör fasas ut, inte parametriseras.

## 5. Behålla, förenkla, ersätta, ta bort

| Del | Förslag | Skäl |
|---|---|---|
| Verktygskopia, leverans genom vanlig kontroll, agentvakt, Undo (`tool-workspace.ts`, rad 2301-2320) | **Behåll** | Liten, säker, rätt form |
| Lead med bestående kopia och session | **Behåll, förenkla**: färre uppgiftsgränser, högre varvtak per uppgift | 6 anrop i lyckligt fall; närmast fristående Claude Code |
| En helhetsgranskare med verktyg, annan familj | **Behåll** | Det enda oberoende steget i lead |
| Kodkontroller: leveranskontroll, oförändrat svar, integration, bygge, tester | **Behåll** | 0 AI-anrop, fångar verkliga fel |
| Felvägar: tekniskt fel ≠ försök, kvot → reserv, budget → paus | **Behåll, slå ihop** till en `handleProviderFailure` | Fem kopior i dag |
| Åtta sätt att skicka tillbaka | **Förenkla** till en `reopen(task, findings, source)` med ett gemensamt tak per körning | Kaskader utan total gräns |
| `markStaleDependents`/omkontroller | **Ersätt**: bara när ändrade rader rör en fil som beroendet importerar, och aldrig för fixar i lead-läget; ett tak per körning | Mätt +79 % anrop |
| Helhet och visuell i följd | **Ersätt** med samtidiga steg och en gemensam fixlista | Ett varv mindre per runda |
| Max quality: byggenas egna helhet + visuell, två domare | **Ta bort** byggenas granskningar, en domare (tredje familj eller den starkaste tillgängliga) | 17 → 12 anrop (9 bygg + 1 helhet + 1 visuell + 1 domare) [Sannolikt, beräknat ur mätningen] |
| Granskning per uppgift i lead_specialists | **Förenkla**: bara för risknivå 2 på riktigt känslig kod; helheten täcker resten | Tre granskningar av samma kod |
| Risknivå 2 av `localStorage`/`fetch(` i klientkod | **Förenkla** regexen till server-, nyckel- och `eval`-kod | Dubbelgranskar spel |
| `lead_specialists` via planform (`leadSplit`) | **Ersätt** med leadens egen `delegate` (Tool Engine, redan byggd) | Två implementationer av samma idé |
| `TeamMode` + `WorkMode` + `jobShape` + `chooseMode` | **Ersätt** med `RunStrategy` (avsnitt 4) | Två lager regex och planform |
| Textläget: kontextfrågor, delleveranser, SEARCH/REPLACE, `answerNeeds` | **Ta bort när verktyg är standard**; behåll bara för API-modeller utan verktyg om de behövs | >1000 rader, G1 gäller där |
| Tyst fallback till text när kopian är för stor | **Ersätt** med synligt val (arbeta i en gren/worktree i stället för full kopia) | Stora repon får i dag den svaga motorn |
| Persistens | **Lägg till**: visuella rundor, `reviewNotes`, leadens session-id; städning av temp-kopior vid start | Se 3.6 |
| `node_modules` saknas i varje kopia | **Ersätt** med delad paketcache eller länkad `node_modules` (skrivskyddad) | `npm install` per granskare [Att testa: tid] |

## Viktigaste slutsatser (max 10 punkter)

1. **Lead-läget är rätt kärna och billigast**: 6 anrop för ett racingspel i lyckligt fall, 13 i realistiskt, mot 14-16
   och 34-36 för de två teamlägena [Bevisat, fakes]. Kvalitetsskillnaden är okänd tills benchmarken körs.
2. **För ett spel väljs alltid lead när verktyg är på** (regex `GAME`); `lead_specialists` nås bara om personen väljer
   team. Lead + Specialists är i praktiken en sällsynt väg med stor kod och stor kostnad [Bevisat].
3. **Kaskader är den dolda kostnaden**: en fix av en rot öppnar alla beroenden igen (mätt +79 % anrop), en visuell
   anmärkning i lead kör om helhetsgranskningen. Åtta olika "skicka tillbaka"-vägar har var sitt tak men inget
   gemensamt [Bevisat].
4. **Max quality kostar ≈ 2,8 × lead i anrop, inte 2 ×**: byggenas egna helhets- och visuella granskningar och en andra
   domare dubblerar domarens arbete. Kan sänkas till ≈ 2 × utan att ändra idén [Bevisat, fakes; besparingen beräknad].
5. **De tre strategierna är en mekanism med parametrar** (kandidater, delegering, verifiering, urval). Dagens kod har två
   lägesenum, tre planformsregler och en separat klass för samma sak [Sannolikt].
6. **`runner.ts` är 5378 rader med 146 tillståndsfält; verktygsläget självt är ca 60 av dem.** Över 3000 rader
   kompenserar för blinda textagenter och kan tas bort när verktyg är standard [Bevisat / Sannolikt].
7. **Textläget är fortfarande standard i Commercial** och har kvar G1:s alla brister (blinda delar, blinda granskare).
   Stora repon faller tyst tillbaka till det [Bevisat].
8. **Återupptagning är ofullständig**: leadens kopia och session, visuella rundor, tidigare granskningsfynd och hela
   Max quality överlever inte en omstart; temp-kopior städas inte [Bevisat].
9. **Oberoendet i granskningen är svagt när granskarna är få**: samma familj som författaren granskar vid kö, och
   dubbelgranskning utlöses av regex på klientkod [Bevisat, fakes].
10. **Helhet och visuell granskning körs i följd fast de är oberoende**, och varje kopia utom leadens måste installera
    paket själv: de två största tidstjuvarna i slutet av en körning [Bevisat i kod; tidseffekt: Att testa].

## Vad som behöver testas

- [Att testa] Kvalitet, tid och tokens per läge med riktiga modeller: lead mot fristående Claude Code och Codex på
  racingprompten (rotorsaksdokumentets baslinje, 4 spår × 3). Mina siffror är anrop, inte kostnad: en agentsession med
  80 varv kan kosta 10-50 gånger ett textsvar.
- [Att testa] Lead med **en** uppgift mot fyra uppgifter i samma session (ablation av uppgiftsgränserna).
- [Att testa] Max quality med och utan byggenas interna granskningar och med en mot två domare: ger de något utöver
  domaren?
- [Att testa] Helhet och visuell samtidigt mot i följd: tid och antal varv.
- [Att testa] Hur ofta `connect()` och omkontroller utlöses i riktiga körningar (händelserna `Re-checking` och
  `Connecting` i checkpointen); mina fakes framkallade dem medvetet.
- [Att testa] Tid för `npm install` per kopia på Windows, och effekten av delad paketcache.
- [Att testa] Om lead_specialists någonsin slår lead på en verkligt separerbar produkt (SaaS med frontend, backend,
  betalning); annars kan läget tas bort.
- [Att testa] Återupptagning efter att appen stängs mitt i en lead-uppgift: vad går förlorat i praktiken.

## Osäkerheter

- Fakes godkänner och underkänner efter ett fast schema; riktiga granskare gör annorlunda. Antalen i "realistisk" är
  ett räkneexempel, inte en skattning av verkliga avslagsfrekvenser.
- Planerna i mätningen är mina, skrivna efter reglerna i `workModeRule` och `WEB_PLAN_RULE`; Managerns riktiga planer
  kan ha fler eller färre uppgifter. Antalet anrop skalar ungefär linjärt med uppgifterna i teamlägena.
- Mätningen körde utan projektets kontroller (Docker/lokala kontroller). Med dem tillkommer egna kontroller och
  eventuella fixrundor för bygge och tester (0 AI-anrop för kontrollen, 1 per fix).
- Radantalen per ansvar i 3.1 är grupperade av mig efter metodnamn; gränserna är ungefärliga (±10 %).
- Jag har inte läst den främre delen (Manager, planering, routning) eller `chat-service.ts`; E1 täcker den.

## Slutrapport

Fil: `docs/ai-motor-studie/underlag/E2-motor-bak.md`. Experiment: `/tmp/claude-0/s/154889724194/scratchpad/exp/E2/`
(`calls.test.ts`, `results.json`, `vitest.config.mjs`; körs med `npx vitest run --config <den>` från repo-roten).
