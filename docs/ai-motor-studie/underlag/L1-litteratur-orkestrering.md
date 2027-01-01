# L1. Litteratur: hur agentsystem bör organiseras

Forskningsagent L1, nattlig studie 2027-01-01. Status: klart (se slutet).

Märkning: [Bevisat] [Företagsrapport] [Marknadsföring] [Sannolikt] [Hypotes] [Att testa].

## 0. Källäge och metod

- **Läst i fulltext (WebFetch):** Anthropics tre texter på anthropic.com/claude.com (nedan).
- **Blockerat i molnsessionens nätverk:** arxiv.org, research.google, cognition.ai, huggingface.co, openreview.net,
  cdn.openai.com m.fl. Forskningspapper är därför verifierade **via sökmotorns utdrag** av arXiv-sidan,
  Google-bloggen och sekundära sammanfattningar, inte i fulltext. Sådana siffror märks "(via sökutdrag)". Där
  versioner ger olika siffror anges båda. För att läsa papperen i fulltext behöver `arxiv.org` tillåtas i
  sessionens nätverk.
- Inga betalda anrop (Firecrawl/Perplexity) har använts.

## 1. Google m.fl.: Towards a Science of Scaling Agent Systems (arXiv 2512.08296)

Källa: https://arxiv.org/abs/2512.08296 (v1 9 dec 2025, v3 april 2026 enligt sökutdrag; HTML v3:
https://arxiv.org/html/2512.08296v3). Bloggen: https://research.google/blog/towards-a-science-of-scaling-agent-systems-when-and-why-agent-systems-work/.
Förstaförfattare Yubin Kim (MIT Media Lab), Google Research/DeepMind m.fl. **Förhandstryck, ej granskat.**
Kontrollerad design (samma verktyg, promptar och beräkningsbudget) → räknas som [Bevisat] inom sin uppställning,
men med små stickprov för kodning.

### Uppställning
| | v1/v2 | v3 (via sökutdrag) |
|---|---|---|
| Konfigurationer | 180 | 260 |
| Benchmarks | Finance-Agent, BrowseComp-Plus, PlanCraft, Workbench | + SWE-bench Verified och Terminal-Bench (sex totalt) |
| Arkitekturer | SAS + 4 MAS | samma |
| Modellfamiljer | 3 (OpenAI, Google, Anthropic) | 3, + utvalidering på GPT-5.2 |

**Arkitekturerna:**
- **SAS (single-agent):** en agent, ett resonemangsflöde, alla verktyg.
- **Independent:** flera agenter löser parallellt utan att tala med varandra; svaren slås ihop (röstning/aggregering).
- **Centralized:** en orkestrerare delar ut deluppgifter och granskar/aggregerar arbetarnas svar (orchestrator–worker).
- **Decentralized:** agenterna kommunicerar direkt med varandra (debatt/peer-to-peer) utan central ledare.
- **Hybrid:** central orkestrerare + direkt kommunikation mellan arbetare.

### Huvudresultat (exakta siffror, version anges)
| Resultat | Siffra | Märkning |
|---|---|---|
| Finance-Agent, Centralized vs SAS | 0,631 vs 0,349 = **+80,8 %** relativt (v1: +80,9 %) | [Bevisat] (via sökutdrag) |
| PlanCraft, Independent vs SAS | 0,170 vs 0,568 = **−70,0 %** | [Bevisat] (via sökutdrag) |
| Sekventiella planeringsuppgifter | **alla** MAS-varianter försämrar med **39–70 %** | [Bevisat] (via sökutdrag) |
| SWE-bench Verified (v3) | **alla** MAS-varianter sämre än SAS: från −2,1 % (Hybrid) till −14,9 % (Independent) | [Bevisat] men bara 20 uppgifter/konfiguration |
| Terminal-Bench (v3) | blandat; författarna förklarar med få verktyg | [Bevisat], litet stickprov |
| Kapacitetsmättnad | samordning ger avtagande/negativ nytta när SAS redan når **≈45 %** (β = −0,408, p < 0,001) | [Bevisat] inom studien; "inte en universell gräns" enligt författarna |
| Felförstärkning (A_e, relativt SAS = 1,0) | Centralized **4,4×**, Hybrid 5,1×, Decentralized 7,8×, Independent **17,2×** | [Bevisat] (via sökutdrag) |
| Samordningsoverhead O = (T_MAS − T_SAS)/T_SAS | Centralized **285 %** (T = 27,7 varv), Hybrid **515 %** (T = 44,3); skillnaden i resultat (1,1 %) ej signifikant | [Bevisat] (via sökutdrag) |
| Varv vs antal agenter | potenslag, exponent ≈ **1,724** (superlinjärt) | [Bevisat] (via sökutdrag) |
| Prediktiv modell | väljer bästa arkitektur i **87 %** av utelämnade konfigurationer; korsvaliderat R² = 0,373 (v3, sex benchmarks); GPT-5.2: MAE 0,071, **4 av 5** principer håller | [Bevisat] (via sökutdrag) |

### De fem principerna (så långt de kunnat verifieras)
Exakt ordalydelse i avsnitt 4.3 i v3 kunde inte läsas (arxiv blockerat). Det som återkommer i abstract och utdrag:
1. **Verktygs–samordningsavvägning:** verktygstunga uppgifter (t.ex. "16-tool software engineering") drabbas
   oproportionerligt av samordningsoverhead under fast budget. Koefficienten skiljer mellan versioner
   (β = −0,330, −0,267, v3 −0,096).
