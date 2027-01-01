# B1: Benchmarkmetodik och ett datadrivet Orqestra

Forskningsagent B1, nattlig studie 2027-01-01. Gren Philip, commit 14edc094. Underlag, inte beslut.
Märkning: [Bevisat], [Företagsrapport], [Marknadsföring], [Sannolikt], [Hypotes], [Att testa].

## 0. Kort sammanfattning

- Benchmarkens skelett är bra (blind parvis jämförelse i båda ordningar, Bradley–Terry, fakes, ärlig takhantering), men
  den kan i dag **inte** visa att Orqestra är bättre: padel-uppgiften hade tak (alla 27 byggen 100 %), 6 av 8 nya
  uppgifter saknar dolda funktionstester, domarna är samma modeller som armarna, och framgångskriteriet ger "pass" i
  7–16 % av rundorna även när alla armar är lika bra (simulerat).
- 10 procentenheters skillnad kräver 150–400 oberoende observationer. Realistiskt mål: **20–24 uppgifter × 3 körningar**,
  parat, analys per uppgift; då syns stora skillnader (preferens ≥ 65–70 %), inte små.
- Första ablationen: **korsfamiljsgranskning**. Den mångdubblar avvisningarna (26 av 88 mot 1 av 91) och hängde ihop med
  fastnade byggen, utan mätbar kvalitetsvinst (tak).
- Datadrivet: dagens inlärning (`learned()`) lär sig mest hur snäll granskaren är. Enklast med värde: en rad per körning
  lokalt, tabeller, och Beta-profiler på **oberoende** signaler. Banditer först vid stor volym och opt-in.

> **Om källorna.** arxiv.org, metr.org och de flesta forskningssajter var blockerade i molnmiljöns nätverk i natt
> (`ENOTFOUND`). Siffror från forskning är därför kontrollerade mot sökmotorns utdrag av källan (titel, författare,
> abstrakt och huvudsiffror), inte mot fulltexten. Det står "(utdrag)" vid sådana. Inget är citerat ur minnet.

## 1. Nuläge: vår benchmark, läst i koden

Källa: `benchmarks/orqestra-vs-claude-code/` (README.md, KORNING.md, `suite/config.json`, `suite/tasks/*.json`,
`lib/stats.mjs`, `lib/judging.mjs`, `judges/`, `grader/product/`, `run-suite.mjs`) och `apps/desktop/src/main/team/bench*.ts`.

### 1.1 Vad som redan är bra [Bevisat: läst i koden]

Samma prompt, tom mapp och tidstak för alla armar, varvade och roterade (`suitePlan`); dold graderare som kopieras in
först efteråt; fakes för hela kedjan (MOCK-märkt); Orqestra körs via appens egen kod från Managern (`team/bench.ts`);
parvis jämförelse i båda ordningar med lottad ordning och neutrala filnamn (`judgePair`, `blindCopy`); Wilson,
Bradley–Terry, bootstrap över uppgifter, Pareto (`lib/stats.mjs`); körningar som stoppas av användningstaket räknas
inte (`_limited/`); `history.jsonl` med commit, CLI-versioner och modeller; rapporten säger "insufficient data".

### 1.2 Brister, i ordning efter hur mycket de kan vilseleda

| # | Brist | Följd | Märkning |
|---|---|---|---|
| 1 | **Takeffekt.** Padel-uppgiften: alla 27 byggen i tre rundor klarade 100 % av de dolda testerna (results/2026-12-10*). | Uppgiften kan inte skilja armarna åt i kvalitet; bara tid och kostnad skiljde (Claude Code snabbast och billigast i alla tre rundorna). | [Bevisat: egna resultat] |
| 2 | **Inga dolda funktionstester för 6 av 8 nya uppgifter** (racing, plattform, SaaS, sajt, data-viz, dokument). Bara `library` och `change-medium` har dolda tester. Resten bedöms av en generisk sond (startar, inte blank, svarar på tangenter, fps) plus LLM-domare som bara ser 3 skärmbilder + 6 bildrutor. | "Inloggning", "data sparas mellan omstarter", "sökning", "validering" kontrolleras aldrig av kod. Kvalitetsmåttet blir i praktiken domarens intryck av bilder. | [Bevisat: läst i koden] |
| 3 | **Domarna är samma modeller som armarna** (Claude Opus 5.5 och GPT-6.3 Astra i `config.json`, samma som `claude`- och `codex`-armen, och som Orqestra använder). | Självpreferens är visad i forskning (avsnitt 2) och kan gynna armen vars modell dömer. Att båda familjerna dömer tar inte bort det när Orqestra-armen blandar båda familjerna. | [Sannolikt] |
| 4 | **Framgångskriteriet är för optimistiskt.** Parningen `all` gör 9 par av 3+3 körningar och Wilson räknar dem som 9 oberoende försök; det bästa ensamma spåret väljs ur samma data; två Orqestra-spår testas utan korrektion. | Min simulering (avsnitt 4.3): med **lika bra** spår säger kriteriet "pass" i 6,6–15,7 % av rundorna, mot avsedda ≈2,5 %. Rapporten varnar själv ("read the intervals as optimistic"), men kriteriet räknar ändå så. | [Bevisat: simulering i `exp/B1/sim.mjs`] |
| 5 | **Ingen stabilitetsmätning (pass^k).** Upprepningar används bara för medelvärden. | Vi vet inte hur ofta Orqestra misslyckas helt, vilket är det användaren märker (runda "after": 2 av 3 Orqestra-byggen med två leverantörer stoppade eller fastnade). | [Bevisat] |
| 6 | **Inga ablationer.** Armarna är hela system. | Vi kan inte säga vilken komponent som ger effekt eller kostar. Enda ablationsliknande jämförelsen är B mot C (en eller två leverantörer) i den gamla benchmarken. | [Bevisat] |
| 7 | **Ingen mänsklig bedömning**, och LLM-domarna är inte kalibrerade mot människor. | Vi vet inte om domarnas val stämmer med Philips, Edwins eller kunders. | [Bevisat] |
| 8 | **Orqestras kostnad är en uppskattning** (cache-skrivningar okända, Codex-token utan pris, intervall låg–hög), Claude Codes är rapporterad. | Kostnadskvoten i kriteriet (≤1,2×) jämför olika sorters tal. | [Bevisat: `estimateCostRange`] |
| 9 | **Bara engångsprompter.** Inga uppföljande prompter, inga ändringar i stora kodbaser (change-medium är ett litet startprojekt). | Orqestras tänkta fördelar (projektminne, övertagande, långa projekt) mäts inte alls. | [Bevisat] |
| 10 | **Domarens underlag kan avslöja armen.** För icke-visuella sorter ser domaren fillistan och filernas början; Orqestra-byggen kan innehålla planer, handoff-filer eller `AGENTS.md`-liknande spår. | Blindningen är inte prövad. | [Hypotes] [Att testa: låt en domare gissa armen] |
| 11 | **Antalet domaranrop växer kvadratiskt** med parningen `all`: fullprogrammet ger 8 uppgifter × 6 spårpar × 25 par × 2 ordningar × 2 domare = 4 800 anrop med bilder. `matched` ger 960. | Bedömningen kan kosta mer prenumeration än byggena för små uppgifter. | [Bevisat: räknat ur koden] |

