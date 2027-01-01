# A1: Målarkitektur för Orqestras AI-motor

Arkitektagent A1, nattlig studie 1–2 januari 2027. Gren `Philip`, koden läst på commit `80f8436d` (samma motorkod som
`14edc094`, som underlagen utgår från). Underlag, inte beslut. Ingen kod ändrad, inga AI-körningar.

**Märkning:** [Bevisat] = kontrollerat experiment i forskning, eller kod/mätning som jag själv läst eller kört.
[Företagsrapport], [Marknadsföring], [Sannolikt] (min slutsats ur flera källor), [Hypotes], [Att testa].
Siffror om AI-anrop kommer från E2:s mätning med simulerade AI:er om inget annat sägs. "BSE" (byggsessionsekvivalent) är
min egen kostnadsenhet: 1 BSE = en hel byggsession med verktyg. Alla BSE-vikter är **[Hypotes]** tills usage-ledgern
från riktiga körningar finns.

**Underlag:** L1, L2, P1, P2, E1, E2, B1, S1 (alla i `docs/ai-motor-studie/underlag/`) och
`docs/ai-arkitektur-rotorsaker.md`. Källor i litteraturen citeras via underlagen; de flesta arXiv-siffror är där lästa
via sökutdrag, inte fulltext (se underlagens källnoter). Jag har inte läst om dem.

## 0. Kärnan i svaret (läs detta först)

1. **Orqestra är i dag inte bevisat bättre än en ensam Claude Code eller Codex, och har strukturella handikapp mot
   dem.** Den enda riktiga jämförelsen (padel, 10 dec) gav samma kvalitet (tak) till 6–9× tokens. [Bevisat: egna
   resultat] Dessutom är Orqestras huvudutvecklare en *begränsad* Claude Code jämfört med benchmarkens fristående arm:
   `--max-turns 80`, `--disallowedTools Agent … WebFetch WebSearch` (inga egna subagenter, ingen webb),
   `--setting-sources user` (`providers/claude-code.ts:139,149,151`), och arbetet hackas i ca 4 uppgifter med egna
   leveransgränser (E2). Den fristående armen (`benchmarks/.../lib/arms.mjs`, `run-claude-code.mjs`) har ingen
   varvgräns och får använda Agent. [Bevisat: kod läst av mig]
2. **Den enklaste vägen till "bevisligen bättre" är att göra Orqestra till en *övermängd* av den fristående agenten:**
   samma obegränsade CLI-session som bygger, plus det en ensam CLI inte gör själv: (a) en fryst acceptansspecifikation
   skriven före bygget, (b) deterministiska körbara prov, (c) en oberoende verifierare från en annan modellfamilj som
   kör och spelar produkten, (d) rättning bara mot verifierbara fel, med en spärrhake som aldrig accepterar en rättning
   som gör proven sämre, (e) villkorad best-of-2 och (f) övertagande vid kvotgräns. Då kan Orqestra per konstruktion
   inte bli sämre än baslinjen utom genom rättningsrundor, och spärrhaken skyddar mot det. [Sannolikt; effekten Att testa]
3. **Inga fasta arbetsstrategier mot användaren.** De tre strategierna är en mekanism med parametrar (E2 §4). Användaren
   får *en resursinställning* (Standard / Grundlig / Max). Specialister är inte en användarstrategi. [Sannolikt]
4. **Fler agenter bara när de tillför oberoende information** (annan familj, ren kontext, extern signal) och bara om en
   ablation visar effekt. Parallella *skrivare* i samma produkt har negativt stöd i all litteratur vi hittat. [Sannolikt,
   starkt stöd: L1, P1, P2]
5. **Ingen större arkitekturändring före mätning.** Planen börjar med gratis rättelser i benchmarken och i `best-of.ts`,
   ablationsbrytare och en körningslogg, följt av Philips baslinje. [Förslag]

## 1. Kritisk läsning av underlagen (vad jag litar på och inte)

| Underlag | Starkast | Svagast / min invändning |
|---|---|---|
| E1 (framänden) | 17 modellbeslut, 6 verblistor, två Manager-promptsystem, död `triage()` – alla kontrollerbara i kod. Jag kontrollerade `history.ts:567` (strikt prompt bara när teamet har fler än Managern) och `triage.ts:92`. [Bevisat] | Klassificerarprovet är 16 handvalda meddelanden; andelen fel i verklig trafik är okänd. |
| E2 (bakänden) | Anropsräkning med fakes, kaskaderna (`markStaleDependents`, `runner.ts:3212`), helhet och visuell i följd (`runner.ts:5191,5195`, kontrollerat), Max quality ≈ 2,8× lead. [Bevisat, fakes] | "Realistisk" bygger på ett påhittat avslagsschema och E2:s egna planer. Anrop ≠ kostnad: en session med 80 varv kan kosta 10–50 ett textsvar. |
| L1 | Samstämmig evidens för en skrivare i kopplade, verktygstunga uppgifter. | Google-studiens kodsiffror bygger på 20 uppgifter per konfiguration och SWE-bench (buggfix), inte nybygge. Nästan ingen kontrollerad forskning gäller "bygg en hel produkt från en prompt". |
| L2 | Best-of-N begränsas av urvalet; `best-of.ts` saknar hårt filter och jämför poäng från två olika domare. Jag kontrollerade koden: `ready` kräver bara klart + ändrade filer (`best-of.ts:359`), poängen tas från `from(x)` = den andra familjens domare (`:424–443`), `passed` används bara utan domslut (`:446–451`). [Bevisat] | q-modellen antar oberoende byggen; verkliga byggen är korrelerade. |
| B1 | Benchmarken kan inte visa överlägsenhet i dag (tak, 6/8 uppgifter utan dolda funktionsprov, domare = armarnas modeller, falsklarm 7–16 %). | Korsfamiljsfyndet (26/88 avslag mot 1/91) är n=3 per arm på en uppgift med tak: det visar beteende, inte kvalitet. |
| P1/P2 | Alla ledande produkter: en agent med verktyg som kärna; "en skrivare per arbetsyta"; orkestrering flyttas till kod. | Många primärkällor lästa via sökutdrag. Ramverksdokumentation är inte evidens för kvalitet. |
| S1 | Leverantörsoberoende och parallella agenter är inte differentierande; prenumerationsmodellen är plattformsrisk; kundappen har inga prenumerationer (`APPROVED_SUBSCRIPTIONS = []`). | "Verifierad leverans" som varaktig fördel är en hypotes utan en enda riktig körning. |
| Rotorsaksdokumentet | G1–G13 är väl belagda. | Påståendet att A5 (Max quality) kostar "~2×" är fel enligt E2 (≈2,8× i anrop). Målet "≤1,2× kostnaden" är troligen inte nåbart med *någon* oberoende verifiering (se §2.8). |

**Min egen invändning mot alla underlag:** ingen av dem frågar om Orqestras huvudutvecklare ens når upp till den
fristående armen. Punkt 0.1 visar att den inte gör det per konstruktion. Innan Orqestra lägger till något ovanpå måste
golvet vara lika högt som baslinjens. [Bevisat för handikappen; effekten Att testa]

## 2. Alternativa målarkitekturer

### 2.0 Gemensamma antaganden för kostnaden

| Steg | BSE-vikt [Hypotes] | Skäl |
|---|---|---|
| Byggsession med verktyg (nytt samtal) | 1,0 | Enheten. En fristående `claude -p`/`codex exec` på racingprompten ≈ 1,0 |
| Rättning i samma session (`--resume`) | 0,3–0,5 | Kortare uppgift, men hela historiken läses om (cachad) |
| Granskare/verifierare med verktyg | 0,2–0,4 | Läser, kör, tar bilder; skriver inte produkten |
| Visuell granskning (bilder in, text ut) | 0,1–0,2 | Ett anrop med bilder |
| Plan/spec-anrop på xhigh, ingen verktygsanvändning | 0,1–0,15 | E1: ≈ 4 000 tokens in; utdata och tänkande ej mätta |
| Textarbetare utan verktyg (textläget) | 0,1–0,2 | Ett varv, högst 3 filer |

Padel-jämförelsen (Orqestra 6–9× tokens, rotorsaksdokumentet G13) är den enda verkliga kontrollpunkten för vikterna.

### 2.1 A – Nuvarande motor (Philip, `80f8436d`)

