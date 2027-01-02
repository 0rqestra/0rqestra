# AI-arkitekturen: varför teamet bygger sämre än en ensam Claude Code

Rotorsaksanalys, 1 januari 2027. Gren `Philip`, commit `32b62ceb`.

**Underlag:**
- Koden, med fil och rad.
- Probetester med fakes (`packages/provider-fake`-mönstret). De återskapade valen och raderades efteråt.
- Philips skärmbild av körningen "Test 3 bilspel" på Windows med riktiga AI:er.

**Inte underlag:** körningens loggar. De finns bara på Philips dator (se "Det som behövs från Philip").

Bekräftat betyder här visat i koden och återskapat med fakes. Hypotes betyder troligt men inte visat för just den här körningen.

## Sammanfattning

Orqestras team arbetar blint. Varje arbetare skriver ett enda textsvar med filer:

- Utan verktyg och på ett enda varv.
- Utan att kunna öppna projektet, köra koden eller se resultatet.
- I delar om högst tre filer, som reglerna kräver.

Det som ska lyfta kvaliteten mäter inte mot användarens ambition:

- Granskarna godkänner det som är "good enough for a first version".
- En visuell granskning som hoppas över syns inte.
- Teamläget saknar helhetsgranskning.

Modellvalet drar åt samma håll:

- Planeringsgolvet (High/XHigh) körs aldrig för en byggbegäran.
- Routern väljer den billigaste modell och nivå som klarar ett tak.
- Rollen "Developer" går till lätta modeller som Haiku.

En fristående Claude Code har det som teamet saknar. Den har verktyg, upp till 80 varv, hela projektet i huvudet, och den kör och ser det den bygger. Därför vinner den på sammanhållning och kvalitet trots att den är ensam.

## Bekräftade grundorsaker

### G1. Teamets arbetare har inga verktyg och bara ett varv (störst effekt)

- `team/runner.ts:1406`: varje arbetare, granskare och uppföljning körs med `adapter.chat({... cwd, raw: true})` utan `workFolder`.
- `providers/claude-code.ts:137-156`: utan `workFolder` startas Claude Code med `--tools ""`, `--max-turns 1` och `--disallowedTools Agent mcp__*`.
- `providers/codex.ts:407`: utan `workFolder` körs Codex med `sandbox: "read-only"`.
- `team/prompts.ts:114`: arbetaren får höra "You have no tools (you cannot open files or run commands, so do not try) … Nothing is run."
- Verktygsslingan finns, men bara i chattens "Work directly" (`chat-service.ts:988/1033/1110`). Där har agenten Read, Edit, Write, Glob och Grep, kan få Bash, och har upp till `WORK_MAX_TURNS = 80` (`claude-code.ts:90-91`).
- Teamkörningar använder den aldrig. Ingen arbetare kan köra npm, starta spelet, läsa konsolfel eller iterera.

### G2. Planeringsgolvet (High/XHigh) körs aldrig för en byggbegäran

- `providers/history.ts:470` (strikt Manager) och `:540` (äldre): `plan = mode==="plan" || wantsTeamWork(text)`. `WORK`-regexen matchar "Bygg".
- Det första anropet innehåller alltså redan planinstruktionerna, och modellen skriver planen direkt.
- Golvet (`planEffortOn` / `autoModelChoice(…,"planning")`, `chat-service.ts:844-875`) körs bara när det första svaret var `PLAN_NEEDED`. Det händer inte för en byggbegäran.
- Det första anropet routas utan planeringsflagga. Med en Lead används Leadens eget val (`answerFor`, `chat-service.ts:491`; `leadTask` i `lead.ts:49-53` saknar `planning: true`).
- **Probe:** team, Auto/Auto, racingprompten. Resultatet blev ett enda anrop, `gpt-6.2-astra / low`, med planinstruktioner och en plan. Det stämmer exakt med skärmbilden.
- Den automatiska omplaneringen (`replanMessage`, "Make a new plan") går samma väg och gav också Astra Low.
- **Varför testerna missade det:** regressionstestet (`chat-service.test.ts:221-246`) har inget team, och dess fake svarar alltid `PLAN_NEEDED` först. Den vägen finns inte i produktion för en byggbegäran.
- **Dessutom:** etiketten under svaret sätts en gång (`chat-service.ts:630`) och uppdateras aldrig för planens anrop.

