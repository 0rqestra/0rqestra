# K2. Kritik: granskning av belägg i underlagen

Kritiker K2 (evidensgranskare), nattlig studie 2027-01-01–02. Status: **klart**.

Uppdrag: granska belägg för de påståenden som slutrapporten troligen bygger på, inte föreslå ny arkitektur.

Betygsskala: **Verifierat** (av K2, med länk eller kommando) · **Stöds av utdrag** (K2 såg samma siffra i sökutdrag
eller sekundärkälla, inte i fulltext) · **Osäkert** · **Felaktigt** · **Överdrivet**.

## 1. Omkörda experiment (egna körningar, 2027-01-02)

Skripten kopierades från `docs/ai-motor-studie/experiment/` till
`/tmp/claude-0/s/154889724194/scratchpad/exp/K2/` och kördes därifrån (Node 22.23, Python 3, vitest 4.1.12 med repots
`node_modules`). Repots HEAD är nu `6616ad47` men `git diff --stat 14edc094 HEAD -- apps benchmarks` är tom, så koden
är densamma som underlagen läste. Inga filer i repot ändrades (`git status` visar bara denna fil).

| Experiment | Kommando | Utfall | Betyg |
|---|---|---|---|
| E1 promptstorlek och klassificerare | `npx vitest run --config exp/K2/E1/vitest.config.mjs` (från repots rot) | `measure.json` och `classifiers.json` **byte-identiska** med E1:s | **Verifierat** |
| E2 anrop per läge | `npx vitest run --config exp/K2/E2/vitest.config.mjs` | Alla 15 fall ger samma totaler: lead 6/13, lead_specialists 14/34/25, team 16/36, Max quality 17/24 | **Verifierat** (som antal anrop med fakes) |
| B1 falsklarm | `node exp/K2/B1/sim.mjs` | 6,6 / 11,0 / 10,0 / 15,7 % exakt som B1 (fast frö). Nytt frö (777) och 2,5× fler upprepningar: 6,5 / 11,1 / 10,7 / 16,5 %. Matchad parning: 0,6–0,8 % | **Verifierat** (robust mot frö), men se not |
| L2 stickprov, binomial | `python3 -I exp/K2/L2/sim.py` | n = 39/42/93/294/356 och P(≤1/3 \| p=0,7) = 0,216 stämmer | **Verifierat** |
| L2 Thompson mot girig | `python3 -I exp/K2/L2/sim2.py` | Samma tal som L2. **Men** se not | **Verifierat som tal, överdrivet som slutsats** |

**Noter:**

- **E2 räknar anrop, inte kostnad.** Varje anrop är en agentsession på upp till 80 varv; ett domaranrop och ett
  bygganrop kostar olika. "Max quality ≈ 2,8 × lead" gäller *antal sessioner* i ett påhittat scenario, inte kronor eller
  tokens. "Realistisk" = antagandet att varje granskning underkänner exakt en gång. Skriv "2,8 × fler AI-sessioner med
  fakes", inte "2,8 × dyrare".
- **B1:s 6,6–15,7 % är utdata från en leksaksmodell** (latent kvalitet, logistisk domare, `voteCorr = 0.6`,
  `judgeNoise = 0.5`, uppgift×arm-spridning 0 eller 0,5). Riktningen (parningen `all` + val av bästa spår ur samma data
  ger fler falsklarm än 2,5 %) är robust; de exakta procenten beror på antagandena. De två högre talen (11,0 och 15,7)
  kräver den antagna interaktionen 0,5. Rätt formulering: "i B1:s simulering 7–16 % falsklarm mot avsedda ≈ 2,5 %".
- **L2:s egen simulering visar inte att Thompson sampling slår den giriga regeln** inom 20–100 utfall. Liten skillnad:
  TS väljer bäst i 46–55 % av de sista valen, girig slutar rätt i 52–55 %. Stor skillnad vid 20 utfall: girig 80 %, TS
  62 %. Girigs kumulativa regret är lägre i alla sex fallen, och även när dess 9 uppvärmningsprov läggs till blir den
  ungefär lika (t.ex. stor skillnad, T=100: 4,19 + 1,83 ≈ 6,0 mot TS 6,01). Slutsatsen "lokal inlärning konvergerar
  inte" håller; att TS är en förbättring för en användare är **inte** visat. Värdet ligger i informativa prior från
  benchmarken, inte i algoritmbytet.