En iakttagelse till, som är viktig för område B: i padel-rundorna avvisade **korsfamiljsgranskning** (arm B, där den
andra leverantören granskar) 1 av 21, 14 av 36 och 11 av 31 leveranser i de tre rundorna, medan arm C (Claude granskar
Claude) avvisade 0 av 24, 1 av 38 och 0 av 29. De dolda testerna var 100 % i alla armar, och arm B stoppade eller
fastnade i 2 av 3 respektive 1 av 3 byggen i de två senare rundorna (C: 0). Det visar att
korsfamiljsgranskning **ändrar beteendet kraftigt**, men inte att den **höjer kvaliteten**: utfallsmåttet hade tak.
[Bevisat: egna resultat, n = 3 per arm] Det är den viktigaste ablationen att göra (avsnitt 5).

## 2. Etablerad praxis: vad vi bör låna

| Källa | Vad den visar | Vad vi lånar | Märkning |
|---|---|---|---|
| SWE-bench Verified, OpenAI, aug 2024 — https://openai.com/index/introducing-swe-bench-verified/ | 93 utvecklare granskade 1 699 uppgifter; 500 behölls. Orsaker till bortfall: otydlig uppgift, tester som underkänner korrekta lösningar, svår miljö. (utdrag) | **Validera varje uppgift och varje dolt test** med en referenslösning och en trasig lösning innan den används (vi gör det redan för library/medium). | [Företagsrapport] |
| SWE-bench Pro, Scale AI, sep 2025 — https://arxiv.org/abs/2509.16941, https://scale.com/blog/swe-bench-pro | 1 865 uppgifter, 41 repon; publik (731), dold (858), kommersiell (276) del. Copyleft och privata kodbaser mot kontaminering. Toppmodeller ≈23 % mot långt högre på Verified. (utdrag) | En **dold del av uppgifterna** som aldrig publiceras; uppgifter i kodbaser modellerna inte sett. Att copyleft skyddar är ett resonemang, inte mätt. | [Bevisat: storlek] [Hypotes: skyddet] |
| The SWE-Bench Illusion, Liang m.fl. (Purdue/Microsoft), 2025 — https://arxiv.org/abs/2506.12286 | Modeller pekar ut rätt fil i upp till 76 % av fallen med bara ärendetexten; lägre i repon utanför SWE-bench. Tolkat som minne. (utdrag) | **Kontaminering är verklig** för publika uppgifter; våra egna frysta prompter ska hållas privata och bytas ut. | [Bevisat, förtryck] |
| Terminal-Bench 2.0, nov 2025 — https://www.tbench.ai/news/announcement-2-0, https://arxiv.org/abs/2601.11868 | 89 uppgifter, var och en verifierad av tre personer; toppagenter < 65 %. Harbor-ramverket kör Claude Code, Codex CLI, OpenHands i containrar. (utdrag) | Uppgifter i **container med egna test**, samma harness för alla agenter; hellre få svåra verifierade uppgifter än många lätta. | [Bevisat] |
| Chatbot Arena, Chiang m.fl., ICML 2024 — https://arxiv.org/abs/2403.04132 | Anonyma parvisa röster (240 000 röster), rangordning med Bradley–Terry, konfidensintervall. (utdrag) | Vi har redan BT; lägg till **"båda dåliga"** och bootstrap-intervall på BT. | [Bevisat] |
| WebDev Arena, LMArena, dec 2024/2025 — https://news.lmarena.ai/webdev-arena | Två modeller bygger samma webbapp, människor röstar, BT; 26 % oavgjort. (utdrag) | Närmast vår uppgiftstyp: **mänsklig parvis röst på körbara appar**, inte på skärmbilder. | [Företagsrapport] |
| The Leaderboard Illusion, 2025 — https://arxiv.org/abs/2504.20879 | Privat testning av många varianter och selektiv publicering snedvrider Arena (t.ex. 27 privata Llama-4-varianter). (utdrag) | **Förregistrera** armar och analys; rapportera alla rundor, även de dåliga. Vi får inte trimma Orqestra på benchmarkens uppgifter. | [Bevisat, förtryck] |
| METR, tidshorisont, Kwa m.fl., mars 2025 — https://arxiv.org/abs/2503.14499 | 170 uppgifter med mänsklig tidsåtgång; logistisk kurva ger tiden där agenten lyckas i 50 %; fördubbling ≈ 7 mån. (utdrag) | **Ange uppgiftens längd i mänsklig tid** och rapportera framgång mot längd. Orqestras tes (team vinner på långa uppgifter) blir då en kurva som kan testas. | [Bevisat] |
| METR RCT, juli 2025 — https://metr.org/blog/2025-07-10-early-2025-ai-experienced-os-dev-study/ | 16 erfarna utvecklare, 246 uppgifter slumpade med/utan AI: 19 % **långsammare** med AI, trots att de trodde sig 20 % snabbare. (utdrag) | **Upplevd nytta ≠ uppmätt nytta.** Mät tid och ingripanden, lita inte på intryck (även Philips). | [Bevisat, ett RCT] |
| Commit0, Zhao m.fl., ICLR 2025 — https://arxiv.org/abs/2412.01769 | Bygga ett bibliotek från specifikation och stubbar; bara enhetstester avgör; lite: 16 bibliotek, o1-preview 21 %. Återkoppling från tester höjer. (utdrag) | "Från noll"-uppgifter med **stora dolda testsviter** ger kontinuerligt mått utan tak. | [Bevisat] |
| Aider polyglot, dec 2024 — https://aider.chat/2024/12/21/polyglot.html | 225 svåra Exercism-uppgifter i 6 språk, valda så att få toppmodeller klarade dem. (utdrag) | **Välj uppgifter efter svårighet** så att ingen arm når taket (vår padel-uppgift gjorde det). | [Företagsrapport] |
| τ-bench, Yao m.fl., ICLR 2025 — https://arxiv.org/abs/2406.12045 | pass^k = sannolikheten att alla k försök lyckas; gpt-4o ≈ 61 % pass^1 men ≈ 25 % pass^8 i retail. (utdrag) | **pass^k** som stabilitetsmått; det användaren märker är att det fungerar *varje gång*. | [Bevisat] |
| Miller, Adding Error Bars to Evals (Anthropic), nov 2024 — https://arxiv.org/abs/2411.00640 | Uppgifter som urval ur en population; **parvisa skillnader per uppgift**; klustrade standardfel när frågor hänger ihop; styrkeanalys före. (utdrag; klusterformlerna ej verifierade) | Analysera på **uppgiftsnivå, parat**, och räkna styrka innan körning. | [Bevisat] |
| Anthropic, Demystifying evals for AI agents, 2026 — https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents | Kodbaserade, modellbaserade och mänskliga bedömare kombineras; modelldomare ska kalibreras mot människor; läs transkript. (utdrag; pass^k-definitionerna kommer från sekundärkällor) | Tre lager av bedömning; kalibrera domare; läs transkript när domare och tester är oense. | [Företagsrapport] |
| Zheng m.fl., Judging LLM-as-a-Judge, NeurIPS 2023 — https://arxiv.org/abs/2306.05685 | GPT-4-domare ≈ 80 % överens med människor (som människor sinsemellan); visar positions-, längd- och självförhöjningsbias. (utdrag) | Domare duger för grovsortering, inte som enda sanning. | [Bevisat] |
| Wang m.fl., LLMs are not Fair Evaluators, ACL 2024 — https://arxiv.org/abs/2305.17926 | Domslut byter sida när ordningen byts. Botemedel: båda ordningarna (BPC), motivering före dom (MEC), människa vid oenighet. (utdrag) | Vi gör BPC. Lägg till **motivering före dom** och **människa när ordningarna är oense**. | [Bevisat] |
| Panickssery m.fl., NeurIPS 2024 — https://arxiv.org/abs/2404.13076 | Modeller känner igen och föredrar egna texter; styrkan i preferensen följer förmågan att känna igen sig själv. (utdrag) | **Domare från en tredje familj** (t.ex. Gemini) eller panel, och mät självpreferens direkt. | [Bevisat] |
| Dubois m.fl., Length-Controlled AlpacaEval, 2024 — https://arxiv.org/abs/2404.04475 | Längdkontroll (regression på längdskillnad) höjer korrelationen med Arena från 0,94 till 0,98. (utdrag) | **Kontrollera för storlek** (rader kod, antal funktioner) i domarnas utslag; Orqestra skrev 40–60 % fler rader än Claude Code. | [Bevisat] |
| Verga m.fl., Replacing Judges with Juries (Cohere), 2024 — https://arxiv.org/abs/2404.18796 | Panel av tre mindre domare från olika familjer slog en stor domare, med mindre egenbias och >7× lägre kostnad. (utdrag) | **Jury av tre familjer**, inte två. | [Företagsrapport/forskning] |
| Agent-as-a-Judge, Zhuge m.fl., ICML 2025 — https://arxiv.org/abs/2410.10934 | En agent som får köra och läsa projektet var ≈90 % överens med experter mot ≈70 % för LLM-domare (55 uppgifter, DevAI). (utdrag; liten studie) | Låt domaren **använda produkten** (Playwright-agent), inte bara se bilder. | [Bevisat, litet] |
| ArtifactsBench (Tencent), 2025 — https://arxiv.org/abs/2507.04952 | 1 825 visuella uppgifter; multimodal domare med checklista per uppgift och tidsserie av skärmbilder; >90 % överens med experter, 94,4 % rangöverensstämmelse med WebDev Arena. (utdrag, från projektsidan) | **Checklista per uppgift** (vi har rubriken) + skärmbilder över tid (vi har det). Bra mall för våra visuella uppgifter. | [Företagsrapport] |
| WebGen-Bench, NeurIPS 2025 — https://arxiv.org/abs/2505.03733 | Webbplatser från noll; 647 testfall körs av en navigationsagent; bästa kombinationen 27,8 %. (utdrag) | **Funktionstestfall per uppgift**, körda av en agent i webbläsaren, är genomförbart och skiljer system åt. | [Bevisat] |