### G3. Routern väljer den billigaste modellen som klarar ett tak

- `intelligent-routing.ts:245`: `qualityForScore` slutar på 4.6. En uppgift med svårighet 3 och en med 10 kräver samma kvalitet.
- `intelligent-routing.ts:389, 437`: för prenumerationer är kostnaden nivå × tankenivå. Astra och Sol ligger i samma nivå, så bara tankenivån ändrar priset (low ×1.4, xhigh ×6).
- `intelligent-routing.ts:607`: bonusen för extra kvalitet är högst cirka 40 %.
- `qualityFirst` (kräver 4.55–4.9 och en lägsta nivå) gäller bara Orqestra AI (`chat-service.ts:218`, `:482`).
- **Probe** med racingprompten, krav 4.6:

| Plats | Modell | Nivå | Kvalitet | Räcker |
|---|---|---|---|---|
| 1 | Astra | low | 4.70 | ja, väljs |
| 2 | Astra | medium | 4.90 | ja |
| 3 | Sol | medium | 4.60 | ja |
| 4 | Astra | high | 5.0 | ja |
| 6 | Sol | xhigh | 4.92 | ja |
| 9 | opus | (ingen) | 4.30 | nej |
| 15 | haiku | (ingen) | 2.80 | nej |

Med planeringsflaggan klarar bara Sol xhigh och Astra xhigh golvet. Golvet hade alltså fungerat om det hade körts.

### G4. Claude undervärderas och får aldrig en tankenivå

- `providers/claude-code.ts:55-60`: `CLAUDE_MODELS` innehåller bara aliasen default, opus, sonnet och haiku, alla med `efforts: []`.
- Utan profil räknas kvaliteten fram från namnet, och "code" saknas bland Claudes styrkor (`chat-service.ts:201`). Opus får 4.3, under kravet.
- Därför vinner Codex varje ambitiöst Lead- och Manager-val. Golvet kan inte sätta en nivå på Claude.

### G5. Arbetarnas routning skickar "Developer" till lätta modeller

- `ui/ai-settings.mjs:11`: Dev-appens standardläge är `mode: 'balanced'` (`App.jsx:1359`).
- `team/routing.ts:37-47`: i `balanced` räknas bara rollerna Builder, Debugger, Architect, Security Reviewer och Code Reviewer som svåra. "Developer", den roll som planformatets exempel lär ut, får `light`, alltså Haiku eller Luna. `retryLevel` ignoreras, så omförsök blir inte starkare.
- **Probe, balanced:** motor, fysik, bangeometri, datormotståndare och huvudmeny gick till Haiku eller Luna/low, i varje försök.
- **Automatiskt läge (Commercial):** uppgiftens text bedöms för sig. En kort uppgift som "AI opponents" (en fil, en kontroll) får svårighet 0 och Haiku.
- Projektets bedömning (svårighet 3–4, "strong") förs aldrig ner till uppgifterna.

### G6. Reglerna tvingar en ambitiös produkt att delas upp

- `history.ts:77-81` (`WEB_PLAN_RULE`): "An ambitious site or game … is never one task … one Developer per part on different AIs".
- `history.ts:210-212`: "so several AIs work at once instead of one AI doing everything".
- `history.ts:154` (`TASK_SIZE_RULE`): högst 3 filer per uppgift, på grund av en gräns på 8000 utdatatokens. `team/plan.ts:9-10`: högst 8 uppgifter.
- `team/team-mode.ts:65-78`: valet mellan solo och team görs av planens form (3 delar eller fler blir team). Planen skrevs under regler som kräver uppdelning, så ett spel blir alltid ett team.

### G7. Ingen äger arkitekturen, och delarna sätts ihop i efterhand

- Gränssnitten mellan delarna finns bara som text i planen (`planner.ts:26-39`, `SPEC_FIRST_RULE`).
- Felen rättas efteråt: `integrate()` (importkontroll och en uppföljning), `connect()` (filer som ingen använder) och `sendBack` efter tester (`runner.ts` ~3103–3290).
- Ingen agent har någon gång hela produkten i kontexten och kan köra den.

### G8. Teamläget saknar helhetsgranskning

- `runner.ts:3843-3849`: `finalReview()` granskar bara uppgifter i `soloPending`.
- I teamläge granskas varje del för sig, från sin egen diff.

### G9. Kvalitetsribban är "första versionen", och ambitionen försvinner på vägen