2. **Kapacitetsmättnad:** över ≈45 % SAS-nivå ger fler agenter avtagande eller negativ nytta.
3. **Topologiberoende felförstärkning:** utan central kontroll fortplantas fel (17,2× vs 4,4×).
4. **Uppgiftsstruktur avgör:** delbara uppgifter med parallella informationsflöden vinner (finans), sekventiella
   med villkor förlorar (planering).
5. **Överhead växer superlinjärt** med antal agenter (varv ∝ n^1,72).
Vilken princip som **inte** höll för GPT-5.2 framgår inte av utdragen. [ej verifierad]

### Vad det betyder för Orqestra
- Orqestras kärnfall (en sammanhängande app/ett spel, verktygstungt, sekventiella beroenden, stark SAS-baslinje med
  Claude Code/Codex) ligger **på fel sida om alla tre trösklarna**: verktygstungt, kopplat/sekventiellt, och SAS > 45 %.
  [Sannolikt]
- Den enda MAS-topologi som håller felen någorlunda i schack är **centraliserad** (en ledare som granskar). Fria team
  och oberoende parallella byggen som slås ihop mekaniskt är sämst. [Bevisat inom studien]
- Studien testar **inte** "oberoende byggen + väljare som väljer ETT helt bygge" (best-of-N med verifiering). Den
  testar aggregering, vilket är något annat. Orqestras "Max quality" (A5) faller alltså utanför studiens slutsatser. [Sannolikt]

## 2. Anthropic: tre byggstenstexter (läst i fulltext)

### 2.1 Building effective agents (19 dec 2024, Erik S. och Barry Zhang)
https://www.anthropic.com/research/building-effective-agents
- **Arbetsflöden** (fördefinierade kodvägar) skiljs från **agenter** (modellen styr själv sin process och sina verktyg). [Företagsrapport]
- "Find the simplest solution possible, and only increase complexity when needed." Agentsystem byter latens och kostnad mot
  kvalitet; ofta räcker ett optimerat enskilt anrop. [Företagsrapport]