## 2. Kodpåståenden (läst av K2 på HEAD `6616ad47`, motorkod = `14edc094`)

| # | Påstående (underlag) | Kontroll | Betyg |
|---|---|---|---|
| C1 | Orqestras byggare är en begränsad Claude Code: `--max-turns 80`, `--disallowedTools Agent … WebFetch WebSearch`, `--setting-sources user` (A1 §0.1) | `providers/claude-code.ts:130–155` (`WORK_MAX_TURNS = 80` rad 94); benchmarkens arm `run-claude-code.mjs:16–27` har ingen varvgräns och förbjuder inte Agent | **Verifierat**. Not: att den fristående armen faktiskt *använder* webb i `-p` med `--permission-prompts none` är inte visat; skriv "förbjuder inte", inte "får använda webb". |
| C2 | `best-of.ts`: inget hårt filter; `ready` = klart + ändrade filer; poäng från olika domare jämförs; `passed` bara som reserv (L2 §1.4, A1) | `team/best-of.ts:345–362` och `:421–455` | **Verifierat** |
| C3 | `learned()`: efter 3 verifierade utfall `(andel − 0,75) × 2` inom −1,5…+0,3 (L2 §4.2) | `intelligent-routing.ts:430–436` | **Verifierat, men underskattat**: rad 434 lägger till ett andra avdrag `(passRate − 0,9) × 1,5` ned till −1,2 efter 3 anrop. Sammanlagt kan en modell få **−2,7**, inte −1,5. |
| C4 | `EFFORT_QUALITY` +0,2/+0,32/+0,4, samma för alla modeller (L2 §5.2) | `intelligent-routing.ts:365` | **Verifierat** |
| C5 | `work-mode.ts`: regex `GAME`/`APP`, `SPECIALIST_MIN_REQUESTS = 40` (L1 §4.3, E2) | `team/work-mode.ts:44,54,57,110` | **Verifierat** |
| C6 | `runner.ts` 5 378 rader (E2, A1) | `wc -l` = 5378 | **Verifierat** (146 fält/163 metoder ej omräknat) |
| C7 | `VISUAL_ROUNDS = 2`, `MAX_FINAL_ROUNDS = 2` (E2) | `visual-check.ts:15`, `runner.ts:441` | **Verifierat** |
| C8 | "Den enda riktiga jämförelsen (padel, 10 dec) gav samma kvalitet till 6–9× tokens" (A1 §0.1, L1 §4.4) | `docs/ai-arkitektur-rotorsaker.md:141–146`: 24k mot 147–218k tokens, **$0.60 mot $0.84–1.51**, dolda tester 100 % båda | **Överdrivet som kostnadsbelägg.** Tokens 6,1–9,1× stämmer, men *kostnaden* var 1,4–2,5×. Dessutom: gamla team-motorn (före fas 0–1), en uppgift, n okänt ("enligt dess rapport"), tak i dolda tester. Kan inte bära "Orqestra i dag". |

## 3. Källpåståenden: egen kontroll

