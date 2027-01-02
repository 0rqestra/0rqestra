# K1: Kritik av A1 ("F, Verifierad byggare") med fokus på minsta nödvändiga komplexitet

Kritiker K1 (red team), nattlig studie 1–2 januari 2027. Gren `Philip`. Underlag, inte beslut. Ingen kod ändrad, inga
AI-körningar. Märkning enligt studiens regler: [Bevisat], [Företagsrapport], [Marknadsföring], [Sannolikt], [Hypotes],
[Att testa]. "Kod läst" betyder att jag själv läst raden i natt.

## 0. Kärnan i kritiken

1. **F är inte den enklaste kandidaten.** Det finns en enklare, "B0": obegränsad CLI-session i en uppgift + grindar i kod
   (finns) + en korsfamiljsgranskare med verktyg (finns) + högst en eller två rättningsrundor. B0 är nästan bara
   konfiguration i dagens kod. F = B0 + tre delar utan belägg (fryst spec, spärrhake, villkorad best-of-2).
2. **"Kan per konstruktion inte bli sämre" stämmer inte.** Redan spec-steget ändrar byggarens indata, så F är ingen
   övermängd av baslinjen. Spärrhaken skyddar bara det som mäts. F är dessutom alltid dyrare och långsammare.
3. **Planen fördröjer Philips redan beslutade baslinje** med fem PR:er och saknar de två viktigaste armarna: B0 och
   "Claude Code + OpenAIs Codex-plugin med granskningsgrind".
4. **Kostnaden är underskattad.** A1:s egna BSE-vikter stämmer inte med den enda kalibreringspunkten (padel).
5. **Korsfamiljsgranskning av Claude Codes arbete finns redan som officiellt, gratis plugin från OpenAI**
   (`openai/codex-plugin-cc`, Stop-hook som blockerar tills Codex-granskningen är nöjd). Antagandet att
   förstapartsleverantörerna "har minst skäl att bygga" det är redan motbevisat för granskningsdelen.

## 1. Finns ett enklare alternativ än F? (uppdrag 1)

### 1.1 B0 finns nästan redan i koden [Bevisat: kod läst]

| Del av B0 | Var det finns i dag | Ändring som krävs |
|---|---|---|
| Obegränsad byggsession | `providers/claude-code.ts:149–151` (`--disallowedTools Agent …`, `--max-turns 80`, `WORK_MAX_TURNS = 80` rad 94) | Byt konstanter/flaggor (ett fåtal rader) |
| En uppgift i en session | `team/work-mode.ts:161` (`workModeRule("lead")` ber om "a few tasks") | Promptändring: "one task" |
| Grindar i kod | integration, koppling, test (`runner.ts:5186–5188`), interaktionsprov (fas 1 steg 9) | Inget |
| Korsfamiljsgranskare med verktyg och egen kopia | `finalReview()` (`runner.ts:4048`) | Inget |
| Visuell granskning | `checkVisual()` i följd efter helheten (`runner.ts:5195`) | Slå ihop med helheten (E2 §3.5) |
| Rundtak | `MAX_FINAL_ROUNDS = 2` (`runner.ts:441`), `VISUAL_ROUNDS = 2` (`visual-check.ts:15`) | Behåll eller sänk till 1 |

Den enda verkliga bristen i B0 jämfört med F som A1 pekar på är att dagens `finalReview` låter uppgifterna **misslyckas**
när rundorna är slut ("after that the tasks fail, never done", kommentar vid `runner.ts:4044`). A1:s tillstånd
`KlarMedBrister` (leverera med ärlig lista) är en bra och billig rättelse som hör till B0, inte till F. [Bevisat: kod]

### 1.2 F:s delar, en i taget