Slutsats av litteraturen [Sannolikt]: Vår suite har rätt skelett (blind parvis BT, båda ordningar, fakes), men saknar
de tre saker som ger trovärdighet i etablerade benchmarks: **(1) körbara dolda kontroller per uppgift utan tak,
(2) statistik på uppgiftsnivå med förregistrerad styrka, (3) domare som är oberoende av armarna och kalibrerade mot människor.**

## 3. Förslag: benchmarkplan i världsklass (Förslag, inte beslut)

### 3.1 Fråga och förregistrering
Primär hypotes (skrivs in i `suite/config.json` före körning, ändras aldrig efter): *"Orqestra (som levererad) ger en
produkt som blinda bedömare föredrar framför Claude Code ensam, på uppgifter av typen X, till högst 1,5× tiden och utan
fler mänskliga ingripanden."* En primär jämförelse (Orqestra mot den starkaste ensamma agenten, **vald före körning**),
övriga jämförelser sekundära med Holm-korrektion. [Sannolikt: annars blir "pass" ett urvalsfynd, avsnitt 4.3]

### 3.2 Uppgiftskategorier (24 uppgifter i bekräftelserundan, 3 per kategori)

| Kategori | Exempel | Dold kontroll (kod, inte domare) | Mänsklig tid* |
|---|---|---|---|
| 3D-spel | racing (Philips prompt), 3D-plattform | Playwright: startmeny → spel; tangenter flyttar kamera/bil; >30 fps; inga fel; ≥2 banor väljbara | 1–3 dagar |
| Hemsidor | cykelpendlarsajt | Lighthouse (prestanda, tillgänglighet), mobil 375 px utan horisontell rullning, formulärvalidering avvisar fel e-post | 0,5–1 dag |
| Fullstack + bokning | padel (svårare variant: rättigheter, avbokningsregler, samtidighet), bokningssystem | API-tester + 10 samtidiga bokningar + webbläsarflöde (finns för padel) | 1–2 dagar |
| Dashboards | SaaS med inloggning | Inloggning fungerar/avvisar fel lösenord; data kvar efter omstart; sökning filtrerar | 1 dag |
| Dokument/research | kommunrapport | Längd, rubriker ur prompten, **källor som går att nå** (länkkontroll), faktapåståenden stickprovas av människa | 0,5–1 dag |
| Dataanalys | CSV-verktyg; analys med känt facit (planterade mönster i syntetisk data) | Facit: rätt tal och slutsatser ur planterade data | 0,5 dag |
| Felsökning | 3 planterade fel i ett fungerande projekt | Dolda tester som fallerar före, passerar efter; inga regressioner | 1–4 tim |
| Stora kodbaser | ändring i ett fryst öppet repo (≥50 000 rader) vid fast commit, nyskrivet ärende | Dolda tester + befintlig testsvit (SWE-bench-stil, egna ärenden mot kontaminering) | 2–8 tim |
| Längre projekt, flera prompter | 4 prompter i följd (bygg → lägg till → ändra → rätta), samma mapp | Regressionstest efter varje steg; **överlevnad** = andel steg där allt tidigare fortfarande fungerar | 2–4 dagar |