| Dimension | Beskrivning |
|---|---|
| Arbetsflöde | Chatten klassar med ordlistor (E1: 9 lägesbeslut i följd) → Managern skriver en JSON-plan på xhigh i första anropet (G2 rättad) → `workModeFor` väljer `lead`/`lead_specialists`/`team` med regex (`work-mode.ts:54,77,110`) → räknas om vid start (`runner.ts:4900`) → `TeamRun`: uppgifter i kedja (lead) eller parallellt → slutslinga: integration, koppling, bygge/test, helhetsgranskning, sedan visuell granskning i följd (`runner.ts:5191,5195`). Max quality: `BestOfRun` kör tre `TeamRun`. |
| Information | Användarens ord → Managerns plan (brief, ambition, uppgifter) → uppdrag per uppgift → leverans → granskare. Sparade fakta når inte arbetarna direkt (E1 §3.6). |
| Modellval | 17 beslutspunkter, 8 nivåregler, routern väljer billigaste som klarar ett krav byggt på omätta profiler (`model-profiles.ts`) och `learned()` (`intelligent-routing.ts:430–435`). |
| Ansvar | Manager planerar och delar; lead bygger uppgift för uppgift; granskare per uppgift (team), helhetsgranskare, visuell granskare, domare (Max). |
| Verktyg | Dev: verktyg på (`ai-settings.mjs:27`), 80 varv, ingen Agent/webb. Commercial: verktyg av → blinda textarbetare (G1 kvarstår). |
| Kontext | Leadens session fortsätter mellan uppgifter; specialister och granskare får egna kopior utan `node_modules` (`tool-workspace.ts:21`). |
| Fel | Genomtänkt men utspritt: kvot på 5 ställen, budgetslut på 6, 8 sätt att skicka tillbaka (E2 §3.2). Leadens session, visuella rundor och hela Max quality överlever inte en omstart. |
| Kostnad racing | Lead: 7 anrop lyckligt / 14 realistiskt (inkl. Managern) ≈ 1,7–2,3 / 3,5–4,5 BSE. Lead_specialists: 15 / 35. Team (Commercial): 17 / 37 textanrop. Max quality: 18 / 25 ≈ 4,5–6 BSE. [Anrop: Bevisat, fakes; BSE: Hypotes] |
| Komplexitet | `runner.ts` 5 378 rader, 146 fält; framänden ≈ 6 500 rader varav ≈ 2 000 väljer modell/nivå/läge (E1, E2). |
| Fördelar | Säkerhetsvakter, kopior, Undo, checkpoint per uppgift, reserv vid kvot, helhetsgranskare från annan familj. Fas 0–1 rättade G1–G12 i Dev. |
| Nackdelar | Handikappad huvudutvecklare (§0.1), onödiga uppgiftsgränser, kaskader, dubbelgranskning, textläge i Commercial, regex-lägen, omätt router. |
| Risker | Fel av G2-typ i `ChatService.start` (580 rader, muterat tillstånd). Att vi "optimerar" utan mätning. |
| Test | Philips baslinje: racing × 4 spår × 3 på `669733b4` och `Philip` (`KORNING.md`). |

### 2.2 B – En stark huvudagent med verktyg och oberoende granskning

| Dimension | Beskrivning |
|---|---|
| Arbetsflöde | Chatten avgör svar/bygge i sitt eget anrop (tagg, inga ordlistor) → **en** byggsession (starkaste modellen, high) med användarens exakta ord → kodkontroller (install, bygge, start, konsol) → en granskare från annan familj med verktyg → vid fynd: samma session rättar → ny granskning, högst 2 rundor. |
| Information | Användarens ord direkt till byggaren och granskaren. Byggaren planerar själv i sin session (som Claude Code plan mode). |
| Modellval | En tabell: bygg = starkaste i vald familj på high; granskning = starkaste i andra familjen på high. |
| Ansvar | Byggaren äger alla skrivningar och helheten. Granskaren äger bedömningen, skriver aldrig. |
| Verktyg | Byggaren: full CLI (filer, Bash, gärna egna subagenter), agentvakten oförändrad. Granskaren: läs + kör i en kastbar kopia. |
| Kontext | En session = hela produkten i kontexten; CLI:ns egen kompaktering. |
| Fel | Kvot → övertagande med checkpoint (plan, gjort, provat). Tekniskt fel → omförsök samma modell. |
| Kostnad racing | 2 anrop lyckligt ≈ 1,3 BSE; realistiskt 6 anrop ≈ 2,7 BSE. [Beräknat ur E2:s steg; Hypotes] |
| Komplexitet | Låg: en session, en granskare, en loop. |
| Fördelar | Närmast baslinjen (golvet), minst överlämningar, starkt stöd i litteraturen (L1 §4.1, P1 §9). |
| Nackdelar | Granskaren bedömer mot sin egen tolkning av prompten: "hittar alltid något" (Claude Code-dokumentationen, P1) och kan fastna (B1: 26/88 avslag, fastnade byggen). Ingen fryst definition av "klart". |
| Risker | Granskningsslinga utan konvergens; byggarens självskattning ersätter verifiering om granskningen hoppas över. |
| Test | Arm `orq-B` mot `claude -p`/`codex exec`, samt ablation granskare av/på. |

### 2.3 C – Adaptiv huvudagent som själv delegerar till subagenter

| Dimension | Beskrivning |
|---|---|
| Arbetsflöde | En huvudagent får ett Orqestra-verktyg `delegate` (som Tool Engine, `tool-engine/engine.ts:174`, `budget.ts:24`: 200 varv, djup 2) och avgör själv när den startar specialister, granskare eller konkurrerande lösare, med områdeslås (`areas.ts`). |
| Information | Huvudagenten skriver uppdrag och får sammanfattningar tillbaka (artefakter i filer). |
| Modellval | Huvudagenten väljer modell per subagent inom Orqestras tillåtna lista. |
| Ansvar | Allt hos huvudagenten, även om och när den granskas. |
| Verktyg | Full CLI + `delegate`/`wait_for_agents` via MCP eller eget protokoll. För CLI-agenter finns det inte i dag (Tool Engine gäller API-modeller). |
| Kontext | Isolerade subagenter, huvudagentens kontext skyddas. |
| Fel | Subagentfel rapporteras till huvudagenten; Orqestras tak för budget och djup. |
| Kostnad racing | 1,5–3+ BSE beroende på hur mycket den delegerar. Google: central orkestrering +285 % tokens mot SAS (L1). Anthropic fick bromsa Opus 5 i Claude Codes egen systemprompt för att den delegerar för gärna (P2 §6). [Företagsrapport] |
| Komplexitet | Medel–hög: ett nytt verktygsprotokoll mot två CLI:er, lås, väntan, sammanslagning. |
| Fördelar | Dynamiskt, ingen regex; parallell läsning/utforskning kan spara tid. |
| Nackdelar | **Intressekonflikt:** agenten som byggt avgör om den ska granskas. Självskattning är opålitlig ("agents reliably overrate their own work", Anthropic mars 2026; Huang 2023, L1/L2). Dubblerar det Claude Codes egna subagenter redan gör. |
| Risker | Överdelegering, parallella skrivare (Flappy Bird-felet, L1 §3.1), kostnadsexplosion. |
| Test | T7 i L1: Claude Codes egna subagenter på mot Orqestra-styrda specialister. |

### 2.4 D – Central Manager med dynamiskt samordnade specialister

| Dimension | Beskrivning |
|---|---|
| Arbetsflöde | En Manager (Magentic-One-stil: task ledger + progress ledger, omplanering efter 3 stopp) delar ut uppgifter till specialister med verktyg, följer framsteg, omplanerar, sätter ihop. |
| Information | Manager ↔ specialister via uppdrag och rapporter; fyra eller fler överlämningar (användare → Manager → plan → uppdrag → agent). |
| Modellval | Manager på starkaste; specialister per roll. |
| Ansvar | Managern äger planen men inte koden; specialisterna äger sina områden; ingen äger helheten i kontexten. |
| Verktyg | Specialister full CLI i egna kopior; Managern utan kodverktyg (dagens produktregel). |
| Kontext | Fragmenterad; gränssnitt finns bara som text (G7). |
| Fel | Managern omplanerar; kaskader när roten ändras (E2: +79 % anrop). |
| Kostnad racing | ≈ dagens `lead_specialists`/team: 15–35 anrop ≈ 3–8 BSE. [Bevisat anrop, fakes] |
| Komplexitet | Hög (det är i praktiken dagens `runner.ts`). |
| Fördelar | Parallellism på verkligt separerbara leveranser (tjänster, dokumentkapitel). |
| Nackdelar | På fel sida om alla tre trösklar i Google-studien för ett spel: verktygstungt, sekventiellt, stark SAS (L1 §1). MAS sämre på SWE-bench Verified i alla varianter. CrewAI:s hierarkiska manager har dokumenterade problem och delegering av som standard (P2 §5, ej verifierat). |
| Risker | Samma som G6–G8 i rotorsaksdokumentet. |
| Test | Arm `lead_specialists` mot `lead` på en *verkligt separerbar* uppgift (SaaS med backend) och på racing. |