| Del av F | Belägg som A1 anger | Min bedömning | Stryk ur kärnan? |
|---|---|---|---|
| Obegränsad CLI-session, en uppgift | Handikappen i koden; litteratur för en skrivare (L1, P1) | Starkast belagda delen. Behåll. | Nej |
| Grindar i kod (install, bygge, start, konsol, interaktion) | Agentless, L2 §2 | Finns redan, 0 AI. Behåll. | Nej |
| Korsfamiljsverifierare med verktyg | L2 §2 (extern signal), S1 | Det enda egna belägget (B1) visar att korsfamilj **ändrar beteendet** (26/88 avslag mot 1/91) och hängde ihop med **fastnade byggen** (2/3 och 1/3), utan mätbar kvalitetsvinst (tak). Behåll som hypotes, inte som löfte. | Nej, men ablation mot samma familj först |
| **Fryst acceptansspec** före bygget | "Anthropic behöll planeraren" (L1 §2.4) | Belägget pekar åt **fel håll**: Anthropics planerare behölls för att den *utvidgar* prompten ("förhindrar underdimensionerade byggen", L1 rad 150), inte för att frysa en lista med enkla prov. Forskning om autogenererade kontextfiler visar −lösningsgrad och +20 % kostnad (L1 §5-tabellen, 2602.11988, märkt motstridigt). Se även 1.3. | **Ja** |
| **Spärrhake** | Ingen ("min egen konstruktion", A1 §2.8) | Omätt, i konflikt med `--resume`-sessionen (§2, invändning 4) och blind för allt som inte mäts. | **Ja** |
| **Villkorad best-of-2** (Grundlig) | L2 §1 (urval med hårt filter) | L2 §1.3 säger själv att vinsten är linjär i (q − 0,5) och föreslår **en extra rättningsrunda till samma kostnad** som alternativ. 55,4 % av AB/BA-paren byter vinnare när ordningen byts (L2 rad 124, Awuni m.fl. 2026). Max quality finns redan som valbart läge. | **Ja** (behåll bara felrättelsen i `best-of.ts`) |
| Resursnivå Standard/Grundlig/Max | E2 §4 | UX-fråga. Utan Grundlig (ovan) blir det två nivåer: vanlig och Max. | Skjut upp |
| Övertagande vid kvot | – | Tillförlitlighet, inte kvalitet. Bra men oberoende av arkitekturen. | Separat spår |
| Intag som ersätter Manager och ordlistor | E1 | En förenkling av framänden, inte en del av kvalitetsarkitekturen. Blanda inte ihop i samma mätning. | Separat spår (M3) |

### 1.3 Varför en fryst spec skriven före bygget är svagare än den ser ut [Sannolikt]

- **Scenarier skrivna före bygget kan inte känna till produktens gränssnitt.** För ett canvasspel finns inga selektorer.
  Antingen blir scenarierna generiska (S1 "startar utan konsolfel", S3 "piltangenter ändrar bilden"), och då gör
  dagens interaktionsprov redan samma sak (fas 1 steg 9), eller så måste specen **diktera ett gränssnitt** (till exempel
  `data-testid` eller `window.__game.tracks`) som byggaren ska implementera. Det andra ändrar byggarens uppgift och gör
  F till något annat än baslinjen. S2, S4 och S5 i A1 §4.4 ("välj bana", "motståndare rör sig") går inte att köra
  deterministiskt utan ett sådant kontrakt, så de hamnar ändå hos verifierarens LLM.
- **Anthropics "sprint contracts"** (L1 §2.4) förhandlades mellan generator och utvärderare *före varje sprint*, när
  generatorn visste vad den skulle bygga. Det är inte samma sak som en lista från en annan familj före första raden kod.
  [Företagsrapport, n = enstaka körningar]
- **Målstolpsskyddet kan fås gratis:** låt runda 2 bara pröva fynden från runda 1 (A1 gör redan så: "bara öppna krav").
  Då behövs inget separat spec-anrop, ingen JSON-mall, inget redigerbart kort och ingen Playwright-generator.
- **Benchmarken bedömer mot promptens sju krav** (`suite/tasks/racing-3d.json`). En verifierare som får samma prompt och
  ombeds knyta fynd till kraven i prompten ger samma spårbarhet utan frysning. [Bevisat: fil läst; effekten Hypotes]

**Ändringsförslag 1 (hög):** Gör B0 till rekommenderad kärna. Flytta spec, spärrhake och villkorad best-of-2 till en
lista "kandidater som bara läggs till om en ablation mot B0 visar vinst per kostnad".

