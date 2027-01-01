# L2: Litteratur om kvalitet per krona, verifiering och modellval

Forskningsagent L2, nattlig studie 1–2 januari 2027. Gren `Philip`, commit `14edc094`.

**Fråga:** Vad höjer kvaliteten per krona i ett kodagentsystem, och hur kan Orqestra lära sig av sina egna data?

**Märkning:** [Bevisat], [Företagsrapport], [Marknadsföring], [Sannolikt], [Hypotes], [Att testa].
Märkningen gäller evidenstypen (t.ex. [Bevisat] = kontrollerat experiment i granskad forskning). Står det "ej verifierad"
har jag inte sett siffran i något utdrag ur källan.

**Om verifieringen av källorna (viktigt):** sessionens nätverk släpper inte fram `arxiv.org` eller
`proceedings.mlr.press` (DNS-fel i WebFetch). Jag har därför kontrollerat varje arXiv-källa med WebSearch, som
returnerar utdrag ur abstrakt, HTML-versionen och konferenssidan. Siffrorna nedan står i de utdragen. Jag har **inte**
läst fulltexten i tabeller och figurer. Siffror som bara finns i fulltext märks "ej verifierad". Betalda verktyg
(Firecrawl, Perplexity) användes inte.

## 1. Best-of-N, test-time scaling och verifierare

### 1.1 Vad källorna visar