- Mönster och när de passar: prompt chaining (fasta deluppgifter), routing (tydliga kategorier, säker klassning),
  parallelisering (sektionering för oberoende delar, röstning för säkrare svar), **orchestrator–workers** (deluppgifter som
  inte kan förutses, "multi-file code changes"), **evaluator–optimizer** ("when evaluation criteria are clear and iteration
  measurably helps"), autonoma agenter (öppna problem; dyra, fel kan ackumuleras).
- Tre principer: enkel design, transparens (visa planeringen), omsorgsfullt agent–dator-gränssnitt (verktygsdokumentation,
  "poka-yoke": absoluta sökvägar gjorde felen försvann). Ramverk döljer promptar och gör felsökning svårare.
- Kodagenter passar eftersom lösningen kan kontrolleras med automatiska tester och agenten kan iterera på testutfallet.

### 2.2 How we built our multi-agent research system (13 juni 2025, Hadfield m.fl.)
https://www.anthropic.com/engineering/multi-agent-research-system
| Påstående | Siffra | Märkning |
|---|---|---|
| Opus 4-ledare + Sonnet 4-subagenter vs ensam Opus 4 på intern research-eval | **+90,2 %** | [Företagsrapport] |
| BrowseComp: tre faktorer förklarar 95 % av variansen; **tokenförbrukning ensam 80 %** (övriga: antal verktygsanrop, modellval) | | [Företagsrapport] |
| Agenter ≈ **4×** tokens jämfört med chatt; multiagentsystem ≈ **15×** | | [Företagsrapport] |
| Parallella subagenter + parallella verktygsanrop: upp till **−90 %** tid på komplexa frågor | | [Företagsrapport] |
| Tidiga versioner startade **50 subagenter** för enkla frågor; löst med skalningsregler i prompten (1 agent/3–10 anrop; 2–4 subagenter/10–15 anrop; >10 för komplex research) | | [Företagsrapport] |
| Omskriven verktygsbeskrivning: **−40 %** tid | | [Företagsrapport] |

- **Passar:** värdefulla, starkt parallelliserbara uppgifter, information som överstiger ett kontextfönster, många verktyg.
- **Passar inte:** "domains that require all agents to share the same context or involve many dependencies between agents";
  "most coding tasks involve fewer truly parallelizable tasks than research, and LLM agents are not yet great at
  coordinating and delegating to other agents in real time." [Företagsrapport, direkt relevant för Orqestra]
- Tolkning av +90 %: större delen förklaras av att systemet **spenderar fler tokens** (80 % av variansen), inte av
  organisationen i sig. Multiagent är ett sätt att få in fler tokens parallellt i separata fönster. [Sannolikt]
- Produktion: fel ackumuleras i långa tillståndsfulla körningar → **återuppta från felpunkten** med checkpoints, inte börja
  om; full spårning; "rainbow deployments". Subagenter körs **synkront** (enklare, men ledaren kan inte styra om och en
  långsam subagent blockerar). Ledaren sparar planen i extern minne (kontext >200k trunkeras). Subagenter skriver
  artefakter till filsystemet och skickar **lätta referenser** tillbaka för att undvika "telefonleken".
- Utvärdering: börja med ~20 riktiga frågor (stora effekter syns i små stickprov), en LLM-domare med rubrik (0,0–1,0 +
  godkänd/underkänd), mänsklig granskning fångar det domaren missar, bedöm **sluttillstånd** för tillståndsfulla agenter.

### 2.3 When to fold subagents into your main agent loop (22 okt 2026, Diane Sarkis, claude.com)
https://claude.com/resources/articles/building-agents-when-to-fold-subagents-into-your-main-agent-loop
- Huvudtes: **färre subagenter**, plus stegvis avslöjad kontext (skills) och verktyg, ger ofta bättre kvalitet till lägre
  kostnad och latens. Många arkitekturer "mirror their org charts". [Företagsrapport]
- Siffror: en kund fick **≈2× snabbare** körtid med en enda loop än med multiagent-harness; Claude Codes systemprompt
  minskades **>80 %** för nyare modeller; verktygsval försämras vid **≈30–50** verktygsdefinitioner; ≈10 gyllene exempel
  räcker för att starta en eval; en regression syntes i bara 1 av 2 körningar → **kör varje eval-uppgift mer än en gång**. [Företagsrapport]
- **Behåll en subagent när:** mätbar försämring av kontextsvällning; parallellt arbete i färska fönster som kan kastas;
  verktygsval fallerar eller instruktioner krockar; uppgiften är självständig och returnerar ett kompakt resultat.
- **Vik in när:** delad kontext ger bättre svar än sammanfattningar; varje subagent är en egen loop med overhead; nyare
  modeller klarar mer i en loop; specialister som kedjar på varandras utdata bör slås ihop.
- Beslutsregler: bygg en liten end-to-end-eval först; anropa subagenter **som verktyg** (handoff bara när subagenten måste
  prata med användaren); vik in **en i taget** och jämför per uppgift; behåll det som mäter bättre.

### 2.4 Effective context engineering (29 sep 2025) och Long-running harnesses (26 nov 2025, 24 mars 2026)
- https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents: "context rot" – återkallning sjunker
  när tokenmängden växer; kontext är en ändlig "attention budget". Tre tekniker för långa uppgifter: **kompaktering**
  (Claude Code behåller sammanfattning + de fem senast lästa filerna), **strukturerade anteckningar** (NOTES.md, att-göra,
  minnesverktyget), **subagenter** (tiotusentals tokens internt, returnerar **1 000–2 000** tokens). Just-in-time-hämtning
  med lätta identifierare (sökvägar) framför att förladda allt. [Företagsrapport]
- https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents (Justin Young): kompaktering räckte
  inte för att nå en produktionsklar webbapp över flera fönster. Lösning: **initierare** (init.sh, progress-fil, git,
  funktionslista i JSON med >200 funktioner, alla "failing") + **kodagent** som tar en funktion i taget och testar som en
  användare med webbläsarautomation. Agenterna skiljer sig bara i första prompten. Öppen fråga enligt Anthropic: om en
  generell agent eller multiagent (test-/QA-agent) är bäst. [Företagsrapport]
- https://www.anthropic.com/engineering/harness-design-long-running-apps (Prithvi Rajasekaran, 24 mars 2026):
  **planerare → generator → utvärderare** (Playwright, hårda trösklar, "sprint contracts" via filer). Agenter
  "reliably overrate their own work", en separat, skeptiskt kalibrerad utvärderare är lättare att få bra än självkritik.

| Körning (retrospelbyggare, Opus 4.5) | Tid | Kostnad | Resultat |
|---|---|---|---|
| Ensam agent | 20 min | 9 $ | kärnfunktionen (spela nivån) fungerade inte |
| Full harness | 6 h | 200 $ | fungerande, mer polerad |
| Förenklad harness, Opus 4.6 (DAW) | 3 h 50 min | 124,70 $ | byggaren höll ihop >2 h utan sprintar; 3 QA-rundor à 3–4 $ |

  Med nyare modell **togs bort:** sprintar, utvärdering per sprint (ersatt av en QA i slutet), kontextåterställningar.
  **Behölls:** planeraren (förhindrar underdimensionerade byggen) och utvärderaren. Komponenter togs bort **en i taget**.
  Lärdom: "every harness component assumes something the model can't do alone" – utvärderaren lönar sig bara när
  uppgiften ligger **över** vad modellen klarar ensam; annars är den kostnad utan nytta. [Företagsrapport, n = enstaka körningar]

### 2.5 Claude Code subagenter (dokumentation, odaterad, läst 2027-01-01)
https://code.claude.com/docs/en/sub-agents
- Egen kontext; ser inte huvudkonversationen (utom "fork"); får systemprompt, delegeringsmeddelande, CLAUDE.md,
  git-status. Resultat returneras som sammanfattning. Egna verktygs- och modellval. Kan nästlas upp till tre nivåer.
- Dokumentationens regel: **subagent** för ordrikt utdata du inte återanvänder, verktygs-/behörighetsbegränsning,
  självständigt arbete med sammanfattning. **Huvudkonversationen** för iterativt fram-och-tillbaka, delad kontext mellan
  faser, snabba riktade ändringar, eller när latens spelar roll. [Företagsrapport/dokumentation]

## 3. Övrig forskning och industrimaterial

### 3.1 Cognition (Devin): emot och sedan "smalt för"
- **Don't Build Multi-Agents** (Walden Yan, 12 juni 2025), https://cognition.ai/blog/dont-build-multi-agents (sidan
  blockerad här; innehåll via sökutdrag). Princip 1: **dela kontext**, helst hela agentspår, inte bara meddelanden.
  Princip 2 (ordalydelse via sekundärkälla): "actions carry implicit decisions, and conflicting decisions carry bad
  results". Exempel: Flappy Bird delas i "bakgrund" och "fågel"; subagenterna gör olika stilar som ihopsättaren inte
  kan förena. Slutsats: uteslut arkitekturer som bryter mot princip 1–2; en enkeltrådad linjär agent som standard. [Företagsrapport]