## 2. "F kan per konstruktion inte bli sämre än baslinjen" (uppdrag 2)

Påståendet (A1 §0.2, §2.8 "Nej med spärrhake", slutsats 3) förutsätter att F är en **övermängd**: samma bygge som
baslinjen, plus steg som bara kan behållas om de förbättrar. Det håller inte.

| # | Motexempel | Allvar | Belägg | Ändringsförslag |
|---|---|---|---|---|
| 1 | **Byggarens indata är inte baslinjens.** F skickar "personens exakta ord + `SPEC.md` + kör tills scenarierna går igenom" (A1 §4.4 steg 2). Redan i dag får byggaren Orqestras fasta del i systemprompten (`--append-system-prompt-file`, `claude-code.ts:174`). Samma flaggor ≠ samma bygge. | Hög | Kod läst; A1 §4.4 | Stryk "per konstruktion". Säg: "golvet är baslinjen bara om byggaren får exakt baslinjens indata", och mät det. |
| 2 | **Specen kan styra fel eller sänka ribban.** S3 ("piltangenter ändrar bilens position över 30 bildrutor") är en mycket låg ribba för "realistisk bilfysik". En byggare som uppmanas att köra "tills scenarierna går igenom" kan sluta när de går igenom (Goodhart). Specen kan också låsa bibliotek ("tillåtna bibliotek: three.js"). | Hög | A1 §4.4 steg 1–2; L1 §2.4 (planeraren skulle *höja* ambitionen) | Ablation spec av/på innan spec blir standard; ge aldrig byggaren ett stoppvillkor som är lägre än prompten. |
| 3 | **Spärrhaken skyddar bara det som mäts.** En rättning som gör spelet fulare, tar bort en bana som inget scenario provar eller försämrar koden passerar spärrhaken. Verifierarens falsklarm driver alltså rättningar vars skada bara syns i det omätta. | Hög | A1 §2.6 (spärrhaken jämför grindar och "redan godkända krav") | Formulera om: "kan inte bli sämre *på grindarna*". |
| 4 | **Återställning och `--resume` krockar.** Spärrhaken återställer filerna, men byggarens session minns ändringarna som gjorda. Nästa rättningsrunda utgår från fel bild av koden, om inte sessionen uttryckligen får veta vad som återställts. | Medel | A1 §4.4 steg 5–6 ("återställ och skicka fyndet igen") | Om spärrhaken behålls: ny session efter återställning, eller uttryckligt meddelande med diff. Mät andelen. |
| 5 | **"Godkända krav" kommer från en LLM.** Om spärrhaken ska se att ett godkänt krav föll krävs en ny verifiering efter varje rättning (kostnad), annars ser den bara kodgrindarna (svagt). A1 räknar inte med den extra verifieringen. | Medel | A1 §4.4 steg 6 ("inget tidigare godkänt krav föll" utan anrop) | Bestäm vilket, och räkna kostnaden. |
| 6 | **Instabila grindar.** Ett 3D-spel i huvudlös Chromium renderas utan GPU; FPS- och bildrutemått blir brusiga. Brus ger både falska återställningar och falska fel som startar rättningsrundor. | Medel | [Sannolikt] (huvudlös WebGL); ingen flakmätning finns | Mät flakfrekvens: samma bygge × 5 genom grindarna innan någon grind får styra. |
| 7 | **Urval kan välja sämre.** Hårt filter skiljer bara trasigt från helt. När båda startar avgör en domare med positionsbias (55,4 % byter vinnare med ordningen) och egen-familjsbias (3,4–8,4 p). I Max ersätts då ibland baslinjefamiljens bättre bygge av det andra. | Medel | L2 rad 124, §1.3 | Vid oense ordningar: behåll byggarfamiljens bygge (personens val), inte slump. |
| 8 | **Fastnade byggen är sämre än ett levererat bygge.** B1: korsfamiljsarmen stoppade eller fastnade i 2 av 3 och 1 av 3 byggen, samma-familj 0. OpenAIs egen plugin varnar: "The review gate can create a long-running Claude/Codex loop and may drain usage limits quickly." | Hög (tillförlitlighet) | B1 rad 50–55; codex-plugin-cc README (se §5) | pass^k som primärt mått vid sidan av kvalitet; hårt tak i tid, inte bara rundor. |
| 9 | **Övertagande mitt i bygget** lämnar över en halvfärdig kodbas till en annan familj med annan stil. Det kan bli sämre än att vänta på kvoten. | Låg–medel | [Hypotes] | Låt personen välja "vänta" eller "ta över". |
| 10 | **Kostnad och väggtid är alltid sämre.** F lägger minst ett intagsanrop och en verifiering ovanpå bygget. På uppgifter inom modellens förmåga (padel: alla 27 byggen 100 %) är F per konstruktion sämre på Pareto. | Hög | Rotorsaksdok. G13; L1 §2.4 ("utvärderaren lönar sig bara över soloförmågan") | Verifieringstrappan (A1 §4.3) ska vara standard, inte undantag. |