- `team/prompts.ts:254`: granskaren ska "Approve work good enough for a first version".
- `team/visual-check.ts:149-150`: "do not list matters of taste. Approve a product that is good enough for a first version". Enkel low-poly-grafik räknas då som smak.
- Arbetarna ser aldrig användarens egna ord. De får planens mål, briefen och uppgiften (`handoff.ts:221-237`, `prompts.ts:104-150`), och Managern uppmanas att inte upprepa meddelandet (`history.ts:420-421`).
- "Riktigt snyggt", "avancerat" och "realistisk" överlever bara om planeraren råkar skriva av dem.

### G10. Den visuella granskningen hoppas över i det vanligaste fallet, och det syns inte

- `visual-check.ts:45, 71`: en produkt med ett `dev`- eller `start`-skript i `package.json` hoppas över (`SKIP_APP`).
- `ui/calm-run.mjs:91-102`: `visualLine` skriver bara ut godkänd eller rapporterad, aldrig överhoppad.
- `runner.ts:3961-3974`: en plan utan `products` får ingen granskning och ingen rad alls.
- Granskningen tar bara skärmbilder, utan tangenttryck eller klick. Ett spel med huvudmeny visar bara menyn.
- Skälet finns bara i `run.summary` (`runner.ts:4977`), som kortet inte visar.

### G11. Produktformatet begränsar grafiken

- `history.ts:71-75` (`WEB_RULES`): "no build step … no CDNs … everything it needs must be in its own files".
- Utan verktyg kan ingen agent lägga in till exempel three.js. Ett 3D-spel måste skrivas för hand i WebGL eller canvas, i delar om högst tre filer.

### G12. Startkommandot har ingen ägare, och kortet säger fel saker om publiceringen

- `team/plan.ts:97-102`: `PlanProduct` har ingen typ och inget körkommando. Agenterna får skriva ett `dev`- eller `start`-skript.
- `apps/cloud/src/hosting/detect.ts:104-128`: molnets gissning bryr sig inte om `dev` och inte om en `index.html` bredvid en `package.json`. Den ger `unknown`, och deployen nekas med "Set the start command first". Probe: `dev: "npx http-server ."`, `dev: "npx vite"` utan vite som beroende, och `package.json` med bara `test` bredvid `index.html` gav alla `unknown`.
- `ui/verified-delivery.mjs:158-171` (UI-bugg): efter en nekad deploy visas "Running, not verified" fast inget körs.
- `App.jsx:1590` och `calm-run.mjs:196`: "Not verified yet: the published app…" visas när projektets hosting är `cloud`, även om inget har publicerats. Den raden ersätter också raden om vad som inte provats.

### G13. Mätningen täcker inte det som gick fel

- `benchmarks/orqestra-vs-claude-code` och `tools/bench` mäter teamets motor. De hoppar båda över Managern, alltså klassificeringen och planens modellval.
- Ingen uppgift gäller spel, webbplats eller visuell kvalitet. Ingen visuell bedömning görs och ingen parvis jämförelse. N är 1–3 utan konfidensintervall. Det finns inget Codex-fristående spår.
- Den enda jämförelsen (padel-appen, 10 dec, enligt dess rapport):

| | Tid | Tokens | Kostnad | Dolda tester |
|---|---|---|---|---|
| Claude Code ensam | 2,5 min | ~24k | $0.60 | 100 % |
| Orqestras team | 3,2–3,5 min | 147–218k | $0.84–1.51 | 100 % |

## Hypoteser (kräver körningens loggar)

| | Hypotes | Stöd | Avgörs av |
|---|---|---|---|
| H1 | Haiku kom från G5 (balanced). Alternativet är att Managern själv skrev `"model":"haiku"` i planen, som `history.ts:270` tillåter. | Probe G5 | Planens `tasks[].model`, `role` och `effort`; `aiSettings.mode` |
| H2 | "4 of 8" berodde på efterhandsintegrationen (G7): uppföljning, koppling eller underkänd granskning för gränssnitt som inte passade. | Koden | Körningens händelser: skäl som börjar "The integration check found…" eller "Connecting…" |
| H3 | Produkten hade ett `dev`- eller `start`-skript, så den visuella granskningen hoppades över (G10). | Stark: förhandsvisningens etikett "Website or web app" används bara för sandlådeappar med ett sådant skript (`app-run-ui.mjs:36`, `products.ts:72-78`) | `visual` i körkortet eller checkpointen |
| H4 | Startkommandot saknades enligt ett av fallen i G12. | Koden | Projektets `package.json` |