Metod: WebFetch där värden släpps fram (anthropic.com, claude.com, code.claude.com, support.claude.com, openai.com,
developers.openai.com/siwc, raw.githubusercontent.com), annars WebSearch (utdrag). **Blockerade för K2:** arxiv.org,
www.media.mit.edu, ubicomplab.cs.washington.edu, learn.chatgpt.com (via developers.openai.com/codex/*), `gh api` mot
repon utanför sessionen. Inga betalda verktyg.

### 3.1 Google/MIT: Towards a Science of Scaling Agent Systems

| # | Påstående | K2:s kontroll | Betyg |
|---|---|---|---|
| G1 | Finans +80,8 %, PlanCraft −70 %, sekventiell planering −39 till −70 % (L1) | Abstrakt och Google-bloggen via sökutdrag | **Stöds av utdrag** |
| G2 | Felförstärkning Centralized 4,4×, Independent 17,2× (L1, L1 slutsats 4) | 17,2× i MIT-sidans utdrag; 4,4× i Google-bloggens utdrag | **Stöds av utdrag** |
| G3 | "Samordning kostar **+285–515 % tokens**" (L1 §4.4 och slutsats 4) | Sökutdrag: överheaden är **antal meddelanden/varv mellan agenter per uppgift** relativt SAS (Hybrid 515, Centralized 285, Decentralized 263, Independent 58 %). L1:s egen tabell §1 definierar O med T = varv. | **Felaktigt.** Rätt: "Centralized kräver ≈ 3,9× och Hybrid ≈ 6,2× så många samordningsvarv/meddelanden som en ensam agent (+285 / +515 %)". Tokens mättes inte så. |
| G4 | SWE-bench Verified: alla MAS sämre, −2,1 till −14,9 % (L1) | Sökutdrag bekräftar att v3 använder en **delmängd om 20 instanser** (frö 42). Siffrorna −2,1/−14,9 hittades inte i något utdrag | **Osäkert** (urvalsstorleken stöds; effektsiffrorna ej) |
| G5 | "Förhandstryck, ej granskat" (L1) | Sökutdrag: arbetet är publicerat som **Kim m.fl., "Capable language models can outgrow the benefits of collaboration", *Nature Machine Intelligence* 8, 1157–1172 (2026), doi 10.1038/s42256-026-01268-y**: 260 konfigurationer, sex benchmarks, tröskeln förutsäger utfallet i **94 %** av valideringskonfigurationerna på SWE-bench Verified och Terminal-Bench; SAS-nivån är den starkaste prediktorn | **Inaktuellt.** Citera tidskriftsversionen. Siffror från arXiv v1–v3 (87 %, R² 0,373, 45 %, 285/515, 4,4/17,2) kan ha ändrats där; läs den innan de används. |
| G6 | "SAS ≳ 45 % gäller Claude Code/Codex på de flesta byggen" (L1 §4.1) | Ingen mätning finns: benchmarken har aldrig körts med riktiga modeller (S1, rotorsaksdokumentet) | **Överdrivet** → [Hypotes] |

### 3.2 Anthropic, Claude Code och branschen

| # | Påstående | K2:s kontroll | Betyg |
|---|---|---|---|
| A1 | Agenter ≈ 4× tokens mot chatt, multiagent ≈ 15×; +90,2 %; tokens förklarar 80 % av variansen (L1, S1) | WebFetch [anthropic.com/engineering/multi-agent-research-system](https://www.anthropic.com/engineering/multi-agent-research-system), 13 jun 2025: ordagrant | **Verifierat.** Men: *research*-system mot *chatt*, inte kodbygge mot en CLI-agent. Använd inte "15×" som Orqestras kostnad. |
| A2 | "most coding tasks involve fewer truly parallelizable tasks than research" (L1) | Samma sida | **Verifierat** |
| A3 | Anthropic: vik in subagenter; en kund ≈ 2× snabbare med en loop; systemprompt −80 %; 30–50 verktyg; kör eval > 1 gång (L1) | WebFetch [claude.com/…/when-to-fold-subagents…](https://claude.com/resources/articles/building-agents-when-to-fold-subagents-into-your-main-agent-loop), 22 okt 2026, Diane Sarkis. "2x faster" avser den ensamma loopen | **Verifierat.** Uppgiftstypen för kundfallet anges inte; artikeln gäller företagsagenter, inte kodbyggen. |
| A4 | Harness-design: ensam 20 min/9 $ trasig; full 6 h/200 $; förenklad 3 h 50 min/124,70 $; planerare och utvärderare behölls (L1) | WebFetch [anthropic.com/engineering/harness-design-long-running-apps](https://www.anthropic.com/engineering/harness-design-long-running-apps), 24 mar 2026 | **Verifierat, n = 1 per uppställning.** Två citat i L1 är omskrivna: rätt är "agents reliably skew positive when grading their own work" och "every component in a harness encodes an assumption about what the model can't do on its own". |
| A5 | Claude Code: agent teams experimentella, av som standard, "significantly more tokens", startar inte i `-p`; subagenter djup 3 (L1, P1, P2) | WebFetch [code.claude.com/docs/en/agent-teams](https://code.claude.com/docs/en/agent-teams) och [sub-agents](https://code.claude.com/docs/en/sub-agents) | **Verifierat.** Tillägg som underlagen utelämnar: subagenter *finns* i `-p` (kan köras i bakgrunden), upp till 64 samtidiga; dokumentationen listar "New modules or features" som ett starkt användningsfall för team. |
| A6 | Claude Codes systemprompt säger åt Opus 5 att inte anropa Agent om den inte blir ombedd (P2, A1) | `curl` [code.claude.com/docs/en/agent-sdk/subagents.md](https://code.claude.com/docs/en/agent-sdk/subagents.md) rad 709–711 | **Verifierat** (gäller `claude_code`-förinställningen; Agent-verktyget finns kvar). |
| A7 | Claude Codes inbyggda funktioner gör Orqestras tillförlitlighetsmaskineri odifferentierat (P1 §1, P2 slutsats 7) | Subagenter, team, hooks, plan mode verifierade ovan. "Skriptade workflows som återupptas", "paus vid kvotgräns", "stall-omstart" ej kontrollerade av K2 | **Delvis verifierat** |
| A8 | mini-SWE-agent ">74 % på SWE-bench Verified", ~100 rader (P1) | `curl` raw README rad 23–25 | **Verifierat som projektets egen uppgift**; beror på modell; bash-only-topplistan. |
| A9 | Cognition: från "Don't Build Multi-Agents" till "single writer" (L1, P1) | Sökutdrag bekräftar tesen och datum 22 apr 2026 | **Stöds av utdrag.** "2 buggar/PR, ~58 % allvarliga" hittades **inte** → Osäkert; använd inte. |
| A10 | Anthropic high compute: Opus 4 72,5 → 79,4 %, Sonnet 4 72,7 → 80,2 %; synliga regressionstester + intern poängmodell (L2) | WebFetch [anthropic.com/news/claude-4](https://www.anthropic.com/news/claude-4) | **Verifierat**; antal försök anges inte. |

### 3.3 Kvalitet, urval och domare (L2)

| # | Påstående | K2:s kontroll | Betyg |
|---|---|---|---|
| Q1 | "Best-of-N: **+5–11 p** med bra verifierare, N=2–5" (L2 §1.2, tabell §8: "Best-of-2 … +5–11 p") | OpenHands 60,6 → 66,4 % vid **N = 5** med *tränad* kritiker (sökutdrag); SWE-Gym 20,6 → 32,0 % med tränad verifierare, k okänt (sökutdrag); Anthropic +6,9/+7,5 p, N okänt, med repots regressionstester + intern poängmodell (verifierat) | **Överdrivet för N = 2.** Ingen källa visar N = 2. Alla använder tränade verifierare eller riktiga tester på buggfixar. Rätt: "+6–11 p på SWE-bench med N = 5 eller fler och en tränad verifierare; ingen evidens för N = 2 med LLM-domare på nybyggen". |
| Q2 | LLMRouterBench: routrar, även OpenRouter, slår inte pålitligt bästa enskilda modell (L2) | Sökutdrag ur abstrakt; ACL Findings 2026 | **Stöds av utdrag.** Obs: en senare källa anger bästa router 71,94 mot bästa enskilda 68,01 (ej verifierat), dvs. de bästa routrarna *slår* bästa modell med några poäng. Korta uppgifter. |
| Q3 | "55,4 % av AB/BA-paren byter vinnare"; familjebias 3,4–8,4 p; "ordningsbias är större än familjebias" (L2 slutsats 4) | Artikeln finns (arXiv 2609.17857). Siffrorna hittades inte i utdrag | **Osäkert**, och jämförelsen är **äpplen mot päron**: en andel par som byter vinnare jämförs med en skillnad i vinstandel. 55 % byten är mer än en slumpdomare (50 %) och tyder på nästan jämna par; läs definitionen först. En motkälla (arXiv 2601.22548, "Are LLM Evaluators Really Narcissists?") menar att uppmätt självpreferens delvis är mätartefakt. |
| Q4 | Nine Judges: nio domare ≈ 2,2 effektiva röster (L2) | Titeln "Nine Judges, Two Effective Votes" bekräftad (NeurIPS 2026) | **Stöds av utdrag** (2,2 ej sett) |
| Q5 | MAST: 14 felsätt, 3 kategorier, κ = 0,88, ChatDev 33,33 % (L1) | Sökutdrag, NeurIPS 2025 | **Stöds av utdrag** |
| Q6 | AGENTS.md-filer sänker lösningsgraden och höjer kostnaden > 20 % (L1) | Sökutdrag: arXiv-versionen säger "tend to reduce", ICLR 2026-versionen "no improvement" | **Överdrivet**: skriv "förbättrar inte lösningsgraden och höjer kostnaden > 20 %". |

### 3.4 Villkor och plattform (S1)

| # | Påstående | K2:s kontroll | Betyg |
|---|---|---|---|
| T1 | Claude Code-villkoren: Commercial Terms för produkter; ingen vidareförsäljning; undantaget för slutanvändare som loggar in i den oförändrade binären; "ordinary, individual usage"; "without prior notice" (S1 §3.2) | WebFetch [code.claude.com/docs/en/legal-and-compliance](https://code.claude.com/docs/en/legal-and-compliance) | **Verifierat, ordagrant.** Tillägg: samma sida säger att utvecklare som bygger produkter "should use API key authentication". |
| T2 | Kreditändringen för Agent SDK och `claude -p` (aviserad maj 2026, 20/100/200 USD) pausades 15 juni 2026; Max/Ultra/Team fick API-krediter 7 okt 2026 (S1) | WebFetch [support.claude.com/…/15036540](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan): pausen och "still draw from your subscription limits" ordagrant; beloppen via sökutdrag (InfoWorld, The New Stack) | **Verifierat** (pausen) / **Stöds av utdrag** (beloppen) |
| T3 | OpenAI Usage Policies: "model-access intermediary platform" kräver förhandsgodkännande, gäller från 17 dec 2026 (S1) | WebFetch [openai.com/policies/usage-policies](https://openai.com/policies/usage-policies/) | **Verifierat** |
| T4 | SIWC: "all open-source partners and selected private clients"; kommersiella: "limited trial" (S1) | WebFetch [developers.openai.com/siwc/quickstart](https://developers.openai.com/siwc/quickstart) | **Verifierat.** Att det drar från Codex-kvoten står inte på sidan. |
| T5 | "App-server authentication has never been permitted for commercial or hosted services" (S1 P4) | Frasen hittades inte med WebSearch; dokumentationen ligger på blockerade learn.chatgpt.com | **Osäkert** (S1 märker det själv "ej omverifierat"). Bär risk P4; läs om före publik användning. |

### 3.5 A1:s kostnadsräkning och golvpåstående

| # | Påstående | K2:s kontroll | Betyg |
|---|---|---|---|
| K1 | F Standard ≈ 1,4 BSE lyckligt, 2,1–2,8 med 1–2 rundor | Med A1:s egna vikter: spec 0,1–0,15 + bygg 1,0 + verifierare 0,2–0,4 = **1,3–1,55** ✓; + 1–2 × (rättning 0,3–0,5 + verifiering 0,2–0,4) = **1,8–3,35** | **Stöds av egna vikter**, men intervallet 2,1–2,8 är snävare än vikterna ger. Alla vikter är [Hypotes]. |
| K2 | Dagens lead ≈ 1,7–2,3 BSE lyckligt (7 anrop) | Samma vikter: Manager 0,1–0,15 + första bygget 1,0 + 3 fortsättningar à 0,3–0,5 + helhet 0,2–0,4 + visuell 0,1–0,2 = **2,3–3,25** | **Går inte att återskapa** ur A1:s tabell §2.0. Jämförelsen A mot F vilar på ovalda vikter. |
| K3 | "Padel är den enda kontrollpunkten för vikterna" (6–9× tokens) | Padel: 6–9× tokens men **1,4–2,5× kostnad** (se C8). BSE blandar tokens, kronor och kvot | **Överdrivet.** Definiera BSE i ett mått (kronor eller andel av kvot) innan tabellen används. |
| K4 | F "kan per konstruktion inte bli sämre än baslinjen utom genom rättningsrundor" (A1 §0.2, tabell: "Nej med spärrhake") | I F får byggaren en fryst spec, alltså *annan indata* än baslinjen; spärrhaken skyddar bara mot rättningar som sänker *mätta* grindar och redan godkända krav | **Överdrivet.** Spec-steget kan sänka kvaliteten (A1 säger själv att det "kan tappa ambition"), och regressioner som grindarna inte mäter passerar. Skriv "spärrhaken skyddar mot mätbara försämringar från rättningar". |

## 4. Motstridigheter mellan underlagen

| Ämne | Motstridighet | Vad som gäller |
|---|---|---|
| Max quality-kostnad | Rotorsaksdokumentet "~2×"; E2 2,8× *anrop*; A1 4,5–6 BSE mot lead 1,7–2,3 (≈ 2,6×) | Bara anropsantalet är mätt (fakes). Kostnaden är okänd. |
| Googles överhead | L1 §1 definierar O med varv; L1 §4.4 och slutsats 4 säger tokens; A1 §2.3 återger "+285 % tokens" | Varv/meddelanden (G3). |
| Googles status | L1: förhandstryck; tidskriftsversion finns (Nature MI 2026) | Citera tidskriften (G5). |
| Best-of-2 | L2 §1.3 modellen: +10–20 p vid q ≥ 0,8; L2 §1.2: +5–11 p; L2 själv: byggen är korrelerade | Inget av talen gäller Orqestras domare; q är omätt. |
| Thompson sampling | L2 rekommenderar TS (steg 3); L2:s egen simulering visar TS ≈ girig inom 100 utfall | Steg 3 är [Hypotes] utan stöd i egen simulering (avsnitt 1). |
| Routning | L2 använder LLMRouterBench för "bästa enskilda modell"; samma studie visar stark komplementaritet och att de bästa routrarna ligger några poäng över | Slutsatsen "routning lönar sig inte" är för stark; "enkla routrar slår inte pålitligt bästa modell på korta uppgifter" håller. |
| Team i Claude Code | P1/P2/L1: parallella skrivare avråds; Claude Codes egna docs listar "New modules or features" som starkt fall för team | Båda stämmer: avråds för kopplade/sekventiella uppgifter med samma filer. |
| `learned()` | L2: straff upp till −1,5 | Kod: upp till −2,7 (C3). |

## 5. Fel sorts studie: generaliseringar att se upp med

1. **SWE-bench (buggfix i befintliga Python-repon) → nybygge av en produkt från en prompt.** Gäller Googles kodsiffror
   (20 uppgifter), best-of-N (+5–11 p), mini-SWE-agent (>74 %), Agentless och kritikerstudierna. Riktningen kan föras
   över som hypotes, inte effektstorlekarna. L1 och L2 säger det själva; slutrapporten måste behålla förbehållet.
2. **Research- och chattsystem → kodagent.** Anthropics 4×/15× och +90,2 % gäller research mot chatt.
3. **Korta frågor → agentbyggen.** All routningsforskning (FrugalGPT, RouteLLM, LLMRouterBench) och självkonsistens/
   MoA/debatt (GSM8K, AlpacaEval).
4. **Domarstudier på chatt och sammanfattningar → domare som kör och spelar ett bygge.** MT-Bench, Panickssery,
   Who Judges Matters, Swapping the Judge. Bara CodeJudgeBench och Agent-as-a-Judge (55 uppgifter) rör kod.
5. **n = 1 → regel.** Anthropics harness-körningar, padel-jämförelsen, Cognitions egna mått.
6. **Fakes → kostnad.** E2:s anrop, A1:s BSE.
7. **Googles tröskel (≈ 45 %) → Orqestras byggen** utan att SAS-nivån på byggena har mätts (G6).

## 6. Källor att läsa i fulltext före publik användning

| Källa | Varför | Värd som måste tillåtas |
|---|---|---|
| Kim m.fl., Nature MI 2026 (doi 10.1038/s42256-026-01268-y) och arXiv 2512.08296 v3 | Alla Google-siffror, versionsskillnader, SWE-bench-tabellen, vilken princip som föll | `www.nature.com`, `arxiv.org` |
| Who Judges Matters (arXiv 2609.17857) | Definitionen bakom 55,4 % och 3,4–8,4 p | `arxiv.org` |
| LLMRouterBench (arXiv 2601.07206, ACL Findings 2026) | Router mot bästa modell, avstånd till oracle | `arxiv.org` eller `aclanthology.org` |
| SWE-Gym, CodeMonkeys, R2E-Gym, S*, Inference Scaling fLaws | N, k och verifierartyp bakom +5–11 p | `arxiv.org` |
| OpenHands-bloggarna (apr 2025, mar 2026) | 60,6 → 66,4 % och 73,8 mot 57,9 % | `openhands.dev` |
| Cognition 2025 och 2026 | Ordalydelse, "2 buggar/PR" | `cognition.ai` |
| Codex-dokumentationen om app-server och villkor | Citatet bakom risk P4 | `learn.chatgpt.com` |
| OpenAI "A practical guide to building agents" | Citeras via sekundärkälla | `cdn.openai.com` |
| Evaluating AGENTS.md (arXiv 2602.11988), MAST (2503.13657), Nine Judges | Exakta tal och versioner | `arxiv.org` |
| Pressens tidslinje (Windsurf, OAuth-spärr, kreditbelopp) | S1 har bara sökutdrag | `theregister.com`, `venturebeat.com`, `techcrunch.com`, `infoworld.com` |

## 7. Sammanställning av alla granskade påståenden

| ID | Påstående (kort) | Källa i underlag | Betyg |
|---|---|---|---|
| E1 | Promptstorlek och klassificerarprov | E1 | Verifierat (omkörning, identiska filer) |
| E2 | Anrop: lead 6/13, team 14–16/34–36, Max quality 17/24 (2,8×) | E2, A1 | Verifierat som anrop med fakes; inte kostnad |
| B1 | Falsklarm 6,6–15,7 % mot ≈ 2,5 % | B1, A1 | Verifierat i simulering (två frön); talen modellberoende |
| L2a | Stickprov 39–356 per modell; P = 0,216 | L2 | Verifierat |
| L2b | Thompson sampling bättre än girig regel | L2 | Överdrivet (egen simulering visar ≈ lika) |
| C1 | Orqestras byggare begränsad jämfört med fristående arm | A1 | Verifierat |
| C2 | `best-of.ts`: inget hårt filter, poäng från olika domare | L2, A1 | Verifierat |
| C3 | `learned()` straff upp till −1,5 | L2 | Verifierat men underskattat (−2,7) |
| C4–C7 | `EFFORT_QUALITY`, regex-lägen, `runner.ts` 5 378 rader, rundtak | L2, E2, L1 | Verifierat |
| C8 | Padel: samma kvalitet till 6–9× tokens | A1, L1 | Överdrivet (kostnad 1,4–2,5×, gammal motor, en uppgift) |
| G1 | +80,8 % / −70 % / −39–70 % | L1 | Stöds av utdrag |
| G2 | Felförstärkning 4,4× / 17,2× | L1 | Stöds av utdrag |
| G3 | +285–515 % **tokens** | L1, A1 | Felaktigt (varv/meddelanden) |
| G4 | SWE-bench: alla MAS −2,1 till −14,9 % | L1 | Osäkert (20 uppgifter bekräftat) |
| G5 | Google-studien ej granskad | L1 | Inaktuellt (Nature MI 2026) |
| G6 | Claude Code/Codex ≳ 45 % på byggen | L1 | Överdrivet (omätt) |
| A1 | 4× / 15× tokens, +90,2 % | L1, S1 | Verifierat (research, inte kod) |
| A2 | "most coding tasks … fewer parallelizable" | L1 | Verifierat |
| A3 | Vik in subagenter, 2× snabbare, −80 % systemprompt | L1 | Verifierat |
| A4 | Harness 20 min/9 $ mot 6 h/200 $ | L1 | Verifierat, n = 1; två citat omskrivna |
| A5 | Agent teams: av som standard, inte i `-p`, fler tokens | L1, P1 | Verifierat |
| A6 | Opus 5-bromsen i Claude Codes systemprompt | P2, A1 | Verifierat |
| A7 | Claude Code har inbyggt Orqestras tillförlitlighetsmaskineri | P1, P2 | Delvis verifierat |
| A8 | mini-SWE-agent > 74 % | P1 | Verifierat som projektets egen uppgift |
| A9 | Cognition: single writer; 2 buggar/PR | L1, P1 | Stöds av utdrag / Osäkert |
| A10 | Anthropic high compute 72,5 → 79,4 % | L2 | Verifierat |
| Q1 | Best-of-N +5–11 p (N = 2–5) | L2, A1 | Överdrivet för N = 2 |
| Q2 | LLMRouterBench: routrar slår inte bästa modell | L2, A1 | Stöds av utdrag; korta uppgifter |
| Q3 | 55,4 % ordningsbyten > familjebias | L2 | Osäkert; fel jämförelse |
| Q4 | Nio domare ≈ 2,2 röster | L2 | Stöds av utdrag |
| Q5 | MAST 14 felsätt, κ 0,88, ChatDev 33 % | L1 | Stöds av utdrag |
| Q6 | AGENTS.md sänker lösningsgrad | L1 | Överdrivet ("förbättrar inte") |
| T1 | Claude Code-villkoren och undantaget | S1 | Verifierat |
| T2 | `claude -p`-krediten aviserad och pausad | S1 | Verifierat (paus) / Stöds av utdrag (belopp) |
| T3 | OpenAI: mellanhand kräver godkännande | S1 | Verifierat |
| T4 | SIWC öppet för öppen källkod, test för kommersiella | S1 | Verifierat |
| T5 | App-server aldrig tillåtet kommersiellt | S1 | Osäkert |
| K1 | F Standard 1,4 / 2,1–2,8 BSE | A1 | Stöds av egna vikter (hypotes) |
| K2 | Lead 1,7–2,3 BSE | A1 | Går inte att återskapa |
| K3 | Padel kalibrerar BSE | A1 | Överdrivet |
| K4 | F kan inte bli sämre än baslinjen | A1 | Överdrivet |

## Viktigaste slutsatser (max 10 punkter)

1. **Egna mätningar håller:** E1, E2, B1 och L2:s tal gick att köra om och blev identiska; B1 är robust mot nytt frö.
   Men E2 mäter anrop, inte kostnad, och B1:s procent är utdata från en antagen modell.
2. **Ett rent sakfel:** Googles "+285–515 %" är samordningsvarv/meddelanden, inte tokens (G3). Rätta i L1, A1 och slutrapporten.
3. **Google-studien finns nu granskad** i *Nature Machine Intelligence* 2026 (G5). Citera den och kontrollera siffrorna mot den.
4. **"Best-of-2 ger +5–11 p" saknar stöd för N = 2** och för LLM-domare på nybyggen (Q1). Använd som övre referens.
5. **Villkorspåståendena i S1 stämmer ordagrant** (T1–T4); bara app-server-citatet (T5) är overifierat.
6. **Padel-jämförelsen är överutnyttjad:** 6–9× tokens men 1,4–2,5× kostnad, gammal motor, en uppgift (C8, K3).
7. **A1:s BSE-tabell går inte att återskapa för dagens motor** (K2) och "golvet per konstruktion" är överdrivet (K4).
8. **L2:s Thompson-förslag stöds inte av L2:s egen simulering** (avsnitt 1); värdet ligger i prior från benchmarken.
9. **Den största generaliseringsrisken** är SWE-bench → nybygge och research/chatt → kodagent (avsnitt 5).
10. **Anthropic-källorna (anthropic.com, claude.com, code.claude.com) är genomgående korrekt återgivna**, med två omskrivna citat i L1 (A4).

## Vad som behöver testas

- Kör benchmarken (Philips baslinje) innan någon kostnads- eller kvalitetsfaktor används publikt; mät kostnad i kronor
  *och* andel av kvot per godkänt bygge, så att BSE kan ersättas.
- SAS-nivån (andel godkända byggen för `claude -p`/`codex exec`) per uppgiftsklass, för att pröva Googles tröskel på Orqestras fall.
- Domarens q i `best-of.ts` (hur ofta väljer den bygget med flest dolda prov godkända), före varje påstående om best-of-2.
- B1:s simulering med andra `voteCorr`/`judgeNoise` och ett nytt kriterium (matchad parning gav 0,6–0,8 %).
- En simulering av Beta-prior från benchmarken mot dagens `learned()` inklusive det andra avdraget (C3).

## Osäkerheter

- arxiv.org, nature.com, cognition.ai, openhands.dev och learn.chatgpt.com var inte nåbara; "Stöds av utdrag" betyder
  sökmotorns sammanfattning, som kan vara fel eller blanda versioner.
- K2 har inte läst P2, B1 och S1 i sin helhet, bara de avsnitt som bär de valda påståendena.
- Omkörningarna gjordes med Node 22 (repot kräver 24); utfallen blev ändå identiska.
- Jag har granskat ett urval (≈ 40 påståenden). Att ett påstående saknas här betyder inte att det är kontrollerat.

---
Status: **klart** (K2, 2027-01-02).