**Min omformulering:** "F kan inte bli sämre på de körbara grindar den mäter, förutsatt att grindarna är stabila. Den kan
bli sämre på allt annat, kan fastna, och är alltid dyrare och långsammare." [Sannolikt]

**Sidonot om A1 §0.1 (golvet):** att byggaren saknar webb är troligen **ingen skillnad** mot baslinjen. Baslinjearmen
körs med `--permission-prompts none` och tillåter bara `Bash PowerShell` utan fråga (`run-claude-code.mjs:21–23`).
Enligt Claude Codes behörighetsmodell frågar WebFetch och WebSearch om lov, och med `--permission-prompts none` nekas
sådant. [Sannolikt; dokumentationen inte omläst i natt] Kontrollera `permissionDenials` i baslinjens körningar innan
"webb" listas som handikapp. De två verkliga skillnaderna är `--max-turns 80` och `--disallowedTools Agent`. [Bevisat: kod
läst] Båda armarna kör utan projektets `CLAUDE.md` (`--safe-mode` i båda).

## 3. Implementationsplanen (uppdrag 3)

| # | Invändning | Allvar | Belägg | Ändringsförslag |
|---|---|---|---|---|
| 1 | **Philips baslinje är redan beslutad** (racing × 4 spår × 3, beslut 4) och `KORNING.md` finns. A1 lägger fem PR:er (M0 1–5) före den. Fas 0–1 är redan byggda, så varje vecka utan mätning bygger mer ovanpå ett omätt golv. | Hög | Rotorsaksdok. "Philips beslut" p. 4 och "Nästa steg" | Kör baslinjen så snart racing har dolda scenarier. Inget annat behövs först. |
| 2 | **M0 steg 1 (Holm, ICC, pass^k, nytt kriterium) är meningslöst på 12 byggen.** Med n = 3 per arm blir inget signifikant (S1 §5.2: 9/12 ger Wilson 47–91 %). | Medel | A1 §6 steg 6, S1 | Skjut upp till piloten (M1 steg 7). Rapportera baslinjen deskriptivt. |
| 3 | **M0 steg 2 gäller fyra uppgifter**, men baslinjen kör bara racing. | Medel | A1 §6 steg 2 | Dolda scenarier för racing först, validerade mot referens och trasig lösning. |
| 4 | **M0 steg 3 (ablationsbrytare) ändrar motorns kodvägar** före granskningen: `leadTasks: one` rör planeringsprompten, `builderFlags` rör `claudeArgs`. Standardvärden oförändrade gör det säkert, men det är mer än "mätbarhet". Nya armar i baslinjen utökar också Philips budget. | Medel | A1 §6 steg 3 och 6 | Bara `builderFlags` (minst ingrepp, störst förväntad effekt). Fråga Philip om extra armar. |
| 5 | **M0 steg 4 (`runs.jsonl`) dubblerar en befintlig funktion:** körningen kan redan exporteras som JSON med modell, nivå, tokens, tider och granskningar (fas 0 steg 4). | Låg | Rotorsaksdok. "Genomfört", steg 4 | Använd exporten i benchmarken; `runs.jsonl` när det finns användare. |
| 6 | **M0 steg 5 (`best-of.ts`) rör ett läge som inte ingår i baslinjen.** En riktig felrättelse, men inte nödvändig före mätning. | Låg | A1 §6 steg 5 | Gör den, men utan att den blockerar baslinjen. |
| 7 | **Ordningsfel i M2:** steg 11 (fynd med krav-id) och steg 12 (spärrhake på "godkända krav") förutsätter spec-steget, som kommer först i steg 13. | Medel | A1 §6 | Antingen spec före 11–12, eller (bättre) krav-id ur promptens krav utan spec. |
| 8 | **Dolda stora ändringar.** Steg 13 (intag ersätter Managern, nytt kort i UI, spec-JSON, Playwright-generering), steg 14 (`RunStrategy` ersätter lägena) och steg 15–18 är arkitekturändringar. A1 placerar dem efter granskningen, vilket är rätt, men rekommendationen *presenterar dem som kärnan*, vilket binder granskningen i förväg. Steg 9 ("en uppgift") ändrar Managerns planering för alla lead-körningar. | Medel | A1 §4, §6 | Kalla M2 "kandidater" och låt M1-resultatet välja vilka som byggs. |
| 9 | **Saknas:** (a) dagens `Philip` mot baslinjen **helt utan ändringar** som första steg (ingår i KORNING men skyms av M0); (b) en **B0-arm** via konfiguration; (c) en arm **Claude Code + `codex-plugin-cc` med granskningsgrind**, den verkliga konkurrenten (§5); (d) **väggtid** som mått; (e) en **liten uppgift** där fasta kostnader dominerar; (f) **flakmätning** av grindarna. | Hög | §1, §5 | Lägg (a), (b) och (f) i M1; (c) i piloten. |