## Svar på de åtta frågorna

1. **High/XHigh-regeln:** den körs inte, eftersom planen skrivs i det första anropet, som routas utan planeringsflagga (G2). Claude kan inte ens få en nivå (G4).
2. **Kostnad före kvalitet:** ja. Routern väljer den billigaste modellen som klarar ett kvalitetstak, och taket slutar på 4.6 (G3). För arbetare väljer Dev-appens standardläge lätta modeller efter rollnamn (G5).
3. **Uppdelningen:** ja, den försämrar sammanhållningen. Reglerna tvingar fram uppdelning, och ingen äger arkitekturen. Delarna sätts ihop i efterhand, och ingen helhetsgranskning görs i teamläge (G6–G8).
4. **Instruktioner, verktyg, kontext, budget, tid:** verktygen väger tyngst (G1). Därefter kommer storleksgränserna (3 filer, 8000 tokens, 60 000 tecken kontext, utdrag om 1500 tecken) och formatet utan bibliotek (G6, G11). Sist kommer att användarens ord inte når arbetarna (G9).
5. **Kvalitetsgranskningen:** ribban är "första versionen" och smak undantas. Ambitionen finns inte i det granskarna mäter mot. Den visuella granskningen hoppas över osynligt och interagerar aldrig (G9, G10).
6. **Stark huvudutvecklare med specialister:** ja, det är den form som har bäst förutsättningar (se A4 nedan). Tool Engine har redan formen (`tool-engine/`: `delegate`, `areas.ts`, `budget.ts` med 200 varv och djup 2), men bara för API-modeller och bara i "Work directly".
7. **Dynamiskt val:** bestäm läget före planeringen, utifrån hur kopplad produkten är, storlek och ambition. Läget ska inte följa planens form (se Rekommendation).
8. **Benchmarks:** bygg vidare på `benchmarks/orqestra-vs-claude-code`. Lägg till ett spår som börjar i Managern, spår för fristående Claude och Codex, och en produktsvit med dolda Playwright-prov och blind parvis bedömning (se Fas 2).

## Alternativa arkitekturer

| | Arkitektur | Sammanhållning | Kvalitetstak | Kostnad | Tid | Risk |
|---|---|---|---|---|---|---|
| A1 | Nuvarande team: plan, uppdelning, textsvar, granskning | Låg | Lågt (blind) | Hög (6–9× tokens) | Medel | Känd |
| A2 | Samma team, men arbetarna har verktyg | Medel | Medel | Hög | Medel | Medel |
| A3 | En stark huvudutvecklare med verktyg, ensam (som Claude Code) | Hög | Modellens | Låg | Lång för stora jobb | Låg |
| A4 | Huvudutvecklare med verktyg plus parallella specialister med verktyg i egna områden | Hög | Högre än A3 | Medel | Kortare än A3 | Medel |
| A5 | Bäst av N: två huvudutvecklare (Claude och Codex) bygger var för sig; en granskare väljer eller slår ihop | Hög | Minst den bästa ensamma modellens | ~2× A3 | Som A3 | Låg |

**A4 i praktiken:**
1. Huvudutvecklaren skriver skelettet, kontrakten och startpunkten och kör produkten.
2. Den delar ut avgränsade områden (till exempel bilfysik, bangeometri, meny) till specialister. De har egna områdeslås och samma verktyg.
3. Huvudutvecklaren sätter ihop delarna, kör produkten, provar den och rättar.

Orqestras ramverk finns kvar runt det hela: budget, säkerhetsvakter, oberoende granskning och publicering.

**A5** är det enklaste sättet att garanterat nå minst den bästa enskilda modellens nivå. Det kostar ungefär dubbelt.

## Rekommendation (förslag, inte beslut)

**Standard för nya produkter: A3 eller A4 med verktyg, valt före planeringen. A2 blir en övergång. A5 erbjuds som läget "Max quality".**

Orqestra ska slå en ensam modell på det en ensam modell inte gör själv:

- Väljer den starkaste modellen för planering och kärnarbete.
- Ger en oberoende granskning från en annan modellfamilj, med verktyg: den kör, spelar och tar skärmbilder.
- Mäter mot användarens ambition, inte mot "första versionen".
- Kör specialister parallellt där delarna verkligen går att skilja åt.
- Kan bygga två gånger och välja det bästa (A5).
- Håller fast vid scope och vision.

**Läget väljs före planeringen, utifrån dessa signaler:**
- Är produkten kopplad, det vill säga en enda körbar helhet som ett spel eller en app? Eller består den av oberoende leveranser, som dokumentavsnitt eller separata tjänster?
- Storlek och ambition: användarens ord och triagens bedömning.
- Om agenter med verktyg finns anslutna.
- Projektets storlek och budget.

Huvudutvecklaren får själv eskalera genom att dela ut områden. Vi delar inte upp i förväg.

**Säkerheten ändras inte:** agenterna får köra kommandon i projektets sandlåda. `agent-guard.ts` gäller som förut, så ingen push, pull request eller åtkomst till nycklar.

## Prioriterad plan (varje steg en PR på högst cirka 400 rader, på Philip)

### Fas 0: rätta de bevisade felen (små, låg risk, gör dem först)

1. **Planeringsgolvet i det första anropet och i omplaneringen (G2).** Avgör "det här anropet planerar" före routningen, med samma kontroll som prompten använder. Skicka `planning: true` till Lead och Auto. Uppdatera etiketten. Ersätt regressionstestet med ett som har ett team och en fake som planerar direkt.
2. **Arbetarnas routning (G5).** Projektets bedömning blir golv för varje uppgift. Ingen lätt modell får arbetaruppgifter när briefen bedöms som "strong". "Developer" och "Designer" räknas inte som lätta i balanced. `retryLevel` gäller i alla lägen.
3. **Claude och routern (G3, G4).** Aliasen får riktiga profiler och nivåer (`CLAUDE_EFFORTS`), och "code" läggs till bland styrkorna. Kvalitetskravet växer med svårigheten, i stället för att sluta på 4.6. Starkt arbete och planering får en lägsta nivå även för prenumerationer.
4. **Synlighet (G10, G12).**
   - Överhoppad visuell granskning syns med sitt skäl.
   - Raden om vad som inte provats finns kvar.
   - "Deploy refused" ersätter "Running, not verified".
   - "Not verified yet" visas bara efter en riktig publicering.
   - En knapp för att exportera körningen som JSON (modell, nivå, tokens, tider, granskningar), med sökvägar och nycklar borttagna.
5. **Ambitionen når fram (G8, G9).**
   - `brief.ambition` med användarens egna ord.
   - Användarens meddelande går till arbetare och granskare.
   - En rubrik med betyg 1–5 ersätter "first version" när ambitionen är hög.
   - Helhetsgranskning även i teamläge.

### Fas 1: arkitekturskiftet

6. **Arbetare med verktyg, bakom en flagga (G1).**
   - Arbetare körs med `workFolder` i körningens sandlåda: Claude Codes arbetsläge, eller Codex `workspace-write`.
   - Första läget är "Lead builder" (A3) med granskare från en annan familj.
   - Agentvakten är oförändrad.
7. **Huvudutvecklare plus specialister (A4).** Skelett först, områdeslås (`areas.ts`), huvudutvecklaren sätter ihop och kör. Tool Engines `delegate` återanvänds där det går.
8. **Läget väljs före planeringen (G6).** `WEB_PLAN_RULE` och `TASK_SIZE_RULE` mjukas upp när agenterna har verktyg.
9. **Körbar och provad produkt (G10, G11, G12).**
   - `PlanProduct.run` (install, build, start eller statisk mapp).
   - `detect.ts` förstår statiska sidor och `dev`.
   - Visuell granskning av appar via sandlådans dev-server.
   - Ett interaktionsprov: tangenter, klick, bildrutor, FPS och konsolfel.
   - Bibliotek som three.js tillåts när agenterna har verktyg.
10. **"Max quality" (A5).** Två huvudutvecklare och en jämförande granskare. Valbart, med pris före start.

### Fas 2: mätning (harnessen kan börja parallellt med fas 0)