*Uppskattad tid för en erfaren utvecklare [Hypotes]; ska mätas eller uppskattas av två personer, så att framgång kan
ritas mot längd (METR). Regel från Aider/Terminal-Bench: ingen uppgift får klaras till 100 % av alla armar i piloten;
då görs den svårare eller byts.

### 3.3 Mått (primärt fetstilt)

| Mått | Hur | Finns i dag? |
|---|---|---|
| **Dold funktionskvalitet** | andel kritiska dolda kontroller som passerar; binärt "alla kritiska passerar" | bara library, change-medium |
| **Blind parvis preferens** | jury av tre familjer + människor på delmängd; BT med bootstrap över uppgifter | delvis (två familjer, samma som armarna) |
| Rubriktäckning | 0/1/2 per krav, domare med motivering före dom | ja |
| Visuell kvalitet | separat fråga till domaren ("utseende och finish"), plus Lighthouse/tillgänglighet | nej (ingår i helhetsdomen) |
| Tid | väggtid, tid till första körbara bygge | ja |
| Kostnad och tokens | rapporterad där det går; annars intervall, **samma metod för alla armar** (räkna även Claude Code från tokens) | delvis |
| Stabilitet | pass^k per uppgift (k = antal körningar), andel helt misslyckade byggen | nej |
| Mänskliga ingripanden | i enkelpromptsuppgifter 0 per definition; i flerstegsprojekt: antal gånger en människa måste rätta för att nästa steg ska fungera | frågor räknas, inte ingripanden |
| Omfångsglidning | extrafunktioner enligt domare | ja |

### 3.4 Blindning och domare
- Domare: **en tredje familj** (t.ex. Gemini) plus de två nuvarande, majoritet eller medel. Mät självpreferens direkt:
  jämför Claude-domarens och GPT-domarens röster på par där bara den ena armen är "deras". [Att testa]
- Domaren **använder produkten**: en Playwright-agent följer ett manus per uppgift och domaren får skärmbilder + logg
  (Agent-as-a-Judge, WebGen-Bench). Bilder av startsidan räcker inte för "inloggning" eller "data sparas".
- Motivering före dom, "båda dåliga" som alternativ, och **längdkontroll**: BT-modellen får rader kod/antal filer som
  kovariat, så att "mer" inte vinner av sig självt. [Bevisat för text: Dubois 2024; för kod: Att testa]
- Blindningstest: be en domare gissa vilken arm som byggt produkten. Träffar den klart över slumpen finns läckor. [Att testa]
- Städa domarens underlag: ta bort filer som bara en arm skriver (planer, handoff, `PROMPT.md`).

### 3.5 Mänsklig utvärdering
- **Kalibrering**: 40 par (ur piloten) bedöms blint av Philip, Edwin och 3 utomstående (gärna tilltänkta kunder) i ett
  enkelt webbformulär där de **kör** båda apparna sida vid sida. Mål: domarjuryn ska nå Cohens κ ≥ 0,6 mot
  människomajoriteten; annars räknas domarresultat bara som sekundära. [Förslag]
- Människor bedömer även alla par där domarna är oense mellan ordningarna (Wang 2024, "human-in-the-loop").
- Philip och Edwin vet vilken app som är Orqestras om de känner igen stilen: randomisera, dölj namn och mät hur ofta de gissar rätt.

## 4. Statistisk styrka: hur många körningar behövs? (räknat)

Skript: `/tmp/claude-0/s/154889724194/scratchpad/exp/B1/n.mjs`, `sim.mjs`, `sim2.mjs` (α = 0,05 tvåsidigt, styrka 80 %).

