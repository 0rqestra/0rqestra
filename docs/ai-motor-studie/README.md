# AI-motorstudien: hur Orqestra blir bevisligen bättre med minsta nödvändiga komplexitet

Nattstudie 1–2 januari 2027, gren `Philip`. Koden lästes på commit `80f8436d` (samma motor som `14edc094`).
Inget i motorn har ändrats. Inga riktiga AI-modeller har körts. Allt som kallas "mätt" är mätt med simulerade AI:er
(`packages/provider-fake`) eller läst i koden.

**Status: förslag, inte beslut.** Philip granskar rapporten, och nuvarande version testas, innan någon större
arkitekturändring görs.

**Så läser du rapporten.** Del 1 är för Philip och Edwin (fem minuter). Del 6–9 är det konkreta förslaget. Del 12 är listan
över beslut som bara Philip kan fatta.

**Märkning.** Varje viktigt påstående har en av tre märkningar:

| Märkning | Betyder |
|---|---|
| **[Bevisat]** | Kontrollerat experiment i forskningen, eller något vi själva läst i koden eller mätt med simulerade AI:er |
| **[Sannolikt]** | Flera oberoende källor pekar åt samma håll, men inget kontrollerat prov för just Orqestra |
| **[Att testa]** | Hypotes. Avgörs bara av vår egen benchmark |

"Företagsrapport" betyder att ett företag berättar om sin egen produkt, utan oberoende prov.

**Underlag** (alla i [`underlag/`](underlag/)):

| Fil | Innehåll |
|---|---|
| [L1](underlag/L1-litteratur-orkestrering.md) | Forskning om orkestrering: en agent eller ett team, delegering, kontext och minne |
| [L2](underlag/L2-litteratur-kvalitet-routning.md) | Forskning om kvalitet: best-of-N, verifiering, självkorrigering, AI-domare och modellval |
| [P1](underlag/P1-produkter-kodagenter.md) | Hur kodagentprodukterna är byggda (Claude Code, Codex, Cursor, Devin, OpenHands, appbyggarna) |
| [P2](underlag/P2-ramverk-monster.md) | Agentramverken (LangGraph, AutoGen, CrewAI, OpenAI Agents SDK, Google ADK, Claude Agent SDK) |
| [E1](underlag/E1-motor-fram.md) | Vår motor från prompt till körstart, med mätningar av prompter och klassificerare |
| [E2](underlag/E2-motor-bak.md) | Vår motor från körstart till leverans, med antal AI-anrop per läge |
| [B1](underlag/B1-benchmark-och-datadrivet.md) | Benchmarkmetodik, statistisk styrka och ett datadrivet Orqestra |
| [S1](underlag/S1-produktstrategi.md) | Produktstrategi, konkurrenter och leverantörernas villkor |
| [A1](underlag/A1-malarkitektur.md) | Sju alternativa arkitekturer och en första rekommendation ("F") |
| [K1](underlag/K1-kritik-enkelhet.md) | Oberoende kritik av A1 med fokus på minsta komplexitet |
| [K2](underlag/K2-kritik-evidens.md) | Oberoende granskning av belägget bakom siffrorna |
| [experiment/](experiment/) | Skripten och resultaten från mätningarna med simulerade AI:er |

En begränsning gäller hela studien: sessionens nätverk stoppade arxiv.org, research.google, cognition.ai och flera
dokumentationssajter. Många forskningssiffror är därför lästa via sökmotorns utdrag, inte i fulltext. K2 har försökt
verifiera de viktigaste (del 2 och 11).

**Rättelse till underlagen:** L1 och A1 skriver att samordning i Googles studie kostade "+285–515 % tokens". Det rätta
är samordningsvarv och meddelanden (K2). Underlagen är sparade som de skrevs; den här rapporten använder de rättade uppgifterna.

---

## 1. Sammanfattning för Philip och Edwin

**Den viktigaste frågan var hur Orqestra blir bevisligen bättre än konkurrenterna med minsta nödvändiga komplexitet.
Svaret i korthet:**

1. **Orqestra är i dag inte bevisat bättre än en ensam Claude Code eller Codex.** Den enda riktiga jämförelsen (padel,
   10 december, med den gamla motorn) gav samma kvalitet för 6–9 gånger så många tokens (1,4–2,5 gånger kostnaden), och
   uppgiften var så lätt att alla nådde taket.
   Benchmarken kan i sin nuvarande form inte visa att Orqestra är bättre: 6 av 8 uppgifter saknar dolda funktionsprov,
   domarna är samma modeller som tävlar, och framgångskriteriet ger "vinst" i 7–16 % av fallen även när alla armar är
   lika bra. [Bevisat: egna resultat, kod och simulering]

2. **Orqestras huvudutvecklare är i dag svagare än den fristående Claude Code som den jämförs med.** Den får högst 80
   varv, får inte starta egna subagenter och får ingen webb (`providers/claude-code.ts:147–150`), och arbetet hackas i
   ungefär fyra uppgifter med var sin leveransgräns. Den fristående armen i benchmarken har ingen av de begränsningarna.
   [Bevisat: kod]

3. **Forskningen, produkterna och ramverken säger samma sak:** en stark huvudagent med verktyg som ensam skriver koden,
   och extra agenter bara för att läsa, granska och verifiera. Parallella skrivare i samma produkt har negativt stöd
   i alla källor vi hittat. Självkorrigering hjälper bara när det finns en extern signal: produkten körs, prov går
   igenom eller fäller. [Sannolikt, starkt stöd]

4. **Rekommendationen är den minsta motorn som kan vara bättre: "Verifierad byggare".** Den består av:
   - en obegränsad CLI-session som bygger hela produkten i en enda uppgift,
   - kontroller i kod som redan finns (installera, bygga, starta, interaktionsprov),
   - en granskare från den andra modellfamiljen, med verktyg, som kör produkten,
   - högst två rättningsrundor, och därefter leverans med en ärlig lista över det som inte blev klart.
   
   Nästan allt detta finns redan i koden och är i stort sett konfiguration. Fryst spec, spärrhake och en villkorad
   andra kandidat (A1:s tillägg) byggs bara om en mätning visar att de lönar sig. [Sannolikt; effekten Att testa]

5. **Inga fasta strategier.** Lead Builder, Lead + Specialists och Max quality är i koden samma mekanism med fyra
   parametrar. Användaren får en inställning: **Standard** eller **Max** (två byggen som jämförs). Lead + Specialists
   fryses och tas bort om det inte vinner på en uppgift som verkligen går att dela. [Bevisat att det är en mekanism;
   resten Sannolikt]

6. **Den verkliga konkurrenten har flyttat.** OpenAI har ett officiellt plugin för Claude Code
   (`openai/codex-plugin-cc`) med en granskningsgrind: Codex granskar och Claude får inte avsluta förrän granskningen
   är nöjd (README läst 2 januari 2027). Korsfamiljsgranskning är alltså inget vi ensamma kan erbjuda. Orqestras
   varaktiga värde ligger troligen i **appen och ärlig, mätt leverans för människor som inte är utvecklare**, inte i
   en avancerad motor. [Bevisat att pluginet finns; slutsatsen Sannolikt]