### 2.5 E – Hybrid: självständigt arbete, parallellisering, konkurrerande lösningar, iterativ förbättring

| Dimension | Beskrivning |
|---|---|
| Arbetsflöde | N konkurrerande huvudagenter, var och en med egna specialister, domare väljer, vinnaren förbättras i en evaluator–optimizer-slinga. |
| Kostnad racing | 2 × D + domare + slinga ≈ 8–15 BSE. [Hypotes] |
| Fördelar | Högsta teoretiska tak. |
| Nackdelar | Alla risker i C och D multiplicerade; urvalet begränsar vinsten av N (L2 §1.2); fler domare ger lite (≈ 2,2 effektiva röster av 9, L2). Kostnaden gör det ointressant mot Claude Codes prenumerationspris och Anthropics "ordinary, individual usage" (S1 P2). |
| Komplexitet | Högst. |
| Test | Inte värt att bygga innan F är mätt; kan simuleras som Max quality + specialister. |

### 2.6 F – B + fryst acceptansspec + korsfamiljsverifierare + villkorad best-of-2 + spärrhake (rekommenderas)

| Dimension | Beskrivning |
|---|---|
| Arbetsflöde | (1) **Spec:** ett anrop (starkaste modellen, high) gör användarens ord till en acceptanslista: ambition, krav med id, körbara kontroller (Playwright-scenarier), startkommando. Visas och kan redigeras. **Fryses.** (2) **Bygg:** en obegränsad CLI-session (samma flaggor som benchmarkens fristående arm, plus agentvakten). (3) **Grindar i kod:** install, bygge, start, konsol, interaktionsprov, spec-scenarier (0 AI). (4) **Verifiering:** en session från andra familjen med verktyg kör och spelar produkten mot acceptanslistan. Bara *verifierbara* fynd (kopplade till krav-id och en observation: bild, logg, steg) går till rättning; resten blir förslag till användaren. (5) **Rättning** i byggarens session; **spärrhake:** rättningen behålls bara om inga grindar eller redan godkända krav blir sämre, annars återställs ögonblicksbilden. Högst 2 rundor, stopp när inga verifierbara fynd finns. (6) **Villkorad best-of-2:** en andra kandidat från andra familjen startas om bygget fortfarande fäller kritiska krav efter runda 1 (Grundlig), eller parallellt från start (Max). Hårt filter först, sedan parvis dom i båda ordningarna. |
| Information | Användarens ord + fryst spec till alla. Artefakter i filer (spec, `orqestra.json`, verifieringsrapport), referenser i meddelanden. |
| Modellval | Tabell, inga profiler: bygg = starkaste i familjen som benchmarken visat bäst för uppgiftsklassen (tills dess: personens val), high; spec + verifiering = andra familjen, high; chatt = billig. |
| Ansvar | Byggaren äger skrivningarna. Verifieraren äger bedömningen. Koden äger grindar, spärrhake, budget, eskalering och stopp. |
| Verktyg | Byggaren: full CLI, egna subagenter tillåtna (läsande), agentvakten oförändrad. Verifieraren: kastbar kopia, kör/läser, skriver inte. |
| Kontext | En byggsession; kompaktering sköts av CLI:n; spec och verifieringsrapport som filer överlever kompaktering och omstart. |
| Fel | Tekniskt fel → omförsök; kvot → övertagande till andra familjen med checkpoint (spec + diff + rapport); budget → paus. En `handleProviderFailure` i stället för fem kopior. |
| Kostnad racing | Standard: 3 anrop ≈ 1,4 BSE lyckligt; 5–7 anrop ≈ 2,1–2,8 BSE med 1–2 rundor. Grundlig: + P(fäller kritiskt krav) × 1,3 BSE. Max: 6–8 anrop ≈ 3,2–3,9 BSE (mot dagens 18–25 anrop). [Beräknat; Hypotes] |
| Komplexitet | Låg–medel: spec-steget och spärrhaken är nya (≈ 2 PR); resten finns redan (kopior, grindar, interaktionsprov, helhetsgranskare, `best-of.ts`). |
| Fördelar | Golvet = baslinjen; verifiering mot fryst spec förhindrar att granskaren flyttar målstolpen; extern signal (kör och spelar) är den enda självkorrigering som har stöd (L2 §2); korsfamilj är det Anthropic och OpenAI har minst skäl att bygga (S1 §4). |
| Nackdelar | Kostar 1,4–2,8× baslinjen; verifiering lägger till väggtid; spec-steget kan bli en ny överlämning som tappar ambition om det görs dåligt. |
| Risker | Att korsfamilj inte är bättre än en ren samma-familjsgranskare (då försvinner differentieringen); att spec-kontrollerna blir för lätta (grindar som alltid går igenom). |
| Test | Leave-one-out från F: spec av, verifierare av, korsfamilj → samma familj, spärrhake av, best-of av (§9). |

### 2.7 G – Tunn orkestrering av leverantörernas egna subagenter

| Dimension | Beskrivning |
|---|---|
| Arbetsflöde | Orqestra startar den oförändrade CLI:n med dess egna subagenter och verktyg påslagna (Claude Code Agent, Codex `explorer`/`worker`, P1 §1–2) och lägger bara till spec, grindar och korsfamiljsverifiering. |
| Kostnad | ≈ F; subagenternas tokens räknas av CLI:n, inte som Orqestra-anrop. |
| Fördelar | Leverantören underhåller och förbättrar parallellismen; Orqestra slipper bygga egen. |
| Nackdelar | Agent teams startar inte i `-p`-läge (P1 §1); Orqestra ser mindre av vad som händer; beteendet ändras med varje CLI-version. |
| Slutsats | **Inte ett eget alternativ utan en del av F:** slå på `Agent` i byggsessionen (i dag förbjudet, `claude-code.ts:149`) och mät det som en ablation. [Att testa] |

### 2.8 Jämförelsetabell

Racingspelet. "Anrop" = AI-anrop utan chatten. [Anrop för A: Bevisat med fakes (E2); övrigt beräknat. BSE: Hypotes.]

| | A nu (lead) | A Max quality | B | C | D | E | **F Standard** | F Max | Fristående CLI |
|---|---|---|---|---|---|---|---|---|---|
| Anrop lyckligt / realistiskt | 7 / 14 | 18 / 25 | 2 / 6 | 3–8 | 15 / 35 | 30+ | **3 / 5–7** | 6 / 8 | 1 |
| BSE (uppskattat) | 1,7–2,3 / 3,5–4,5 | 4,5–6 | 1,3 / 2,7 | 1,5–3+ | 3–8 | 8–15 | **1,4 / 2,1–2,8** | 3,2–3,9 | 1,0 |
| Sammanhållning | Medel (uppgiftsgränser) | Medel | Hög | Medel | Låg | Låg–medel | **Hög** | Hög | Hög |
| Oberoende verifiering | Ja (helhet + visuell) | Ja, dubblerad | Ja | Nej (egen vilja) | Per uppgift | Ja | **Ja, mot fryst spec** | Ja | Nej |
| Kan bli sämre än baslinjen? | Ja (handikapp §0.1) | Ja | Lite (rättningar) | Ja | Ja | Ja | **Nej med spärrhake** [Sannolikt] | Nej | – |
| Väggtid | Lång (seriell slutslinga) | Som lead | Bygg + 1–2 granskningar | Kortare vid parallell läsning | Kortare i teori, kaskader | Lång | **Bygg + 1–2 verifieringar** | Som Standard | Kortast |
| Teknisk komplexitet | Mycket hög | Hög | Låg | Medel–hög | Hög | Högst | **Låg–medel** | Medel | – |
| Evidens för formen | Negativ för team, positiv för lead | Best-of: B | Stark (L1, P1) | Svag/negativ för kod | Negativ för kopplade produkter | Ingen | **Stark för delarna** (extern signal A, urval B) | B | – |
| Differentiering mot CLI:n | Låg | Medel | Låg–medel | Låg | Låg | Låg | **Hög** (fryst spec + korsfamilj + spärrhake) | Hög | – |

**Slutsats.** F är B med tre tillägg som var för sig har stöd: planering före bygge (Anthropic behöll planeraren när allt
annat togs bort, L1 §2.4), extern körbar återkoppling (L2 §2, evidens A) och urval med hårt filter (L2 §1, evidens A–B).
Spärrhaken är min egen konstruktion och omätt [Hypotes]. Kostnadsmålet i rotorsaksdokumentet (≤ 1,2× bästa ensamma)
nås bara i lyckligt fall utan verifiering. Ett ärligare mål är Pareto: högre kvalitet till ≤ 2× kostnaden i Standard. [Förslag; beslut för Philip]