11. **Harness med fakes, i CI.**
    - Spåren: O-team (från Managern), O-lead, fristående Claude Code (`claude -p`) och fristående Codex (`codex exec`).
    - Åtta produktuppgifter:
      1. Racingprompten exakt.
      2. Plattformsspel.
      3. Dashboard med inloggning.
      4. Marknadssida.
      5. API med CLI.
      6. Datavisualisering.
      7. Ändring i befintligt repo.
      8. Långt dokument.
    - Dolda Playwright-prov: startkommando, inga konsolfel, och spelprov (canvas inte tom, tangenter ändrar bilden, meny till start, en andra bana, motståndare som rör sig).
    - Rubrik mot promptens krav, scope-kontroll, och blind parvis bedömning av skärmbilder och video med en Claude-domare och en GPT-domare.
12. **Riktiga körningar (kräver Philips godkännande).** Fem upprepningar per uppgift och spår, varvade. Vinstandel med Wilson-intervall, medianer för kostnad och tid, och en Pareto-bild.
    - **Mål:** O-lead eller O-team vinner mot det bästa ensamma spåret med nedre 95 %-gräns över 50 %, till högst 1,2 gånger dess kostnad.
    - En baslinjemätning före fas 1 och en efter.

## Philips beslut (1 januari 2027)

Beslut, svarade i sessionen:

1. **Verktyg:** ja. Teamets agenter får köra kommandon i projektets sandlåda, först bakom en flagga. Agentvakten är oförändrad.
2. **Bibliotek:** ja, när agenterna har verktyg. Produkten får då ett definierat startkommando.
3. **Kvalitet före kostnad** är standard för byggen: planering på High eller XHigh och starka modeller för kärnuppgifter. Lätta modeller används bara för enkla deluppgifter.
4. **Benchmark:** först en liten baslinje, racingprompten × 4 spår × 3 upprepningar (cirka 12 byggen), före och efter fas 1. Varje körning startas först när harnessen är klar och Philip har sett upplägget.

## Frågorna som ställdes till Philip

1. **Verktyg för teamets agenter:** får de köra kommandon (npm, starta produkten) i projektets sandlåda? Agentvakten är oförändrad: ingen push, ingen pull request, inga nycklar. (Fas 1 bygger på det.)
2. **Bibliotek i produkter:** får de använda npm-paket och bundlare (till exempel three.js)? Det kräver nätverk till paketregistret i sandlådan.
3. **Kvalitet före kostnad som standard för byggen:** planering och kärnarbete på den starkaste modellen och hög nivå. Det drar mer av prenumerationerna.
4. **Riktiga benchmarkkörningar:** omfattning och budget. Fullt program är cirka 160 byggen (8 × 4 × 5) plus domaranrop. En första baslinje kan vara racingprompten × 4 spår × 3.

## Det som behövs från Philip för hypoteserna

Från Windows, för körningen "Test 3 bilspel":

- `%APPDATA%\0rqestra\team-checkpoints\<runId>.json`, den senaste filen. Den innehåller planen, modellerna, nivåerna, granskningarna och läget.
- Skärmbilder av detaljerna under båda planerna (Model, Reasoning level, Why this model) och av körkortets rader om användning.
- Projektets `package.json`, om det finns en.

Webbläsarlagringen (`Local Storage\leveldb`) innehåller också allt, men den innehåller alla chattar och ska bara skickas om Philip vill.

## Genomfört i fas 0 och fas 1 (1 januari 2027)

Allt nedan finns på `Philip` och är **provat bara med simulerade AI:er** (`packages/provider-fake` och fakes i proven):
`npm run check` 544 testfiler och 5600 prov, och `npm run build:web`, gröna på `3226ac17`. **Ingen körning med riktiga
modeller har gjorts**, och ingenting är provat i den riktiga appen på Windows. Det är nästa steg.