7. **Nästa steg är att mäta, inte att bygga.** Kör den baslinje du redan beslutat om (racing × 4 spår × 3), men först
   med dolda Playwright-prov för racing och en arm för "Verifierad byggare" som bara är konfiguration. Det kräver ditt
   godkännande eftersom det använder riktiga modeller.

**Den enskilt billigaste kvalitetsförbättringen** är att ta bort huvudutvecklarens handikapp (80 varv, inga subagenter,
fyra uppgifter). Den är nästan gratis att bygga och gratis att mäta som en extra arm. [Att testa]

**Två fel som bör rättas oavsett arkitektur** (små och säkra, men först efter ditt ok):
- Max quality kan välja ett bygge som inte startar, eftersom det saknas en hård kontroll före domaren och poäng från två
  olika domare jämförs med varandra (`team/best-of.ts:359, 424–451`). [Bevisat: kod]
- När granskningsrundorna tar slut misslyckas uppgifterna i stället för att levereras med en ärlig lista över brister
  (`runner.ts:4044`). [Bevisat: kod]

---

## 2. Litteraturgenomgång

Fullständiga källistor finns i L1, L2, P1 och P2. Här är de slutsatser som rapporten bygger på. K2:s bedömning av
belägget står i del 11.

### 2.1 En agent eller flera

