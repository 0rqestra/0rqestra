# Plan: tre lager i orkestreringen, och hur de mäts

Skriven 24 december 2026 efter två beställningar från Philip: tre lager i orkestreringen (trafikpolis, huvudorkestrator,
eskalering) med roll × modell × nivå, och en benchmark som jämför huvudorkestratorer. **Allt här är förslag** utom det
som står under *Byggt och mätt*. Ingenting har körts med riktiga modeller.

## Beställningen i korthet

- **Grundregel:** orkestratorerna (lager 1–3) skriver aldrig kod och ändrar aldrig filer. Allt byggande görs av
  specialister som de delegerar till.
- **Lager 1, trafikpolisen:** en billig modell (Haiku eller Flash, låg nivå) klassar meddelandet på under en sekund som
  strikt JSON `{route, confidence, reason}`. Rutterna är `answer`, `quick_fix` (en snabb specialist), `orchestrate`
  (lager 2) och `clarify` (en kort fråga). Om säkerheten är under 0,85, svaret dröjer mer än 1,5 s eller JSON:en är
  trasig blir rutten alltid `orchestrate`.
- **Lager 2, huvudorkestratorn:** GPT-6.3 Astra eller Claude Opus på Medium, upp till High. Den planerar, delar upp och
  skickar oberoende uppgifter parallellt, och väljer roll, modell och nivå per deluppgift.
- **Lager 3, eskalering:** Claude Fable, eller Astra eller Opus på High eller Extra High. Det används vid mycket långa
  kedjor, svår felsökning, när en specialist fastnar på försök 1, eller när personen väljer Deep eller Max.
- **Granskning:** först en kontroll i kod som inte kostar några token (tom diff, bygg, lint). `quick_fix` får ingen
  AI-granskare. `orchestrate` får en lätt AI-granskare som prövar mot acceptanskriterierna. Ett misslyckat försök får
  ett omförsök på samma specialist med högre nivå, och misslyckas det också går uppgiften till lager 3.
- **Trädet:** uppdraget går först in i Orqestra-rutan, som visar att den planerar med procent. Vid 100 % skickas
  deluppgifterna synligt och parallellt.
- **Benchmark:** triviala, medelstora och komplexa uppgifter. Huvudorkestratorn jämförs i fyra armar:
  - Astra på Medium och High;
  - Opus på Medium och High;
  - Fable på High och Extra High;
  - dagens orkestrator.

  Måtten är tid till första kodrad, sluttid, kostnad, Pass@1, omförsök och trafikpolisens precision. Resultatet ska
  sluta i en rekommendation för Commercial.

## Vad som redan finns (verifierat i koden)