## 3. Svar på Philips frågor om arbetsstrategierna

| Fråga | Svar | Evidens |
|---|---|---|
| **Varför just tre?** | Av historiska skäl: varje strategi motsvarar en kodväg som byggdes för sig (`lead`, `lead_specialists`, `BestOfRun`). Siffran är inte vald efter någon mätning. I koden är de en mekanism: en huvudutvecklare i en bestående kopia, valfri delegering, ett verifieringssteg, gjort K gånger med urval (E2 §4). | [Bevisat: kod] |
| **En, tre, fem eller inga fasta?** | **Inga fasta strategier.** En intern mekanism med fyra parametrar (kandidater 1–2, delegering av/CLI:ns egna, verifieringsrundor 0–2, urval) och **en** resursinställning för användaren med tre nivåer. Fem kandidater motiveras inte: vinsten begränsas av domarens träffsäkerhet q (L2 §1.3: med q = 0,5 ger N = 2 exakt noll), byggen är korrelerade, och domarpaneler ger ≈ 2 effektiva röster (L2 §3). | [Sannolikt] |
| **Max quality som resursinställning i stället för läge?** | **Ja.** Standard = 1 kandidat, upp till 2 verifieringsrundor. Grundlig = som Standard, plus en andra kandidat från andra familjen *bara* om kritiska krav fortfarande fäller efter runda 1 (villkorad, sekventiell). Max = 2 kandidater parallellt från start, hårt filter, parvis dom i båda ordningarna, verifiering av vinnaren. Priset visas före start som "ungefär 1,5× / 2× / 3× ett vanligt bygge" tills ledgern ger riktiga tal. | [Sannolikt]; nivåernas värde [Att testa] |
| **Ska Managern själv bygga?** | Ja, i betydelsen att det ska finnas **en kontinuerlig ägare** av bygget som planerar sitt eget arbete i sin session. Managerns uppdelning i uppgifter ska bort för kopplade produkter (E1 F4; E2: lead i 4 uppgifter = 4 prompter och 4 leveransgränser utan ny information). Men två saker ska *inte* byggaren äga: acceptanskraven (skrivs före, fryses) och bedömningen (annan familj). | [Sannolikt]: Anthropic harness behöll planeraren; självskattning opålitlig (L1 §2.4, L2 §2) |
| **Är det onödigt att skilja Managern från huvudutvecklaren?** | För *uppgiftsplanering*: ja, onödigt och skadligt (överlämningar, G9). För *samtal med användaren*: chatten kan vara samma modell men ett annat, billigare anrop; den behöver inte vara en egen roll med eget promptsystem. För *specifikation och verifiering*: skillnaden ska finnas, annars betygsätter byggaren sitt eget arbete. | [Sannolikt] |
| **Ska strategin kunna ändras mitt i en körning?** | Ja, men **bara genom förutbestämda eskaleringar i kod som utlöses av objektiva signaler**: grind fäller → rättningsrunda; kritiska krav fäller efter runda 1 (Grundlig) → andra kandidat; kvot/utloggning → övertagande till andra familjen; ingen förbättring två rundor i rad → stopp och ärlig rapport. Inga LLM-beslut om att byta strategi. Magentic-One gör samma sak med en stoppräknare (`max_stalls = 3`, P2 §4). | [Sannolikt]; [Företagsrapport] för mönstret |
| **Dynamisk parallellisering i stället för statiska regler?** | Ja, men parallellismen ska ligga där den har stöd: (1) CLI:ns egna läsande subagenter i byggsessionen (dynamiskt, gratis att underhålla); (2) grindar och verifiering parallellt (i dag helhet och visuell i följd, `runner.ts:5191/5195`); (3) konkurrerande kandidater i Max. **Inte** parallella skrivare i samma produkt. `GAME`-regexen (`work-mode.ts:54`) och tröskeln 40 anrop (`:44`) kan då tas bort. | [Sannolikt]: Google −39 till −70 % för MAS på sekventiella uppgifter, alla MAS sämre på SWE-bench Verified (L1) |
| **Hur säkerställer vi att fler agenter tillför värde?** | Fyra regler: (1) **Oberoende information**: varje extra agent ska ha något byggaren saknar (annan familj, ren kontext, extern signal). (2) **Brytare som data** och ett fake-prov som visar att komponenten verkligen är av (B1 §5). (3) **Leave-one-out i benchmarken** på uppgifter med dolda prov; komponenten stannar bara om den flyttar dolda prov eller blind preferens per BSE. (4) **Logg per körning**: ledde verifierarens fynd till fler godkända krav? (`findingsFixedByTests`, B1 §8.5). Det som inte klarar detta tas ur standardflödet. | [Sannolikt] |
| **Är en kontinuerlig huvudagent som dynamiskt anlitar specialister, granskare och konkurrerande lösare bättre än nuvarande arkitektur?** | **Delvis.** Den kontinuerliga huvudagenten: ja, starkt stöd. Att den *själv* anlitar specialister: bara via CLI:ns egna läsande subagenter. Att den *själv* anlitar granskare: **nej**, det ska koden göra alltid, oberoende av byggarens vilja. Konkurrerande lösare: ja, men utlöst av kod (resursnivå och objektiva fel), inte av byggaren. Alltså: kontinuerlig huvudagent + kodstyrda verifierare och kandidater = F. | [Sannolikt] |

**Utmaning av mitt eget svar.** Det starkaste motargumentet mot F är att en ren samma-familjsgranskare med fräsch kontext
(Claude Codes `/code-review`, P1) kanske är lika bra som korsfamilj. Då är Orqestras mervärde bara "verifiering som
körs alltid", vilket en CLI-användare kan få med en hook. Det avgörs bara av ablationen korsfamilj → samma familj på
uppgifter med dolda prov (B1 ablation 1). Faller den ut neutral ska Orqestra ärligt positionera sig på fryst spec +
körbara prov + övertagande, inte på korsfamilj. [Att testa]

## 4. Rekommenderad målarkitektur: "Verifierad byggare" (F)

**Princip:** en skrivare, en fryst definition av klart, en oberoende bedömare, koden bestämmer resten. Allt som inte
flyttar dolda prov eller blind preferens per BSE i benchmarken tas bort. [Förslag]

### 4.1 Komponenter

```mermaid
flowchart LR
  U[Person i appen] --> IN[Intag: ett anrop<br/>svar ELLER spec]
  IN -->|svar| U
  IN -->|spec.json: ambition, krav-id,<br/>kontroller, startkommando| SP[(Spec, fryst<br/>i projektmappen)]
  SP --> OR[Körningens tillståndsmaskin<br/>i kod: budget, eskalering,<br/>stopp, checkpoint]
  POL[Modellpolicy: en tabell<br/>roll → familj, modell, nivå] --> OR
  OR --> B[Byggare: oförändrad CLI-session<br/>Claude Code eller Codex,<br/>full verktygslåda, agentvakt]
  B --> WS[(Arbetskopia +<br/>ögonblicksbilder)]
  WS --> G[Grindar i kod: install, bygge,<br/>start, konsol, interaktionsprov,<br/>spec-scenarier i Playwright]
  G --> V[Verifierare: andra familjen,<br/>kastbar kopia, kör och spelar]
  SP --> V
  V -->|verifierbara fynd| OR
  OR -->|rättning| B
  G --> R[Spärrhake: behåll bara om<br/>inget blev sämre]
  R --> WS
  OR -->|Max / Grundlig| B2[Kandidat 2: andra familjen] --> G
  OR --> J[Urval: hårt filter,<br/>parvis dom i båda ordningarna]
  OR --> LOG[(runs.jsonl: en rad<br/>per körning)]
  OR --> FO[Övertagande vid kvot:<br/>spec + diff + rapport]
```

### 4.2 Sekvens för ett bygge (Standard)

```mermaid
sequenceDiagram
  autonumber
  actor P as Person
  participant O as Orqestra (kod)
  participant I as Intag (familj V, high)
  participant B as Byggare (familj B, high)
  participant G as Grindar (kod)
  participant V as Verifierare (familj V, high)
  P->>O: prompt
  O->>I: prompt + projektkontext (AGENTS.md, minne)
  I-->>O: spec.json (krav, kontroller, startkommando)
  O-->>P: "Så här vet vi att det är klart" (7 rader, redigerbar)
  O->>B: personens exakta ord + SPEC.md (ny session)
  B-->>O: klar (agentens egen rapport, märkt overifierad)
  O->>G: kör grindar och spec-scenarier
  G-->>O: resultat per kontroll
  O->>V: spec + grindresultat + bilder, kastbar kopia
  V-->>O: fynd [krav-id, allvar, observation, steg]
  alt verifierbara kritiska/stora fynd och runda < 2
    O->>B: fynd + fällda grindar (samma session)
    B-->>O: rättat
    O->>G: grindar igen
    G-->>O: jämför mot förra (spärrhake)
    O->>V: ny verifiering (bara öppna krav)
  end
  O-->>P: produkt + bevis per krav + vad som inte provats + kostnad
```