### 4.1 Analytiskt, oberoende observationer [Bevisat: standardformler]

| Skillnad att upptäcka | Behövs |
|---|---|
| Andel som klarar dolda tester, 60 % → 70 %, **oparat** | 356 byggen **per arm** |
| 80 % → 90 %, oparat | 199 per arm |
| 10 p.e., **parat per uppgift** (McNemar), 20 % av paren oense | 155 uppgiftspar |
| samma, 10 % oense | 77 uppgiftspar |
| Parvis preferens 60 % (10 p.e. över jämnt) | 194 oberoende jämförelser |
| preferens 65 % | 85 |
| preferens 70 % | 47 |

Upprepningar av samma uppgift är **inte** oberoende. Designeffekt = 1 + (m − 1)·ICC: med 5 körningar per uppgift och
ICC 0,3 blir 40 jämförelser värda ≈ 18. [Bevisat: formel; ICC okänd, Att testa i piloten]

**Ärlig slutsats [Sannolikt]:** en skillnad på 10 procentenheter kräver 150–400 observationer och går inte att visa med
3–5 körningar på 1–8 uppgifter. Inom prenumerationsbudget kan vi visa **stora** skillnader (preferens ≥ 65–70 %, eller
≥ 20 p.e. i dolda tester). Välj uppgifter där Orqestras tes säger att skillnaden är stor (långa, delbara projekt), och
säg öppet att mindre skillnader inte är mätta.

### 4.2 Simulerad design: parad, analys på uppgiftsnivå
Modell: kvalitet = uppgiftseffekt + armeffekt + brus; 4 röster per par (2 domare × 2 ordningar), korrelerade; analys:
medelandel vinster per uppgift, ensidigt t-test över uppgifter. Interaktion uppgift×arm sd 0,5.

| Uppgifter × körningar | Falsklarm | Styrka 60 % | 65 % | 70 % |
|---|---|---|---|---|
| 8 × 5 (dagens fullprogram) | 3,1 % | 16 % | 32 % | 51 % |
| 16 × 3 | 2,6 % | 23 % | 45 % | 69 % |
| 20 × 3 | 2,4 % | 27 % | 54 % | 80 % |
| 24 × 3 | 2,9 % | 32 % | 61 % | 86 % |
| 30 × 2 | 2,7 % | 31 % | 58 % | 83 % |

[Bevisat: simulering; modellantaganden Hypotes.] **Fler uppgifter slår fler upprepningar** för samma antal byggen.
Rekommendation: **20–24 uppgifter × 3 körningar**, 2–3 armar, parad (`matched`).

### 4.3 Dagens framgångskriterium under nollhypotesen
`successCriterion` i `lib/stats.mjs`, körd oförändrad på simulerade rundor där alla fyra armar är **lika bra**:

| Program | "pass" fast ingen skillnad finns |
|---|---|
| small: 1 uppgift × 3, parning `all` | 6,6 % (11,0 % med uppgift×arm-interaktion) |
| full: 8 × 5, `all` | 10,0 % (15,7 %) |
| full: 8 × 5, `matched` | 0,8 % (men styrka 10 % vid 60 %) |

Orsaker: 9 par av 3+3 körningar räknas som 9 oberoende; bästa ensamma arm väljs ur samma data; två Orqestra-armar.
[Bevisat: simulering] **Ändra kriteriet** (avsnitt 6).

### 4.4 Stabilitet
pass^k skattas utan bias per uppgift som C(c, k)/C(n, k) (c lyckade av n). Med p = 0,8 per bygge blir pass^3 = 0,51 och
pass^5 = 0,33: små skillnader i p blir stora i pass^k. Rapportera pass^1 och pass^3 per arm. [Bevisat: τ-bench-definitionen]

## 5. Ablationer: vilka komponenter ger effekt?

Princip: börja från **hela systemet och slå av en sak i taget** (leave-one-out), på uppgifter med **dolda tester** (binärt,
billigare att bedöma än parvis), parat per uppgift. Ordning efter förväntad kostnad × osäkerhet:

| # | Komponent av | Hypotes | Primärt mått | Finns brytare? |
|---|---|---|---|---|
| 1 | Korsfamiljsgranskning (bara samma familj) | Ger fler avvisningar och fler fastnade byggen men oklar kvalitet (avsnitt 1) | dolda tester, pass^3, tid | delvis: `pool`/arm C |
| 2 | Helhetsgranskning (slutgranskning av hela jobbet) | Fångar integrationsfel som delgranskning missar | dolda tester för integration | nej |
| 3 | Visuell granskning | Höjer visuell kvalitet på spel/sajter | parvis visuell fråga, blanksida | nej |
| 4 | Specialister (team) mot en huvudbyggare med verktyg | `orq-lead` kan vara lika bra och billigare | alla | ja: `mode: solo`, `agentTools` |
| 5 | Verktyg (agenter kör kommandon) | Padel-rapporten: Claude Code kan köra tester, Orqestras agenter bara skriva filer | dolda tester, tid | ja: `agentTools` |
| 6 | Planeringsgolv (minst "high" för planering) | Mindre omplanering på stora uppgifter, onödigt på små | omplaneringar, tid, kostnad | `planningEffortFloor` (kod, ingen brytare) |
| 7 | Max quality | Högre kvalitet till högre kostnad; lönar det sig? | Pareto kvalitet/kostnad | `maxQuality` |

Design: 8 uppgifter med dolda tester × 2 körningar × (hela + 1 avslagen) = 32 byggen per ablation. Det räcker för att se
**stora** effekter (≈ 25 p.e. eller halverad kostnad), inte små [Sannolikt, från 4.1]. Alternativ när brytarna finns:
ett fraktionellt faktorförsök 2^(7−4) ger alla sju huvudeffekter ur 8 konfigurationer, men huvudeffekter blandas ihop
med tvåvägsinteraktioner [Bevisat: försöksplanering]; gör det först när leave-one-out visat vilka som spelar roll.
**Krav:** varje brytare ska finnas som data i `BenchArmSettings.run` och ha ett fake-test som visar att komponenten
verkligen är av (färre anrop av rätt sort). Det är gratis och kan göras före alla riktiga körningar.