| Källa | Resultat (ur abstrakt/konferenssida) | Märkning |
|---|---|---|
| Large Language Monkeys, Brown m.fl. 2024 ([arXiv 2407.21787](https://arxiv.org/abs/2407.21787)) | SWE-bench Lite: andelen lösta ärenden (täckning, minst ett av N rätt) steg från 15,9 % med 1 försök till 56 % med 250 försök (DeepSeek-Coder-V2). Täckningen växer ungefär log-linjärt. **Utan automatisk verifierare planar majoritetsröstning och belöningsmodeller ut efter några hundra försök.** | [Bevisat] |
| Snell m.fl. 2024, "Scaling LLM Test-Time Compute Optimally" ([arXiv 2408.03314](https://arxiv.org/abs/2408.03314), ICLR 2025) | En strategi som anpassar sig efter frågans svårighet är mer än 4× effektivare än ren best-of-N. Vid samma FLOPs slår test-time compute en 14× större modell, **men bara på frågor där den mindre modellen redan har en icke-trivial lösningsfrekvens.** Matematik, inte kod. | [Bevisat] (matematik) |
| SWE-Gym, Pan m.fl. 2024 ([arXiv 2412.21139](https://arxiv.org/abs/2412.21139), ICML 2025) | Finjustering på 491 banor: 7B–32B Qwen2.5 når 20,6 % på SWE-bench Verified (+13,6 p). En tränad verifierare (utfallsbaserad belöningsmodell) som väljer bästa av flera banor lyfter till 32,0 % (+11,4 p). Best@k växer ungefär linjärt i log k. Antalet banor per uppgift i huvudsiffran: ej verifierad. | [Bevisat] |
| OpenHands kritiker, april 2025 ([blogg](https://openhands.dev/blog/sota-on-swe-bench-verified-with-inference-time-scaling-and-critic-model), [modellkort](https://huggingface.co/OpenHands/openhands-critic-32b-exp-20250417)) | Claude 3.7 Sonnet, temperatur 1,0: 60,6 % med ett försök, 66,4 % med fem försök och en tränad kritiker (Qwen2.5-Coder-32B tränad på SWE-Gym-banor). +5,8 p för ~5× kostnad. | [Företagsrapport] |
| CodeMonkeys, Ehrlich m.fl. 2025 ([arXiv 2501.14723](https://arxiv.org/abs/2501.14723)) | 57,4 % på SWE-bench Verified för cirka 2 300 USD (Claude 3.5 Sonnet). Täckningen var 69,8 %, alltså tappar **urvalet** ~12 p mot ett perfekt urval. Urval = röstning med modellskrivna tester + en egen urvalsbana. Urval över toppbidragens patchar gav 66,2 %, bättre än bästa enskilda bidrag. | [Bevisat] |
| R2E-Gym, Jain m.fl. 2025 ([arXiv 2504.07164](https://arxiv.org/abs/2504.07164), NeurIPS 2025) | Exekveringsbaserade verifierare (tester) skiljer dåligt mellan kandidater. Exekveringsfria (LLM-domare) är partiska och går på stil. Var för sig planar de vid ~42–43 %, **tillsammans 51 %**. | [Bevisat] |
| S*, Li m.fl. 2025 ([arXiv 2502.14382](https://arxiv.org/abs/2502.14382), EMNLP Findings 2025) | Parallella försök + sekventiell felsökning + urval där modellen **genererar särskiljande indata och kör båda kandidaterna**. En 3B-modell slår GPT-4o-mini; R1-Distill-32B når 85,7 % på LiveCodeBench. Korta uppgifter, inte repo-nivå. | [Bevisat] |
| Stroebl, Kapoor, Narayanan 2024, "Inference Scaling fLaws" ([arXiv 2411.17501](https://arxiv.org/abs/2411.17501), ICLR 2026) | Med en ofullständig verifierare (enhetstester med låg täckning) ger fler försök ett **tak**: falska positiva filtreras inte bort. Svagare modeller når inte en stark modells noggrannhet med ett försök, hur mycket de än samplar. Det optimala antalet försök är ofta litet. Falska positiva försämrar också kodkvalitet (stil). | [Bevisat] (HumanEval/MBPP) |
| Agentless, Xia m.fl. 2024 ([arXiv 2407.01489](https://arxiv.org/abs/2407.01489)) | Enkel fast pipeline (lokalisering, reparation, patchvalidering) utan agentloop: 27,3 % (v1) och 32,0 % (v2) på SWE-bench Lite till 0,34 USD per ärende (v1), bäst bland öppna lösningar då. | [Bevisat] (2024) |
| Anthropic, Claude 4 ([news](https://www.anthropic.com/news/claude-4)) och Sonnet 4.5 ([news](https://www.anthropic.com/news/claude-sonnet-4-5)) | "High compute": flera försök, de som fäller repots **synliga** regressionstester sorteras bort, en intern poängmodell väljer. Opus 4: 72,5 % → 79,4 %. Sonnet 4: 72,7 % → 80,2 %. Sonnet 4.5: 82,0 %. Antal försök ej angivet. | [Företagsrapport] |

### 1.2 Slutsatser för Orqestra

1. **Urvalet begränsar vinsten, inte genereringen.** [Bevisat] Täckningen växer snabbt med N, men valet når bara en del
   av den (CodeMonkeys tappar ~12 p; röstning planar i Monkeys).
2. **N=2–5 med bra verifierare: +5 till +11 p** på SWE-bench-liknande uppgifter, mest när basmodellen lyckas ibland men
   inte alltid (Snell). [Sannolikt]
3. **Verifieraren ska kombinera körning och bedömning, i den ordningen:** släng det som inte bygger eller fäller tester,
   kör särskiljande prov, först därefter en LLM-domare. [Bevisat] (R2E-Gym, S*, Anthropic)
4. **Två familjer ökar täckningen mer än två byggen från samma** (komplementaritet). [Sannolikt] För Claude och Codex på
   Orqestras uppgifter: [Att testa].
5. **En körning med fler rundor mot körbar återkoppling är ofta billigare än N=2** och är redan Orqestras standardläge
   (huvudutvecklare, 80 varv). [Sannolikt]

**Regel (förslag):** N=2 bara när (i) ett hårt körbart filter finns, (ii) ett bygge misslyckas ofta (p ≈ 0,2–0,7) och
(iii) personen valt att betala ~2×. Annars ett bygge med starkaste modellen, körbara prov och en granskning med verktyg.

### 1.3 Räkneexempel: när lönar sig två byggen? [Hypotes, modell]

Anta att ett bygge lyckas med sannolikhet p, oberoende mellan byggen. Domaren väljer ett lyckat bygge med sannolikhet
q när exakt ett av två lyckas (q=0,5 är slump, q=1 perfekt).
P(lyckat efter best-of-2) = p² + 2p(1−p)·q.

| p (ett bygge) | q = 0,5 (slumpdomare) | q = 0,7 | q = 0,9 | q = 1,0 (perfekt filter) |
|---|---|---|---|---|
| 0,3 | 0,30 | 0,38 | 0,47 | 0,51 |
| 0,5 | 0,50 | 0,60 | 0,70 | 0,75 |
| 0,8 | 0,80 | 0,86 | 0,93 | 0,96 |

- Med q=0,5 ger N=2 **exakt ingenting** för dubbla kostnaden. Vinsten är linjär i (q−0,5).
- Kostnaden är ~2× bygge + domare. Lyftet per krona är bäst vid p ≈ 0,3–0,6 och q ≥ 0,8.
- Byggena är i praktiken **korrelerade** (samma prompt, samma svåra del), vilket sänker vinsten ytterligare. Olika
  familjer minskar korrelationen. [Sannolikt]
- Ett alternativ med samma kostnad: ett bygge + en förbättringsrunda mot körbara fel. Den lyfter p direkt om felen syns
  i prov. [Hypotes] Jämför de två i benchmarken (se "Vad som behöver testas").

### 1.4 Vad koden i `best-of.ts` gör, mot litteraturen [Bevisat: läst kod, commit `14edc094`]

`apps/desktop/src/main/team/best-of.ts`:

| Vad koden gör | Mot litteraturen |
|---|---|
| Två byggen från olika familjer, var för sig med verktyg (r. 17–22, 90–119) | Bra: maximerar mångfald |
| A/B slumpas, en ordning per domare (r. 348) | Positionsbias (avsnitt 3) tas inte bort |
| **Varje bygge poängsätts av den andra familjens domare, och poängen jämförs** (`from(x)`, r. 424–443) | Två domare har olika skalor; vinnaren kan avgöras av domarens stränghet. Båda domarna poängsätter båda byggena, så en rättvis jämförelse vore möjlig men används inte. [Bevisat: kod; effekten Att testa] |
| **Inget hårt filter:** `ready` kräver bara att bygget blev klart och ändrade filer (r. 359); domarens `runs: false` och appens kontroller (`passed`, r. 411) används bara när inget domslut finns (r. 446–451) | Ett bygge som inte startar kan vinna på snittpoäng. Litteraturen filtrerar på körbara prov **först**. [Bevisat: kod] |
| Totalen räknas i kod som snitt av 1–5-poäng (r. 214–220) | Bra att domaren inte skriver summan; men en trasig kärnfunktion vägs som en detalj |
| Förbättringsrunda på vinnaren med andra familjens förslag (r. 22, 453) | Stämmer med evaluator–optimizer och extern återkoppling |

**Förslag (inte beslut), mest nytta per rad kod först:** (1) hårt filter: ett bygge som inte startar eller vars bygge/test
fallerar när det andras går igenom förlorar direkt; (2) parvis preferens per domare i båda ordningarna, summera
rösterna, oavgjort avgörs av objektiva kontroller; (3) "körs och fungerar" som grind, inte snittpunkt; (4) logga båda
domarnas poäng och byggenas objektiva resultat så att benchmarken kan mäta q. [Sannolikt; effekten Att testa]

## 2. Evaluator–optimizer och självkorrigering

### 2.1 Vad källorna visar

| Källa | Resultat | Vilken återkoppling? | Märkning |
|---|---|---|---|
| Self-Refine, Madaan m.fl. 2023 ([arXiv 2303.17651](https://arxiv.org/abs/2303.17651), NeurIPS 2023) | Samma modell skriver, kritiserar och skriver om. I snitt ~20 p bättre på sju uppgifter (dialog, matematik m.m.) enligt människor och automatiska mått. GPT-3.5/GPT-4. | Egen kritik, ingen extern | [Bevisat], men se Huang och Kamoi: baslinjerna var svaga och uppgifterna ofta stilmässiga |
| Reflexion, Shinn m.fl. 2023 ([arXiv 2303.11366](https://arxiv.org/abs/2303.11366), NeurIPS 2023) | 91 % pass@1 på HumanEval mot GPT-4:s 80 %. Agenten reflekterar i text över återkoppling och sparar reflektionen i ett episodminne. | Körbara tester (egna) och miljösignal | [Bevisat] (2023, HumanEval) |
| Huang m.fl. 2023, "LLMs Cannot Self-Correct Reasoning Yet" ([arXiv 2310.01798](https://arxiv.org/abs/2310.01798), ICLR 2024) | **Utan extern återkoppling** har modellerna svårt att rätta sitt resonemang, och noggrannheten sjunker ibland efter självkorrigering. Tidigare vinster byggde på "oracle"-etiketter om rätt svar. | Ingen (intrinsisk) | [Bevisat] |
| Kamoi m.fl. 2024, "When Can LLMs Actually Correct Their Own Mistakes?" ([arXiv 2406.01297](https://arxiv.org/abs/2406.01297), TACL 12:1417–1440) | Översikt: inget arbete visar lyckad självkorrigering med återkoppling från promptade LLM:er i allmänna uppgifter. Det fungerar när **pålitlig extern återkoppling** finns, och med finjustering på stora data. Många studier jämför mot för svaga baslinjer. | Alla sorter | [Bevisat] (översikt) |
| CRITIC, Gou m.fl. 2023 ([arXiv 2305.11738](https://arxiv.org/abs/2305.11738), ICLR 2024) | Modellen kontrollerar sitt svar med verktyg (sökning, kodkörning) och rättar. Förbättrar QA, matematikprogram och toxicitet. Utan extern återkoppling: små vinster eller försämring. | Verktyg | [Bevisat] |
| Self-Debugging, Chen m.fl. 2023 ([arXiv 2304.05128](https://arxiv.org/abs/2304.05128), ICLR 2024) | Med enhetstester: upp till +12 p (TransCoder, MBPP). Utan tester (Spider): +2–3 p. Matchar eller slår baslinjer som genererar >10× fler kandidater. | Körning och tester | [Bevisat] |
| Olausson m.fl. 2023, "Is Self-Repair a Silver Bullet for Code Generation?" ([arXiv 2306.09896](https://arxiv.org/abs/2306.09896), ICLR 2024) | När kostnaden räknas in är vinsten av självreparation ofta liten, varierar mycket och saknas ibland. **Flaskhalsen är modellens förmåga att ge återkoppling på sin egen kod.** Återkoppling från en starkare modell ger större vinster, även där självreparation inte hjälper. Mänsklig återkoppling hjälper mest. | Tester + återkoppling från samma, starkare modell eller människa | [Bevisat] |
| SCoRe, Kumar m.fl. 2024 ([arXiv 2409.12917](https://arxiv.org/abs/2409.12917), ICLR 2025) | RL-tränad självkorrigering: +15,6 p (MATH) och +9,1 p (HumanEval) i självkorrigering för Gemini 1.0 Pro / 1.5 Flash. Kräver träning. | Tränad | [Bevisat], ej tillämpligt för Orqestra (ingen träning) |

### 2.2 Slutsatser för Orqestra

1. **Utan extern signal är självkorrigering svag eller skadlig.** [Bevisat] En arbetare som läser om sitt eget svar
   kostar tokens utan säker vinst (Orqestras gamla textsvarsläge, G1).
2. **Med körbar återkoppling fungerar den** (fel, testutfall, konsolfel, skärmbilder). [Bevisat] Fas 1 är därför rätt
   riktning; kvalitetsvinsten bör komma därifrån, inte från fler granskningslager. [Sannolikt]
3. **Annan granskare hjälper när den tillför information**: starkare modell [Bevisat] (Olausson); jämbördig annan familj
   [Att testa]. Granskaren ska köra, inte bara läsa (R2E-Gym: läsande domare går på stil). [Sannolikt]
4. **Stoppregel:** sluta när proven går igenom och granskaren inte hittar ett kontrollerbart fel, eller efter 1–2 rundor
   utan förbättring i proven. [Sannolikt]

## 3. LLM som domare: partiskhet och korsfamiljsgranskning

### 3.1 Vad källorna visar

| Källa | Resultat | Märkning |
|---|---|---|
| Zheng m.fl. 2023, MT-Bench ([arXiv 2306.05685](https://arxiv.org/abs/2306.05685), NeurIPS 2023 D&B) | GPT-4-domare stämmer med människor i över 80 % av fallen, samma nivå som människor sinsemellan. Dokumenterar positions-, längd- (verbosity) och självförstärkningsbias. Vissa går att mildra (byt ordning, räkna bara konsekventa domslut). | [Bevisat] (chatt, 2023) |
| Panickssery, Bowman, Feng 2024 ([arXiv 2404.13076](https://arxiv.org/abs/2404.13076), NeurIPS 2024) | Modeller känner igen sin egen text (>50 % utan träning; GPT-4 73,5 % enligt en källa, ej verifierad i fulltext). Styrkan i självpreferensen är linjärt korrelerad med självigenkänningen. Sammanfattningar, inte kod. | [Bevisat] |
| Wataoka m.fl. 2024 ([arXiv 2410.21819](https://arxiv.org/abs/2410.21819)) | Domare ger högre betyg åt text med lägre perplexitet (bekant text), oavsett vem som skrev den. Senare studier är oeniga om mekanismen. | [Bevisat] (mekanismen omstridd) |
| Verga m.fl. 2024, PoLL ([arXiv 2404.18796](https://arxiv.org/abs/2404.18796)) | En jury av tre mindre modeller från tre familjer matchar eller slår en stor domare, med mindre intern bias och mer än 7× lägre kostnad. Få uppställningar provade. | [Bevisat] (begränsat) |
| Kohli 2026, "Nine Judges, Two Effective Votes" ([arXiv 2605.29800](https://arxiv.org/abs/2605.29800)) | Nio frontdomare från sju familjer bär informationen från ~2,2 oberoende röster. Bästa enskilda domaren matchar eller slår hela panelen. Flaskhalsen är korrelerade fel, inte hur rösterna räknas. | [Bevisat] (en studie, 2026) |
| Awuni m.fl. 2026, "Who Judges Matters" ([arXiv 2609.17857](https://arxiv.org/abs/2609.17857)) | Efter korrigering för kandidatkvalitet: alla fyra familjer ger sin egen familj 3,4–8,4 p högre vinstandel. **55,4 % av AB/BA-paren byter vinnare när ordningen byts.** Panelens sammansättning ändrar 18,5 % av parvisa utfall. | [Bevisat] (en studie, 2026) |
| Han, Kim 2026, "Swapping the Judge Changes the Ranking" ([arXiv 2611.04090](https://arxiv.org/abs/2611.04090)) | Fem domare, tre leverantörer, 4 000 Chatbot Arena-dueller: median κ 0,22 mot människor per domslut. Rangordningen mot människor varierar med domaren (Kendall τ 0,17–0,89). | [Bevisat] (en förregistrerad studie) |
| Jiang m.fl. 2025, CodeJudgeBench ([arXiv 2507.10535](https://arxiv.org/abs/2507.10535), ACL 2026) | 26 domare på kodgenerering, reparation och testgenerering. **Resonerande (thinking) modeller är klart bättre domare**; icke-resonerande låg nära slump. Alla domare var instabila för ordning, variabelnamn och vilseledande kommentarer. Parvis jämförelse slår poäng per svar. Att vara bra på att skriva kod förutsäger inte att man är bra på att döma kod. | [Bevisat] |
| Zhuge m.fl. 2024, Agent-as-a-Judge ([arXiv 2410.10934](https://arxiv.org/abs/2410.10934), ICML 2025) | En agentdomare som inspekterar hela arbetet med verktyg stämde med tre experters konsensus i ~90 % av fallen mot ~70 % för en vanlig LLM-domare (DevAI, 55 utvecklingsuppgifter). ~97 % billigare och snabbare än experterna. | [Bevisat] (en studie) |

### 3.2 Slutsatser för Orqestra

1. **Korsfamiljsgranskning tar bort några procentenheter självpreferens** (3,4–8,4 p). [Bevisat] Skäl nog för att en
   familj inte dömer sitt eget bygge, som Orqestra redan gör. Inte skäl för fler domare (Nine Judges). [Sannolikt]
2. **Ordningsbias är större än familjebias.** [Bevisat] Döm i båda ordningarna och räkna bara konsekventa domslut; det
   kostar en domarfråga, inte ett bygge. [Sannolikt]
3. **Resonerande domare med verktyg, parvis jämförelse.** [Bevisat] Domaren i `best-of.ts` kör med `workCommands: true`
   och byggnivå (bra), men poängsätter per bygge och jämför över domare (avsnitt 1.4).
4. **Slöseri:** när ett objektivt prov redan avgör, för lätta uppgifter, när granskaren bara läser, och som tredje domare. [Sannolikt]
5. **Mät domaren innan domarpoäng blir mål** (κ 0,22 mot människor i Han & Kim): kalibrera mot objektiva prov och några
   blinda mänskliga bedömningar. [Att testa]

## 4. Modellval (routning), kaskader och banditer

### 4.1 Vad källorna visar

| Källa | Resultat | Märkning |
|---|---|---|
| FrugalGPT, Chen, Zaharia, Zou 2023 ([arXiv 2305.05176](https://arxiv.org/abs/2305.05176), TMLR 2024) | Kaskad: billig modell först, en poängfunktion avgör om svaret duger, annars nästa modell. Når GPT-4:s nivå med upp till 98 % lägre kostnad, eller ~4 p bättre till samma kostnad. 98 % är bästa datasetet; andra gav 73 % och 59 %. Korta klassificerings- och QA-uppgifter. | [Bevisat] (korta uppgifter) |
| Hybrid LLM, Ding m.fl. 2024 ([arXiv 2404.14618](https://arxiv.org/abs/2404.14618), ICLR 2024) | Router som förutsäger frågans svårighet: upp till 40 % färre anrop till den stora modellen utan (eller med ~1 %) kvalitetsförlust. | [Bevisat] |
| RouteLLM, Ong m.fl. 2024 ([arXiv 2406.18665](https://arxiv.org/abs/2406.18665), ICLR 2025) | Router tränad på mänskliga preferenser (Chatbot Arena) mellan en stark och en svag modell: mer än 2× lägre kostnad utan kvalitetsförlust på publika test. Generaliserar till nya modellpar. | [Bevisat] (chatt och korta test) |
| RouterBench, Hu m.fl. 2024 ([arXiv 2403.12031](https://arxiv.org/abs/2403.12031), ICML 2024 ws) | Standardbenchmark, 405 467 svar från 8 dataset. Detaljsiffror ej verifierade. | [Bevisat] (benchmark) |
| **LLMRouterBench**, 2026 ([arXiv 2601.07206](https://arxiv.org/abs/2601.07206), ACL Findings 2026) | 400 000+ fall, 21 dataset, 33 modeller, 10 routrar. **Många nya routrar, även kommersiella som OpenRouter, slår inte pålitligt den bästa enskilda modellen** och sänker inte kostnaden pålitligt utan kvalitetsförlust. Stort avstånd till en perfekt router (oracle). Modellerna kompletterar varandra starkt. Noggrant utvalda få modeller slår stora ensembler. | [Bevisat] (en stor studie, 2026) |
| Router-R1, Zhang, Feng, You 2025 ([arXiv 2506.09033](https://arxiv.org/abs/2506.09033), NeurIPS 2025) | En LLM som router i flera rundor, tränad med RL och en kostnadsbelöning. Slår >10 baslinjer på QA. Kräver RL-träning. | [Bevisat] (QA), ej tillämpligt nu |
| Kontextuella banditer: LinUCB för fleråriga interaktioner ([arXiv 2506.17670](https://arxiv.org/abs/2506.17670)), BaRP ([arXiv 2510.07429](https://arxiv.org/abs/2510.07429)), duellbanditer med Thompson sampling ([arXiv 2510.00841](https://arxiv.org/abs/2510.00841)), OrcaRouter (LinUCB med offline-uppvärmning, [arXiv 2605.30736](https://arxiv.org/abs/2605.30736)) | Routning som bandit: man ser bara utfallet för modellen man valde. LinUCB, Thompson sampling och ε-girig jämförs; offline-uppvärmning på prompter där alla modellers utfall är kända löser kallstarten. Inga av dem gäller repo-stora kodbyggen. | [Bevisat] (korta uppgifter) |

**Alla routningsstudier ovan gäller korta frågor** (QA, chatt, matematik), där varje fråga kostar cent och utfallet kan
mätas direkt. Ett Orqestra-bygge kostar kronor till hundratals kronor, tar minuter till timmar och har ett brusigt
utfall. [Sannolikt] Siffrorna om "2× billigare" går inte att föra över.

### 4.2 Vad Orqestras router gör i dag [Bevisat: läst kod, `apps/desktop/src/main/intelligent-routing.ts`]

- Väljer **den billigaste** modell och nivå som förväntas nå ett kvalitetskrav (r. 1–11). Kravet växer nu med
  svårigheten (fas 0, steg 3).
- Förväntad kvalitet = handskriven profil (`model-profiles.ts`) + tankenivåns tillägg (`EFFORT_QUALITY`, samma för alla
  modeller, r. 364) + `learned(stats)` (r. 428–436).
- `learned`: efter **3 verifierade utfall** flyttas skattningen med `(andel − 0,75) × 2`, inom −1,5 till +0,3.
  En punktskattning utan osäkerhet och utan utforskning.
- `RoutingTelemetry.profile` (r. 494–512) slår ihop utfall över **alla svårighetsnivåer** (`need`) för modell och
  uppgiftstyp. Data sparas lokalt per dator (r. 461–489).

**Brister mot litteraturen och statistiken:**

| Brist | Följd | Märkning |
|---|---|---|
| 3 utfall räcker för en straffpoäng på upp till −1,5 | En modell med verklig träffsäkerhet 0,7 får 0 eller 1 av 3 rätt i 22 % av fallen (binomial, beräknat) och straffas −0,83 till −1,5. Den väljs sedan sällan igen och får aldrig visa sig bättre. Min simulering: en girig regel med 3 uppvärmningsprov hamnar på fel modell för gott i 16–48 % av fallen beroende på hur stor skillnaden är. | [Bevisat: beräkning], effekten i appen [Att testa] |
| Ingen utforskning | Girig punktskattning låser sig (klassiskt bandit-resultat). | [Bevisat] (teori) |
| Utfall slås ihop över svårighet | En billig modell som mest fått lätta uppgifter får hög andel godkänt och kan väljas för svåra (Simpsons paradox). | [Bevisat: kod], effekten [Att testa] |
| "Verifierad" = test gick igenom eller **en granskare godkände** | Granskaren är en LLM-domare med de partiskheter som avsnitt 3 visar. Etiketten är brusig. | [Sannolikt] |
| Lokal data per dator | En person gör några byggen i veckan. Se minsta datamängd nedan: det konvergerar inte. | [Sannolikt] |
| Samma `EFFORT_QUALITY` för alla modeller | Tankenivåns nytta skiljer sig mellan modeller och uppgifter (avsnitt 5). | [Sannolikt] |

### 4.3 Minsta datamängd [Bevisat: standardstatistik; beräknat i `exp/L2/sim.py`]

Antal observationer **per modell och uppgiftsklass** för att skilja två lyckandefrekvenser åt (tvåsidigt α=0,05, styrka 0,8):

| Skillnad | Per modell |
|---|---|
| 0,5 mot 0,8 | 39 |
| 0,3 mot 0,6 | 42 |
| 0,5 mot 0,7 | 93 |
| 0,7 mot 0,8 | 294 |
| 0,6 mot 0,7 | 356 |

Simulering, Thompson sampling med Beta(1,1) över tre modeller med kostnadsstraff (1 500 upprepningar):

| Fall | 20 utfall | 50 utfall | 100 utfall |
|---|---|---|---|
| Liten skillnad i nytta (0,68 mot 0,65) | bästa modellen väljs i 46 % av de sista 10 valen | 51 % | 55 % |
| Stor skillnad i nytta (0,75 mot 0,55) | 62 % | 81 % | 90 % |

Girig regel (3 uppvärmningsprov per modell, som `learned`): slutar på rätt modell i 52–55 % (liten skillnad) och
80–84 % (stor skillnad), och lär sig inte mer av fler utfall när den väl låst sig. (Girigs uppvärmning räknas inte i dess
regret, så regret-siffrorna i skriptet gynnar den.)

**Slutsatser:**
1. Små skillnader (≤10 p) kräver hundratals byggen per klass. Det får en enskild användare aldrig ihop. [Bevisat]
2. Stora skillnader (≥25 p) syns efter ~40–50 utfall per modell och klass. [Bevisat]
3. Alltså: **lokal inlärning kan bara fånga grova fel** (en modell som inte fungerar alls på en dator, kvotgränser,
   autentisering). Verkliga kvalitetsprofiler måste komma från **benchmarken** och, med samtycke, **sammanslagen
   telemetri** från många användare (Commercial). [Sannolikt]

### 4.4 Hur en datadriven modellväljare bör börja (förslag)

Enklast först; gå vidare bara när föregående steg visat sig otillräckligt.

| Steg | Metod | Data | Märkning |
|---|---|---|---|
| 0 | Bästa enskilda modell per roll: starkast och hög nivå för plan, huvudbygge, domare; billigt bara för objektivt verifierbara småuppgifter | Ingen | [Sannolikt] (LLMRouterBench) |
| 1 | Empiriska profiler från benchmarken (lyckande, kostnad, tid per modell, nivå, uppgiftsklass; Wilson-intervall) | 8 uppgifter × 3–5 upprepningar | [Att testa] |
| 2 | Reserv vid kvot, fel och timeout (avsnitt 6); här är lokal data användbar direkt | Lokalt | [Sannolikt] |
| 3 | Thompson sampling med prior från steg 1, 3–5 grova klasser, belöning = objektivt utfall − λ·kostnad | ≥40–50 utfall per klass och modell, sammanslaget | [Hypotes] |
| 4 | LinUCB eller tränad router | Tusentals utfall | [Hypotes], inte nu |

**Små förbättringar av `learned` (förslag):** Beta-posterior med profilen som prior (~10 pseudo-observationer) i stället
för punktskattning; utfall per `need`; bara objektiva utfall som full kvalitetssignal, granskarens godkännande svagare. [Sannolikt]

## 5. Tankenivå (reasoning effort) och överdrivet tänkande

### 5.1 Vad källorna visar

| Källa | Innehåll | Märkning |
|---|---|---|
| Anthropic, Effort ([docs](https://platform.claude.com/docs/en/build-with-claude/effort)) och adaptive thinking ([docs](https://platform.claude.com/docs/en/build-with-claude/adaptive-thinking)) | `effort` ersätter `budget_tokens` och kombineras med `thinking: {type: "adaptive"}`. På låga nivåer kan modellen hoppa över tänkandet för enkla frågor; på high och uppåt tänker den nästan alltid djupt. Standardnivån skiljer sig per modell (high för de flesta; Opus 5.6 och Sonnet 5.6 rekommenderar att börja på medium). Äldre Opus 4.7/4.8: börja på xhigh för kod och agentarbete. **max**: stor extra kostnad för små vinster, kan ge överdrivet tänkande. | [Företagsrapport] (dokumentation; uppgifter via söksammanfattning, sidorna ej öppnade) |
| OpenAI, Reasoning models ([guide](https://developers.openai.com/api/docs/guides/reasoning)) och Codex prompting guide ([cookbook](https://developers.openai.com/cookbook/examples/gpt-5/codex_prompting_guide)) | Tillåtna nivåer beror på modell (none/minimal–xhigh/max). Standard medium. Codex: medium som allroundnivå; high eller xhigh för de svåraste uppgifterna; **xhigh bara när egna eval visar tydlig nytta**. GPT-5.5-guiden: högre nivå är inte automatiskt bättre, många arbetsflöden klarar sig med low. | [Företagsrapport] |
| Cuadron m.fl. 2025, "The Danger of Overthinking" ([arXiv 2502.08235](https://arxiv.org/abs/2502.08235)) | 4 018 banor på SWE-bench Verified (OpenHands). Högre överdrivet-tänkande-poäng går ihop med sämre resultat; resonerande modeller överdriver mer. Att välja lösningen med lägst poäng gav ~30 % bättre resultat och 43 % lägre kostnad (enligt projektsidan, ej verifierat i fulltext). | [Bevisat] (korrelation), urvalssiffran ej verifierad |
| Gema m.fl. 2025, "Inverse Scaling in Test-Time Compute" ([arXiv 2507.14417](https://arxiv.org/abs/2507.14417), TMLR) | Konstruerade uppgifter där längre resonemang sänker noggrannheten: distraktorer, falska samband, tunga deduktioner. Claude distraheras mer av irrelevant information; o-serien överanpassar till formuleringen. | [Bevisat] (konstruerade uppgifter, ej kodbyggen) |
| Snell m.fl. 2024 (avsnitt 1) | Optimal mängd beräkning beror på frågans svårighet; lätta frågor vinner på lite, svåra på mer. | [Bevisat] (matematik) |

### 5.2 Slutsatser för Orqestra

1. **Högre nivå är inte gratis kvalitet.** Leverantörerna säger att xhigh och max ska motiveras med egna mätningar.
   High/XHigh för planen (beslut 3) är rimligt; "xhigh överallt" är inte belagt. [Företagsrapport/Sannolikt]
2. **`EFFORT_QUALITY` (+0,2/+0,32/+0,4) och `EFFORT_OUTPUT` (×3,5/×6/×9) är gissningar**, samma för alla modeller.
   Ersätt med benchmarkdata. [Bevisat: kod; Att testa]
3. **I agentloopen slår agerande långt resonerande** (Cuadron). Startpunkt: medium–high för byggaren, high–xhigh för plan
   och domare. [Hypotes]
4. **Adaptivt tänkande är leverantörens egen router:** sätt en nivå per roll och låt modellen fördela. Mindre routerlogik. [Sannolikt]
5. **Tankenivå drar kvot;** ett kvotstopp mitt i ett bygge är en större kvalitetsrisk än en lägre nivå. [Sannolikt]

## 6. Återhämtning: omförsök, reserv mellan leverantörer, kvoter och checkpoints (kort)

| Källa | Innehåll | Märkning |
|---|---|---|
| Anthropic, "How we built our multi-agent research system" ([engineering](https://www.anthropic.com/engineering/multi-agent-research-system)) | Agenter har tillstånd över många verktygsanrop; små fel kan bli katastrofala. Att starta om från början är dyrt och frustrerande, så systemet **återupptar där agenten var** när felet inträffade. "Rainbow deployments" eftersom agenter kan vara mitt i en körning vid en uppdatering. Detaljer om checkpoints anges inte. | [Företagsrapport] |
| LangGraph, Durable execution ([docs](https://docs.langchain.com/oss/python/langgraph/durable-execution)) | Checkpoint vid varje steggräns, nyckel `thread_id`; vid fel i ett steg sparas de andra nodernas skrivningar ("pending writes") så att de inte körs om. Sidoeffekter ska kapslas så att ett omförsök ger samma effekt. Lägen från "exit" till "sync". | [Företagsrapport] (dokumentation) |
| Anthropic API, Errors och Rate limits ([errors](https://platform.claude.com/docs/en/api/errors), [rate limits](https://docs.anthropic.com/en/api/rate-limits)) | 529 = tillfällig överlast, försök igen. 429 = hastighetsgräns med `retry-after`; **429 för utgiftstak har ingen `retry-after` och lyckas inte vid omförsök**. SDK:n gör omförsök med exponentiell väntan 0,5–8 s. Plötsliga ökningar kan ge 429 även under gränsen. | [Företagsrapport] (dokumentation) |

**Slutsatser för Orqestra:**
1. **Skilj tillfälliga fel (529, 429 med `retry-after`: vänta, samma modell) från slutgiltiga** (utgiftstak, kvot,
   utloggning: byt eller pausa). Orqestra har redan skälen i `team/recovery.ts` och väntan i `providers/limits-store.ts`. [Bevisat: kod]
2. **Byte mitt i ett bygge kräver en överlämning** med plan, gjort, provat och fallerat, alltså en checkpoint.
   Kvaliteten efter byte: [Att testa].
3. **Checkpoint per avslutad uppgift räcker** (steggränser som LangGraph). Max quality kan inte återupptas efter
   omstart (känt). [Bevisat: dokument]
4. **Kvot är en kvalitetsfråga:** routerns kvotfaktor (`1 + (100 − kvar)/25`) är en rimlig men omätt heuristik. Bättre
   att välja lägre nivå från början än att slå i taket mitt i. [Hypotes]

## 7. Svar på frågorna för Orqestra (kort; belägg i avsnitt 1–6)

| Fråga | Svar |
|---|---|
| När lönar sig best-of-N mot en bättre körning med fler rundor? | N=2 när p ≈ 0,3–0,6, byggena är olika (två familjer) och q ≥ 0,8: ungefär +10–20 p för ~2,1× [Hypotes, modell]; litteraturen +5–11 p [Bevisat/Företagsrapport]. En körning med fler rundor när felen syns i körbara prov [Bevisat]. Max quality = tillval för svåra och viktiga byggen, med hårt filter först [Sannolikt]. |
| Hur stark måste domaren vara? | Vinsten ∝ (q − 0,5). Resonerande modell, med verktyg, i båda ordningarna, parvis [Bevisat]. Objektiva prov först [Bevisat]. Under q ≈ 0,7 är Max quality inte värt priset [Att testa]. |
| Hjälper korsfamiljsgranskning, och när är den slöseri? | Ja, måttligt: 3–8 p självpreferens bort, andra fel [Bevisat]; starkare granskare hjälper tydligt [Bevisat]; jämbördig annan familj på kodbyggen [Att testa]. Slöseri när prov redan avgör, för lätta uppgifter, när granskaren bara läser, och som tredje domare [Sannolikt]. |
| När hjälper självkorrigering? | Utan extern signal: litet eller negativt [Bevisat]. Med tester och felmeddelanden: tydligt [Bevisat]. Sluta efter 1–2 rundor utan förbättring i proven [Sannolikt]. |
| Hur börjar en datadriven modellväljare? Minsta data? | Bästa enskilda modell per roll → empiriska profiler från benchmarken → Beta-posterior lokalt för grova fel → Thompson sampling på sammanslagen data. ≥40–50 utfall per modell och klass för ≥25 p skillnad; 300+ för ≤10 p [Bevisat: statistik]. |

## 8. Evidensgraderad tabell över hävstänger

Kostnad är relativ ett bygge med en stark modell (1×). "Evidens": A = kontrollerade experiment i granskad forskning,
flera oberoende; B = en granskad studie eller företagsrapport med tydlig metod; C = slutsats ur flera källor eller
modell; D = hypotes.

| Hävstång | Förväntad effekt | Kostnad | Förutsättning | Evidens | Källa |
|---|---|---|---|---|---|
| Agent med verktyg som kör, läser fel och rättar (extern återkoppling) | Stor; den största enskilda kvalitetshöjningen mot textsvar i ett varv | 1–2× tokens mot ett varv | Sandlåda, körbart startkommando | A | Self-Debugging, Reflexion, CRITIC, Kamoi |
| Starkaste modellen för plan och huvudbygge (inte billigaste som "räcker") | Stor för svåra byggen | 1–3× per anrop, färre omtag | Kvot eller budget | B | LLMRouterBench (bästa enskilda modell svår att slå); Snell (små modeller vinner bara där de redan lyckas ibland) |
| Hårt körbart filter före varje val (startar, inga konsolfel, interaktionsprov) | Medel–stor; tar bort falska vinnare | Låg (sekunder–minuter) | Definierat startkommando | A | Anthropic high compute, R2E-Gym, CodeMonkeys, Stroebl |
| Best-of-2 från två familjer + domare | +5–11 p (litteratur, N=2–5), bara med bra urval | ~2,1× | q ≥ 0,8, p ≈ 0,3–0,6 | B | OpenHands, Anthropic, SWE-Gym, CodeMonkeys |
| Domare i båda ordningarna, parvis preferens inom samma domare | Höjer q; ordningsbias är den största biasen | +1 domarfråga | Domaren har verktyg | A | MT-Bench, CodeJudgeBench, Who Judges Matters |
| Resonerande domare med verktyg (kör produkten) | ~90 % mot ~70 % överensstämmelse med experter | Domaranrop med verktyg | Sandlåda | B | Agent-as-a-Judge, CodeJudgeBench |
| Korsfamiljsgranskning (en granskare) | Liten–medel; tar bort 3–8 p självpreferens, andra fel | +1 granskning | Två familjer tillgängliga | B | Panickssery, Who Judges Matters, Olausson (starkare granskare) |
| Fler domare i panel (≥3) | Liten; ~2 effektiva röster av 9 | +N domaranrop | – | B | Nine Judges, PoLL (billigare små domare) |
| Självkritik utan extern signal | Ingen till negativ | +1 runda | – | A | Huang, Kamoi, CRITIC |
| Högsta tankenivå (xhigh/max) överallt | Osäker; kan försämra i agentloopar | 2–9× utdata-tokens, kvot | Egna mätningar | B | Leverantörsdokumentation, Cuadron, Gema |
| Adaptivt tänkande + en nivå per roll | Samma kvalitet med mindre routerlogik | Neutral | Modellstöd | C | Anthropic och OpenAI dokumentation |
| Lärd router / kaskad för kodbyggen | Okänd för långa byggen; slår ofta inte bästa enskilda modell | Utvecklingstid, data | Tusentals utfall | B (korta uppgifter) / D (byggen) | FrugalGPT, RouteLLM, LLMRouterBench |
| Thompson sampling med informativa prior | Fångar stora skillnader efter ~40–50 utfall per klass | Låg kod | Sammanslagen telemetri | C | Standardteori, egen simulering |
| Beta-posterior i stället för `learned` (3 utfall → −1,5) | Färre felaktiga låsningar | Mycket låg | – | C | Egen beräkning (binomial), kod |
| Återuppta vid steggräns, skilj tillfälliga från slutgiltiga fel | Färre förlorade byggen | Låg–medel | Checkpoints | B | Anthropic multi-agent, LangGraph, API-dokumentation |

## Viktigaste slutsatser (max 10 punkter)

1. **Extern, körbar återkoppling är den största hävstången;** självkorrigering utan den ger inget. Huvudutvecklaren med
   verktyg (fas 1) är rätt kärna. [Bevisat]
2. **Best-of-N begränsas av urvalet.** En slumpdomare ger noll vinst för dubbel kostnad; litteraturens +5–11 p kräver
   verifierare som kombinerar körning och bedömning. [Bevisat]
3. **`best-of.ts` jämför poäng från två olika domare och saknar hårt körbart filter före domaren.** Rättas med lite kod:
   filter först, parvis preferens i båda ordningarna. [Bevisat: kod; effekten Att testa]
4. **Ordningsbias är större än familjebias** hos LLM-domare (55 % byter vinnare med ordningen mot 3–8 p familjelyft). [Bevisat, 2026]
5. **Korsfamiljsgranskning är värd en granskare med verktyg, inte en panel** (nio domare ≈ två effektiva röster). [Bevisat]
6. **Lärda routrar slår sällan bästa enskilda modell,** och routningsforskningen gäller korta frågor. Starkaste modellen
   för plan, bygge och domare; billigt bara där utfallet verifieras objektivt. [Bevisat/Sannolikt]
7. **`learned` är statistiskt för tunn:** tre utfall kan ge −1,5, ingen utforskning, utfall slås ihop över svårighet.
   En modell med p=0,7 straffas i 22 % av fallen. [Bevisat: kod och beräkning]
8. **Minsta data:** ≥40–50 utfall per modell och klass för grova skillnader, hundratals för små. Profiler måste komma
   från benchmarken och sammanslagen telemetri, inte en användares dator. [Bevisat: statistik]
9. **Högsta tankenivå är inte belagd som bättre för agentbyggen;** `EFFORT_QUALITY` är en gissning. [Företagsrapport/Bevisat]
10. **Minsta komplexitet som litteraturen stöder:** stark huvudutvecklare med verktyg, hårda körbara prov, en
    korsfamiljsgranskare med verktyg, Max quality som tillval. [Sannolikt]

## Vad som behöver testas

- **Domarens q:** i benchmarken, hur ofta väljer Max quality-domaren det bygge som klarar flest dolda Playwright-prov?
  Med dagens jämförelse över domare och med parvis jämförelse i båda ordningarna. Inga riktiga körningar utan Philips ja.
- **Best-of-2 mot ett bygge + en förbättringsrunda till samma kostnad** (racingprompten och 2–3 andra uppgifter).
- **Korrelation mellan Claude- och Codex-byggen:** misslyckas de på samma uppgifter? Det avgör värdet av två familjer.
- **Tankenivå per roll:** medium mot high mot xhigh för byggaren, high mot xhigh för planen; kvalitet, tokens, tid och kvotstopp.
- **Korsfamiljsgranskare mot samma familj** med verktyg: hittar den fler verifierbara fel?
- **Simpsons paradox i telemetrin:** efter några veckors användning, skiljer sig andelen godkänt per svårighet?
- **Beta-posterior mot `learned`** i en simulering med fakes (ingen riktig AI): hur ofta låser sig routern på fel modell?
- **Byte av leverantör mitt i ett bygge:** kvaliteten efter överlämning med checkpoint.

## Osäkerheter

- **Fulltext ej läst.** `arxiv.org` och `proceedings.mlr.press` var blockerade; siffrorna kommer ur sökutdrag av abstrakt
  och konferenssidor. Siffror som bara finns i tabeller (t.ex. antal försök i SWE-Gyms best@k, Anthropics N) är ej verifierade.
- **Överföring:** nästan all forskning gäller SWE-bench (buggfixar i Python-repon), HumanEval eller korta frågor. Orqestras
  uppgifter är nya produkter från en prompt, ofta med grafik. Effektstorlekarna kan skilja sig mycket.
- **Studier från 2026** (Nine Judges, Who Judges Matters, Swapping the Judge, LLMRouterBench) är enskilda och delvis
  inte replikerade.
- **Företagsrapporter** (OpenHands, Anthropic high compute) saknar full metod (antal försök, poängmodell).
- **Räkneexemplet** antar oberoende byggen; verkliga byggen är korrelerade, så vinsten är troligen mindre.
- **Simuleringen** är en leksaksmodell (tre modeller, fast kostnad, Bernoulli-utfall). Skript:
  `/tmp/claude-0/s/154889724194/scratchpad/exp/L2/sim.py` och `sim2.py`.
- **Modellversioner ändras snabbt;** slutsatser om specifika modeller (t.ex. att resonerande domare är bättre) kan
  ändras med nästa generation. Dokumentationen om effort gäller modeller fram till slutet av 2026.