### 4.3 Tillstånd

```mermaid
stateDiagram-v2
  [*] --> Intag
  Intag --> Svar: fråga/samtal
  Intag --> Spec: bygge eller ändring
  Spec --> Bekräfta: projektet kräver bekräftelse
  Spec --> Bygger
  Bekräfta --> Bygger
  Bygger --> Grindar
  Grindar --> Verifierar
  Verifierar --> Klar: inga verifierbara kritiska/stora fynd
  Verifierar --> Rättar: fynd och runda < 2
  Rättar --> Grindar
  Grindar --> Återställ: spärrhaken ser försämring
  Återställ --> Verifierar
  Verifierar --> Kandidat2: Grundlig och kritiskt krav fäller efter runda 1
  Kandidat2 --> Urval
  Urval --> Verifierar
  Verifierar --> KlarMedBrister: runda 2 nådd eller ingen förbättring
  Bygger --> Övertagande: kvot/utloggning
  Övertagande --> Bygger: andra familjen, samma kopia
  Bygger --> Pausad: budget slut
  Klar --> [*]
  KlarMedBrister --> [*]
```

Liten ändring ("Gör knappen Start större"): Intag → Spec med 1–2 krav → Bygger (session på projektet) → Grindar →
Klar. Ingen verifierare om grindarna räcker (verifieringstrappa som Lovable, P1 §7). [Förslag]

### 4.4 Exakt arbetsflöde: racingspelet (Standard, Dev med Claude Code och Codex anslutna)

Prompt: *"Bygg ett riktigt snyggt och avancerat 3D-racingspel med realistisk bilfysik, kuperad natur, flera
racingbanor, datorstyrda motståndare och en professionell huvudmeny."* Modellerna nedan är **exempel** (benchmarkens
`config.json` använder Claude Opus 5.5 och GPT-6.3 Astra); vilken familj som bygger ska benchmarken avgöra.

| # | Vad | Vem, modell, nivå | Vad personen ser | BSE [Hypotes] | Status |
|---|---|---|---|---|---|
| 1 | **Intag → spec.** Sju krav med id (`looks`, `advanced-3d`, `physics`, `terrain`, `tracks`, `opponents`, `menu`; samma som `suite/tasks/racing-3d.json`), ambitionen ordagrant, tillåtna bibliotek (three.js), `orqestra.json` med install/build/start, och fem körbara scenarier: S1 sidan startar utan konsolfel; S2 huvudmeny → start ger en bana; S3 piltangenter ändrar bilens position över 30 bildrutor; S4 minst två banor går att välja; S5 minst en motståndare flyttar sig. | GPT-6.3 Astra, high (verifierarens familj, så att byggaren inte skriver sina egna prov) | Kortet "Så här vet vi att det är klart": sju rader, redigerbart, startar automatiskt om inte "Confirm plans" är på | 0,1 | Att specen höjer kvaliteten: [Att testa] (ablation spec av) |
| 2 | **Bygge.** Ny Claude Code-session i körningens kopia: personens exakta ord + `SPEC.md` + "kör och prova själv tills scenarierna går igenom". Samma flaggor som benchmarkens fristående arm utom agentvakten: ingen varvgräns på 80 (ett säkerhetstak i budget i stället), `Agent` tillåten för läsande subagenter. | Claude Opus 5.5, high | Aktivitet i realtid (filer, kommandon), kravlistan med byggarens egna bockar märkta "agent-reported" | 1,0 | Golvet = fristående arm: [Sannolikt] när flaggorna är lika |
| 3 | **Grindar** i sandlådan: install, build, start, S1–S5 i Playwright, FPS och konsol. Utfall i exemplet: S1–S3 och S5 ok, **S4 fäller** (bara en bana). | Kod, 0 AI | "Automatiska prov: 4 av 5" med bild per prov | 0 | [Bevisat] att detta fångar verkliga fel: Agentless, Anthropic high compute (L2 §1) |
| 4 | **Verifiering.** Codex i en kastbar kopia med `workspace-write`: startar spelet, kör en runda, tar bilder, bedömer varje krav mot specen. Fynd i exemplet: `tracks` kritiskt (S4); `opponents` stort (står still efter varv 1, bildserie); `looks` stort (platt otexturerad mark, bild 3). "Lägg till musik" blir ett förslag, inte ett fynd. | GPT-6.3 Astra, high | "Granskning av en annan AI: 3 fynd", med bilder | 0,3 | Korsfamilj > samma familj: [Att testa] |
| 5 | **Rättning** i byggarens session (`--resume`) med de tre fynden och S4. Ögonblicksbild före. | Claude Opus 5.5, high | "Rättar 3 fynd" | 0,4 | – |
| 6 | **Grindar + spärrhake.** S1–S5 ok, inget tidigare godkänt krav föll → rättningen behålls. Om S3 hade fallit: återställ och skicka fyndet igen en gång. | Kod | "Automatiska prov: 5 av 5" | 0 | Spärrhaken: [Hypotes] |
| 7 | **Verifiering runda 2**, bara öppna krav: `opponents` ok, `looks` godkänd med anmärkning (mindre). Inga kritiska/stora → stopp. | GPT-6.3 Astra, high | "Godkänd: 7 av 7 krav" | 0,3 | – |
| 8 | **Leverans.** | Kod | Spela-knapp; per krav ✓ med bevis (prov, bild, bildserie); "Inte provat: prestanda på svag dator, ljud"; "AI-bedömt, inte mätt: realistisk bilfysik, snyggt"; tid och förbrukning (anrop, tokens, andel av veckokvoten om känd) | 0 | Ärlig status följer G10/G12-rättelserna |

**Summa:** 5 AI-anrop (1 intag, 1 bygge, 2 verifieringar, 1 rättning) ≈ **2,1 BSE**; i lyckligt fall 3 anrop ≈ 1,4 BSE.
Dagens lead: 7/14 anrop ≈ 1,7–4,5 BSE (E2 + Managern). **Grundlig:** hade S2 eller S1 fortfarande fällt efter steg 6
startas en Codex-kandidat i egen kopia (≈ +1,3 BSE) och urvalet görs med hårt filter först. **Max:** Claude- och
Codex-bygge parallellt från steg 2, urval efter grindar + parvis dom i båda ordningarna av en tredje familj om den finns
(annars av båda, räknat parvis inom samma domare, L2 §1.4), sedan steg 4–7 på vinnaren: 6–8 anrop ≈ 3,2–3,9 BSE.

**Vad som är bevisat, sannolikt, och måste testas i flödet:**
- Bevisat: att extern körbar återkoppling höjer kodkvalitet (L2 §2, evidens A); att urval utan hårt filter kan välja
  ett trasigt bygge (läst i `best-of.ts`); att Orqestras lead i dag är mer begränsad än den fristående armen (kod).
- Sannolikt: att en session utan uppgiftsgränser ger minst samma kvalitet som fyra kedjade uppgifter (E2 §3.5, L1);
  att verifiering lönar sig för ambitiösa byggen men inte för små ändringar (Anthropic harness, L1 §2.4).
- Att testa: spec-stegets värde, korsfamiljens värde, spärrhakens värde, villkorad best-of-2 mot en extra rättningsrunda
  till samma kostnad (L2 §1.3), och BSE-vikterna.

## 5. Befintliga komponenter: behåll, förenkla, ersätt, ta bort

Sökvägar under `apps/desktop/src/main/` om inget annat sägs. Alla är förslag; inget ändras före mätningen (§6).