- **Multi-Agents: What's Actually Working** (Walden Yan, 22 april 2026), https://cognition.ai/blog/multi-agents-working
  (via sökutdrag): det som fungerar är en smal klass där **fler agenter bidrar med intelligens men skrivningar förblir
  enkeltrådade** ("single writer"). Vanligast: läsande subagenter (kodsökning, webbsökning). En granskningsagent i **ren
  kontext** ("Devin Review") hittar i snitt **2 buggar per PR, ~58 % allvarliga**; granskaren fungerar bäst utan delad
  förkontext. [Företagsrapport, ej oberoende verifierat; mäter hittade buggar, inte missade]
- Orqestras fall (Flappy Bird ≈ racingspelet) är exakt Cognitions motexempel. [Sannolikt]

### 3.2 Why Do Multi-Agent LLM Systems Fail? (MAST, Cemri, Pan, Yang m.fl., Berkeley; arXiv 2503.13657, NeurIPS 2025 D&B)
https://arxiv.org/abs/2503.13657 (via sökutdrag), projektsida https://sites.google.com/berkeley.edu/mast
- Taxonomi med **14 felsätt i 3 kategorier**: (i) specifikation/systemdesign, (ii) **felinriktning mellan agenter**,
  (iii) **uppgiftsverifiering och avslut**. Härledd ur 150 spår, κ = 0,88 mellan annoterare; MAST-Data >1 600 spår från 7
  ramverk. ChatDev når bara **33,33 %** korrekthet på deras ProgramDev. [Bevisat, kvalitativ-empirisk]
- Exempel på felsätt: bryter mot uppgiftsspecifikationen (15,2 % i en version), ignorerar annan agents indata, för tidigt
  avslut, ofullständig/felaktig verifiering. Exakta andelar skiljer mellan versioner. [ej verifierade i fulltext]
- Författarnas poäng: många fel är **organisatoriska** (roller, överlämningar, verifiering), inte modellfel; bättre
  rollspecifikation och orkestrering hjälpte men löste inte allt. [Bevisat (via sökutdrag)]

### 3.3 Klassiska multiagentramverk för kod (2023–2024)
| Papper | Idé | Resultat (eget) | Kommentar |
|---|---|---|---|
| ChatDev, arXiv 2307.07924 | vattenfall, rollpar som chattar (design→kod→test) | – | MAST: 33,33 % korrekthet på ProgramDev [Bevisat] |
| MetaGPT, arXiv 2308.00352 (ICLR 2024) | SOP:er i promptkedjor, strukturerade artefakter | HumanEval pass@1 85,9 % (senare version; 81,7 % i v3) | jämfört med modeller 2023; överträffat av ensamma agenter med verktyg sedan dess [Sannolikt] |
| AgentVerse, arXiv 2308.10848 | rekryterar roller dynamiskt | – | ej läst i fulltext |
| AutoGen, arXiv 2308.08155 (Microsoft) | konverserande agenter som ramverk | – | ramverk, inte bevis för MAS > SAS |
| Magentic-One, arXiv 2411.04468 (Microsoft, nov 2024) | **Orchestrator** med Task Ledger (fakta, gissningar, plan) och Progress Ledger; omplanerar när framsteg uteblir | GAIA 38 %, WebArena 32,8 %, AssistantBench 27,7 % (v1) | "statistically competitive" med SOTA, **inte bättre** [Bevisat (via sökutdrag)] |
Slutsats: rollspel ("VD, arkitekt, QA") har aldrig visats slå en stark ensam agent med verktyg och tester på
kodning. Det som överlevt är **ledare med liggare/plan + omplanering vid stillastående** (Magentic-One) och
**strukturerade artefakter** (MetaGPT). [Sannolikt]

### 3.4 Fler anrop, debatt och blandning
| Källa | Fynd | Märkning |
|---|---|---|
| More Agents Is All You Need, arXiv 2402.05120 (TMLR) | sampling + majoritetsröstning skalar med antal agenter; störst vinst för **svårare uppgifter och svagare modeller**; Llama2-70B/GPT-3.5 vid 15–20 agenter ≈ starkare modeller | [Bevisat] på uppgifter med verifierbart kort svar (GSM8K, MATH m.fl.) |
| Mixture-of-Agents, arXiv 2406.04692 | lager av förslagsställare + aggregerare; öppna modeller 65,1 % vs GPT-4o 57,5 % på AlpacaEval 2.0 | [Bevisat], men LLM-domare-benchmark |
| Rethinking MoA / Self-MoA, arXiv 2502.00674 (Princeton) | att aggregera **flera utdata från den bästa modellen** slår blandning av modeller: +6,6 % AlpacaEval 2.0, +3,8 % snitt (MMLU, CRUX, MATH); blandning sänker medelkvaliteten | [Bevisat] |
| Should we be going MAD?, arXiv 2311.17371 | debatt slår inte self-consistency/Medprompt; känslig för hyperparametrar | [Bevisat] |
| Debate or Vote, arXiv 2508.17536 (NeurIPS 2025) | **majoritetsröstning förklarar merparten** av debattens vinst; debatt ensam är en martingal (höjer inte förväntad korrekthet) | [Bevisat] |
| Talk Isn't Always Cheap, arXiv 2509.05396 | debatt kan försämra jämfört med ensam agent, särskilt med **heterogena** agenter där svagare drar ned | [Bevisat] |
| LLMs Cannot Self-Correct Reasoning Yet, arXiv 2310.01798 (DeepMind, ICLR 2024) | **inneboende** självkorrigering utan extern återkoppling förbättrar inte, ibland sämre; kärnproblemet är att modellen inte kan bedöma sin egen korrekthet | [Bevisat] |
Slutsats för Orqestra: "modellöverskridande granskning" ger inte automatiskt kvalitet. Det som bär är **oberoende
prover + en extern signal** (tester, körning, skärmbild) eller en väljare, inte samtal mellan modeller. Att blanda en
svagare modell i en ensemble kan sänka resultatet. [Sannolikt]