## 6. Konkreta ändringar i vår suite (Förslag)

| # | Ändring | Fil | Fake/CI? |
|---|---|---|---|
| 1 | Nytt kriterium: primär jämförelse förvald i config; parning `matched`; vinstandel per uppgift; ensidigt t-test eller klusterbootstrap över uppgifter; Holm för sekundära | `lib/stats.mjs`, `config.json`, `suite-report.mjs` | ja, med simulerade domar (som `sim.mjs`) |
| 2 | Dolda Playwright-scenarier per uppgift (inloggning, omstart, sökning, banval, formulär) med referens- och trasig lösning | `grader/tests/`, `suite/tasks/*.json` (`checks`) | ja, mot referenslösningar |
| 3 | pass^k, andel helt misslyckade, och ICC i rapporten | `lib/stats.mjs`, `suite-report.mjs` | ja |
| 4 | Tredje domarfamilj; motivering före dom; "båda dåliga"; storlek som kovariat i BT | `judges/`, `lib/judging.mjs`, `stats.mjs` | ja (fake-domare) |
| 5 | Blindningstest (domaren gissar arm) och självpreferensmått | `lib/judging.mjs` | ja |
| 6 | Städat domarunderlag (inga armspecifika filer) | `grade-product.mjs` `productText` | ja |
| 7 | Flerstegsuppgifter: `prompts: [...]` i uppgiftsfilen, regressionstest efter varje steg | `run-suite.mjs`, `lib/suite.mjs` | ja |
| 8 | Ablationsbrytare som data (`review.crossFamily`, `review.holistic`, `visual`, `planningFloor`) + fake-test | `team/bench.ts`, appens `RunOptions` | ja |
| 9 | Samma kostnadsmetod för alla armar (tokens × pris), rapporterad kostnad som kontroll | `lib/common.mjs` | ja |
| 10 | Mänskligt bedömningsformulär (kör två appar sida vid sida, blint) | nytt verktyg under `tools/` | delvis |
| 11 | Uppgiftslängd i mänsklig tid i varje uppgiftsfil; rapport "framgång mot längd" | `suite/tasks/*.json` | ja |
| 12 | Privat uppgiftsdel (i det privata ops-repot), byts efter varje publicerad runda | `SEASTICK/0rqestra-ops` | – |

## 7. Vad som kan köras gratis och vad som kräver Philips godkännande

| Steg | Innehåll | Kräver | Uppskattad förbrukning (inte mätt) |
|---|---|---|---|
| 0 | Ändringarna i avsnitt 6, fakes, simuleringar, torrkörning | ingenting (CI) | 0 |
| 1 Pilot | 4 uppgifter × 3 armar × 2 körningar = 24 byggen + jury; mål: varians, ICC, tak, domar–människa-överensstämmelse. **Inget påstående om vinst.** | Philips ja | 24 byggen à ≤ 60 min ≈ 1–2 nätter. API-ekvivalent ≈ 100–500 USD [Hypotes: padel kostade 0,6–1,8 USD per 3–6 min; svåra uppgifter har tak 40 USD] |
| 2 Kalibrering | 40 par bedömda av 5 människor | Philips, Edwins och 3 personers tid (≈ 3–4 tim var) | 0 AI |
| 3 Bekräftelse | 20–24 uppgifter × 3 körningar × 2–3 armar ≈ 120–216 byggen | Philips ja, gärna i omgångar per veckogräns | flera veckor av veckogränser; API-ekvivalent ≈ 1 000–4 000 USD [Hypotes] |
| 4 Ablationer | 32 byggen per ablation, de tre första | Philips ja | ≈ 100 byggen |

Domaranrop: med `matched` och tre domare ≈ 3 armpar × 3 par × 2 ordningar × 3 domare = 54 korta anrop per uppgift
(mot dagens 216 för racing med `all`). [Bevisat: räknat]

## 8. Område B: ett datadrivet Orqestra

### 8.1 Vad som redan loggas [Bevisat: läst i koden]

| Var | Vad | Brist för lärande |
|---|---|---|
| `intelligent-routing.ts` `RoutingTelemetry` | Aggregat per (leverantör, modell, uppgiftstyp, behov): anrop, lyckade, **verifierade** och godkända, avvisningar, omförsök, kostnad, tid. Ingen prompttext. Lokalt. | Se 8.2 |
| `intelligent-routing.ts` `learned()` | Justerar modellprofilens kvalitet: från 3 verifierade utfall, (andel godkända − 0,75) × 2, tak +0,3/−1,5 | Ingen osäkerhet, godtyckliga trösklar, ingen utforskning |
| `team/runner.ts` usage ledger | Varje anrop: roll, uppgift, verktyg, modell, nivå, utfall, tokens, kostnad, kö-/första-svar-/total-tid, promptlängd | Bra; men inga utfallsetiketter på körningsnivå |
| `ui/run-report.mjs` | Hel körning som JSON (plan, uppgifter, granskningar, kontroller inkl. visuell, anrop, totaler, tidslinje), städad från sökvägar och nycklar | **Exporteras bara för hand**; ingen samlad historik |
| `team/checkpoint.ts` | Per uppgift: steg, agent, försök, fynd, byten mellan agenter med orsak | Byggt för återupptagning, inte analys |
| `benchmarks/.../history.jsonl` | En rad per benchmarkbygge | Bara benchmark |

### 8.2 Kritik av dagens inlärning
1. **Signalen mäter granskaren, inte modellen.** "Verifierad" är oftast en granskares godkännande. I padel-rundorna
   godkände Claude nästan allt från Claude (1 avvisning av 91) medan korsfamiljsgranskningen avvisade 26 av 88. Då lär sig
   routern att den modell som granskas av sin egen familj är bäst. [Bevisat: egna data] [Sannolikt: självpreferens, Panickssery 2024]
2. **Ingen utforskning.** Routern väljer den billigaste modellen som *förväntas* räcka; andra modeller får få eller inga
   utfall och kan aldrig visa sig bättre. Klassiskt bandit-problem. [Sannolikt]