| Komponent (fil:rad) | Beslut | Skäl |
|---|---|---|
| Agentvakt, nyckelrensning, kopia i temp, Undo (`github/agent-guard.ts`, `team/tool-workspace.ts`) | **Behåll** | Säkerhet är en produktfunktion; liten och rätt form (E2 §5) |
| Leverans genom vanlig kontroll, oförändrat svar stoppas i kod (`runner.ts` ~2301–2557) | **Behåll** | 0 AI-anrop, fångar verkliga fel |
| `orqestra.json`/`PlanProduct.run`, interaktionsprov, ärlig status (fas 0–1 steg 4, 9) | **Behåll, bygg ut** till spec-scenarier | Grunden för grindarna i F |
| Helhetsgranskare med verktyg, annan familj (`runner.ts:4048`) | **Behåll → blir verifieraren**; slå ihop med visuell granskning till ett steg | Det enda oberoende steget i lead (E2) |
| Helhet och visuell i följd (`runner.ts:5191, 5195`) | **Ersätt** med ett steg: grindar och bilder i kod, en verifierare som får båda | Sparar ett varv per runda (E2 §3.5) |
| Lead i ca 4 kedjade uppgifter (`work-mode.ts:161` `workModeRule`) | **Förenkla** till en uppgift i en session | Uppgiftsgränser utan ny information (E1 F4, E2) [Att testa först: ablation] |
| Leadens flaggor: `--max-turns 80`, `--disallowedTools Agent WebFetch WebSearch` (`providers/claude-code.ts:149, 151`) | **Ersätt** med samma flaggor som den fristående armen + agentvakten; tak via budget | Golvet ska vara baslinjen (§0.1). Webb bara om Philip tillåter (säkerhetsbeslut) |
| Managerns uppgiftsplan för kopplade produkter; två promptsystem (`providers/history.ts:567`, `promptBlocks` och `managerPrompt`); tre planregelvarianter + `toolPlanRules` regex (`history.ts:257`) | **Ersätt** med ett intagsanrop och en spec-mall | E1 §3.3: nytt projekt får en 60 % större prompt av misstag; textersättningar ger tysta motsägelser |
| Ordlistorna: 3 småprat, 6 verb, 5 produkt (`history.ts:344`, `triage.ts:16–24`, `visual-format.ts`, `ui/chats.mjs:202`, `ui/live-chat.mjs:2218`, `work-mode.ts:54–77`) | **Ta bort** utom småpratssnabbväg; modellen taggar svar/bygge/ändring i intagsanropet | Missar 7/12 vardagliga ändringar i E1:s prov; "knappen" = "appen" |
| `PLAN_NEEDED`/`PROJECT_NEEDED`-rundorna (`chat-service.ts:895–908, 431`) | **Ta bort** med ordlistorna | Finns bara för att listorna gissar fel (E1 §3.4) |
| `triage()` med modellanrop (`triage.ts:92`) | **Ta bort** | Död kod, anropas inte i produktion [Bevisat, E1 + min sökning] |
| Orkestratorns betygsanrop A6 och Planner-kedjan brief → plan (`orchestrator.ts`, `team-service.ts:892–925`) | **Ta bort** | Philips beslut 3 gör betygsanropet meningslöst; två överlämningar (E1 F6) |
| 17 modellbeslutspunkter, `chooseLead`/`answerFor`/`planEffortOn`/`atPlanFloor`/advisor (`lead.ts:36,51`, `chat-service.ts:227–535, 644–657`) | **Ersätt** med en policytabell (roll → familj, modell, nivå) + reserv vid kvot | Finmaskigt maskineri ovanpå omätta tal (`model-profiles.ts:111–125`); LLMRouterBench: routrar slår sällan bästa enskilda modell (L2 §4) |
| `learned()` (`intelligent-routing.ts:430–435`) | **Ersätt** med Beta-profiler på oberoende signaler, eller stäng av tills data finns | 3 utfall kan ge −1,5; signalen mäter granskarens snällhet (L2 §4.2, B1 §8.2) |
| `qualityForScore`, `EFFORT_QUALITY`, `EFFORT_OUTPUT` (`intelligent-routing.ts:247, 364`) | **Ta bort** med routern; nivå per roll i tabellen | Gissningar, samma för alla modeller (L2 §5) |
| Dynamic Lead, `SWITCH_MARGIN = 0.3` (`lead.ts:36`) | **Ta bort** | Val avgörs av 0,3 på en omätt 1–5-skala |
| Korsgranskning och ensemble av chattsvar (`chat-service.ts:705–833`, `chat-ensemble.ts`, otestad) | **Bakom flagga, av** tills mätt | Dubblar kostnaden utan mätning (E1 §3.4) |
| Lägesval `chooseMode`/`chooseRunMode`/`chooseWorkMode`, `TeamMode` + `WorkMode`, omräkning vid start (`team-mode.ts:67,84`, `work-mode.ts:95`, `runner.ts:4900`) | **Ersätt** med `RunStrategy {candidates, delegation, verifyRounds, select}` satt av resursnivån | Två lager regex + planform för en mekanism (E2 §4) |
| `lead_specialists` (planstyrd uppdelning, `leadSplit`) | **Frys** (ingen vidareutveckling), ta bort om ablationen på en separerbar uppgift inte visar vinst | 2,3–2,6× anrop; parallella skrivare har negativt stöd (E2, L1, P1) |
| Textläget: kontextfrågor, delleveranser, SEARCH/REPLACE, `answerNeeds`, granskning per uppgift (>1 000 rader i `runner.ts`) | **Ta bort** när verktyg är standard även i Commercial | G1 kvarstår där; inget ramverk rekommenderar det (P2 §11) |
| Tyst fallback till text när kopian > 400 MB / 20 000 filer (`tool-workspace.ts:25–26`, `runner.ts:1920–1924`) | **Ersätt** med git-worktree eller synligt val | Stora repon får i dag den svaga motorn (E2 §3.3) |
| Panel med konsensus, `PANEL_ROUNDS = 4` (`runner.ts:211`) | **Ta bort** ur standard | Egen uppfinning; fastnar på strängaste domaren (P2) |
| Risknivå 2 av `localStorage` i klientkod (`team/review.ts:93`) | **Förenkla** till server-, nyckel- och `eval`-kod | Dubbelgranskar spel (E2) |
| `markStaleDependents` utan tak (`runner.ts:3212`) och 8 "skicka tillbaka"-vägar | **Ersätt** med `reopen(task, findings, source)` och ett gemensamt tak; försvinner nästan helt med en uppgift | +79 % anrop i E2:s mätning |
| Kvot på 5 ställen, budget på 6 (E2 §3.2) | **Slå ihop** till `handleProviderFailure` | Samma beteende, färre felkällor |
| Max quality (`team/best-of.ts`): byggenas egna helhets- och visuella granskningar, två domare med jämförelse över domare (`:424–443`), inget hårt filter (`:359`), ingen persistens | **Förenkla och rätta:** hårt filter först, parvis dom i båda ordningarna inom samma domare, en domare (tredje familj eller starkaste), inga interna granskningar, checkpoint | 18 → ≈ 12 anrop (E2) och högre q (L2 §1.4). Detta är den enskilt billigaste kvalitetsrättelsen |
| Checkpoint per uppgift (`team/checkpoint.ts`) | **Behåll, komplettera**: sessions-id, spec, verifieringsrapport, rundor; städa temp-kopior vid start | Luckor i E2 §3.6 |
| Usage ledger (`team/usage-ledger.ts:67`), run-report (`ui/run-report.mjs`) | **Behåll → mata `runs.jsonl`** (§7) | Rätt data finns, men sparas inte per körning |
| Tool Engine med `delegate`, 4 493 rader (`tool-engine/`) | **Behåll för API-modeller**, integrera inte i CLI-vägen nu | Två implementationer av samma idé; CLI:ns egna subagenter räcker för läsning [Sannolikt] |
| Statusläsning efter varje svar (`chat-service.ts:992` m.fl.) | **Förenkla**: högst en gång per minut | Latens före varje meddelande (E1 F11) |
| Benchmarkens framgångskriterium (`benchmarks/orqestra-vs-claude-code/lib/stats.mjs`) | **Ersätt** med förvald primär jämförelse, `matched`, analys per uppgift | Falsklarm 7–16 % (B1 §4.3) |

## 6. Prioriterad implementationsplan (förslag)

Regler: varje steg en PR på högst cirka 400 rader mot `Philip`, med prov som använder `packages/provider-fake`, och ett
mått. **Fas M0 ändrar inget användarbeteende** (utom steg 5, som är en felrättelse i ett valbart läge och kräver Philips
ok). **Inga steg i M2–M3 före Philips granskning och baslinjemätningen (M1).** Ordning efter förväntat värde per risk.

### M0: mätbarhet och små rättelser (gratis, kan göras nu)