## 4. Kostnad och tid (uppdrag 4)

### 4.1 Anropsräkningen stämmer med E2, jämförelserna gör det inte

| Påstående i A1 | Kontroll | Bedömning |
|---|---|---|
| Lead 7 / 14 anrop | E2 §2.3: 6 / 13 + Managern 1 | Stämmer [Bevisat, fakes] |
| Max quality 18 / 25 | E2: 17 / 24 + 1 | Stämmer |
| F Max 6–8 "mot dagens 18–25" | Dagens Max med E2:s egna förenklingar blir ≈ 12 (E2 §5, rad 349), och med en uppgift per bygge ännu färre | **Orättvis jämförelse:** förenklingarna finns tillgängliga utan F. Jämför F med B0. |
| F Standard realistisk 5–7 | A1 räknar inte: rättning efter bara grindfel, återställningsvägen ("skicka fyndet igen en gång": +1 rättning, +grindar, troligen +1 verifiering), eller verifieringen som spärrhaken behöver (§2 #5) | Värsta fall i Standard ≈ 9 anrop [Beräknat ur A1 §4.3–4.4] |
| B 2 / 6, F 3 / 5–7 | F = B + intag + ev. spärrhake | Skillnaden i anrop är liten; skillnaden i **kod och tillstånd** är stor (spec-format, kort, generator, spärrhake, urval). |

### 4.2 BSE-vikterna stämmer inte med den enda kalibreringspunkten [Sannolikt]

- A1:s vikter ger teamläget i text (17 anrop à 0,1–0,2 BSE) ≈ 1,7–3,4 × baslinjen. Padel (10 dec, teamet i textläge)
  mättes till **6–9× tokens** men **1,4–2,5× kostnad** ($0.84–1.51 mot $0.60) (rotorsaksdok. G13).
- Alltså: vikterna underskattar tokens med ungefär 2–4× på en liten uppgift, och de passar ungefär för kostnad. **BSE är
  varken tokens eller kronor.** Vilket mått som räknas (tokens, dollar, andel av veckokvot, väggtid) är ett beslut som
  måste tas före mätningen (§6).
- På små uppgifter dominerar fasta kostnader: intag, `npm install` i verifierarens kopia, verifiering med bilder. Anthropics
  harness hade QA-rundor à 3–4 $ mot ett bygge på 124,70 $ (L1 §2.4), alltså billig QA *relativt ett bygge på fyra
  timmar*. För ett racingbygge på 15–30 minuter är verifieringens andel troligen mycket större än 0,3. [Hypotes]
- Verifieraren är en agentsession med upp till 80 varv och egen kopia (E2: "Alla anrop i verktygslägena är
  agentsessioner med upp till 80 varv, också granskningarna"). Vikten 0,2–0,4 är en gissning. [Bevisat för formen,
  vikten Hypotes]

### 4.3 Väggtid saknas helt i A1:s kostnadsbild

F är seriellt: intag → bygge → grindar → kopia + install → verifiering → rättning → grindar → verifiering. Padel:
fristående 2,5 min, teamet 3,2–3,5 min. Min uppskattning för F Standard med en runda: 1,5–3 × fristående väggtid.
[Hypotes, Att testa] Philips mål "självständighet" och "användarupplevelse" påverkas direkt.

**Ändringsförslag 4 (medel):** Ta bort BSE ur beslutsunderlaget tills ledgern finns. Redovisa anrop (mätt med fakes),
och efter M1 tokens, dollar och väggtid var för sig.

## 5. Produktperspektivet: vad är kvar om leverantören bygger verifieraren? (uppdrag 5)

### 5.1 Det har redan hänt

| Vad | Vad det gör | Märkning och källa |
|---|---|---|
| **OpenAI `codex-plugin-cc`** (Codex-plugin för Claude Code) | `/codex:review`, `/codex:adversarial-review`, `/codex:rescue`. Valbar **granskningsgrind**: "the plugin uses a `Stop` hook to run a targeted Codex review based on Claude's response. If that review finds issues, the stop is blocked so Claude can address them first." Varning: loopen "may drain usage limits quickly". Apache 2.0, drar från Codex-kvoten. | [Företagsrapport: README läst 2027-01-02] https://raw.githubusercontent.com/openai/codex-plugin-cc/HEAD/README.md. Lanseringsdatum 30–31 mars 2026 enligt sekundärkällor (https://www.gigazine.net/gsc_news/en/20260331-claude-code-codex-plugin), ej verifierat i primärkälla |
| Claude Code | `/code-review` i fräsch subagent, `/verify` bygger och kör appen, Stop-hooks som skickar tillbaka modellen | [Företagsrapport, via P1 rad 23] |
| Amp | "Oracle": läsande granskare på en annan leverantörs modell | [Företagsrapport, ej verifierad, via P1 rad 164] |
| Cursor, Codex cloud | Best-of-N över modeller respektive försök | [Företagsrapport, ej verifierad, via P1 rad 44, 68] |

**Följd:** B0:s kärna (Claude bygger, Codex granskar, loopen stoppar inte förrän granskaren är nöjd) finns redan för en
utvecklare med två kommandon. S1:s och A1:s antagande att korsfamiljsverifiering är "det förstapartsleverantörerna har
minst skäl att bygga" (S1 rad 155, 259; A1 §2.6) är **motbevisat för granskningsdelen**: OpenAI byggde den, för
konkurrentens produkt, för att dra kvot till sin egen. [Sannolikt]

### 5.2 Vad som då är kvar för Orqestra

| Kandidat till varaktigt värde | Finns hos leverantören? | Bedömning |
|---|---|---|
| Granskning av diffen från annan familj | Ja (plugin) | Inget försprång |
| **Köra och spela produkten** med bevis per krav (bilder, steg) | Delvis (`/verify`, Claude in Chrome), men inte i pluginets läsande granskning | Litet, krymper [Sannolikt] |
| Allt detta **för någon som inte är utvecklare**: projekt, chatt, delning, ärlig rapport, Undo, säkerhetsvakter | Nej | Här finns produkten [Sannolikt] |
| Övertagande vid kvot mellan familjer | Delvis (`/codex:rescue`, `/codex:transfer`) | Litet |
| Publicerad, oberoende mätning | Nej | Möjligt, men bara om den görs |

**Slutsats:** Orqestras värde ligger troligen i appen och i ärlig, mätt leverans, inte i en egen motorarkitektur. Det talar
för **minsta möjliga motor** (B0) och att komplexitetsbudgeten läggs på upplevelse och mätning. [Sannolikt]

**Ändringsförslag 5 (hög):** Lägg en arm "Claude Code + `codex-plugin-cc` med granskningsgrind" i piloten. Slår
Orqestra inte den armen har motorn inget försprång, oavsett arkitektur. Skriv inget marknadsbudskap om korsfamilj (A1
beslut 8) förrän den jämförelsen finns.

## 6. De 11 strategiska besluten (uppdrag 6)

| # i A1 §8 | Beslut för Philip? | Kommentar |
|---|---|---|
| 1 Golvet (flaggor) | **Delvis.** Flaggorna avgörs av mätning. Webb är ett säkerhetsbeslut. | Dela i två. Webb är troligen ingen skillnad mot baslinjen (§2). |
| 2 Kostnadsmål | **Ja, men före M1.** A1 föreslår "avgör efter M1". Att sätta målet efter att ha sett data är att flytta målstolpen. | Hög. Förregistrera mål och mått. |
| 3 Inga fasta strategier | Ja (produkt och UI), men först efter mätning | OK |
| 4 Managerns roll | **Nej**, teknisk fråga som ablationen avgör | Stryk som Philip-beslut |
| 5 Vem skriver specen | **Nej**, teknisk, och förutsätter att spec alls behövs | Stryk |
| 6 Frys Lead + Specialists | Nej, data. Philip bekräftar. | OK som information |
| 7 Verktyg i Commercial | **Ja** (säkerhet, lansering) | Viktigast av de elva |
| 8 Korsfamilj som kärnlöfte | **Ja** (positionering), men pluginet (§5) ändrar frågan | Lägg till pluginet i underlaget |
| 9 Vilken familj bygger | **Nej**, data | Stryk |
| 10 Pilotens omfång och budget | **Ja** (pengar, kvot) | OK |
| 11 Utfallsdata | **Ja** (integritet) | OK |

**Beslut som saknas:**

- **A. Vad "fristående Claude Code" betyder i påståendet** "Orqestra är bättre": rå `claude -p`, eller Claude Code som en
  kunnig användare kör den (med `/verify` och Codex-pluginet)? Det avgör om påståendet betyder något för en köpare.
- **B. Förregistrering:** primärt mått (dolda scenarier, blind preferens, pass^k), kostnadsmått (tokens, dollar, kvotandel)
  och väggtidsmått, före M1.
- **C. Acceptabel väggtid** per uppgiftsklass (hur mycket längre än fristående får ett bygge ta?).
- **D. Stoppregel:** om varken B0 eller F slår baslinjen i piloten, blir Orqestras motor då "kör CLI:n oförändrad" och
  värdet läggs i appen?
- **E. Tillförlitlighetspolicy:** föredrar Philip ett levererat bygge med ärlig brist före fler rundor som kan fastna?
- **F. Vilka uppgiftsklasser** Orqestra ska vara bättre på (stora ambitiösa byggen, eller även små ändringar där
  verifiering bara kostar).

## Vad jag skulle behålla av A1

- **Diagnosen i §0.1:** Orqestras byggare är i dag mer begränsad än baslinjen (`--max-turns 80`, ingen `Agent`,
  uppdelning i ca 4 uppgifter). Väl belagd i kod, utom webbpunkten.
- **En skrivare, inga parallella skrivare** i samma produkt. Starkast belagda principen i hela studien.
- **"Inga fasta strategier" som intern mekanism** och en enkel inställning för användaren.
- **De billiga reglerna för granskning:** fynd knutna till krav och observation, stil som förslag, högst 2 rundor, stopp
  utan förbättring, och `KlarMedBrister` i stället för misslyckande. De hör till B0.
- **Hårt filter och dom i båda ordningarna i `best-of.ts`:** en riktig felrättelse.
- **Verifieringstrappan:** ingen verifierare när grindarna räcker. Borde vara standard.
- **§5 som förenklingslista** (ordlistor, router, `learned()`, textläge, panel, kaskader), efter paritet.
- **§7 datadrivet i liten skala,** särskilt att logga `propensity` från början.
- **A1:s egen självkritik i §3:** att en fräsch samma-familjsgranskare kanske räcker. Den invändningen är starkare än A1
  ger den, se §5.

## Viktigaste slutsatser (max 10 punkter)

1. **B0 är enklare än F och nästan bara konfiguration:** obegränsad session i en uppgift, befintliga grindar, befintlig
   korsfamiljsgranskare, 1–2 rundor, leverans med ärlig brist. [Bevisat: kod; effekten Att testa]
2. **Fryst spec, spärrhake och villkorad best-of-2 saknar belägg** och ska bara läggas till efter en ablation mot B0.
   Belägget för spec (Anthropics planerare) handlar om att höja ambitionen, inte frysa prov. [Sannolikt]
3. **"Kan per konstruktion inte bli sämre" är fel:** specen ändrar byggarens indata, spärrhaken ser bara det som mäts,
   korsfamiljsloopar kan fastna, och F är alltid dyrare och långsammare. [Sannolikt]
4. **Korsfamiljsgranskning av Claude Codes arbete finns redan som officiellt OpenAI-plugin med Stop-hook.** Den verkliga
   konkurrenten är Claude Code + det pluginet, inte rå `claude -p`. [Företagsrapport: README läst]
5. **Orqestras försprång ligger troligen i appen och i ärlig, mätt leverans,** inte i motorarkitekturen. Lägg
   komplexiteten där. [Sannolikt]
6. **Kör Philips beslutade baslinje nu,** efter enbart dolda scenarier för racing. M0 steg 1, 4 och 5 kan vänta. [Förslag]
7. **Anropsräkningen stämmer med E2, men jämförelsen F Max mot dagens Max är orättvis,** och F:s värsta fall är ≈ 9 anrop,
   inte 7. [Beräknat]
8. **BSE-vikterna stämmer inte med padel** (6–9× tokens, 1,4–2,5× kostnad); väggtid saknas helt. Välj mått före mätning.
   [Sannolikt]
9. **Fyra av A1:s elva beslut är tekniska och ska avgöras av data;** saknas: definitionen av baslinjen, förregistrering,
   väggtidsmål, stoppregel och tillförlitlighetspolicy. [Förslag]
10. **Webb är troligen ingen skillnad mot baslinjen;** de verkliga handikappen är 80 varv, ingen `Agent` och
    uppdelningen i uppgifter. [Sannolikt; Bevisat för de två flaggorna]

## Vad som behöver testas

- B0 mot fristående `claude -p` och `codex exec` på racing med dolda scenarier (konfiguration, ingen ny motorkod).
- B0 mot "Claude Code + `codex-plugin-cc` med granskningsgrind".
- F:s tillägg ett i taget ovanpå B0: spec, spärrhake, villkorad best-of-2 mot en extra rättningsrunda till samma kostnad.
- Korsfamilj mot fräsch samma-familjsgranskare mot ingen granskare; pass^k och andel fastnade byggen.
- Flakfrekvens för grindarna: samma bygge × 5 i huvudlös Chromium (WebGL, FPS, konsol).
- Väggtid och tokens per steg, särskilt verifierarens kopia och `npm install`.
- Om baslinjen nekas WebFetch/WebSearch (`permissionDenials` i dess körningar).
- En liten uppgift där fasta kostnader dominerar.

## Osäkerheter

- Inga riktiga körningar. Alla kvalitetsbedömningar, mina och A1:s, bygger på litteratur, kod och en enda jämförelse med
  tak (padel).
- Pluginets README är läst, men hur ofta granskningsgrinden används och hur bra den är vet jag inte. Lanseringsdatumet är
  bara kontrollerat i sekundärkällor.
- Påståendet om WebFetch/WebSearch under `--permission-prompts none` bygger på min kunskap om Claude Codes
  behörighetsmodell, inte på dokumentation läst i natt.
- Väggtid och flakighet i huvudlös WebGL är uppskattningar.
- Litteraturen i underlagen är ofta läst via sökutdrag; jag har inte läst om den, utom pluginets README.
- B0 kan visa sig för svag (granskaren "hittar alltid något" och driver onödiga rättningar); då kan delar av F behövas.
  Det är just därför de ska prövas som ablationer och inte byggas i förväg.