| Källa | Vad den visar | Märkning |
|---|---|---|
| Google m.fl., *Towards a Science of Scaling Agent Systems* ([arXiv 2512.08296](https://arxiv.org/abs/2512.08296); granskad version i *Nature Machine Intelligence* 2026) | Alla fleragentsvarianter var sämre än en ensam agent på SWE-bench Verified (−2 till −15 %) och på sekventiell planering (−39 till −70 %). Fel förstärktes 4,4× med en central ledare och 17,2× med oberoende agenter. Samordningen krävde 285–515 % fler samordningsvarv och meddelanden (inte tokens, som underlagen först skrev; K2 G3). Fleragentsystem lönade sig bara när den ensamma agenten låg under ungefär 45 % och uppgiften gick att dela. | Bevisat (kontrollerat), men buggfix och planering, inte nybygge. Läst via utdrag. SWE-bench-delen bygger på 20 uppgifter per konfiguration |
| Anthropic, *Building Effective Agents* (dec 2024) | Börja med det enklaste. Arbetsflöden i kod före autonoma agenter. Lägg till komplexitet bara när den mätbart hjälper. | Företagsrapport |
| Anthropic, *How we built our multi-agent research system* (jun 2025) | Fleragent gav +90 % på bred *research*, till ungefär 15 gånger en vanlig chatts tokens. Kodning beskrivs uttryckligen som sämre lämpad, eftersom delarna beror på varandra. | Företagsrapport |
| Anthropic, råd om att slå ihop subagenter med huvudagenten (okt 2026) och Claude Codes systemprompt som bromsar delegering för Opus 5 | En stark modell klarar mer själv; delegering kostar kontext. | Företagsrapport |
| Cognition (Devin), *Don't build multi-agents* (2025) och uppföljning 2026 | "En skrivare": parallella byggare fattar motstridiga beslut (Flappy Bird-exemplet). 2026 tillåts fler agenter som läser och granskar, fortfarande en som skriver. | Företagsrapport |
| SWE-Gym ([arXiv 2412.21139](https://arxiv.org/abs/2412.21139)) | Verifierare tränade på agentbanor och urval vid körning höjer lösningsgraden. Verifieringen är hävstången, inte antalet agenter. | Bevisat (kontrollerat) |

### 2.2 Kvalitet: verifiering, urval och självkorrigering

| Källa | Vad den visar | Märkning |
|---|---|---|
| Self-Debugging, Reflexion, CRITIC (2023) | Modellen rättar sig tydligt bättre när den får felmeddelanden, testresultat eller verktygsutdata. | Bevisat |
| Huang m.fl. 2023, Kamoi m.fl. 2024 | Självkorrigering *utan* extern signal ger inget eller gör det sämre. | Bevisat |
| Best-of-N med verifierare (Agentless, OpenHands kritiker, CodeMonkeys m.fl.) | +5–11 procentenheter, men med N = 5 eller fler och tränade verifierare på SWE-bench. Ingen källa visar vinsten för N = 2 eller för en LLM-domare på nybyggen. En domare som väljer på måfå ger noll vinst för dubbla kostnaden (L2:s räkneexempel). | Bevisat för principen; siffran är en övre referens, inte en prognos för Max |
| LLM-domare, ordningsbias (2026) | Omkring hälften av paren byter vinnare när ordningen byts. Nio domare ger ungefär två oberoende röster. | Ordningsbias: Sannolikt (siffran 55 % är inte verifierad och jämfördes med fel mått, K2 Q3). Domarantalet: stöds av utdrag |
| LLMRouterBench (2026) | Inlärda modellväljare slår sällan den bästa enskilda modellen. | Bevisat (benchmark för korta frågor, inte agentbyggen) |
| mini-SWE-agent, Agentless | Mycket enkla ramverk (bara bash, eller en fast pipeline) når höga resultat. Enkelhet konkurrerar. | Projektens egna siffror |

### 2.3 Vad litteraturen inte säger

Nästan ingen kontrollerad forskning gäller det Orqestra faktiskt gör: **att bygga en hel ny produkt från en enda prompt**.
SWE-bench handlar om att rätta buggar i befintlig kod. Routningsforskningen handlar om korta frågor. Överföringen till
Orqestras fall är därför [Sannolikt], aldrig [Bevisat]. Den enda evidens som avgör är vår egen benchmark med dolda prov.

---

## 3. Karta över dagens motor

Detaljerna finns i E1 och E2.

```mermaid
flowchart TD
  P[Personens prompt] --> CL[Chatten klassar med ordlistor<br/>3 småpratslistor, 6 verblistor, 5 produktlistor<br/>9 lägesbeslut i följd]
  CL -->|svar| ANS[Vanligt svar]
  CL -->|bygge| M[Managern planerar på xhigh<br/>JSON-plan: brief, ambition, uppgifter<br/>ca 4 100 tokens in]
  M --> WM[workModeFor väljer läge med regex<br/>lead / lead_specialists / team]
  WM --> L[lead: en huvudutvecklare<br/>ca 4 uppgifter i kedja, 80 varv, ingen Agent]
  WM --> LS[lead_specialists: skelett, delar, avslut]
  WM --> T[team: textarbetare utan verktyg<br/>standard i Commercial]
  L --> END[Slutslinga i följd:<br/>integration, koppling, bygge och test,<br/>helhetsgranskning, visuell granskning]
  LS --> END
  T --> END
  END --> D[Leverans med ärlig status]
  MQ[Max quality: BestOfRun kör<br/>tre TeamRun och en domare] -.-> L
```

**Siffror som beskriver motorn** [Bevisat: kod och fakes]:

| Vad | Mätt |
|---|---|
| AI-anrop före första kodraden, racingspel | 1 (Managern), eller 3 med startteamets Planner |
| AI-anrop för racingspel, `lead` | 6 i lyckligt fall, 13 realistiskt (utan Managern; 7 och 14 med den, som i del 5 och 7) |
| AI-anrop för racingspel, `lead_specialists` och textteamet | 14–16 respektive 34–36 |
| AI-anrop för racingspel, Max quality | ca 17, ungefär 2,8 gånger lead (inte 2) |
| En rättning av skelettet i `lead_specialists` | 14 → 25 anrop (+79 %), eftersom alla beroenden öppnas igen (`runner.ts:3212`) |
| Ställen som väljer modell / regler för nivå / lägesbeslut | minst 17 / 8 / 9, med fyra olika väljaralgoritmer |
| `runner.ts` | 5 378 rader och 146 tillståndsfält. Verktygsläget självt är ungefär 60 rader; över 3 000 rader kompenserar för textagenter som inte ser koden |
| Ändringsförfrågningar som får planreglerna i första anropet (E1:s prov) | 5 av 12; "gör", "byt", "öka" och "flytta" saknas i ordlistorna, och "knappen" läses som "appen" |
| Manager-prompt för första bygget i ett nytt projekt | 60 % större än för uppföljningar, av misstag |

**Det som redan är bra och ska behållas:** säkerhetsvakterna (`agent-guard.ts`, nyckelrensning), arbetskopior med
Undo, kontroller i kod utan AI, körbar produkt (`orqestra.json`, interaktionsprov), ärlig status, helhetsgranskare från
annan familj med egen kopia, checkpoint per uppgift och reserv vid kvotgräns.

---

## 4. Kritisk analys

### 4.1 De tre arbetsstrategierna

| Fråga | Svar | Märkning |
|---|---|---|
| Varför just tre? | Av historiska skäl. Varje strategi är en kodväg som byggdes för sig. Siffran valdes inte efter någon mätning. | Bevisat: kod |
| Är de olika? | Nej, i grunden samma mekanism: kandidater (1 eller fler), delegering (av eller på), verifieringsrundor och urval. | Bevisat: kod (E2 §4) |
| **Lead Builder** | Rätt kärna och billigast, men handikappad: 80 varv, ingen Agent, uppdelad i ca 4 uppgifter utan ny information mellan dem. | Bevisat: kod |
| **Lead + Specialists** | Nås nästan aldrig. Med verktyg på gör regexen `GAME` (`team/work-mode.ts:54`) varje spel "kopplat", så spel får alltid lead. Läget är stort i kod, dyrt (2,3–2,6 gånger lead) och har parallella skrivare, som alla källor varnar för. | Bevisat: kod; Sannolikt: värdet |
| **Max quality** | Idén har stöd (urval med verifiering), men koden har två fel: ingen hård kontroll före domaren, och poäng från två olika domare jämförs. Byggenas egna granskningar dubblerar domaren. Inte i webbversionen och överlever inte en omstart. | Bevisat: kod |

### 4.2 De viktigaste svagheterna

1. **Golvet är lägre än baslinjen.** Orqestras byggare är mer begränsad än den fristående armen den ska slå. Allt
   Orqestra lägger till ovanpå måste först ta igen det. [Bevisat: kod]
2. **Fler beslutspunkter än data.** 17 ställen väljer modell, och routern bygger på kvalitetstal som enligt kommentarerna
   i koden inte är mätta (`model-profiles.ts:111–125`). Routerns inlärning (`learned()`, `intelligent-routing.ts:430–435`)
   kan straffa en modell med upp till −2,7 (K2 läste koden; L2 skrev −1,5) efter några få utfall och provar den sedan aldrig igen. En bra modell straffas i 22 % av
   fallen. Signalen mäter mest hur snäll granskaren är. [Bevisat: kod och beräkning]
3. **Ordlistor som gissar.** Klassificeringen missar vanlig svenska och motsäger sig själv. `PLAN_NEEDED` och
   `PROJECT_NEEDED` finns bara för att listorna gissar fel. [Bevisat: mätt]
4. **Kaskader och dubbelarbete.** Åtta olika sätt att skicka tillbaka en uppgift, med var sitt tak men inget gemensamt.
   Helhetsgranskning och visuell granskning körs i följd fast de är oberoende. [Bevisat: kod och fakes]
5. **Textläget är standard i Commercial** (`ui/ai-settings.mjs:27`). Där finns fortfarande alla G1-brister: arbetare som
   inte ser koden och granskare som inte kan köra den. Stora repon (över 400 MB eller 20 000 filer) faller tyst tillbaka
   till textläget. [Bevisat: kod]
6. **Återupptagning med luckor.** Leadens session, de visuella rundorna, tidigare granskningsfynd och hela Max quality
   överlever inte en omstart, och temporära kopior städas inte. [Bevisat: kod]
7. **Inget prov mäter utfall.** Proven låser texter och val, inte att valen ger bättre produkter. [Bevisat]

### 4.3 Plattformsrisk

Kundappen erbjuder i dag ingen prenumeration (`providers/customer.ts`: `APPROVED_SUBSCRIPTIONS = []`). Den kommersiella
produkten bygger redan på API-nycklar och Orqestra AI. Den konkurrerar därmed med API-pris mot förstapartsverktygens
subventionerade prenumerationer. Anthropics villkor tillåter att en app kör den oförändrade `claude` med personens egen
prenumeration, men "ordinary, individual usage" och spärr "without prior notice" gör tunga agentträd osäkra. En aviserad
flytt av `claude -p` till en separat kredit pausades i juni 2026 men är inte återkallad. [Läst på code.claude.com; se S1]

---

## 5. Jämförelse av arkitekturer

Racingspelet som exempel. "Anrop" är AI-anrop utan chatten. Anropen för A är mätta med fakes (E2); övriga är beräknade.
Kostnad i tokens och kronor är **inte** mätt. K1 visar att A1:s kostnadsvikter inte stämmer med padelmätningen, så
tabellen jämför bara antal anrop och form.

| | Beskrivning | Anrop (lyckligt / realistiskt) | Komplexitet | Evidens för formen | Kan bli sämre än fristående CLI? |
|---|---|---|---|---|---|
| **A** nu | Manager + regex-lägen + lead i ca 4 uppgifter + slutslinga | 7 / 14 | Mycket hög | Negativ för team, positiv för lead | Ja (handikappen) |
| **B0** (rekommenderas) | Obegränsad session i en uppgift + befintliga kontroller + korsfamiljsgranskare med verktyg + högst 2 rundor + ärlig leverans | 2 / 4–6 | Låg, mest konfiguration | Stark (L1, L2, P1, P2) | Ja, om granskaren driver fram dåliga rättningar eller loopar fastnar. Mäts |
| **C** adaptiv huvudagent som själv delegerar | Huvudagenten startar specialister, granskare och konkurrenter med ett `delegate`-verktyg | 3–8 | Medel–hög | Svag eller negativ för kod; agenten avgör själv om den granskas | Ja |
| **D** central Manager med specialister | Magentic-One-stil, dagens `lead_specialists` och team | 15 / 35 | Hög (dagens `runner.ts`) | Negativ för kopplade produkter | Ja |
| **E** hybrid med konkurrerande team och förbättringsslinga | N team, domare, iterativ förbättring | 30+ | Högst | Ingen | Ja |
| **F** (A1) | B0 + fryst acceptansspec + spärrhake + villkorad andra kandidat | 3 / 5–9 | Låg–medel | Stark för B0-delarna; spec, spärrhake och villkorad kandidat saknar belägg | Ja (specen ändrar byggarens indata; spärrhaken ser bara det som mäts) |
| **G** tunn orkestrering av leverantörernas subagenter | CLI:ns egna subagenter påslagna, Orqestra lägger till granskning | ≈ B0 | Låg | Leverantörerna underhåller den | Ingår i B0 som ablation: slå på `Agent` |
| Fristående CLI | `claude -p` eller `codex exec` | 1 | – | – | – |
| **Claude Code + `codex-plugin-cc`** | Claude bygger, Codex granskar via Stop-hook tills den är nöjd | 2–5 | Två kommandon för användaren | Företagsrapport | – (detta är konkurrenten) |

**Varför B0 och inte F.** A1 föreslog F. K1 visade att:

- B0 nästan bara är konfiguration i dagens kod (K1 §1.1).
- Belägget för en fryst spec handlar om att *höja ambitionen* (Anthropics planerare), inte om att frysa prov. Scenarier som
  skrivs före bygget kan inte känna till ett canvasspels gränssnitt, så de blir antingen generiska (vilket
  interaktionsprovet redan gör) eller dikterar ett gränssnitt och ändrar byggarens uppgift (K1 §1.3).
- Spärrhaken är en egen konstruktion utan belägg, och krockar med att byggarens session återupptas med `--resume`.
- Den villkorade andra kandidaten har enligt L2 ett sämre alternativ till samma kostnad: en extra rättningsrunda.
- "Kan per konstruktion inte bli sämre" stämmer inte.

F:s tillägg blir därför **kandidater** som mäts ovanpå B0, inte en del av kärnan. [Sannolikt]

---

## 6. Rekommenderad målarkitektur: "Verifierad byggare"

**Princip:** en skrivare, en oberoende bedömare som kör produkten, koden bestämmer resten, och varje del som inte
förbättrar dolda prov eller blind preferens per kostnad tas bort.

### 6.1 Komponenter

```mermaid
flowchart LR
  U[Person i appen] --> IN[Intag: chatten<br/>svar eller bygge]
  IN -->|svar| U
  IN -->|bygge: personens exakta ord| OR[Körningens tillstånd i kod<br/>budget, rundor, stopp, checkpoint]
  POL[Modellpolicy: en tabell<br/>roll → familj, modell, nivå] --> OR
  OR --> B[Byggare: en CLI-session<br/>Claude Code eller Codex<br/>samma flaggor som fristående<br/>+ agentvakten]
  B --> WS[(Arbetskopia<br/>med Undo)]
  WS --> G[Kontroller i kod, 0 AI:<br/>installera, bygga, starta,<br/>konsol, interaktionsprov]
  G --> V[Granskare: andra familjen<br/>kastbar kopia, kör och ser<br/>helhet + bilder i ett steg]
  V -->|fynd med krav och observation| OR
  OR -->|rättning, högst 2 rundor| B
  OR -->|Max| B2[Kandidat 2: andra familjen] --> G
  OR --> J[Urval i Max: hård kontroll först,<br/>parvis dom i båda ordningarna]
  OR --> FO[Övertagande vid kvot:<br/>annan familj, samma kopia]
  OR --> D[Leverans: produkt, bevis per krav,<br/>ärlig lista över brister, förbrukning]
```

| Del | Finns i dag? | Ändring |
|---|---|---|
| Byggare utan handikapp | `providers/claude-code.ts:94, 147–150` | Tak via budget i stället för `--max-turns 80`; `Agent` tillåten för läsande subagenter; webb enligt Philips säkerhetsbeslut |
| En uppgift i en session | `team/work-mode.ts:161` ber om "a few tasks" | Promptändring: en uppgift |
| Kontroller i kod | `runner.ts:5186–5188`, interaktionsprovet från fas 1 | Ingen |
| Korsfamiljsgranskare med verktyg | `finalReview()`, `runner.ts:4048` | Slå ihop med `checkVisual()` (`runner.ts:5195`) till ett steg |
| Fynd som går att verifiera | Delvis | Varje fynd knyts till ett krav i prompten och en observation (bild, logg, steg). Stil blir förslag, inte fynd |
| Högst 2 rundor, stopp utan förbättring | `MAX_FINAL_ROUNDS = 2` (`runner.ts:441`) | Lägg till stopp när en runda inte förbättrar något |
| Leverans med ärlig brist | Nej: uppgifterna misslyckas (`runner.ts:4044`) | Nytt slutläge "klar med brister" |
| Max: två kandidater | `team/best-of.ts` | Hård kontroll före domaren, parvis dom i båda ordningarna, inga interna granskningar i byggena |

### 6.2 Sekvens för ett bygge (Standard)

```mermaid
sequenceDiagram
  autonumber
  actor P as Person
  participant O as Orqestra (kod)
  participant B as Byggare (familj 1)
  participant G as Kontroller (kod)
  participant V as Granskare (familj 2)
  P->>O: prompt
  O->>B: personens exakta ord + projektets AGENTS.md (ny session)
  B-->>O: klar (byggarens egen rapport, märkt overifierad)
  O->>G: installera, bygga, starta, konsol, interaktionsprov
  G-->>O: resultat per kontroll + bilder
  O->>V: prompt + kontrollresultat + bilder, kastbar kopia
  V-->>O: fynd [krav, allvar, observation]
  alt kritiska eller stora fynd och runda < 2
    O->>B: fynd + fällda kontroller (samma session)
    B-->>O: rättat
    O->>G: kontroller igen
    O->>V: granska bara de öppna fynden
  end
  O-->>P: produkt + bevis per krav + brister + förbrukning
```

Runda 2 prövar bara fynden från runda 1. Då kan granskaren inte flytta målstolparna, och ingen fryst spec behövs för det.

### 6.3 Tillstånd

```mermaid
stateDiagram-v2
  [*] --> Intag
  Intag --> Svar: fråga eller samtal
  Intag --> Bygger: bygge eller ändring
  Bygger --> Kontroller
  Kontroller --> Klar: liten ändring och alla kontroller ok
  Kontroller --> Granskar
  Granskar --> Klar: inga kritiska eller stora fynd
  Granskar --> Rättar: fynd och runda < 2
  Rättar --> Kontroller
  Granskar --> KlarMedBrister: runda 2 nådd eller ingen förbättring
  Bygger --> Övertagande: kvotgräns eller utloggning
  Övertagande --> Bygger: andra familjen, samma kopia
  Bygger --> Pausad: budgeten slut
  Klar --> [*]
  KlarMedBrister --> [*]
```

**Verifieringstrappan:** en liten ändring ("gör startknappen större") som klarar kontrollerna levereras utan granskare.
Granskaren kostar mest och gör störst nytta på ambitiösa byggen. [Sannolikt; gränsen Att testa]

### 6.4 Vad användaren väljer

| Inställning | Vad som händer | Ungefärlig kostnad [Att testa] |
|---|---|---|
| **Standard** | En byggare, kontroller, en granskare, högst 2 rundor | 1,5–2,5 gånger ett fristående bygge |
| **Max** | Två byggare från olika familjer parallellt, hård kontroll, parvis dom, granskning av vinnaren | 3–4 gånger ett fristående bygge |

En tredje nivå ("Grundlig": en andra kandidat bara när kritiska krav fortfarande fäller) läggs till om mätningen visar
att den slår en extra rättningsrunda till samma kostnad.

---

## 7. Exakt arbetsflöde från prompt till produkt: racingspelet

Prompt: *"Bygg ett riktigt snyggt och avancerat 3D-racingspel med realistisk bilfysik, kuperad natur, flera
racingbanor, datorstyrda motståndare och en professionell huvudmeny."* Standard, Dev med Claude Code och Codex anslutna.
Modellerna är exempel. Vilken familj som bygger bäst ska benchmarken avgöra.

| # | Steg | Vem och modell | Vad personen ser | Märkning |
|---|---|---|---|---|
| 1 | **Intag.** Chatten känner igen ett bygge och startar körningen med personens exakta ord. Inga ordlistor: modellen taggar själv svar, bygge eller ändring. | Chattmodellen (billig) | Kortet "Bygger ditt racingspel" | Taggen i stället för ordlistor: Att testa på 50–100 riktiga meddelanden först |
| 2 | **Bygge.** Ny Claude Code-session i körningens kopia: personens ord, projektets AGENTS.md och instruktionen "kör och prova produkten själv innan du säger att du är klar". Samma flaggor som den fristående armen, plus agentvakten. Budgettak i stället för 80 varv. Läsande subagenter tillåtna. | Claude Opus 5.5, high | Aktivitet i realtid: filer och kommandon | Golvet = fristående arm: Sannolikt |
| 3 | **Kontroller i kod.** Installera, bygga, starta, inga konsolfel, interaktionsprov (piltangenter ändrar bilden). Exempel: allt ok utom att bara en bana finns. | Kod, 0 AI | "Automatiska prov: 4 av 5", med bild per prov | Bevisat att sådana kontroller fångar verkliga fel |
| 4 | **Granskning.** Codex i en kastbar kopia startar spelet, kör en runda, tar bilder och bedömer promptens sju krav (utseende, 3D, fysik, terräng, banor, motståndare, meny). Exempel på fynd: banor (kritiskt), motståndarna står still efter ett varv (stort), platt otexturerad mark (stort). "Lägg till musik" blir ett förslag. | GPT-6.3 Astra, high | "En annan AI granskade: 3 fynd", med bilder | Korsfamilj bättre än samma familj: Att testa |
| 5 | **Rättning** i byggarens session (`--resume`) med de tre fynden. | Claude Opus 5.5, high | "Rättar 3 fynd" | – |
| 6 | **Kontroller igen.** Allt ok. | Kod | "Automatiska prov: 5 av 5" | – |
| 7 | **Granskning runda 2**, bara de tre öppna fynden. Alla lösta, marken godkänd med en mindre anmärkning. Stopp. | GPT-6.3 Astra, high | "Godkänt: 7 av 7 krav" | – |
| 8 | **Leverans.** | Kod | Spela-knapp. Per krav: bock med bevis (prov, bild). "Inte provat: prestanda på svag dator, ljud." "AI-bedömt, inte mätt: realistisk bilfysik, snyggt." Tid och förbrukning. | Ärlig status från fas 0–1 |

**Summa:** 4 AI-anrop utan chatten (bygge, granskning, rättning, granskning). I lyckligt fall 2 (bygge och granskning).
Dagens lead: 7 i lyckligt fall och 14 realistiskt. [Beräknat ur E2:s stegkostnader; tokens och tid Att testa]

**Om rundorna tar slut** med kritiska fynd kvar levereras produkten som "klar med brister", med listan synlig och knappen
"Fortsätt rätta". Den misslyckas inte.

**Max:** Claude och Codex bygger parallellt från steg 2. Ett bygge som fäller kontrollerna förlorar direkt. Klarar båda
kontrollerna jämförs de parvis i båda ordningarna; är ordningarna oense avgör kontrollerna. Vinnaren går vidare till
steg 4–7. Ungefär 5–7 anrop.

---

## 8. Behåll, förenkla, ersätt, ta bort

Sökvägar under `apps/desktop/src/main/`. Allt är förslag. Inget ändras före mätningen (del 9), och borttagningar görs
först när den nya vägen visat sig minst lika bra.

| Komponent | Beslut | Skäl |
|---|---|---|
| Agentvakt, nyckelrensning, kopia med Undo (`github/agent-guard.ts`, `team/tool-workspace.ts`) | **Behåll** | Säkerhet är en produktfunktion |
| Kontroller i kod, körbar produkt (`orqestra.json`, interaktionsprov), ärlig status | **Behåll** | 0 AI-anrop, fångar verkliga fel |
| Helhetsgranskare med verktyg från annan familj (`runner.ts:4048`) | **Behåll → blir granskaren** | Det enda oberoende steget |
| Helhet och visuell granskning i följd (`runner.ts:5191, 5195`) | **Slå ihop** till ett steg | Sparar ett varv per runda |
| Byggarens flaggor `--max-turns 80`, `--disallowedTools Agent … WebFetch WebSearch` (`providers/claude-code.ts:147–150`) | **Ersätt** med den fristående armens flaggor + agentvakten | Golvet ska vara baslinjen. Webb är ett separat säkerhetsbeslut |
| Lead i ca 4 kedjade uppgifter (`team/work-mode.ts:161`) | **Förenkla** till en uppgift | Uppgiftsgränser utan ny information |
| Uppgifter som misslyckas när rundorna tar slut (`runner.ts:4044`) | **Ersätt** med "klar med brister" | Leverera ärligt i stället för inget |
| Max quality (`team/best-of.ts`): ingen hård kontroll (`:359`), poäng från två domare jämförs (`:424–451`), interna granskningar, ingen persistens | **Rätta och förenkla** | Kan välja ett trasigt bygge; ca 17 → 12 anrop |
| Lägen `chooseMode`, `chooseRunMode`, `chooseWorkMode`, `TeamMode` + `WorkMode` (`team/team-mode.ts:67, 84`, `team/work-mode.ts:95`, `runner.ts:4900`) | **Ersätt** med en strategi (kandidater, delegering, rundor, urval) satt av inställningen | Två lager regex för en mekanism |
| `lead_specialists` | **Frys**, ta bort om ablationen på en delbar uppgift inte visar vinst | Dyrt, parallella skrivare, nås nästan aldrig |
| Managerns uppgiftsplan för kopplade produkter, två promptsystem (`providers/history.ts:567`) | **Förenkla**: byggaren planerar själv i sin session | Överlämningar tappar kontext; nytt projekt får av misstag en 60 % större prompt |
| Ordlistorna (`history.ts:344`, `triage.ts:16–24`, `visual-format.ts`, `ui/chats.mjs:202`, `ui/live-chat.mjs:2218`, `work-mode.ts:54–77`) och `PLAN_NEEDED`/`PROJECT_NEEDED` (`chat-service.ts:431, 895–908`) | **Ta bort** utom snabbvägen för småprat; chatten taggar själv | Missar 7 av 12 vardagliga ändringar |
| `triage()` med modellanrop (`triage.ts:92`) | **Ta bort** | Död kod |
| Orkestratorns betygsanrop och Planner-kedjan (`orchestrator.ts`, `team-service.ts:892–925`) | **Ta bort** | Två överlämningar utan mätt värde |
| 17 modellbeslut, Dynamic Lead, `SWITCH_MARGIN = 0.3` (`lead.ts:36, 51`), advisor, nivåregler | **Ersätt** med en policytabell (roll → familj, modell, nivå) + reserv vid kvot | Finmaskigt maskineri ovanpå omätta tal |
| `learned()` (`intelligent-routing.ts:430–435`) | **Stäng av**, ersätt senare med Beta-profiler på oberoende signaler | Straffar på tre utfall, mäter granskarens snällhet |
| `qualityForScore`, `EFFORT_QUALITY`, `EFFORT_OUTPUT` (`intelligent-routing.ts:247, 364`) | **Ta bort** med routern | Gissningar |
| Korsgranskning och ensemble av chattsvar (`chat-service.ts:705–833`, `chat-ensemble.ts`) | **Bakom flagga, av** tills mätt | Dubblar kostnaden utan mätning |
| Textläget (kontextfrågor, delleveranser, SEARCH/REPLACE, granskning per uppgift, över 1 000 rader i `runner.ts`) | **Ta bort** när verktyg är standard även i Commercial | Inget ramverk rekommenderar det; G1 kvarstår där |
| Tyst fallback till text vid stora repon (`tool-workspace.ts:25–26`, `runner.ts:1920–1924`) | **Ersätt** med git worktree eller ett synligt val | Stora repon får i dag den svaga motorn |
| Panel med konsensus, `PANEL_ROUNDS = 4` (`runner.ts:211`) | **Ta bort** ur standard | Egen uppfinning, fastnar på strängaste domaren |
| Risknivå 2 av `localStorage` i klientkod (`team/review.ts:93`) | **Förenkla** | Dubbelgranskar spel i onödan |
| `markStaleDependents` utan tak (`runner.ts:3212`) och åtta vägar att skicka tillbaka | **Ersätt** med en väg och ett gemensamt tak | +79 % anrop; försvinner nästan med en uppgift |
| Kvothantering på 5 ställen, budget på 6 | **Slå ihop** till en funktion | Färre felkällor |
| Checkpoint per uppgift (`team/checkpoint.ts`) | **Behåll och komplettera** med sessions-id, rundor och fynd; städa temp-kopior | Luckorna i E2 |
| Usage ledger och run-report (fas 0 steg 4) | **Behåll**, använd i benchmarken | Rätt data finns redan |
| Tool Engine med `delegate` (`tool-engine/`) | **Behåll för API-modeller**, integrera inte i CLI-vägen nu | CLI:ns egna subagenter räcker för läsning |
| Benchmarkens framgångskriterium (`benchmarks/orqestra-vs-claude-code/lib/stats.mjs`) | **Ersätt** | Falsklarm 7–16 % mot avsedda ca 2,5 % |

---

## 9. Prioriterad implementationsplan

Regler: varje steg är en PR på högst cirka 400 rader mot `Philip`, med prov som använder `packages/provider-fake`, och ett
mått som säger när det är klart. **Inga steg i fas 2 och 3 före Philips granskning och baslinjemätningen.**

### Fas 0: förberedelser för mätningen (gratis, ändrar inget för användarna)

| # | Steg | Klart när | Risk |
|---|---|---|---|
| 0.1 | **Dolda Playwright-prov för racing**: meny → spel, tangenter flyttar bilen, minst två banor går att välja, en motståndare rör sig, inga konsolfel. Validerade mot en referenslösning och en trasig lösning | Referensen klarar alla, den trasiga fäller minst ett | Ingen |
| 0.2 | **En brytare `builderFlags: "orqestra" \| "baseline"`** i benchmarkens arminställningar, och `leadTasks: "plan" \| "one"`. Standardvärdena oförändrade | Fake-prov visar rätt flaggor och en uppgift | Låg |
| 0.3 | **Flakmätning**: samma referensbygge × 5 i huvudlös Chromium | Andelen instabila prov är känd | Ingen |

### Fas 1: baslinjen (kräver Philips ja, riktiga modeller)

| # | Steg | Mått |
|---|---|---|
| 1.1 | **Din beslutade baslinje**: racing × 4 spår × 3 på `669733b4` och `Philip` (`benchmarks/orqestra-vs-claude-code/KORNING.md`), med de dolda proven från 0.1 | Dolda prov, blind preferens, väggtid, tokens, avslag och fastnade byggen. Beskrivande: 12 byggen ger riktning, inte bevis |
| 1.2 | Om budgeten räcker: **arm B0** (`builderFlags: baseline`, `leadTasks: one`) och **arm "Claude Code + codex-plugin-cc med granskningsgrind"** | Samma. Slår Orqestra inte pluginarmen har motorn inget försprång |

Mål och mått skrivs ned **innan** 1.1 körs (beslut 2 i del 12), så att ingen flyttar målstolparna efteråt.

### Fas 2: B0 i appen (efter granskning och fas 1)

| # | Steg | Stöd |
|---|---|---|
| 2.1 | Byggarens flaggor = den fristående armens (budgettak, läsande subagenter) | Del 4.2 punkt 1 |
| 2.2 | Lead som en uppgift i en session | E1, E2 |
| 2.3 | Helhet och visuell granskning i ett steg; kontroller och bilder först, i kod | E2 §3.5 |
| 2.4 | Fynd knutna till krav och observation; stil som förslag; stopp utan förbättring; "klar med brister" | K1 §1.1, P1 |
| 2.5 | Max quality: hård kontroll, parvis dom i båda ordningarna, inga interna granskningar, checkpoint | L2 §1.4 |
| 2.6 | Inställningen Standard / Max ersätter de tre strategierna | E2 §4 |

### Fas 3: förenkla bort (efter att fas 2 visat sig minst lika bra)

| # | Steg | Mått |
|---|---|---|
| 3.1 | Chattens tagg ersätter ordlistorna, först provad offline på 50–100 märkta verkliga meddelanden | Minst lika träffsäker som dagens regler |
| 3.2 | Policytabell ersätter router, Lead, advisor och nivåregler; `learned()` av | Samma val i routingsviten för de fall som spelar roll |
| 3.3 | Ta bort `triage()`, betygsanropet, Planner-kedjan, panelen, Dynamic Lead och chattensemblen (bakom flagga först) | Inga produktprov faller |
| 3.4 | Verktyg som standard i Commercial (kräver sandlåda i kundappen och ditt beslut), därefter bort med textläget | Commercial-armen i benchmarken |
| 3.5 | Återupptagning: sessions-id, rundor och fynd i checkpoint; Max återupptagbar; städa temp-kopior | Fake-omstart mitt i bygget förlorar inget |
| 3.6 | Mät `lead_specialists` på en verkligt delbar uppgift (SaaS med backend); ta bort om ingen vinst | Ablation |

### Kandidater som bara byggs om en ablation mot B0 visar vinst

- Fryst acceptansspec före bygget (A1).
- Spärrhake som återställer en rättning som gör proven sämre (A1).
- Villkorad andra kandidat ("Grundlig"), mot en extra rättningsrunda till samma kostnad (A1, L2).
- Att byggaren själv delegerar till specialister (C).

---

## 10. Förbättrad benchmarkplan

Detaljerna finns i B1 §3–7. Det viktigaste:

**Förregistrering.** Innan något körs skrivs den primära hypotesen, den primära jämförelsen (Orqestra mot den
starkaste ensamma agenten), måtten och stoppregeln in i `suite/config.json`. Exempel: *"Orqestra Standard ger en produkt
som blinda bedömare föredrar framför Claude Code ensam, på ambitiösa byggen, till högst 2 gånger kostnaden och högst
1,5 gånger tiden."*

**Armar:**

| Arm | Varför |
|---|---|
| Fristående `claude -p` och `codex exec` | Baslinjen |
| **Claude Code + `codex-plugin-cc` med granskningsgrind** | Den verkliga konkurrenten för en kunnig användare |
| Orqestra i dag (`Philip`) | Var vi står |
| Orqestra B0 | Rekommendationen |
| Orqestra Max | Är dubbla kostnaden värd det? |

**Mått:** dolda funktionsprov (primärt), blind parvis preferens, väggtid och tid till första körbara version, tokens och
kostnad med samma metod för alla armar, stabilitet (pass^k), andel fastnade byggen, omfångsglidning.

**Uppgifter:** 20–24 uppgifter i bekräftelserundan, 3 per kategori: 3D-spel, hemsidor, fullstack med bokning, dashboards,
dokument och research, dataanalys med facit, felsökning, stora kodbaser, och flerstegsprojekt (4 prompter i följd med
regressionsprov efter varje steg). Ingen uppgift får klaras till 100 % av alla armar i piloten. Lägg också till en liten
ändring, där fasta kostnader dominerar.

**Domare:** tre modellfamiljer, motivering före dom, "båda dåliga" som alternativ, storlek som kovariat, och domaren
använder produkten med Playwright i stället för att titta på en bild. Kalibrering mot 5 människor på 40 par
(Cohens κ ≥ 0,6), annars räknas domarresultat bara som sekundära.

**Statistik:** en skillnad på 10 procentenheter kräver 150–400 observationer. 20–24 uppgifter × 3 körningar ger ungefär
80 % chans att upptäcka en preferens på 70 %. Fler uppgifter ger mer än fler upprepningar. Planera för att visa **stora**
effekter och säg det öppet. [Bevisat: formler och simulering]

**Ablationer**, en i taget ovanpå B0 (leave-one-out), på uppgifter med dolda prov:

1. Korsfamiljsgranskare → samma familj → ingen granskare.
2. Byggarens flaggor: Orqestras → fristående.
3. En uppgift → fyra uppgifter.
4. Visuell granskning av/på.
5. CLI:ns egna subagenter av/på.
6. Kandidaterna: spec, spärrhake, villkorad kandidat mot extra rättningsrunda.

**Ordning och kostnad** (förbrukning uppskattad, inte mätt):

| Steg | Vad | Kräver |
|---|---|---|
| 0 | Fas 0 ovan, nytt framgångskriterium och fakes | Ingenting |
| 1 | Din baslinje (12 byggen) + B0 och pluginarmen om budgeten räcker | Ditt ja |
| 2 | Pilot: 4 uppgifter × 3 armar × 2 = 24 byggen + jury. Mål: varians, tak, domare mot människa. Inget påstående om vinst | Ditt ja |
| 3 | Kalibrering: 40 par, 5 människor | Tid för dig, Edwin och tre till |
| 4 | Bekräftelse: 120–216 byggen i omgångar per veckogräns | Ditt ja |

**Publika påståenden:** inga förrän bekräftelserundan är körd med ungefär 80 byggen per arm. Därefter smala, daterade och
med publicerade data (S1 B6).

---

## 11. Risker och osäkerheter

### 11.1 Belägget

K2 körde om de egna experimenten och kontrollerade ungefär 40 påståenden mot källorna. Hela tabellen finns i
[K2 §7](underlag/K2-kritik-evidens.md).

| Slag av belägg | Betyg | Exempel |
|---|---|---|
| Egna mätningar med simulerade AI:er | **Verifierat**: omkörda med identiskt resultat | E1:s prompter och klassificerare, E2:s anropstal, B1:s falsklarm (6,5–16,5 % även med nytt frö), L2:s stickprovsberäkning. E2 mäter anrop, inte kostnad; B1:s procent kommer ur en antagen modell |
| Kodpåståenden (fil:rad) | **Verifierat** | Byggarens handikapp, felen i `best-of.ts`, regex-lägena, rundtaken, `runner.ts` storlek. `learned()` kan straffa mer än L2 skrev (−2,7) |
| Anthropic och Claude Code | **Verifierat** | Fleragent för research (+90 %, ca 15× tokens), att kodning är sämre lämpad, att subagenter viks in, Opus 5-bromsen, agent teams. Två citat i L1 är omskrivna, inte ordagranna |
| Leverantörernas villkor | **Verifierat ordagrant** | Claude Codes villkor och undantag, pausen av `claude -p`-krediten, OpenAI:s regel om mellanhänder, SIWC. Bara citatet om `app-server` är osäkert |
| Googles skalningsstudie | **Stöds av utdrag** | Riktningen håller. "+285–515 % tokens" var **fel** (varv och meddelanden) och är rättat här |
| Best-of-N och domare | **Överdrivet eller osäkert** | +5–11 p gäller N ≥ 5 med tränade verifierare; ordningsbiasens 55 % är overifierad |
| Thompson sampling i modellvalet | **Överdrivet** | L2:s egen simulering visar ungefär samma resultat som den giriga regeln. Värdet ligger i en prior från benchmarken, inte i algoritmen |
| A1:s kostnadsvikter och "kan inte bli sämre" | **Överdrivet** | Dagens lead i A1:s vikter går inte att räkna fram; padel kalibrerar inte vikterna. Därför jämför del 5 bara antal anrop |

**Största generaliseringsriskerna** (K2 §5): SWE-bench (buggfix i befintlig kod) överförs till att bygga en ny produkt, och
research eller korta chattfrågor överförs till kodagenter. Båda märks [Sannolikt] i rapporten, aldrig [Bevisat].

**Läs i fulltext före publik användning** (kräver att arxiv.org, nature.com och cognition.ai släpps fram i nätverket):
Googles studie i *Nature Machine Intelligence*, Cognitions två inlägg, studien om ordningsbias och LLMRouterBench.

### 11.2 Risker för rekommendationen

| Risk | Sannolikhet | Motmedel |
|---|---|---|
| B0 kostar 1,5–2,5 gånger ett fristående bygge utan mätbar kvalitetsvinst på uppgifter som modellen redan klarar | Medel | Verifieringstrappan; mät per uppgiftsklass |
| Korsfamiljsgranskaren driver fram onödiga rättningar eller fastnar (26 av 88 avslag i padel, fastnade byggen) | Medel–hög | Bara verifierbara fynd, högst 2 rundor, stopp utan förbättring, "klar med brister" |
| En fräsch granskare från samma familj är lika bra som korsfamilj | Medel | Ablation 1. Faller den neutralt positionerar vi på körbar verifiering och ärlig leverans, inte på korsfamilj |
| Leverantörerna bygger samma sak (redan gjort: `codex-plugin-cc`, Claude Codes `/code-review` och `/verify`) | Hög | Lägg värdet i appen för icke-utvecklare och i publicerad mätning |
| Villkoren för `claude -p` och `codex app-server` stramas åt | Medel–hög | Motorn fungerar likadant med API-nycklar; bygg inte värdet på prenumerationer |
| Forskningen (buggfix, korta frågor) gäller inte för att bygga en produkt från en prompt | Medel | Vår egen benchmark med dolda prov är den enda avgörande evidensen |
| Kostnadsvikterna är fel | Hög | Mät tokens och tid per steg i fas 1 och räkna om |

### 11.3 Det som inte är provat

- Inga riktiga körningar. Alla kvalitetsslutsatser bygger på litteratur, kod och en enda tidigare jämförelse (padel).
- Antalet anrop för B0 och F är beräknade ur E2:s stegkostnader, inte körda med fakes.
- Väggtid och `npm install` per kopia är inte mätta.
- Om Claude Code med `--setting-sources user` läser projektets CLAUDE.md eller AGENTS.md är inte kontrollerat. Det påverkar
  projektminnet.
- Om den fristående armen faktiskt nekas WebFetch och WebSearch under `--permission-prompts none` är inte kontrollerat.

---

## 12. Strategiska beslut för Philip

Numrerade i den ordning de behövs. Allt som data kan avgöra (vilken familj som bygger, vem som skriver en spec, Managerns
roll) är flyttat till benchmarken och finns inte här.

| # | Beslut | Förslag | När |
|---|---|---|---|
| 1 | **Godkänn baslinjen** (racing × 4 spår × 3) med dolda prov, och om budgeten räcker armarna B0 och "Claude Code + codex-plugin-cc" | Ja, i omgångar per veckogräns | Nu |
| 2 | **Förregistrera mål och mått** före baslinjen: primärt mått (dolda prov, blind preferens), kostnadsmål (förslag: högst 2 gånger i Standard, i stället för dagens mål på 1,2 gånger), väggtidsmål (förslag: högst 1,5 gånger) | Ja, skriv in i `suite/config.json` innan körningen | Nu |
| 3 | **Vad "fristående Claude Code" betyder** i påståendet "Orqestra är bättre": rå `claude -p`, eller Claude Code som en kunnig användare kör den (med `/verify` och Codex-pluginet)? | Båda, och redovisa båda | Nu |
| 4 | **Stoppregel:** om varken B0 eller dagens motor slår baslinjen i piloten, blir motorn "kör CLI:n oförändrad med granskning" och värdet läggs i appen? | Ja | Före piloten |
| 5 | **Byggarens webbåtkomst** (WebFetch, WebSearch): ett säkerhetsbeslut, skilt från flaggorna för varv och subagenter | Av tills vidare | Före fas 2 |
| 6 | **Tillförlitlighet:** hellre ett levererat bygge med en ärlig lista över brister än fler rundor som kan fastna? | Ja | Före fas 2 |
| 7 | **Inga fasta strategier:** ersätt Lead Builder, Lead + Specialists och Max quality med Standard och Max | Ja, efter fas 1 | Efter baslinjen |
| 8 | **Verktyg i Commercial:** ska kundappen få verktyg i sandlåda före lansering, så att textläget kan tas bort? | Ja; annars säljer Commercial den svagaste motorn | Före lansering |
| 9 | **Målgrupp och positionering:** produktstudio för människor som inte är utvecklare (mot Lovable, Replit, Bolt) eller utvecklarverktyg (mot Claude Code och Codex)? | Produktstudio som kommersiell kärna, utvecklarläget i Dev och som tillval | Före lansering |
| 10 | **Korsfamilj i marknadsföringen:** bara om ablationen visar att den slår en fräsch samma-familjsgranskare | Vänta på mätningen | Efter ablation 1 |
| 11 | **Prenumerationer i kundappen:** behåll avstängt tills skriftligt svar från Anthropic och OpenAI | Skicka frågorna nu, svar tar tid | Nu |
| 12 | **Orqestra AI-gatewayen:** öppen OpenAI-kompatibel API för alla, eller bara för Orqestras egen app? | Bara egen app, eller godkännanden först; låt en jurist läsa | Före driftsättning |
| 13 | **Utfallsdata:** lokalt nu, central insamling med samtycke före lansering (kräver integritetspolicy) | Ja | Före lansering |
| 14 | **Pilotens omfång och budget** (24 byggen + jury; bekräftelse 120–216 byggen) | Besluta efter baslinjen | Efter baslinjen |
| 15 | **Licens för det publika repot**, eftersom den påverkar leverantörernas villkor | Väg uttryckligen | Före lansering |
| 16 | **En tredje modellfamilj** via API i Orqestra AI, så att en spärr hos en leverantör inte stoppar produkten | Ja, medelhög brådska | Efter lansering |

Öppna beslut från fas 0–1 som fortfarande gäller: Sonnet-profilen (Opus-prisklass eller billigare standardklass) och
Codex nätverksåtkomst i teamläget med verktyg.

---

## 13. Nästa steg före kommersiell lansering

I ordning:

1. **Philip granskar den här rapporten** och fattar beslut 1–4.
2. **Fas 0** (gratis, kan göras direkt efter ditt ok): dolda Playwright-prov för racing, brytarna `builderFlags` och
   `leadTasks`, flakmätning.
3. **Baslinjen** på Windows enligt `KORNING.md`, med torrkörning först (gratis) och därefter riktiga modeller i omgångar.
4. **Läs resultatet tillsammans.** Först då bestäms om fas 2 (B0 i appen) byggs.
5. **Fas 2** i små PR:er, var och en mätt som en arm.
6. **Verktyg i Commercial** (beslut 8) och de lanseringsblockerare som redan finns i `docs/` (integritetspolicy, villkor).
7. **Piloten och kalibreringen** med människor.
8. **Inga publika kvalitetspåståenden** förrän bekräftelserundan är körd.

**Det som gör Orqestra bevisligen bättre med minsta komplexitet** är alltså tre saker i den ordningen: ta bort
handikappen så att golvet är minst baslinjen, lägg till en oberoende granskare som kör produkten och rättningar mot det
den hittar, och mät det öppet mot den starkaste konkurrenten, inklusive Claude Code med Codex-pluginet. Allt annat är
kandidater som får förtjäna sin plats i mätningen.