| # | Steg | Mått ("klart när") | Risk |
|---|---|---|---|
| 1 | Benchmark: nytt framgångskriterium (förvald primär jämförelse, `matched`, vinstandel per uppgift, Holm), pass^k, ICC (B1 §6 #1, #3) | Simulerat falsklarm ≤ 2,5 % som CI-prov | Ingen |
| 2 | Benchmark: dolda Playwright-scenarier för racing, plattform, SaaS, sajt, validerade mot referens- och trasig lösning (B1 §6 #2) | Referens passerar alla, trasig fäller minst en per uppgift | Ingen |
| 3 | Ablationsbrytare som data i `BenchArmSettings.run`: `builderFlags: "orqestra" \| "baseline"`, `leadTasks: "plan" \| "one"`, `review.crossFamily`, `review.holistic`, `visual`, `agentSubagents` (B1 §6 #8), standardvärden oförändrade | Fake-prov per brytare visar färre anrop av rätt slag | Låg |
| 4 | `runs.jsonl`: en rad per körning ur run-report och ledger, lokalt, utan innehåll (§7) | Fake-körning skriver en giltig rad; städning av sökvägar provad | Låg |
| 5 | `best-of.ts`: hårt filter (bygge som inte startar eller fäller bygge/test förlorar), parvis dom i båda ordningarna inom samma domare, logga båda domarnas poäng och grindutfall (L2 §1.4) | Fake-prov: trasigt bygge med högre snittpoäng förlorar; oense ordningar ger oavgjort → grindar avgör | Låg; Max quality är opt-in |

### M1: baslinje (kräver Philips ja)

| # | Steg | Mått |
|---|---|---|
| 6 | Philips beslutade baslinje: racing × 4 spår × 3 på `669733b4` och `Philip` (`KORNING.md`). Förslag: lägg till 2 armar med brytarna från steg 3 (`builderFlags: baseline`, `leadTasks: one`) om budgeten räcker | Kvalitet (dolda scenarier, blind preferens), tid, tokens, BSE-vikter ur ledgern, avslag och fastnade byggen. Riktning, inte påstående (S1 §5.2: 12 byggen ger Wilson 47–91 % för 9/12) |
| 7 | Pilot enligt B1 §7: 4 uppgifter × 3 armar × 2 + 40 par mänsklig kalibrering | ICC, tak, domare–människa κ |

### M2: kärnan i F (efter granskning och M1; varje steg är en ablation i benchmarken)

| # | Steg | Mått | Stöd |
|---|---|---|---|
| 8 | Byggarens flaggor = fristående armens (budgettak i stället för `--max-turns 80`, `Agent` för läsande subagenter; webb enligt Philips beslut) | `orq` med/utan: dolda scenarier, BSE | §0.1 |
| 9 | Lead som **en** uppgift i en session | Samma, plus tid till första körbara version | E1 F4, E2 |
| 10 | Helhet + visuell → ett verifieringssteg; grindar och bilder först, i kod | Anrop och väggtid per runda (fakes och riktigt) | E2 §3.5 |
| 11 | Fyndformat: krav-id, allvar, observation, steg; bara verifierbara fynd till rättning, stil som förslag; högst 2 rundor; stopp utan förbättring | Avslag, fastnade byggen, dolda scenarier (B1 ablation 1) | B1 §1.2, P1 (`/code-review`-varningen) |
| 12 | Spärrhake: ögonblicksbild före rättning, återställ om grindar eller godkända krav blir sämre | Fakes: försämrande rättning återställs; riktiga: andel återställda | [Hypotes] |
| 13 | Spec-steget: intag → `spec.json` (krav-id, scenarier, startkommando), fryst, visat och redigerbart; scenarierna körs av grindarna | Ablation spec av/på på 8 uppgifter | L1 §2.4 (planeraren behölls) |
| 14 | Resursnivå Standard/Grundlig/Max → `RunStrategy`; villkorad kandidat 2 i Grundlig; Max utan byggenas interna granskningar | Pareto kvalitet/BSE per nivå | E2 §4, L2 §1.3 |

### M3: förenkla bort (efter att M2 visat sig minst lika bra; borttagningar delas i PR:er om ≈ 400 rader)

| # | Steg | Mått |
|---|---|---|
| 15 | Intagets tagg ersätter ordlistor och `PLAN_NEEDED`/`PROJECT_NEEDED`; **först** en märkt mängd om 50–100 verkliga meddelanden offline | Träffsäkerhet ≥ dagens reglers, färre anrop (E1 F1) |
| 16 | Policytabell ersätter router, Lead, advisor och nivåregler; `learned()` → Beta på oberoende signaler | Samma val i routingbenchmarken för de fall som spelar roll; färre rader |
| 17 | Ta bort `triage()`, A6, Planner-kedjan, panel, Dynamic Lead, chat-ensemble (bakom flagga först) | Inga prov för produktvägar faller; radantal |
| 18 | Verktyg som standard även i Commercial (kräver sandlåda i kundappen och Philips beslut), därefter ta bort textläget (>1 000 rader) | Commercial-armen i benchmarken |
| 19 | Persistens: sessions-id, spec, verifieringsrapport, rundor i checkpoint; städa temp-kopior; Max quality återupptagbar | Fake-omstart mitt i bygge och i Max: inget arbete förloras |
| 20 | Frys och mät `lead_specialists` på en verkligt separerbar uppgift; ta bort om ingen vinst | Ablation (E2 "Vad som behöver testas") |

**Förväntad effekt per risk:** steg 1–5 har högst värde per risk (de gör varje senare påstående trovärdigt och rättar
ett verkligt fel i Max quality). Steg 8–9 är de billigaste kandidaterna till kvalitetsvinst i motorn (de tar bort
handikapp). Steg 15–18 ger mest förenkling men kräver att M2 först visat paritet.

## 7. Datadrivet Orqestra: den enklaste vägen

Sammanfattning av B1 §8 och L2 §4, anpassad till F. [Sannolikt om inget annat sägs]

**Steg 1 (nu): en rad per körning** i `~/.orqestra/insights/runs.jsonl`, skriven när körningen slutar, ur det run-report
och ledgern redan samlar, utan prompt, kod eller svar. B1:s datamodell plus fält som F behöver:

```json
{ "v": 1, "runId": "r_8f2c", "at": "2027-01-02T10:00:00Z", "app": "x.y.z",
  "task": { "class": "game", "size": "L", "followUp": false },
  "strategy": { "level": "standard", "candidates": 1, "verifyRounds": 2, "builderFlags": "baseline", "spec": true },
  "roles": { "builder": "claude:opus-5.5:high", "verifier": "codex:gpt-6.3-astra:high", "judge": null },
  "decisions": [ { "kind": "builder-family", "chosen": "claude", "candidates": ["claude","codex"], "propensity": 1.0, "why": "policy table" } ],
  "spec": { "requirements": 7, "scenarios": 5 },
  "rounds": [ { "gates": [4,5], "findings": { "critical": 1, "major": 2, "minor": 0, "suggestions": 1 }, "ratchet": "kept" },
              { "gates": [5,5], "findings": { "critical": 0, "major": 0, "minor": 1 }, "ratchet": null } ],
  "outcome": { "status": "done", "requirementsAccepted": [7,7], "scenariosPassed": [5,5], "handover": null,
               "user": { "followUpIsFix": null } },
  "cost": { "calls": 5, "tokensIn": 0, "tokensOut": 0, "bse": null, "quotaShare": null },
  "time": { "wallMs": 0, "firstRunnableMs": 0 } }
```

**Steg 2 (nu, ≈ 50 rader): Beta-profiler** per (familj/modell, uppgiftsklass) på *oberoende* signaler: spec-scenarier i
grindarna, verifierare från annan familj, användarens signal (nästa prompt är en rättelse). Prior från
`model-profiles.ts` som ≈ 6–10 pseudoobservationer. Ersätter `learned()`. Samma-familjs-godkännanden räknas inte (B1
§8.2: 1/91 avslag mot 26/88). Visa osäkerheten i appen ("3 körningar: för få för att säga något").

**Steg 3 (efter piloten): förklarbara regler ur tabellerna**, t.ex. "bygg spel med familj X", "verifierare av för små
ändringar där grindarna räcker", "Grundlig eskalerar bara för klasser där kandidat 2 vinner ofta". Kräver ≥ 20–30
körningar per cell; grova skillnader (≥ 25 p) syns efter ≈ 40–50 utfall per modell och klass, små (≤ 10 p) kräver
hundratals (L2 §4.3, [Bevisat: statistik]).

**Steg 4 (vänta): Thompson sampling eller kontextuella banditer**, först när (a) samma beslut upprepas hundratals gånger
per kontext, (b) belöningen är snabb och pålitlig, (c) utforskning inte kostar kundens kvalitet. Rimligt tidigast för
billiga delbeslut (nivå för verifieraren, om verifiering behövs för små ändringar) eller på sammanslagen opt-in-data från
Commercial. **Utforska aldrig byggarens familj på en kunds stora bygge.** Förberedelse som kostar nästan inget:
logga alla kandidater och valsannolikheten (`propensity`) redan i steg 1, annars går nya policyer inte att utvärdera
på gammal data (B1 §8.3).

**Var datan verkligen kommer ifrån:** en användare gör för få byggen för att lokal inlärning ska fånga annat än grova fel
(kvot, inloggning, en modell som inte fungerar alls). Profiler för modellval ska komma från **benchmarken** och, med
samtycke, **sammanslagen telemetri**. Det är också den enda spärr S1 ser för varaktigt modellval (kontrollerad resurs).
Integritet: lokalt som standard, opt-in för central insamling, inga hashar av prompter centralt (B1 §8.6).

## 8. Strategiska beslut för Philip

1. **Golvet:** ska byggarens CLI köras med samma flaggor som den fristående armen (ingen 80-varvsgräns, egna subagenter
   på)? Webbåtkomst (WebFetch/WebSearch) för byggaren är ett separat säkerhetsbeslut. *Förslag: ja till flaggorna, webb
   av tills vidare.*
2. **Kostnadsmål:** ersätt "≤ 1,2× bästa ensamma" med "bättre på Pareto, högst 2× i Standard"? Oberoende verifiering
   kostar 0,3–0,7 BSE per runda [Hypotes], så 1,2× nås bara i lyckligt fall. *Förslag: ja, och avgör efter M1.*
3. **Inga fasta strategier:** ersätt Lead Builder / Lead + Specialists / Max quality med resursnivån Standard /
   Grundlig / Max. *Förslag: ja, efter M2.*
4. **Managerns roll:** ta bort uppgiftsplanering för kopplade produkter och behåll ett intag som skriver en fryst,
   synlig spec. *Förslag: ja, som ablation först.*
5. **Vem skriver specen:** verifierarens familj (så att byggaren inte skriver sina egna prov) eller byggarens? *Förslag:
   verifierarens, mät båda.*
6. **Lead + Specialists:** frys nu och ta bort om ingen vinst visas på en separerbar uppgift? *Förslag: ja.*
7. **Verktyg i Commercial:** textläget är standard där i dag (`ui/ai-settings.mjs:27`). Ska kundappen få verktyg i
   sandlåda innan lansering, och textläget tas bort? *Förslag: ja; annars säljer Commercial G1:s blinda motor.*
8. **Korsfamilj som kärnlöfte:** positionera på korsfamiljsverifiering bara om ablationen visar att den slår en fräsch
   samma-familjsgranskare. *Förslag: vänta på mätningen innan marknadsbudskapet skrivs.*
9. **Vilken familj bygger som standard** per uppgiftsklass: låt benchmarken avgöra (inte routerns profiler).
10. **Pilotens omfång och budget** (B1 §7: 24 byggen + jury; bekräftelse 120–216 byggen) och att riktiga körningar
    körs i omgångar per veckogräns.
11. **Utfallsdata:** lokalt nu; central insamling med samtycke före Commercial-lansering (S1 B7)?

## 9. Risker och osäkerheter för målarkitekturen

| Risk | Sannolikhet | Motmedel |
|---|---|---|
| F kostar 1,4–2,8× baslinjen utan mätbar kvalitetsvinst på uppgifter inom modellens förmåga | Medel | Verifieringstrappa: hoppa över verifieraren när grindarna räcker; mät per uppgiftsklass (Anthropic: utvärderaren lönar sig bara över soloförmågan, L1 §2.4) |
| Korsfamiljsverifieraren driver fram onödiga rättningar eller fastnar (B1: 26/88 avslag) | Medel–hög | Bara verifierbara fynd, fryst spec, högst 2 rundor, stopp utan förbättring, spärrhake |
| Spec-steget tappar ambition eller blir för lätt att klara | Medel | Användarens exakta ord till alla; specen visas och kan redigeras; scenarier valideras mot en trasig lösning i benchmarken |
| Spärrhaken gör att verkliga förbättringar som tillfälligt fäller ett prov kastas | Låg–medel | En ny chans med fyndet; logga `ratchet: reverted` och mät andelen |
| Leverantörerna bygger samma sak (Claude Code har redan `/code-review`, workflows, paus vid kvot; P2 §6) | Hög | Lägg komplexiteten där en leverantör inte vill: annan familj, övertagande, publicerad mätning (S1) |
| Plattformsrisk för `claude -p` och `codex app-server` (S1 P1–P4) | Medel–hög | F fungerar likadant med API-nycklar; bygg inte värdet på prenumerationsarbitrage |
| BSE-vikterna är fel, så kostnadsjämförelserna i §2 är fel | Medel | Mät vikterna ur ledgern i M1 och räkna om tabellen |
| Överföringen från SWE-bench/forskning till "bygg en produkt från en prompt" håller inte | Medel | Egen benchmark med dolda scenarier är den enda avgörande evidensen |

## Viktigaste slutsatser (max 10 punkter)

1. **Orqestra är inte bevisat bättre än en ensam CLI, och huvudutvecklaren är i dag mer begränsad än benchmarkens
   fristående arm** (80 varv, ingen Agent, ingen webb, uppdelning i ca 4 uppgifter). [Bevisat: kod]
2. **Rekommenderad målarkitektur F, "Verifierad byggare":** en obegränsad CLI-session bygger, en fryst spec definierar
   klart, grindar i kod och en verifierare från annan familj bedömer, rättning bara mot verifierbara fel, spärrhake,
   villkorad best-of-2. [Sannolikt för delarna; helheten Att testa]
3. **Orqestra ska vara en övermängd av baslinjen:** då kan den per konstruktion inte bli sämre, och allt mervärde kommer
   från det en ensam CLI inte gör. [Sannolikt]
4. **Inga fasta strategier; en resursinställning** (Standard / Grundlig / Max) som sätter kandidater och
   verifieringsrundor. De tre strategierna är redan en mekanism i koden. [Sannolikt; Bevisat att de är en mekanism]
5. **Managerns uppgiftsplanering ska bort för kopplade produkter; spec och bedömning ska vara oberoende av byggaren.**
   [Sannolikt]
6. **Fler agenter bara med oberoende information och en ablation som visar effekt;** inga parallella skrivare i samma
   produkt. [Sannolikt, starkt stöd]
7. **F kostar ungefär 3–7 anrop (≈ 1,4–2,8 BSE) för racingspelet mot dagens 7–14 (lead) och 18–25 (Max quality);**
   målet ≤ 1,2× är orealistiskt med verifiering. [Anrop beräknade; BSE Hypotes]
8. **Högst värde per risk nu:** benchmarkens kriterium och dolda scenarier, ablationsbrytare, `runs.jsonl`, och hårt
   filter + parvis dom i `best-of.ts`. [Sannolikt]
9. **Förenklingspotentialen är stor:** ordlistor, 17 modellbeslut, två promptsystem, router med `learned()`, textläget,
   panel, Dynamic Lead, kaskader; tusentals rader kan bort, men först efter paritet i mätning. [Bevisat att koden finns;
   paritet Att testa]
10. **Datadrivet = en rad per körning + Beta-profiler på oberoende signaler;** banditer först vid sammanslagen volym, och
    aldrig utforskning på en kunds stora bygge. [Sannolikt]

## Vad som behöver testas

- Golvet: `orq` med Orqestras flaggor mot fristående flaggor, och lead i 4 uppgifter mot 1 (steg 8–9).
- Spec av/på; spec skriven av verifierarens mot byggarens familj.
- Korsfamiljsverifierare mot fräsch samma-familjsgranskare mot ingen, på uppgifter med dolda scenarier.
- Spärrhaken: andel återställda rättningar och om dolda scenarier blir bättre eller sämre utan den.
- Villkorad best-of-2 mot en extra rättningsrunda till samma BSE (L2 §1.3); domarens q mot dolda scenarier.
- BSE-vikterna ur usage-ledgern; väggtid per steg; `npm install` per kopia.
- Verifieringstrappan: när räcker grindarna (små ändringar)?
- Intagets tagg mot dagens ordlistor på 50–100 märkta meddelanden.

## Osäkerheter

- Inga riktiga körningar finns; alla kvalitetsslutsatser bygger på litteratur (ofta lästa via sökutdrag i underlagen) och
  kod. BSE-vikterna är gissningar.
- Anropsantalen för F är beräknade ur E2:s stegkostnader, inte mätta med fakes.
- Att Claude Code med `--setting-sources user` inte läser projektets `CLAUDE.md`/`AGENTS.md` är inte kontrollerat; det
  påverkar projektminnet i F. [Att testa]
- Spärrhaken och "verifierbara fynd" är mina egna konstruktioner utan extern evidens.
- Jag har läst koden där underlagen gjorde påståenden jag bygger på (§1), inte hela `runner.ts`.