3. **Ingen osäkerhet.** 3 utfall och 300 utfall väger lika efter tröskeln. [Bevisat: koden]
4. **Kontexten är brusig.** Uppgiftstyp kommer från en ordlista; fel typ ger fel tabellrad. [Sannolikt]
5. **Fel nivå.** Det Philip vill veta (ensam eller team, parallellt eller inte, när klart) avgörs per *körning*, men
   utfall sparas per *anrop*. Ingen etikett säger om personen till slut fick en fungerande produkt.
6. **Lite data per dator.** En användare gör kanske tiotals körningar i månaden per uppgiftstyp. [Hypotes]

### 8.3 Stegen, i ordning, och när vart och ett är motiverat

| Steg | Vad | Motiverat när | Bedömning nu |
|---|---|---|---|
| 1. Loggning + tabeller | En post per körning (8.4), samlad lokalt; tabell per uppgiftstyp × konfiguration: lyckade dolda kontroller, tid, kostnad, omarbete, mänskliga ingripanden | Alltid. Förutsättning för allt annat. | **Gör nu** [Sannolikt] |
| 2. Empiriska profiler, Beta-Bernoulli | Per modell × uppgiftstyp: Beta(α₀+s, β₀+f), prior från `model-profiles.ts` som pseudoräkningar (t.ex. n₀ = 6). Välj på nedre kredibilitetsgräns eller väntevärde; visa osäkerheten. Ersätter `learned()` med samma data. | När signalen är oberoende: tester, korsfamiljsgranskning, användarens godkännande. **Inte** samma-familjs-granskning. | **Gör nu**, litet (≈ 50 rader) [Sannolikt] |
| 3. Adaptiva regler | Enkla, förklarbara trösklar ur tabellerna: t.ex. "team bara över N delar", "korsfamiljsgranskning av om avvisningar inte ger fler godkända dolda tester", "byt modell efter 2 avvisningar av samma fel" | När tabellerna visar skillnader med tillräckligt n (≥ 20–30 körningar per cell) | Efter steg 1–2 och piloten |
| 4. Thompson sampling / kontextuella banditer | Dra ur posteriorn (steg 2) för att utforska automatiskt; kontextuell variant med uppgiftsdrag | När (a) beslutet upprepas hundratals gånger per kontext, (b) belöningen kommer snabbt och är pålitlig, (c) utforskning är billig för användaren. Thompson sampling är enkelt och presterar väl (Chapelle & Li, NIPS 2011 — https://papers.nips.cc/paper/2011/hash/e53a0a2978c28872a4505bdb51db06dc-Abstract.html). RouteLLM visar att inlärd routing mellan stark och svag modell kan halvera kostnaden (ICLR 2025 — https://arxiv.org/abs/2406.18665, utdrag). | **Vänta.** Per användare är volymen låg och belöningen fördröjd; att utforska en sämre modell på en kunds projekt kostar kvalitet. Rimligt först för **billiga delbeslut** (tankenivå på små uppgifter) eller på **sammanslagen opt-in-data** över många användare. [Sannolikt] |

Förberedelse som kostar nästan inget men krävs för steg 4 senare: **logga valsannolikheten** (propensity) och alla
kandidater vid varje val. Utan den går det inte att utvärdera en ny policy på gammal data (off-policy). [Bevisat: standard i bandit-litteraturen; Att testa i vår kod]

### 8.4 Vilka frågor datan ska besvara, och med vilken signal

| Fråga | Signal som behövs | Finns? |
|---|---|---|
| Bästa modell per uppgiftstyp | oberoende verifiering per uppgift (test, korsfamilj, användare) | delvis |
| Ensam eller team | körningsutfall per `mode` + uppgiftsstorlek | mode finns, utfall saknas |
| När parallellisering sparar tid | `timelineStats` (savedMs, peak) + väggtid per plan med/utan beroenden | ja (bench), inte i appen |
| När konkurrerande implementationer lönar sig | `bestOf`: kandidaternas poäng, vinnarens marginal, extra kostnad | fältet finns, ej analyserat |
| Tankenivå | utfall per nivå för samma modell och typ | ja i ledgern |
| När granskning tillför | avvisningar **som följs av** fler passerade tester eller färre fel senare | nej: koppla fynd till testutfall |
| När produkten är klar | sannolikheten att ett varv till rättar något (fynd per varv, minskande) mot kostnad per varv | delvis (`visual.rounds`, `fixed`) |
| Antal agenter | utfall och tid mot `peak` | delvis |
| När modellbyte bör ske | byten (`switches`) med orsak och om uppgiften sedan lyckades | ja i checkpoint, ej samlat |

### 8.5 Enklaste lösning med mätbart värde: datamodell (Förslag)

En JSONL-fil per dator, `~/.orqestra/insights/runs.jsonl` (appens egen datamapp), en rad per körning, skriven när
körningen slutar. Byggs ur det run-report redan samlar, med samma städning.

```json
{ "v": 1, "runId": "r_8f2c", "at": "2027-01-01T21:14:00Z", "app": "1.9.0",
  "task": { "type": "game", "routingType": "code", "sizeBucket": "L", "parts": 6, "followUp": false, "promptHash": "sha256:…" },
  "config": { "mode": "team", "agents": 4, "tools": ["claude","codex"], "crossFamilyReview": true, "holisticReview": true,
              "visualReview": true, "maxQuality": false, "planner": { "model": "claude-opus-5-5", "effort": "high" } },
  "decisions": [ { "kind": "model", "task": "t3", "chosen": "gpt-6.3-astra:high", "candidates": 5, "propensity": 1.0, "why": "cheapest sufficient" } ],
  "outcome": { "status": "done", "checks": { "build": "pass", "tests": "pass", "visual": "pass" },
               "reviews": { "sameFamily": [12, 0], "crossFamily": [9, 3] }, "findingsFixedByTests": 2,
               "replans": 0, "switches": [ { "from": "claude", "to": "codex", "why": "limit" } ],
               "user": { "accepted": null, "followUpFixes": 0, "manualEdits": null } },
  "cost": { "usdLow": 1.2, "usdHigh": 1.9, "tokensOut": 48000 },
  "time": { "wallMs": 612000, "firstRunnableMs": 240000, "savedByParallelMs": 180000 } }
```

Värde som kan mätas: (1) tabellen "vad fungerar för min typ av uppgift" direkt i appen; (2) Beta-profilerna ersätter
`learned()`; (3) **användarsignalen** `followUpFixes` (nästa prompt i samma projekt är en rättelse) är den billigaste
ärliga etiketten på om produkten var klar [Hypotes, Att testa: klassificera uppföljningar med fakes]. Mät nyttan genom att
spela upp benchmark- och egna körningar offline: väljer Beta-routern modeller med fler passerade dolda kontroller per krona än dagens `learned()`? [Att testa]

### 8.6 Integritet
- **Inget innehåll**: ingen prompt, kod eller svar i insiktsfilen; bara typ, storleksklass, hash och utfall (som
  `RoutingTelemetry` redan gör). [Bevisat: dagens princip i koden]
- **Lokalt som standard.** Att samla data centralt (för steg 4 över många användare) kräver **opt-in**, rättslig grund
  enligt GDPR om något kan kopplas till en person (konto-id, tidsstämplar), dataminimering, lagringstid och en
  raderingsknapp. Publicera bara aggregat med minsta cellstorlek. [Sannolikt]
- Kunders prompter kan innehålla personuppgifter och affärshemligheter; hash av prompten kan ändå vara personuppgift om
  den kan kopplas ihop. Överväg att inte spara hash alls centralt. [Sannolikt]
- Leverantörernas villkor för hur utdata får användas: att föra statistik över utfall är inte att träna en modell, men
  villkoren för Claude- och ChatGPT-prenumerationer är inte kontrollerade här. [Okänt, Att testa juridiskt]
- Företagskunder kommer att fråga var datan finns: en tydlig sida "vad Orqestra sparar" blir ett säljargument.

## Viktigaste slutsatser (max 10 punkter)

1. Dagens suite kan inte visa överlägsenhet: takeffekt på padel, inga dolda funktionstester för 6 av 8 uppgifter, och
   LLM-domare som är samma modeller som armarna. [Bevisat: kod och egna resultat]
2. Framgångskriteriet i `lib/stats.mjs` är för optimistiskt (falsklarm 7–16 % mot ≈ 2,5 %); byt till förvald primär
   jämförelse, parning `matched` och analys på uppgiftsnivå. [Bevisat: simulering]
3. En skillnad på 10 p.e. kräver 150–400 observationer; planera för att visa **stora** effekter och säg det öppet. [Bevisat: formler]
4. Fler uppgifter slår fler upprepningar: 20–24 uppgifter × 3 körningar ger ≈ 80 % styrka vid 70 % preferens. [Bevisat: simulering, modellantaganden Hypotes]
5. Varje uppgift behöver körbara dolda kontroller (Playwright-scenarier) validerade mot referens- och trasig lösning,
   och måste vara svår nog att ingen arm når 100 % i piloten. [Sannolikt]
6. Domare: tre familjer, motivering före dom, storlek som kovariat, domaren använder produkten, kalibrering mot 5
   människor på 40 par (κ ≥ 0,6). [Sannolikt]
7. Mät stabilitet (pass^k) och flerstegsprojekt; det är där Orqestras tes (minne, övertagande) kan vinna, och det mäts inte alls i dag. [Sannolikt]
8. Ablationer från hela systemet, en komponent i taget, korsfamiljsgranskning först; brytarna ska finnas som data och
   provas med fakes innan något riktigt körs. [Sannolikt]
9. Routerns inlärning ska bygga på oberoende signaler (tester, korsfamilj, användarens rättelser), inte samma-familjs-godkännanden. [Bevisat: egna data] [Sannolikt: åtgärden]
10. Datadrivet i ordning: loggning per körning → Beta-profiler → enkla regler → banditer först vid volym; logga valsannolikhet redan nu. [Sannolikt]

## Vad som behöver testas

- ICC och varians per uppgift (pilot, 24 byggen) — avgör hur många uppgifter som behövs. [Att testa, kräver godkännande]
- Självpreferens och blindning: gissar domaren armen? föredrar Claude-domaren Claude-byggen? [Att testa]
- Domare mot människor på 40 par (κ). [Att testa]
- Korsfamiljsgranskning av/på på uppgifter med dolda tester: höjer den kvaliteten eller bara kostnaden? [Att testa]
- `orq-lead` (huvudbyggare med verktyg) mot team: samma kvalitet till lägre kostnad? [Att testa]
- Beta-router mot `learned()` i offline-uppspelning av sparade körningar. [Att testa, gratis]
- Om "nästa prompt är en rättelse" går att känna igen pålitligt som etikett. [Att testa, gratis med fakes]
- Att det nya framgångskriteriet håller falsklarm ≤ 2,5 % i simulering (som test i CI). [Att testa, gratis]

## Osäkerheter

- Forskningskällorna är kontrollerade mot sökutdrag, inte fulltext (arxiv.org m.fl. var blockerade). Enskilda siffror
  kan skilja mot slutversionerna; ingen siffra är hämtad ur minnet.
- Simuleringarna bygger på en antagen modell (normalfördelad kvalitet, korrelerade domarröster, interaktion sd 0,5);
  verkliga ICC och domarbrus kan ge både bättre och sämre styrka.
- Kostnadsuppskattningarna för riktiga rundor är grova (från padel-data och tak, inte mätta för svåra uppgifter).
  Prenumerationernas veckogränser är okända för mig.
- Korsfamiljsresultatet bygger på n = 3 per arm och en uppgift med tak; det visar beteendeskillnad, inte kvalitetsskillnad.
- Jag har inte kontrollerat att alla föreslagna ablationsbrytare går att bygga utan att ändra appens beteende för användare.
- Leverantörsvillkor och GDPR-frågor för central insamling är inte juridiskt granskade.