| Steg | Vad som byggts | Grundorsak |
|---|---|---|
| 1 | Planen routas som planering i första anropet och i omplaneringen: stark modell på planeringsnivån, för Codex och Claude. En ny etikett visas när planeringsanropet byter modell. | G2 |
| 2 | Arbetarnas routning efter projektets verkliga svårighet: en byggnad i flera delar ger varje kärnuppgift en stark modell på minst High, i alla lägen. `retryLevel` gäller överallt. En modell som personen valt behålls. | G5 |
| 3 | Routerns kvalitetskrav växer med svårigheten (taket 4,6 är borta). Claude får nivåer (low–max) och "code" som styrka, och Opus en riktig profil. Starkt arbete får en lägsta nivå även för prenumerationer. | G3, G4 |
| 4 | Ärlig status: överhoppad visuell granskning syns med skäl, raden om vad som inte provats står kvar, "Deploy refused" visas, "Not verified yet" bara efter en riktig publicering. Körningen kan exporteras som JSON, med sökvägar och nycklar borttagna. | G10, G12 |
| 5 | Ambitionen når fram: `brief.ambition` med personens egna ord, personens meddelande (`Plan.request`) till arbetare och granskare, en rubrik 1–5 i stället för "first version", och helhetsgranskning även i teamläget. | G8, G9 |
| 6 | "Agents use tools" (på i Dev, av i Commercial): varje uppgift i en egen kopia av projektet i temp, Claude Code med Bash och Codex med `workspace-write`, 80 varv. Leveransen går genom den vanliga kontrollen. Granskarna, även granskaren av hela jobbet, får en egen kopia som kastas efteråt. Agentvakten är oförändrad, och nycklar tas bort ur miljön. | G1 |
| 7–8 | Arbetsläget väljs före planeringen: `lead`, `lead_specialists` eller `team`. En sammanhängande produkt får alltid en huvudutvecklare. Specialister används bara när planen har formen skelett, delar och ihopsättning, annars blir det `lead`. Planeringsreglerna följer läget när agenterna har verktyg. Beroenden i `package.json` slås ihop. | G6, G7 |
| 9 | Produkten går att starta: `orqestra.json` och `PlanProduct.run`, med ordningen orqestra.json → plan → start/dev/build → index.html. Appar startas i sandlådan för den visuella granskningen, med ett interaktionsprov (tangenter, klick, bildrutor och konsolfel). | G10, G11, G12 |
| 10 | "Max quality": två byggen från olika AI-familjer i var sin kopia, en blind domare (poängen räknas i kod), vinnaren läggs in med Undo och får en förbättringsrunda. Budgeten delas upp, och blir den för liten byggs det en gång. | A5 |
| 11 | Benchmarken: spåren orq-team (från Managern), orq-lead, `claude -p` och `codex exec`. Baslinjen är `669733b4` (`--app-ref`). Åtta fasta uppgifter, produktbedömning med Playwright, domare (simulerade i proven, riktiga bara med `--real-judges`) och statistik (Wilson, bootstrap, Pareto). Körinstruktionen finns i `benchmarks/orqestra-vs-claude-code/KORNING.md`. **Den har inte körts.** | G13 |

**Inte gjort, eller bara delvis:**

- Molnets `apps/cloud/.../detect.ts` är orörd, eftersom molnet ligger utanför programmet. Skrivbordsappen använder den nya resolvern.
- Max quality finns inte i webbversionen (shimmen saknar `team.maxQuality`). Ett Max quality-bygge kan inte återupptas efter en omstart av appen.
- Stop i den visuella granskningen når inte sandlådan.

**Risker och öppna beslut (förslag, inte beslut):**

- **Codex nätverk:** i teamets verktygsläge når Codex alla värdar, inte bara paketregistret, för att kunna installera bibliotek. Claude Code har samma läge. Att begränsa nätverket till registret kräver en proxy i sandlådan.
- **Sonnet och Haiku har fortfarande uppskattade profiler.** Med Sonnets riktiga profil i Opus prisklass vinner Opus alltid, och kodarbetet går till Codex. I en billigare klass går det mesta kodarbetet till Claude. Det behöver Philips beslut.
- **Lägsta nivå för prenumerationer:** starkt arbete körs minst på medium eller high, vilket drar mer av prenumerationerna. Det följer beslut 3.
- **Läget räknas om vid start:** det kan bli ett annat än det som valdes före planeringen. Då faller körningen tillbaka på `lead`.

**Nästa steg:** Philip kör det lilla programmet på Windows enligt `KORNING.md`: först baslinjen på `669733b4`, sedan
`Philip`. Racingprompten × 4 spår × 3 upprepningar. Det kräver Philips godkännande av användningen (fas 2, steg 12).

## Fortsättning: AI-motorstudien (2 januari 2027)

En nattlig forsknings- och arkitekturstudie granskar motorn som byggdes i fas 0 och fas 1, jämför den med forskning och
konkurrenter, och föreslår en enklare målarkitektur ("Verifierad byggare") och en mätplan. Se
[`ai-motor-studie/README.md`](ai-motor-studie/README.md). Förslag, inte beslut.