### 3.5 Nyare jämförelser ensam agent vs team (2026)
| Källa | Fynd | Märkning |
|---|---|---|
| When Single-Agent with Skills Replace Multi-Agent Systems, arXiv 2601.04748 (jan 2026) | en agent som väljer ur ett skill-bibliotek ≈ MAS-träffsäkerhet med **≈54 % färre tokens och ≈50 % lägre latens** (GSM8K, HumanEval, HotpotQA); försämras när biblioteket växer och skills liknar varandra | [Bevisat] (via sökutdrag, enkla benchmarks) |
| Rethinking the Value of Multi-Agent Workflow, arXiv 2601.12307 (jan 2026) | en agent som spelar rollerna i tur och ordning matchar **homogena** arbetsflöden (samma basmodell) och sparar via KV-cache; gäller inte heterogena modeller | [Bevisat] (via sökutdrag) |
| Multi-Agent Reasoning Improves Compute Efficiency, arXiv 2605.01566 | debatt/MoA närmare Pareto-fronten än self-consistency | [Bevisat] (via sökutdrag), motröst |
| Multi-Agent Collaboration via Evolving Orchestration ("Puppeteer"), arXiv 2505.19591 (NeurIPS 2025) | RL-tränad central orkestrerare som väljer nästa agent per steg; bättre resultat till lägre kostnad, tätare cykliska strukturer | [Bevisat] (via sökutdrag); kräver träning Orqestra inte kan göra |

### 3.6 Parallella agenter på kod: Anthropics C-kompilator (5 feb 2026, Nicholas Carlini)
https://www.anthropic.com/engineering/building-c-compiler (läst i fulltext)
- 16 parallella Opus 4.6-agenter, ~2 000 sessioner på två veckor, **knappt 20 000 $**, ~2 miljarder indata- och 140
  miljoner utdatatokens; ~100 000 rader Rust som bygger Linux 6.9 (x86, ARM, RISC-V). Inte produktionsklar. [Företagsrapport]
- Samordning: **låsfiler** i `current_tasks/` och git; täta merge-konflikter som agenterna löste.
- **Parallellism fungerade** när arbetet var många oberoende fallerande tester med tydlig pass/fail-signal.
- **Parallellism fungerade inte** på en enda stor uppgift (kärnan): alla 16 hittade samma bugg och skrev över varandras
  rättningar. Lösning: ett **orakel** (GCC) för att dela upp felen per fil.
- Harness för agenter: lite utdata (kontextförorening), "ERROR" + orsak på samma rad, `--fast` med slumpat 1–10 %
  urval (tidsblindhet), CI sent i projektet för att stoppa regressioner. Specialroller (dubbletter, prestanda,
  kodkvalitet, Rust-design, dokumentation) körde som egna loopar.