| Del | Finns i dag | Saknas |
|---|---|---|
| Grundregel | Den strikta Manager-rollen (`STRICT_RULE` i `providers/history.ts`, `manager-role.ts`). Managern har inga verktyg, och appen tar bort kod ur dess svar. | Inget |
| Lager 1 | Grinden `wantsTeamWork` + `isSpecialistWork` avgör med ord, utan modellanrop, om Managern får planeringsinstruktioner. `assessTask` + `complexity-advisor.ts` väljer modell och nivå. Den billigaste modellen tillfrågas bara när reglerna är osäkra, med 6 s och 200 token. | Rutterna `quick_fix` och `clarify`, ett säkerhetsvärde, gränsen 1,5 s och fail-safe till `orchestrate` |
| Lager 2 | Managern planerar, och varje uppgift har en roll (`PlanTask.role`) och en modell (`PlanTask.model`). `chooseMode` väljer en byggare eller ett team efter planens form. Byggarna jobbar parallellt. `isTopModel` känner igen Fable och Astra. | Nivå per uppgift. Medium som standard för Managern, med höjning till High. |
| Lager 3 | Efter ett räknat fel väljer Tool Engine en högre nivå eller en annan modell (`docs/routing.md`, Escalation). | Ett eget eskaleringslager med toppmodell, valet Deep eller Max, och reglerna för långa kedjor och fast efter försök 1 |
| Granskning | En tom diff stoppas i kod (`runner.ts`, "(no changes)"). Granskaren väljs efter svårighet (fas 7.1). Projektets kontroller och tester körs. | `quick_fix` utan AI-granskare, högst ett omförsök med högre nivå, och därefter lager 3 |
| Trädet | Orqestra-rutan visar att den tänker och planerar, med procent (#27, #29) | Att varje deluppgift visar roll, modell och nivå när den skickas |
| Benchmark | `benchmarks/orqestra-vs-claude-code` mäter med riktiga prenumerationer: tid till första fil, total tid, token per verktyg, dolda tester, omförsök, granskningar och parallellitet. | De tre kategorierna, val av huvudorkestratorns modell och nivå per arm, en kostnadskolumn och trafikpolisens precision |

## Byggt och mätt: benchmarkens del 1, trafikpolisen (0 kr)

`benchmarks/routing/prompts.json` har 76 meddelanden på svenska och engelska med den rutt en noggrann person skulle välja.
`apps/desktop/src/main/route-bench.ts` räknar hur ofta en klassare väljer rätt.
- Hälften av meddelandena är `holdout`. De mäts men får aldrig användas för att justera en klassare.
- Etiketterna är mina, skrivna innan någon klassare justerades. Sviten är bara så bra som etiketterna: läs dem gärna.

Dagens grind, mätt 24 december (`BENCH_PRINT=1 npx vitest run apps/desktop/src/main/route-bench.test.ts`, verifierat):

| Kategori | Rätt rutt i dag | Vad som händer i dag |
|---|---|---|
| Frågor (18) | 18 av 18 | Svaras direkt |
| Triviala ändringar (18) | 0 av 18 | Det finns ingen `quick_fix`. 9 går direkt till en hel plan. De 9 andra går den lätta vägen, där Managern ska svara att den behöver planera. Det blir ett extra Manager-anrop och sedan samma plan. |
| Medelstora (16) | 13 av 16 | 3 går den lätta vägen först, med ett extra anrop |
| Komplexa (14) | 14 av 14 | Planeras |
| Otydliga (10) | 0 av 10 | 7 får ett svar (Managern kan ställa en fråga). 3 planeras utan fråga. |
| **Totalt (76)** | **45 av 76 (59 %)** | 12 gick en tyngre väg än de behövde och 12 en lättare. Fail-safe finns inte i dag. |

**Fynd (verifierat):** `WORK` i `providers/history.ts` använder `\b`. I JavaScript känner `\b` bara till a–z, så "Ändra …"
och "Översätt …" räknas inte som arbete. Engelska "Change …" räknas. Det rättas i en egen liten PR. Samma fel fanns
i ordlistorna för bilder i chatten, webbsökning och namn på GitHub-repon. Efter rättningen väljer grinden rätt rutt
för 46 av 76 (61 %).
- "Översätt appen …" planeras nu.
- "Ändra färgen …" går direkt till planen i stället för via ett extra Manager-anrop. Den är ändå fel rutt tills
  `quick_fix` finns.

## Byggt och mätt: lager 1:s regler

`apps/desktop/src/main/triage.ts` är trafikpolisen.
- Regler i kod avgör det de är säkra på (säkerhet 0,85 eller mer) och kostar inga token.
- Det osäkra går till den billigaste modellen med strikt JSON och en gräns på 1,5 s.
- Är modellen osäker, långsam eller svarar något annat än den JSON:en, blir rutten `orchestrate`.
- Ännu är den inte inkopplad i appen. Det görs i PR 5 och 6.

Mätt 24 december utan modell, där allt osäkert går till `orchestrate` (`BENCH_PRINT=1 npx vitest run
apps/desktop/src/main/route-bench.test.ts`, verifierat):

| Klassare | Rätt rutt | Fail-safe | För lätt väg |
|---|---|---|---|
| Dagens grind (alla 76) | 46 av 76 (61 %) | finns inte | 10 |
| Lager 1, dev-halvan (användes när reglerna skrevs) | 38 av 38 | 2 | 0 |
| Lager 1, holdout-halvan (bara mätt) | 37 av 38 | 3 | 1 |

Missen i holdout-halvan är "Add dark mode with a toggle in the header that remembers the choice". Den blev en snabb
ändring, fast den behöver en inställning som sparas och läses tillbaka.

**30 december (verifierat, samma kommando):** sex meddelanden i ett projekt vars ord ser ut som en beställning av en
bild i chatten (kategorin `visual-words`, bland dem Philips "… Förbättra samtidigt grafiken avsevärt"). Ordlistan i
`visual-format.ts` tolkade sådana ord som en bild, och då fick Managern ingen plan och svaret blev "The requested
visualization could not be completed.". **Beslut:** i ett projekt tar ordlistan aldrig bort planeringen. Managern får
båda möjligheterna och avgör själv, och en plan som Managern skriver körs (`VISUAL_IN_PROJECT`). Utanför ett projekt
är det som förut.

| Klassare | Rätt rutt | Fail-safe | För lätt väg |
|---|---|---|---|
| Dagens grind (alla 82) | 50 av 82 (61 %), `visual-words` 4 av 6 | finns inte | 12 |
| Lager 1, dev-halvan | 41 av 41 | 3 | 0 |
| Lager 1, holdout-halvan | 40 av 41 | 3 | 1 |

De två som grinden missar ("Gör ytan på sjön blankare …" och "Visualisera vädret i appen …") går den lätta vägen: Managern
svarar att det behövs en plan, och appen frågar igen. Det kostar ett extra anrop men stoppar inte längre arbetet.

**Förbehåll:** samma person skrev båda halvorna och reglerna, och har läst holdout-halvan. 97 % är därför en övre gräns,
inte ett oberoende resultat. Ett ärligare mått kräver meddelanden som någon annan har skrivit och som reglerna aldrig
har sett.

**Risk, inte uppmätt:** gränsen på 1,5 s för modelldelen hinner troligen inte nås genom Claude Code eller Codex.
- Varje anrop startar ett nytt CLI-program, och bara starten tar sannolikt en till tre sekunder. Det är en uppskattning;
  det är inte mätt, eftersom det kräver riktiga anrop.
- I Dev skulle den osäkra delen då nästan alltid gå till `orchestrate`, alltså samma väg som i dag. Där avgör reglerna i
  praktiken ensamma.
- Genom gatewayn, som Orqestra AI använder i Commercial, är ett kort JSON-svar från Haiku eller Flash inom 1,5 s
  rimligt.
- Förslag till PR 5: modelldelen används där det finns ett direkt API, och i övrigt bara reglerna. Svarstiden mäts i
  benchmarkens körning med riktiga modeller innan gränsen ändras.

## Förslag: PR-ordning

Varje PR håller sig under ungefär 400 rader, klarar CI på egen hand och provas med den falska leverantören. Ingen PR
mergas utan Philips ok.

1. **Benchmark del 1** (mergad i #461): routing-sviten och dagens siffror.
2. **Rättning** (mergad i #462): `WORK` med samma Unicode-gränser som `manager-role.ts`, så att å, ä och ö räknas.
3. **Benchmark del 2, före lagren** (mergad i #465–#468): kategorierna och armarna nedan, så att dagens orkestrator kan mätas *innan* något
   ändras. Utan den mätningen går nytt mot gammalt inte att jämföra.
4. **Lager 1** (mergad i #463, ännu inte inkopplad i appen): `triage.ts`.
   - Regler med säkerhetsvärde avgör de säkra fallen utan token. De osäkra frågar den billigaste modellen med strikt
     JSON, utan resonemang och med en gräns på 1,5 s.
   - Är säkerheten under 0,85, eller blir det timeout eller trasig JSON, blir rutten `orchestrate`.
   - Klassaren mäts med sviten: regeldelen gratis, och modelldelen med den falska leverantören i CI.
5. **`quick_fix`:** byggt bakom en flagga, inte mätt med riktiga modeller.
   - Flaggan heter Settings → AI → Quick fixes. Den finns bara i Orqestra Dev och är avstängd tills någon slår på den.
   - Reglerna i `triage.ts` avgör, utan modellanrop. Säger de `quick_fix` med säkerhet 0,85 eller mer, går meddelandet
     direkt till den första Byggaren som är redo (`team/quick-fix.ts`). Annars går det till Managern som förut.
   - Ingen quick fix när inget är byggt i projektet, när teamet redan arbetar där, i ett delat projekt, med bifogade
     filer eller när meddelandet ber om kommandon eller Chrome.
   - Arbetet körs som en direkt förfrågan i trädet (`team:direct`), med uppgiften märkt `quick`. En plan som en modell
     skrev kan inte sätta märket.
   - Appens kontroller körs: leveranskontrollen, projektets typkontroll och tester när Docker eller lokala kontroller
     finns, och integrationskontrollen. Ingen AI-granskare.
   - Fallerar kontrollerna även efter de två rättningar som är tillåtna, misslyckas uppgiften med vad kontrollerna
     hittade. Den markeras aldrig som klar på fallerande kontroller.
   - Begränsning: utan Docker och utan lokala kontroller finns bara leveranskontrollen och syntaxkontrollen kvar.
6. **`clarify`:** en kort fråga i chatten, med frågeformatet `<orqestra-question>` som redan finns.
7. **Nivå per uppgift:**
   - `PlanTask.effort` (Minimal, Low, Medium, High, Extra High) läggs till i planformatet, valideras och skickas till
     verktyget. Mergad i #470.
     - Nivån når bara en modell som erbjuder nivåer: Codex och Orqestra AI.
     - Claude Code kan ta emot en nivå sedan #469, men Claude-modellerna listar inga nivåer än.
   - Managern kör på Medium och höjs till High vid långa planer. Inte byggt.
8. **Granskning:** en lätt granskare som prövar mot acceptanskriterierna, och högst ett omförsök med högre nivå.
   - Byggt: när Managern gav uppgiften en nivå körs ett omförsök ett steg högre (`runner.ts raisedLevel`), högst till
     `xhigh`.
   - Kvar: den lätta granskaren och gränsen på ett omförsök. I dag får en uppgift tre försök.
9. **Lager 3:**
   - Eskalering till en toppmodell efter ett misslyckat omförsök, eller när personen väljer Deep eller Max.
   - Eskaleringen syns i trädet.
10. **Trädet:** trafikpolisens rutt syns, och varje deluppgift visar roll, modell och nivå när den skickas.
    - Byggt: medan en agent arbetar visar dess ruta i trädet modellen och nivån för just det försöket, från körningens
      händelser. De kan skilja sig från agentens inställningar, till exempel när ett omförsök körs en nivå högre.
      Planens checklista i körningskortet visar samma sak för deluppgiften som pågår.
    - Rutten syns för snabba ändringar ("Quick fix" på svaret, från steg 5). Kvar: rutten för övriga meddelanden.

## Förslag: benchmarkens del 2, huvudorkestratorn med riktiga modeller

Del 2 bygger på `benchmarks/orqestra-vs-claude-code`, med samma graderare, rättviseregler och rapport.

- **Armar:** ett nytt val, `--planner <verktyg>:<modell>:<nivå>`, låser huvudorkestratorns modell och nivå. Byggarna är
  desamma i alla armar, så det enda som skiljer är orkestratorn.
  - Dagens Auto.
  - GPT-6.3 Astra på Medium och på High, i Codex.
  - Claude Opus 5.5 på Medium och på High, i Claude Code.
  - Claude Fable 5.2 på High och på Extra High, som referens.
- **Hittat när armarna byggdes (24 december, verifierat i koden):** arm B och C i den första benchmarken använder inte
  appens modellval.
  - `bench.ts` gav varken teamtjänsten routern eller de modellistor som fönstret skickar (`team-ipc.ts`, `App.jsx`).
  - En Auto-planerare valde därför aldrig sin orkestrator, och byggarna fick aldrig en modell per förfrågan. Varje
    Claude-agent körde på `--model`.
  - Rättat i PR 3a (`--planner`):
    - Arm D kör som appen: routern, modellistorna och läget `balanced`, som är Dev-appens standard.
    - P1, P2 och så vidare är D med en låst huvudorkestrator.
    - B och C är oförändrade. Deras tidigare resultat går att jämföra med varandra, men inte med appens Auto.
  - Claude Code-adaptern skickade bara `--model` och tappade nivån, så Opus på Medium och High hade kört likadant.
    Claude Code har `--effort` (low, medium, high, xhigh, max). Det rättas i en egen PR. En P-arm kontrollerar före
    första anropet att modellen och nivån går att använda, och avbryter annars med orsaken.
- **GPT-6.3 Astra** är OpenAI:s flaggskepp enligt modellsidan, läst 24 december. Den kostar 8 / 0,40 / 40 USD per
  miljon token och har nivåerna low, medium, high, xhigh och max. GPT-6.2 Astra finns inte längre på sidan.
  - Appens katalog (`model-profiles.ts`, gatewayns prislista) har bara 6.2 Astra. Den behöver en egen PR innan
    Orqestra AI kan använda 6.3.
  - I benchmarken körs Astra genom Codex, och armen tar modell-id:t som parameter.
- **Uppgifter:**
  - *Trivial:* ett litet startprojekt där en sak i en fil ska ändras. Graderaren kontrollerar ändringen och att inget
    annat har gått sönder.
    - Byggt i PR 3b: `starter/` är en liten inköpslista och `task-trivial` ber om att räknaren säger "1 item left".
    - Rättaren är provad lokalt: startprojektet som det är klarar 5 av 7, en slarvig rättning 6 av 7 och en riktig
      rättning 7 av 7 tre gånger i rad.
  - *Medel:* en funktion över två eller tre filer i samma startprojekt.
    - Byggt: `task-medium` ber om filter (alla, kvar, avbockade) i API:t och på sidan, och en knapp som rensar de
      avbockade.
    - Rättaren är provad lokalt: startprojektet som det är klarar 5 av 12, bara API:t 8 av 12 och en hel lösning
      12 av 12 tre gånger i rad.
  - *Komplex:* de befintliga specarna för padel och bibliotek, och ett litet spel med delade id:n och
    acceptanskriterier.
- **Mått:**
  - Tid till första kodrad är tiden till första fil (`firstFileMs`, mäts redan). Sluttid är `wallMs`.
  - Pass@1 är andelen körningar där alla dolda tester går igenom utan omplanering. Omförsök räknas som omförsök plus
    omplaneringar.
  - Kostnaden räknas som token gånger listpris från gatewayns prislista. Priserna är i USD per miljon token (input /
    cachad / output): Opus 5.5 4 / 0,20 / 20, Fable 5.2 8 / 0,20 / 40 och GPT-6.3 Astra 8 / 0,40 / 40.
    Astras pris kommer från OpenAI:s modellsida, eftersom gatewayn ännu inte listar 6.3.
  - Benchmarken körs på prenumerationer och vägrar API-nycklar. Kostnaden är alltså vad körningen *skulle* ha kostat
    via API:t, inte något som dras.
- **Omfång:** en första runda är en körning per arm och kategori, alltså 7 × 3 = 21 körningar. Taket är 45 minuter och
  10 miljoner token per körning, och runnern stoppar där. De två bästa konfigurationerna körs sedan tre gånger var.
- **Vem kör:** benchmarken behöver Claude Code och Codex inloggade med prenumerationer, så den körs på Philips dator.
  Den kostar inga kronor men tar av prenumerationernas kvot. **Den kräver Philips ja.**
- **Trafikpolisen med modell:** de 76 meddelandena körs en gång per kandidat, Haiku 5.5 eller Gemini 3.8 Flash. Med
  ungefär 500 token in och 60 ut per meddelande, och Flash-priset 1,50 / 7,50 USD per miljon, blir det under
  0,10 USD för hela sviten. Det kräver också Philips ja.

**Rekommendationen för Commercial skrivs först när del 2 har körts.** Siffror som inte har mätts fylls inte i.

## Beslut som behövs från Philip

1. Ja eller nej till att köra del 2 på prenumerationerna (21 körningar i första rundan).
2. Att GPT-6.3 Astra läggs in i appens katalog i en egen PR, avstängd tills du slår på den.
3. ~~Att `quick_fix` alltid hoppar över AI-granskaren och bara får kontrollen i kod.~~ **Beslut (Philip):** ja, hoppa
   över granskaren.