### 3.7 Långa uppgifter och minne
- **METR time horizon** (https://metr.org/blog/2025-03-19-measuring-ai-ability-to-complete-long-tasks/,
  https://metr.org/blog/2026-1-29-time-horizon-1-1): 50 %-horisonten fördubblades ≈ var 7:e månad 2019–2025; TH 1.1
  (jan 2026, 228 uppgifter) ger t.ex. Claude Opus 4.5 ≈ 4 h 49 min (95 % KI 1 h 49 min–20 h 25 min). Senare uppdatering
  nov 2026 (https://metr.org/blog/2026-11-20-q4-2026-capability-update/) ej läst i fulltext. [Bevisat, brett KI]
  Konsekvens: en ensam agent klarar allt längre sammanhängande arbete, vilket flyttar gränsen för när delning behövs. [Sannolikt]
- **Projektfiler (AGENTS.md/CLAUDE.md):** Gloaguen m.fl., arXiv 2602.11988 (feb 2026): kontextfiler **minskade**
  uppgiftslösning jämfört med ingen repokontext och höjde kostnaden >20 %; människoskrivna filer gav ≈ +4 %, LLM-genererade
  svagt negativt. Lulla m.fl., arXiv 2601.20404: lägre körtid och tokens med bibehållen lösningsgrad (Codex). [Bevisat
  (via sökutdrag), motstridigt] → korta, människoskrivna driftsfiler; inte autogenererade dumpar. [Sannolikt]
- **Minnessystem:** MemGPT (arXiv 2310.08560, OS-liknande minneshierarki), A-MEM (arXiv 2502.12110), Mem0 (arXiv
  2504.19413: −91 % p95-latens och >90 % tokenbesparing mot full kontext, +26 % LLM-domare mot OpenAI-minne – egna
  siffror). Oberoende 2026-jämförelser: full lång kontext ger ofta **högre faktaåterkallning** än minnessystem; minnet
  vinner på kostnad. [Företagsrapport / Bevisat (via sökutdrag)]
  För kodprojekt är det verifierade minnet **repot självt + git-logg + progress-/funktionsfil** (Anthropic 2025–2026,
  C-kompilatorn). Ingen studie visar att vektorminne slår det för kod. [Sannolikt]

### 3.8 OpenAI: A practical guide to building agents (2025)
https://cdn.openai.com/business-guides-and-resources/a-practical-guide-to-building-agents.pdf (blockerad här; via
sökutdrag och https://developers.openai.com/api/docs/guides/agents/orchestration): börja med **en agent** och gå till
flera först vid behov (komplex villkorslogik, många/överlappande verktyg). Två mönster: **manager** (specialister som
verktyg, managern behåller kontroll och svar) och **decentraliserat** (handoffs mellan jämlikar). Exakt tröskel för
antal verktyg kunde inte verifieras. [Företagsrapport]

## 4. Svar på frågorna för Orqestra

### 4.1 När slår en ensam stark agent ett team?
Samstämmigt i Google (kontrollerat), Anthropic, Cognition, OpenAI och 2026-jämförelserna: [Sannolikt, starkt stöd]
- när uppgiften är **sekventiell eller kopplad** (ett körbart helt: spel, app) – MAS −39 till −70 % på planering, alla MAS
  sämre på SWE-bench Verified;
- när uppgiften är **verktygstung** (16 verktyg i SWE: overhead äter vinsten);
- när den ensamma agenten redan är **bra (≳45 %)** – det gäller Claude Code/Codex på de flesta byggen;
- när delarna bär **implicita beslut** (stil, arkitektur, datamodell) som måste vara samma överallt.
Teamet vinner när uppgiften **naturligt delas i oberoende informationsflöden** (finansanalys +80,8 %, research +90 %),
informationen inte ryms i ett fönster, eller arbetet är **många oberoende fel med en objektiv pass/fail-signal**
(C-kompilatorn). Läsande arbete parallelliseras lättare än skrivande.

### 4.2 Uppgiftsegenskaper som avgör
| Egenskap | Gynnar ensam agent | Gynnar team | Evidens |
|---|---|---|---|
| Parallelliserbarhet | låg, stegen beror på varandra | hög, oberoende delar | [Bevisat] Google |
| Koppling/delade beslut | hög (ett körbart helt, gemensam stil) | låg (separata tjänster, dokumentkapitel) | [Företagsrapport] Cognition, Anthropic |
| Verktygsbehov | många verktyg per steg | få verktyg, mest läsning/sökning | [Bevisat] Google |
| Baslinjens styrka | SAS ≳ 45 % | SAS svag, uppgiften över modellens förmåga | [Bevisat] Google; [Företagsrapport] Anthropic harness |
| Längd | inom modellens tidshorisont (timmar 2026) | längre än ett fönster → färska fönster + överlämning | [Företagsrapport] Anthropic; [Bevisat] METR |
| Verifierbarhet | – | objektivt orakel (tester, referensimplementation) gör parallellism säker | [Företagsrapport] C-kompilatorn |
| Skriv vs läs | skrivningar | läsning, sökning, granskning | [Företagsrapport] Cognition 2026 |

### 4.3 Kontinuerlig huvudagent med subagenter vid behov vs fasta arbetslägen
- Litteraturen pekar mot **en kontinuerlig huvudagent som äger skrivningarna och helheten** och anlitar
  subagenter *som verktyg* för avgränsat, helst läsande eller verifierande arbete (Anthropic 2025–2026, Cognition 2026,
  OpenAI manager-mönstret, Claude Code-dokumentationen). [Sannolikt]
- Anthropic löste "för många subagenter" med **skalningsregler i prompten**, inte med ett fast läge valt av kod. Google
  visar däremot att valet **går att förutsäga** från mätbara egenskaper (87 %). Båda stöder: bestäm utifrån
  uppgiftsegenskaper, men låt ledaren eskalera med regler och budget. [Sannolikt]
- Orqestras nuvarande val (`apps/desktop/src/main/team/work-mode.ts`, läst): `lead` / `lead_specialists` / `team` väljs
  **deterministiskt före planeringen med reguljära uttryck** på produktord (`GAME`, `APP` …) plus tröskeln
  `SPECIALIST_MIN_REQUESTS = 40`. Riktningen (kopplad produkt → en ledare) stämmer med evidensen. Men: [Bevisat i koden]
  - ordklassning är ett svagt mått på koppling; ingen studie använder det. [Hypotes: felklassar ofta]
  - läget kan räknas om vid start och falla tillbaka på `lead` (dokumenterad risk).
  - `lead_specialists` (skelett → parallella områden → ihopsättning) är exakt Flappy Bird-mönstret; det har stöd bara
    när skelettet fryser kontrakt och stil och en objektiv kontroll finns efter ihopsättning. [Sannolikt]
- **Dubbel orkestrering:** Claude Code har redan egna subagenter (upp till tre nivåer) i huvudloopen. En Orqestra-ledare
  som är Claude Code kan alltså delegera läsning/utforskning själv. Agent teams (Claude Code) startar **inte** i `-p`-läge.
  Orqestra bör inte bygga om det som CLI:n redan gör, utan lägga värdet där CLI:n inte når: modellval, oberoende
  granskning från annan familj, best-of-N, budget, återupptagning. [Sannolikt]

### 4.4 Vad samordning kostar
| Mått | Värde | Källa |
|---|---|---|
| Tokens, agent vs chatt / multiagent vs chatt | ≈4× / ≈15× | Anthropic 2025 [Företagsrapport] |
| Overhead mot SAS | Centralized +285 %, Hybrid +515 % tokens; ingen signifikant kvalitetsskillnad mellan dem | Google [Bevisat] |
| Varv vs antal agenter | ∝ n^1,72 | Google [Bevisat] |
| Felförstärkning | 4,4× (central) – 17,2× (oberoende) | Google [Bevisat] |
| Single-agent med skills | −54 % tokens, −50 % latens vid ≈ samma träffsäkerhet | arXiv 2601.04748 [Bevisat, enkla uppgifter] |
| Ensam loop vs multiagent-harness | ≈2× snabbare | Anthropic 2026, en kund [Företagsrapport] |
| Full harness vs ensam agent | >20× kostnad, 18× tid, men fungerande produkt | Anthropic mars 2026, n = 1 [Företagsrapport] |
| Orqestras eget team (A1) | 6–9× tokens | `docs/ai-arkitektur-rotorsaker.md` [uppskattat, ej mätt här] |
Felkostnaden är större än tokenkostnaden: MAST visar att felinriktning mellan agenter och bristande verifiering är
de dominerande felklasserna, och Google att fel förstärks utan central kontroll. [Bevisat]

### 4.5 Kontext och minne
- **Dela beslut, isolera brus.** Skrivande agenter på samma produkt behöver samma beslut (Cognition princip 1–2).
  Läsande/verifierande subagenter ska ha **ren kontext** och returnera 1–2k tokens (Anthropic) – granskare fungerar
  bäst utan skaparens förkontext (Cognition 2026). [Sannolikt]
- **Artefakter i filer, referenser i meddelanden** – inte sammanfattningar i kedjor ("telefonleken"). [Företagsrapport]
- **Projektminne för kod = repot + git + progress-/funktionsfil + init/run-skript** (Anthropic harness, C-kompilatorn).
  Kort, människoskriven AGENTS.md; autogenererade kontextfiler kan skada (arXiv 2602.11988). Vektorminne saknar stöd för
  kod. [Sannolikt]
- **Återuppta från checkpoint, inte börja om;** planen sparas externt. [Företagsrapport]
- Kompaktering räcker långt för nya modeller (Anthropic tog bort kontextåterställningar med Opus 4.5/4.6). [Företagsrapport]

## 5. Evidensgraderad mönstertabell

| Mönster | När det hjälper | När det skadar | Evidensnivå | Källa |
|---|---|---|---|---|
| Ensam agent med verktyg i loop (SAS) | kopplade, sekventiella, verktygstunga uppgifter; stark modell | information > ett fönster; brett parallellt sökande | Bevisat (kontrollerat) + Företagsrapport | Google 2512.08296; Anthropic 2024–2026; Cognition 2025 |
| Orchestrator–worker, central ledare | delbara uppgifter med parallella informationsflöden; oförutsägbara deluppgifter | sekventiella/kopplade uppgifter; enkla frågor (överdelegering) | Bevisat (finans +80,8 %) / Företagsrapport (+90 % research) | Google; Anthropic 2025 |
| Oberoende parallella agenter + aggregering | korta verifierbara svar (röstning) | kopplat bygge: fel ×17,2, PlanCraft −70 % | Bevisat | Google; 2402.05120 |
| Decentraliserat/peer-to-peer, debatt | – (vinsten förklaras av röstning) | heterogena/svagare agenter drar ned; fel ×7,8 | Bevisat | 2508.17536; 2509.05396; 2311.17371; Google |
| Rollspelsteam (VD/arkitekt/QA, SOP) | strukturerade artefakter hjälper | fler överlämningar → felinriktning; ChatDev 33 % | Bevisat (MAST) | 2503.13657; 2307.07924; 2308.00352 |
| Läsande subagenter med ren kontext | utforskning, sökning, logg-/testbrus hålls borta | när resultatet kräver delad kontext; latens | Företagsrapport | Claude Code-dok; Anthropic kontext 2025; Cognition 2026 |
| Single writer + granskare i ren kontext | fångar buggar innan människan ser PR | granskaren ser inte avsikten; samma blinda fläckar | Företagsrapport | Cognition 2026 |
| Evaluator–optimizer med extern signal (kör, spela, skärmbild) | uppgift över modellens soloförmåga; subjektiv kvalitet (design) | uppgift inom soloförmåga: kostnad utan nytta | Företagsrapport (n litet) | Anthropic mars 2026; Building effective agents |
| Självkorrigering utan extern signal | – | kan försämra | Bevisat | 2310.01798 |
| Best-of-N/ensemble från bästa modellen | svåra uppgifter; med verifierare/väljare | blandning med svagare modell sänker snittet | Bevisat (ej kodbyggen) | 2502.00674; 2402.05120 |
| Skelett → parallella områden → ihopsättning | frysta kontrakt och stil + objektiv kontroll efter ihopsättning | implicita beslut skiljer sig (Flappy Bird) | Företagsrapport/Hypotes | Cognition 2025; Anthropic teams-dok |
| Parallella agenter på oberoende fel + orakel | många fallerande tester, referensimplementation | alla fastnar på samma fel | Företagsrapport | C-kompilatorn 2026 |
| Skills/progressiv kontext i en loop i st.f. specialister | många domäner, färre än ~30–50 verktyg | stora, likartade skill-bibliotek | Bevisat (enkla) + Företagsrapport | 2601.04748; Anthropic okt 2026 |
| Extern plan/progress-fil + checkpoint/återupptagning | långa körningar, flera fönster, kvotavbrott | – (låg kostnad) | Företagsrapport | Anthropic 2025 ×2; C-kompilatorn |
| Inlärd/adaptiv orkestrerare (RL) | när man kan träna på egna spår | kräver data och träning | Bevisat (forskning) | 2505.19591 |
| Autogenererade kontextfiler (AGENTS.md) | – | −lösningsgrad, +20 % kostnad | Bevisat (motstridigt) | 2602.11988; 2601.20404 |

## 6. Motargument mot mina egna slutsatser
- **"Ensam agent vinner" är för grovt.** Anthropics harness (mars 2026) visar att ensam agent 20 min/9 $ gav en
  trasig kärnfunktion medan planerare + generator + utvärderare gav en fungerande produkt. Vinsten kom från **planering
  och extern utvärdering**, inte från parallella byggare. Det är "en skrivare + hjälpare", inte "team". [Företagsrapport, n = 1]
- Googles kodresultat bygger på **20 uppgifter per konfiguration**, och SWE-bench är buggrättning, inte nybygge av en
  produkt från en prompt. Överföringen till Orqestras byggen är en slutsats, inte ett mätresultat. [Sannolikt]
- Google testar inte **best-of-N med väljare** över hela byggen. Att A5 ("Max quality") skulle vara fel går inte att
  läsa ut; det måste mätas. [Att testa]
- Nästan all industrievidens är **företagens egna tester** (Anthropic, Cognition) med små n och utan kontrollgrupp.
- Modellerna förbättras snabbt (METR): harness-komponenter blir inaktuella (Anthropic tog bort sprintar). Det som är
  rätt för Orqestra i dag kan vara överflödigt om sex månader – arkitekturen måste kunna **ta bort** delar billigt.

## Viktigaste slutsatser (max 10 punkter)
1. För Orqestras kärnfall (en kopplad, körbar produkt, verktygstungt, stark baslinje) är **en huvudagent som äger alla
   skrivningar** standardvalet med bäst evidens. Parallella byggare på samma produkt har negativt stöd (Google, Cognition,
   Anthropic). [Sannolikt, starkt stöd]
2. Orqestras värde ligger inte i fler agenter utan i det en ensam CLI inte gör själv: **planering på stark modell, extern
   utvärdering som kör och ser produkten, oberoende granskning i ren kontext, budget, återupptagning**. [Sannolikt]
3. Extra agenter bör främst **läsa, söka, granska och verifiera**, inte skriva i samma produkt ("single writer"). [Företagsrapport, samstämmigt]
4. Samordning kostar **+285–515 % tokens** (Google) och **≈15× chatt** (Anthropic), och fel förstärks **4,4–17,2×**. Ett
   team måste därför visa en tydlig kvalitetsvinst per krona i vår egen benchmark. [Bevisat/Företagsrapport]
5. Uppgiftsegenskaperna som avgör: **koppling/delade beslut, sekventialitet, verktygstäthet, baslinjens styrka (≈45 %),
   verifierbarhet**. Ordklassning av produkttyp (nuvarande `work-mode.ts`) är ett svagt ombud för dessa. [Sannolikt]
6. `lead_specialists` är försvarbart bara med frysta kontrakt och stil från skelettet plus en **objektiv kontroll efter
   ihopsättningen**; annars återskapas Flappy Bird-felet. [Sannolikt]
7. Samtal mellan modeller (debatt, MoA) ger lite; vinsten kommer från **oberoende prover + extern signal/väljare**. Blanda
   inte in svagare modeller i ensembler. [Bevisat]
8. Självgranskning utan extern signal hjälper inte; utvärderaren ska **köra, spela och ta skärmbilder**, vara separat och
   kalibrerad med exempel. [Bevisat + Företagsrapport]
9. Projektminne för kod: **repot, git, progress-/funktionsfil, run-skript och en kort människoskriven AGENTS.md**;
   artefakter i filer, referenser i meddelanden; checkpoint och återupptagning. [Sannolikt]
10. Varje harness-komponent ska kunna **slås av och mätas en i taget** (ablation), och prövas om vid varje ny
    modellgeneration. [Företagsrapport, Anthropic]

## Vad som behöver testas
- **T1 Ledare vs team på kopplad produkt:** `orq-lead` mot `lead_specialists` mot `claude -p`/`codex exec`, samma budget,
  ≥3 upprepningar per uppgift (Anthropic: regressioner syns inte i 1 av 2 körningar). Mät kvalitet per krona och tid.
- **T2 Ablation:** planerare på/av, utvärderare på/av, oberoende granskare från annan familj på/av, en i taget.
- **T3 Utvärderarens värde vs uppgiftens svårighet:** hypotes (Anthropic) att den bara lönar sig över soloförmågan.
  Dela upp benchmarkuppgifterna efter SAS-nivå (< eller > 45 %).
- **T4 Best-of-N (A5):** två familjer mot två prover från samma bästa modell (Self-MoA-argumentet) mot en körning med
  dubbel budget.
- **T5 Lägesväljaren:** hur ofta `work-mode.ts` väljer fel läge jämfört med en mänsklig bedömning av koppling på 30–50
  verkliga promptar (billigt, utan modellkörningar).
- **T6 Kontextfiler:** med/utan Orqestras genererade projektkontext till agenterna (arXiv 2602.11988 antyder risk).
- **T7 Dubbel orkestrering:** låt Claude Code-ledaren använda sina egna subagenter vs Orqestra-styrda specialister.

## Osäkerheter
- Forskningspapper lästes **via sökutdrag**, inte fulltext (arxiv.org m.fl. blockerade). Exakta siffror kan skilja mellan
  versioner; de fem principernas ordalydelse och vilken princip som inte höll för GPT-5.2 är **ej verifierade**.
- Cognitions texter (2025, 2026) och OpenAIs PDF är lästa via sekundärkällor.
- Nästan ingen kontrollerad forskning rör **nybygge av en hel produkt från en prompt** – Orqestras huvudfall. Överföringen
  från SWE-bench, planering och research är slutsats.
- Företagsrapporterna har små n och egna eval-uppsättningar; siffror som +90,2 % och "2 buggar/PR" är inte oberoende.
- Modellutvecklingen (METR) gör att trösklar som 45 % och behovet av harness-delar kan flytta sig inom månader.

---
Status: **klart** (L1, 2027-01-01).
