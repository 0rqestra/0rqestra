# P1 – Hur etablerade kodagent-produkter är uppbyggda

Underlag från forskningsagent P1, 2027-01-01. Källor lästa med WebFetch samma dag om inget annat sägs.
Märkning: [Bevisat], [Företagsrapport], [Marknadsföring], [Sannolikt], [Hypotes], [Att testa].
Detaljer som inte är dokumenterade skrivs som "okänt".

Status: klar. Se metodnoten i avsnitt 3 om blockerade källor.

## 1. Claude Code (Anthropic)

Källor: https://code.claude.com/docs/en/how-claude-code-works, https://code.claude.com/docs/en/sub-agents,
https://code.claude.com/docs/en/agent-teams, https://code.claude.com/docs/en/memory, https://code.claude.com/docs/en/best-practices
(alla lästa 2027-01-01; sidorna är levande dokumentation och versionsnummer som v2.1.2xx nämns i dem).

| Dimension | Vad dokumentationen säger |
|---|---|
| Grundarkitektur | En agentloop: "gather context, take action, verify results" med modell + verktyg; "Claude Code is the layer around the model that provides the tools and manages the context the model sees" = "agentic harness". [Företagsrapport] |
| Delegering | Subagenter (Agent/Task-verktyget): egen kontext, eget systemprompt, egna verktygs- och behörighetsregler, valfri modell per subagent; returnerar bara en sammanfattning. Inbyggda: Explore (läs-only sökning), Plan, general-purpose. Nästling upp till djup 3 som standard, tak för samtidiga subagenter. "Fork" ger subagenten en kopia av samtalet. Worktree-isolering per subagent finns. [Företagsrapport] |
| Agent teams | Experimentellt, avstängt som standard. Lead + teammates (separata instanser) + delad uppgiftslista (pending/in progress/completed, beroenden, självtagning) + mailbox (JSON-filer). "Agent teams add coordination overhead and use significantly more tokens than a single session"; "For sequential tasks, same-file edits, or work with many dependencies, a single session or subagents are more effective." Rekommenderar 3–5 teammates, 5–6 uppgifter per teammate. Inga nästlade team. Kända brister: uppgiftsstatus släpar, lead "can stop early". [Företagsrapport] |
| Planering | Plan mode (läs-only utforskning och plan innan ändring). Best practices: skriv SPEC.md och "start a fresh session to build from it, so the build begins with a clean context and a written definition of done". [Företagsrapport] |
| Verktyg/sandlåda | Fil-, sök-, skal-, webb- och kodintelligensverktyg; MCP; skills som laddas vid behov; behörighetslägen (Auto med klassificerare, Manual, Accept edits, Plan); sandlåda i strict mode; checkpoints för filändringar (inte för externa system). [Företagsrapport] |
| Kontext/minne | CLAUDE.md (hierarki: managed/user/projekt/underkatalog, "target under 200 lines"), `.claude/rules/` med sökvägsfilter, kan läsa AGENTS.md. Auto memory (MEMORY.md, första 200 rader/25 KB laddas). Automatisk compaction till sammanfattning; "detailed instructions from early in the conversation may be lost. Put persistent rules in CLAUDE.md." MCP-verktyg laddas lat via tool search. [Företagsrapport] |
| Verifiering | Best practices skiljer icke-deterministiska instruktioner (prompt, CLAUDE.md) från deterministiska (hooks, deny-regler, CI). Vanligaste felet: "Claude said it was done and it wasn't quite, usually because it had no way to check its own work." Stop-hook med exit 2 skickar tillbaka modellen tills t.ex. `tsc` passerar (tak: 8 blockeringar i rad). `/code-review` granskar diffen "in a fresh subagent that hasn't seen your conversation"; `/verify` bygger och kör appen. Varning: "A reviewer that's asked to find problems will always find *something*" – be om att hoppa över stil. [Företagsrapport] |
| Headless/SDK | `claude -p` (icke-interaktivt), Agent SDK med samma harness. I `-p`-läge startas inga teammates. [Företagsrapport] |
| Felhantering | Auto-compaction stoppar med fel vid "thrashing"; auto mode faller tillbaka till frågor efter 3 blockeringar i rad/20 totalt; teammates som får API-fel meddelar lead. Detaljer om omförsök mot kvotgränser: okänt utöver detta. |
| Okänt | Intern routing mellan modeller, hur compaction-sammanfattningen genereras exakt, interna kvalitetsmått. |

Relevans för Orqestra: Claude Code har redan orchestrator–worker (subagenter), parallella team, fräsch granskare,
deterministiska kvalitetsgrindar och projektminne – men bara inom en leverantör (Claude-modeller). [Sannolikt]

## 2. OpenAI Codex (CLI, IDE, app och Codex cloud)

Källor: https://openai.com/index/introducing-codex/ (16 maj 2025), https://github.com/openai/codex (Apache-2.0),
källkod https://raw.githubusercontent.com/openai/codex/main/codex-rs/core/src/agent/role.rs och
https://raw.githubusercontent.com/openai/codex/main/codex-rs/core/src/guardian_review.rs, katalogen
https://github.com/openai/codex/tree/main/codex-rs/core/src. **Begränsning:** officiell dokumentation
(developers.openai.com/codex → learn.chatgpt.com) var blockerad i denna molnmiljö; `docs/*.md` i repot pekar bara dit.
Sandlåde- och AGENTS.md-detaljer nedan kommer därför delvis från sökresultatens utdrag och är märkta.

| Dimension | Vad som går att verifiera |
|---|---|
| Grundarkitektur | En agentloop per tråd; kärnan skriven i Rust (`codex-rs`). Codex cloud: "each task runs in its own cloud sandbox environment, preloaded with your repository" (internet först avstängt, senare valbart). Cloud drevs vid lansering av codex-1, "a version of OpenAI o3 optimized for software engineering", "trained using reinforcement learning on real-world coding tasks". [Företagsrapport] |
| Delegering | Källkoden har multi-agent med roller: `default`, `explorer` ("Use `explorer` for specific codebase questions", uppmuntrar parallella explorers) och `worker` ("Use for execution and production work", kräver explicit filägarskap; "not alone in the codebase"). Roller kan sätta egen modell/reasoning-effort men "may customize the child or reduce its capabilities, but never replace the parent session's authority". Barn rapporterar tillbaka till förälderns tråd. [Bevisat: källkod läst] Djup-/antalsgränser: hittades inte i filen jag läste (okänt). |
| Parallella försök | Codex cloud har best-of-N: flera oberoende försök på samma uppgift som användaren väljer mellan. Tredjepartskällor anger `codex cloud exec --attempts 1–4` och att varje försök kostar separat. [Företagsrapport via sekundärkälla, ej verifierad mot officiell dok] https://codex.danielvaughan.com/2026/04/01/codex-cloud-exec-best-of-n-attempts/ |
| Planering | Inget separat dokumenterat planeringssteg verifierat här (okänt utöver vad modellen gör i loopen). |
| Sandlåda/godkännande | Lägen read-only / workspace-write / full access; lokalt OS-nivåsandlåda, i molnet isolerade containrar; nätverk av som standard i workspace-write (enligt sökutdrag av https://developers.openai.com/codex/concepts/sandboxing, ej läst i helhet). "Guardian review": en separat modell som bedömer en inspelad verktygsanrop "without executing it" i läget Auto Review. [Bevisat: källkod] |
| Kontext/minne | AGENTS.md ("Codex can be guided by AGENTS.md files placed within your repository") – numera en gemensam standard som även Claude Code, Cursor, Jules m.fl. läser. Många compaction-moduler i källan (`compact.rs`, `compact_remote_v2*.rs`, `compact_model_fallback.rs`, `compact_token_budget.rs`) → servern-sidig compaction med modell-fallback. [Bevisat: filnamn i källkod; innehåll ej läst] |
| Verifiering | "Codex provides verifiable evidence of its actions through citations of terminal logs and test outputs." [Företagsrapport] `/review`-kommando finns (ej verifierat här). |
| Felhantering | `compact_model_fallback.rs` antyder fallback till annan modell vid compaction [Sannolikt]. Övrigt okänt. |

Relevans: Codex har både parallella försök (best-of-N, människan väljer) och orchestrator–worker-subagenter. Att låta
människan välja bland N försök är billigt att bygga men flyttar bedömningen till användaren. [Sannolikt]

> **Metodnot (nätverk):** Denna molnmiljö blockerade bl.a. cursor.com, forum.cursor.com, cognition.ai, cognition.com,
> docs.devin.ai och learn.chatgpt.com. För dessa produkter bygger uppgifterna på sökmotorns utdrag av de officiella
> sidorna, inte på egen läsning av hela sidan. De märks "ej verifierad (sökutdrag)". Produkter med öppen källkod
> (Codex CLI, OpenHands, Aider, SWE-agent, Agentless m.fl.) har lästs direkt på GitHub/arXiv.

## 3. Cursor (Anysphere)

Källor (ej verifierad, sökutdrag): https://cursor.com/docs/agent/plan-mode, https://cursor.com/blog/plan-mode,
https://cursor.com/docs/configuration/worktrees, https://cursor.com/changelog, https://cursor.com/blog/agent-best-practices,
https://forum.cursor.com/t/cursor-3-worktrees-best-of-n/156507.

| Dimension | Vad som går att säga |
|---|---|
| Arkitektur | En agent per chatt (Agent/Ask/Plan/Debug-lägen) i IDE:n; parallella agenter i egna git-worktrees; Cloud/Background Agents för långa uppgifter i fjärr-VM; Automations startar molnagenter från schema/GitHub/Slack/Linear. [Företagsrapport, ej verifierad (sökutdrag)] |
| Parallella försök | `/best-of-n sonnet,gpt,composer` kör samma uppgift på flera modeller, varje i egen worktree; användaren jämför och väljer. Forumtrådar 2026 rapporterar att funktionen ibland föll tillbaka till en agent/en modell och att modellväljaren för flera modeller togs bort i Agents Window. [Företagsrapport + användarrapporter, ej verifierad] |
| Planering | Plan Mode: agenten undersöker kodbasen, ställer klargörande frågor och skriver en redigerbar plan (markdown) innan kod. [Företagsrapport, ej verifierad (sökutdrag)] |
| Kontext/minne | Regler i `.cursor/rules` (projekt, användare, team), äldre `.cursorrules`; semantisk kodbasindexering/sökning. [Företagsrapport, ej verifierad] |
| Verifiering | Bugbot granskar PR:er (separat produkt). Intern verifiering i agentloopen: okänt. |
| Egen modell | Composer (egen modell) vid sidan av tredjepartsmodeller. [Företagsrapport, ej verifierad] |
| Okänt | Hur best-of-N-resultat jämförs automatiskt (om alls), routing mellan modeller, compaction. |

Viktigt för Orqestra: Cursor är redan **flermodells** och erbjuder **best-of-N över olika leverantörers modeller** –
leverantörsoberoende i sig är alltså inte unikt. Bedömningen av vinnaren lämnas till människan. [Sannolikt]

## 4. Devin (Cognition)

Källor (ej verifierad, sökutdrag): https://cognition.ai/blog/dont-build-multi-agents (Walden Yan, 12 juni 2025),
https://cognition.ai/blog/multi-agents-working (22 april 2026), https://cognition.ai/blog/devin-can-now-manage-devins
(19 mars 2026), https://cognition.ai/blog/what-we-learned-building-cloud-agents (23 april 2026),
https://docs.devin.ai/work-with-devin/interactive-planning.md, https://docs.devin.ai/work-with-devin/advanced-capabilities.

| Dimension | Vad som går att säga |
|---|---|
| Designfilosofi 2025 | "Don't Build Multi-Agents": två principer – "Share context" och "Actions carry implicit decisions, and conflicting decisions carry bad results". Exempel: Flappy Bird delad mellan två agenter som gör oförenliga stilval. Rekommendation: en entrådig linjär agent; arkitekturer som bryter principerna bör uteslutas som standard. [Företagsrapport, ej verifierad (sökutdrag)] |
| Reviderad syn 2026 | "Multi-Agents: What's Actually Working": invändningen mot **parallella skrivande svärmar** står kvar, men flera agenter fungerar när "writes stay single-threaded and the additional agents contribute intelligence rather than actions". En kodgranskningsloop fungerar bäst när kodaren och granskaren "do not share any context beforehand". Svårt problem: när den svagare huvudagenten ska eskalera till en smartare modell – förslag: anropa den smartare minst en gång. Med många agenter flyttas flaskhalsen till styrning, planering och granskning. [Företagsrapport, ej verifierad (sökutdrag)] |
| Delegering | "Managed Devins" (mars 2026): en koordinatorsession bryter ned stora uppgifter, startar barnsessioner i **egna isolerade VM:ar** med egna prompter, playbooks och ACU-tak, övervakar, löser konflikter och sammanställer. [Företagsrapport, ej verifierad] |
| Planering | Interactive Planning: användaren granskar planen innan kodning; den första bedömningen söker i ett index och kan missa färska ändringar. [Företagsrapport, ej verifierad] |
| Kontext/minne | Knowledge (förslag som Devin genererar från sessioner och som människan godkänner), Playbooks (återanvändbara instruktioner). [Företagsrapport, ej verifierad] |
| Sandlåda | Egen VM per session; Cognition argumenterar att containrar delar kärna och är svagare isolering. [Företagsrapport, ej verifierad] |
| Verifiering | Devin Review (PR-granskning, auto-review, kostnadskontroll). Detaljer: ej läst. |

Slutsats för Orqestra: Cognitions egen kurva – från "bygg inte multiagent" till "en skrivare + rådgivande/granskande
agenter utan delad kontext + koordinator för oberoende deluppgifter i egna VM:ar" – är den tydligaste publika
erfarenhetsrapporten från en produkt och talar för **en skrivare per arbetsyta**. [Sannolikt]

## 5. OpenHands (All Hands AI, MIT-licens)

Källor lästa: https://github.com/OpenHands/OpenHands, https://github.com/OpenHands/software-agent-sdk och källfilerna
`openhands-sdk/openhands/sdk/critic/base.py`, `.../context/condenser/llm_summarizing_condenser.py`,
`.../llm/router/base.py`, `.../llm/fallback_strategy.py` (raw.githubusercontent.com, 2027-01-01).
Ej nåbara härifrån (blockerade värdar): openhands.dev-bloggen, arXiv, Hugging Face. Siffror från dem är sökutdrag.

| Dimension | Vad som går att verifiera |
|---|---|
| Arkitektur | En agentloop (Agent + LLM + Tools + Conversation i en Workspace). Produkten "Agent Canvas" kör OpenHands egen agent men kan också köra **tredjepartsagenter som Claude Code, Codex och Gemini CLI**; varje konversation kan få egen Docker-container med egen Agent Server. [Bevisat: README] |
| Verktyg | `TerminalTool`, `FileEditorTool`, `TaskTrackerTool`, MCP; den historiska CodeAct-idén är att agenten agerar genom körbar kod/skal i stället för JSON-verktyg (Wang m.fl. 2024, arXiv 2402.01030 – ej verifierad härifrån). |
| Kontext | `LLMSummarizingCondenser`: kondenserar när händelser > `max_size`=240 (mjukt) eller tokens > modellens gräns (hårt); behåller systemprompt + första `keep_first` (4 i standard) händelser, ersätter mitten med en sammanfattning, behåller ca hälften. Vägrar kondensera om < 10 % skulle försvinna. [Bevisat: källkod] |
| Minne/skills | `AgentContext` med skills: alltid aktiva (t.ex. AGENTS.md), nyckelordsutlösta eller uppgiftsutlösta. [Bevisat: README i källkod] |
| Kritiker/verifiering | `CriticBase`: "takes in a list of events" och "optional git patch, and returns a score". Körs vid finish/meddelande (standard) eller efter varje handling ("significantly slower"). `IterativeRefinementConfig`: kör om uppgiften automatiskt om poängen < `success_threshold` 0.6, max 3 iterationer. [Bevisat: källkod] |
| Best-of-N med kritiker | Blogg april 2025: SWE-bench Verified 60.6 % (en körning) → 66.4 % (5 försök + tränad kritiker, Qwen 2.5 Coder 32B tränad på SWE-Gym-trajektorier), "log-linear". Blogg mars 2026: kritikerstyrd best-of-8 73.8 % mot 57.9 % slumpval på en delmängd med blandade utfall. [Företagsrapport, ej verifierad (sökutdrag)] https://openhands.dev/blog/sota-on-swe-bench-verified-with-inference-time-scaling-and-critic-model, https://openhands.dev/blog/20260305-learning-to-verify-ai-generated-code |
| Modellval | `RouterLLM`: "multiple LLMs acting as a unified LLM"; standardpolicy = första rutten; egna policyer genom att överskugga `select_llm(messages)`. [Bevisat: källkod] Alltså ramverk, inte en färdig smart router. |
| Felhantering | `FallbackStrategy`: efter uttömda omförsök, vid transienta fel (anslutning, 502, **rate limit**, 503, timeout, 500, tomt svar) prövas en ordnad lista av reservprofiler; "Fallback is per-call: each new request starts with the primary model"; budgetöverskridande utlöser aldrig fallback. [Bevisat: källkod] |
| Delegering | `subagent/`-modul (registry, scope) finns; detaljer ej lästa (okänt). |

Relevans: OpenHands är det närmaste öppna motstycket till Orqestras idé – kör redan Claude Code/Codex/Gemini CLI som
utbytbara agenter, har kritiker med automatisk omkörning, modellfallback vid kvotfel och en routergränssnitt. Det
minskar unikheten i "leverantörsoberoende orkestrering av CLI-agenter". [Sannolikt]

## 6. Forskningsnära öppna agenter: Aider, SWE-agent/mini-SWE-agent, Agentless

| System | Arkitektur | Kärnidé | Resultat (egen rapport) | Källa |
|---|---|---|---|---|
| Aider – architect/editor | Två steg, två (ev. olika) modeller: "An Architect model is asked to describe how to solve the coding problem"; "An Editor model is given the Architect's solution and asked to produce specific code editing instructions". | Dela upp **resonemang** och **redigeringsformat**; billigare editor-modell möjlig. | o1-preview som architect + DeepSeek eller o1-mini som editor: 85 % på Aiders redigeringsbenchmark (SOTA då); Sonnet, GPT-4o och 4o-mini förbättrades även parade med sig själva. [Företagsrapport, eget benchmark, sept 2024] | https://raw.githubusercontent.com/Aider-AI/aider/main/aider/website/_posts/2024-09-26-architect.md |
| Aider – repo map | Ingen agent: kompakt karta över repot i varje prompt. | "a graph ranking algorithm, computed on a graph where each source file is a node and edges connect files which have dependencies"; budget `--map-tokens` standard 1k tokens. | – | https://raw.githubusercontent.com/Aider-AI/aider/main/aider/website/docs/repomap.md |
| SWE-agent | En agent med specialdesignat "agent-computer interface" (ACI); "Leaves maximal agency to the LM"; en YAML-fil. | Gränssnittets utformning (kommandon, felmeddelanden, fönster) påverkar agentens prestanda. | NeurIPS 2024 (arXiv 2405.15793). Repot säger nu: "mini-SWE-agent ... has superseded SWE-agent". [Bevisat: granskad publikation; siffror ej lästa här] | https://github.com/SWE-agent/SWE-agent |
| mini-SWE-agent | En agent, **bara bash**, ~100 rader Python, linjär historik, varje kommando som separat `subprocess.run`. | Starka modeller behöver inte rika verktyg; "doesn't even need to use the tool-calling interface". | ">74% on the SWE-bench verified benchmark" [Företagsrapport/projektets egen, beror på modell] | https://github.com/SWE-agent/mini-swe-agent |
| Agentless | **Ingen agent**: fast pipeline lokalisering (fil → klass/funktion → rad) → reparation (samplar flera kandidatpatchar) → validering (regressionstester + genererat reproduktionstest, omrankning). | Fasta steg + sampling + testbaserat urval slog samtida agenter till låg kostnad. | SWE-bench Lite 27.3 % (juli 2024), "$0.34 per issue"; med Claude 3.5 Sonnet 40.7 % Lite / 50.8 % Verified (dec 2024). [Företagsrapport i README; artikeln arXiv 2407.01489 ej läst här] | https://github.com/OpenAutoCoder/Agentless |

Lärdomar [Sannolikt]:
- **Enkelhet konkurrerar.** mini-SWE-agent (bash, 100 rader) och Agentless (fast pipeline) visar att mycket av värdet
  ligger i modellen + bra återkoppling från tester, inte i avancerad orkestrering. Det är ett direkt argument för
  "minsta nödvändiga komplexitet".
- **Test-baserat urval bland flera kandidater** (Agentless, OpenHands-kritikern) är det mest återkommande sättet att
  få ut mer än en körning ger – men det kräver en pålitlig domare (tester eller tränad kritiker).
- **Planera/redigera-uppdelning** (Aider) är en billig tvåmodellsarkitektur med publik, om än egen, mätning.

## 7. App-byggare: Lovable, Bolt.new, v0, Replit Agent

Alla uppgifter nedan är sökutdrag av officiella sidor eller partnerfallstudier (värdarna blockerade eller inte provade
här), alltså **ej verifierad** i helhet.

| Produkt | Arkitektur (publicerat) | Verifiering | Källor |
|---|---|---|---|
| Lovable | En agent; tredjepartstext säger att teamet provade komplex multiagent-orkestrering och övergav den, och använder "the cheapest model that can reliably solve the subproblem" [ej verifierad, inofficiell]. VD-blogg "How we built Lovable and why we keep rebuilding it" (ej läst). | Dokumenterad **verifieringstrappa**: läs loggar och kör projektets tester först; **webbläsartest** (fjärrwebbläsare: skärmbilder, klick, layout i flera skärmstorlekar, konsol- och nätverksloggar) bara när billigare kontroller inte räcker; "slower ... but gives the clearest picture of what a user actually experiences". [Företagsrapport, ej verifierad] | https://docs.lovable.dev/features/browser-testing, https://docs.lovable.dev/features/testing, https://lovable.dev/blog/how-we-built-lovable-and-why-we-keep-rebuilding-it |
| Bolt.new | En agent (Claude Sonnet vid lansering enligt Sacra) + StackBlitz **WebContainers**: hela Node-miljön körs i användarens webbläsarflik → ingen moln-VM per användare. Öppen gaffel bolt.diy med många LLM-leverantörer. [Företagsrapport/analys, ej verifierad] | Körning i webbläsaren ger direkt återkoppling (fel, förhandsvisning); ingen publicerad automatisk granskare hittad. | https://github.com/stackblitz-labs/bolt.diy, https://posthog.com/newsletter/inside-bolt-dot-new.md |
| v0 (Vercel) | **"Composite model"**: RAG för ramverkskunskap + utbytbar bas-LLM för resonemang + egen strömmande efterbehandlingsmodell (AutoFix, `vercel-autofixer-01`, RFT-tränad) som rättar fel *medan* svaret strömmar; senare "LLM Suspense" och deterministiska + modellbaserade autofixers. Fireworks uppger 93 % felfria genereringar. [Företagsrapport/partnerrapport, ej verifierad] | Deterministiska fixare + liten specialiserad fixmodell i stället för ett helt granskningsvarv. | https://vercel.com/blog/v0-composite-model-family, https://vercel.com/blog/how-we-made-v0-an-effective-coding-agent, https://fireworks.ai/blog/vercel |
| Replit Agent | Byggt på LangGraph; multiagent med **manager**, **editor**-agenter för små uppgifter och **verifier** som "frequently interact[s] with the user"; började som ReAct-agent; varje agent som Temporal-workflow enligt Temporal. [Partner-/leverantörsrapport, ej verifierad] | Verifieraren faller ofta tillbaka på användaren i stället för att besluta själv (ZenML-sammanfattning). | https://www.langchain.com/breakoutagents/replit, https://blog.langchain.dev/customers-replit, https://temporal.io/resources/case-studies/replit-uses-temporal-to-power-replit-agent-reliably-at-scale |

Lärdomar för Orqestra (som bygger kompletta produkter, t.ex. spel) [Sannolikt]:
- App-byggarna lägger stor vikt vid att **köra och se** produkten (Bolt i webbläsaren, Lovable webbläsartest). Det
  stämmer med Orqestras G1/G10-diagnos och fas-1-steg 9 (interaktionsprov).
- **Kostnadsmedveten verifieringstrappa** (Lovable): billig kontroll först, dyr webbläsare sist. Orqestra bör ordna
  sina kontroller så. [Att testa]
- **Deterministiska fixare före modellgranskning** (v0) sparar tokens för vanliga fel (import, typer, lint).

## 8. Övriga produkter, kort

| Produkt | Arkitektur och särdrag | Status på källan |
|---|---|---|
| Google Jules | Asynkron agent, egen moln-VM per uppgift (klonar repot), **visar plan för godkännande** innan körning. "Critic Agent" (aug 2025) granskar ändringar adversariellt vid generering; "Planning Critic" (jan 2026) granskar planer som inte kräver människa innan kod körs. https://jules.google/docs/review-plan/, https://developers.googleblog.com/en/meet-jules-sharpest-critic-and-most-valuable-ally/, https://jules.google/docs/changelog/2026-01-26-1 | Företagsrapport, ej verifierad (sökutdrag) |
| Amp (Sourcegraph/Amp Inc.) | Huvudagent + specialiserade subagenter i egna kontexter: Search, **Oracle** (läs-only rådgivare/granskare på en *annan leverantörs* resonemangsmodell – OpenAI o3 vid lansering, senare GPT-5-familjen enligt sekundärkällor), Librarian (söker i externa repon). Ingen modellväljare för användaren enligt sekundärkällor. https://ampcode.com/news/oracle, https://ampcode.com/news/librarian | Företagsrapport, ej verifierad (sökutdrag) |
| Factory (Droids) | Modellberoende anpassningar i en gemensam arkitektur; hävdade 58.75 % på Terminal-Bench och att "agent design, not just model" avgör. https://factory.ai/news/terminal-bench | Företagsrapport, ej verifierad |
| GitHub Copilot coding agent | Körs i en **efemär, brandväggad GitHub Actions-miljö** som förstörs efter sessionen; `copilot-setup-steps.yml`; Actions-workflows på agentens PR kräver godkännande av människa med skrivrätt; agenten saknar Actions-hemligheter; beroenden kontrolleras mot Advisory Database. https://docs.github.com/copilot/concepts/coding-agent/about-copilot-coding-agent, https://docs.github.com/en/copilot/how-tos/use-copilot-agents/coding-agent/customize-the-agent-firewall | Företagsrapport, ej verifierad (sökutdrag) |
| Warp (2.0, Oz) | "Agentic Development Environment": flera agenter samtidigt med panel; Oz (feb 2026) = molnplattform för att köra och styra kodagenter, även tredjeparts; flera modelleverantörer; klient öppen källkod (AGPL) april 2026 enligt Real Python. https://www.warp.dev/newsroom/2026/2/10/warp-launches-oz-the-orchestration-platform-for-cloud-coding-agents | Företagsrapport/marknadsföring, ej verifierad |
| Kiro (AWS) | **Spec-driven**: `requirements.md` (user stories + acceptanskriterier i EARS-notation) → `design.md` → `tasks.md`; hooks som körs på händelser (t.ex. filsparning); "steering"-filer. https://kiro.dev/docs/specs/feature-specs/, https://kiro.dev/docs/specs/concepts | Företagsrapport, ej verifierad (sökutdrag) |
| Conductor (Melty Labs) | Mac-app: flera Claude Code/Codex (m.fl.) parallellt, varje i egen git-worktree med gren, terminal, diff, granskning, PR. Använder personens egna inloggningar; parallellkörning multiplicerar förbrukningen av planen. https://www.conductor.build/docs | Företagsrapport, ej verifierad |
| Claude Squad | Öppen TUI (`cs`): tmux-session + git-worktree per agent; Claude Code, Codex, Gemini, Aider; granska diff, commit/push. "Each task gets its own isolated git workspace". **Ingen automatisk samordning** mellan agenter. https://github.com/smtg-ai/claude-squad | Bevisat: README läst |
| Vibe Kanban (Bloop) | Kanban för agentarbete, 10+ CLI-agenter, arbetsyta med gren/terminal/dev-server, inline-kommentarer till agenten, inbyggd webbläsare. README: **"Vibe Kanban is sunsetting."** Ingen automatisk verifiering beskriven. https://github.com/BloopAI/vibe-kanban | Bevisat: README läst |
| Crystal (Stravu) | Desktop-app för parallella Codex/Claude Code-sessioner i worktrees; **ersatt av Nimbalyst, deprekerad feb 2026**. https://github.com/stravu/crystal | Bevisat: README läst |

Observation [Sannolikt]: kategorin "kör flera CLI-agenter parallellt i worktrees" är redan trängd och konsoliderar
sig (Vibe Kanban avvecklas, Crystal ersatt, Conductor/Warp/OpenHands Canvas/Cursor gör samma sak). Parallell körning av
flera CLI:er är **inte** en hållbar differentiering för Orqestra i sig.

## 9. Återkommande mönster

| Mönster | Vilka har det | Evidensnivå | Betydelse för Orqestra |
|---|---|---|---|
| **En stark agent med verktyg i en loop** som kärna | Alla (Claude Code, Codex, Cursor, Devin, OpenHands, mini-SWE-agent, Lovable, Bolt) | Företagsrapporter; mini-SWE-agent/Agentless visar att enkelt räcker långt | Orqestras `lead`-läge är rätt standard [Sannolikt] |
| **Subagenter för läsning/sökning/rådgivning i egen kontext**, huvudagenten skriver | Claude Code (Explore, Plan), Codex (`explorer`), Amp (Search, Oracle, Librarian), Devin 2026 | Företagsrapporter; Cognitions reviderade slutsats | Subagenter ska ge *information*, inte parallella skrivningar i samma filer |
| **Parallella skrivare endast i separata arbetsytor/filer** | Claude Code agent teams ("Avoid file conflicts"), Codex `worker` med filägarskap, Managed Devins (egna VM:ar), Conductor/Claude Squad (worktrees) | Företagsrapporter; alla varnar för kostnad och samordning | Orqestras `lead_specialists` med områdeslås stämmer; håll det undantag, inte standard |
| **Best-of-N, människan väljer** | Codex cloud (`--attempts`), Cursor `/best-of-n` (flera modeller) | Företagsrapport | Billigt att bygga, flyttar bedömning till användaren |
| **Best-of-N med automatisk domare** | OpenHands (tränad kritiker), Agentless (tester), forskning (SWE-Gym) | Egna rapporter + publicerad forskning | Orqestras "Max quality" (två familjer + blind domare) hör hit; domarens kvalitet avgör [Att testa] |
| **Plan före kod, med människa eller kritiker** | Claude Code plan mode, Cursor Plan Mode, Devin Interactive Planning, Jules plan + Planning Critic, Kiro specs | Företagsrapporter | Alla låter planen vara ett *redigerbart dokument*; Orqestra bör visa planen och låta den redigeras [Sannolikt] |
| **Fräsch granskare utan delad kontext** | Claude Code `/code-review`, Cognition kodgranskningsloop, Jules Critic, Devin Review, Bugbot | Företagsrapporter (Cognition: "do not share any context beforehand") | Stöder Orqestras oberoende granskning med egen kopia |
| **Deterministiska grindar** (tester, typkontroll, Stop-hook, CI) framför prompter | Claude Code hooks, Codex (citerar testloggar), Agentless, v0 autofixers | Företagsrapporter + Agentless-resultat | Kör `npm test`/build/start deterministiskt innan någon modellgranskning [Sannolikt] |
| **Köra och se produkten** (webbläsare, skärmbild) | Lovable webbläsartest, Bolt WebContainers, Claude Code `/verify`, Vibe Kanban webbläsare | Företagsrapporter | Avgörande för spel/appar; billigare kontroller först |
| **Projektminne i repo-filer** (AGENTS.md/CLAUDE.md/rules/knowledge) | Claude Code, Codex, Cursor, Devin Knowledge, Kiro steering, OpenHands skills | Företagsrapporter; AGENTS.md är de facto-standard | Orqestra bör läsa och skriva AGENTS.md i stället för eget format [Sannolikt] |
| **Kontextkompaktering till sammanfattning** | Claude Code, Codex (många `compact*`-moduler), OpenHands condenser | Bevisat i källkod (OpenHands, Codex filnamn) | Leverantörernas CLI:er gör redan detta; Orqestra behöver inte bygga eget inom en agent |
| **Isolerad sandlåda per uppgift** | Codex cloud container, Devin VM, Jules VM, Copilot Actions, OpenHands Docker | Företagsrapporter | Orqestras temp-kopia per uppgift är i linje; VM > container enligt Cognition |
| **Fallback vid kvot-/transienta fel** | OpenHands `FallbackStrategy` (rate limit → reservprofil, per anrop) | Bevisat i källkod | Orqestra kan göra detta *över leverantörer*, vilket en leverantörs-CLI inte gör |

## 10. Vad som fungerar bra (sammanvägt)

1. **Enkel kärna, rik återkoppling.** En agent med skal, tester och möjlighet att köra produkten. [Sannolikt; stöds av
   mini-SWE-agent, Agentless, Claude Code best practices]
2. **Verifiering som harnessen tvingar fram** (Stop-hook, tester, CI), inte som modellen "lovar". [Företagsrapport]
3. **Oberoende granskare med ren kontext**, instruerad att hoppa över stil för att undvika överarbete. [Företagsrapport]
4. **Läsande subagenter** som skyddar huvudagentens kontext. [Företagsrapport]
5. **Urval bland flera kandidater med en stark domare** (tester/kritiker). [Företagsrapport + forskning]
6. **Plan som redigerbart dokument** före långa körningar. [Företagsrapport]

## 11. Vad vi bör undvika

1. **Parallella skrivare i samma kodbas utan ägarskap** – Cognitions Flappy Bird-argument; Claude Code: "Two teammates
   editing the same file leads to overwrites". [Företagsrapport, konsistent över källor]
2. **Att dela upp en sammanhängande produkt i förväg** (Orqestras egen G6/G7 bekräftar samma sak). [Bevisat för
   Orqestra genom egen rotorsaksanalys; Sannolikt generellt]
3. **Granskare som alltid hittar något** och driver fram onödig komplexitet. [Företagsrapport, Claude Code docs]
4. **Att flytta bedömningen till användaren** (best-of-N utan domare) för en produkt som riktar sig till icke-utvecklare.
   [Sannolikt]
5. **Stora team som standard**: Claude Code rekommenderar 3–5, säger att team kostar "significantly more tokens" och
   att lead "can stop early"; Replit-verifieraren föll ofta tillbaka på människan. [Företagsrapport]
6. **Att bygga egen kompaktering, eget minnesformat eller egen parallell-runner** när leverantörernas CLI:er och
   öppna verktyg redan gör det. [Sannolikt]

## 12. Vad ingen (dokumenterat) gör – och vad som redan gör Orqestras idé mindre unik

**Redan gjort av andra (minskar unikheten)** [Sannolikt, utifrån källorna ovan]:

| Orqestra-idé | Vem gör det redan |
|---|---|
| Leverantörsoberoende / flera modellfamiljer | Cursor, Warp, Amp, bolt.diy, OpenHands, Factory |
| Köra Claude Code + Codex + Gemini CLI som utbytbara agenter | OpenHands Agent Canvas, Conductor, Claude Squad, Vibe Kanban, Warp Oz |
| Best-of-N över modeller | Cursor `/best-of-n`, Codex cloud (samma familj) |
| Korsfamiljsgranskning / rådgivare från annan leverantör | Amp Oracle (Claude-huvudagent + OpenAI-resonemangsmodell) |
| Oberoende granskare, planerings-/kodkritiker | Jules Critic + Planning Critic, Claude Code `/code-review`, Devin Review, Bugbot |
| Automatisk omkörning när en kritiker ger låg poäng | OpenHands `IterativeRefinementConfig` (tröskel 0.6, max 3) |
| Orchestrator–worker med isolerade arbetare | Managed Devins, Claude Code agent teams, Codex roller |
| Fallback vid kvotgräns | OpenHands `FallbackStrategy` (inom konfigurerade profiler) |

**Inte hittat dokumenterat hos någon (möjlig differentiering)** [Hypotes – "inte hittat" är inte bevis för att det
saknas; flera värdar var blockerade]:

1. **Automatisk, blind korsfamiljsdomare över hela byggen** (Claude-bygge mot Codex-bygge, bedömt av kod + körning +
   en tredje modell), där *systemet* väljer och användaren slipper jämföra diffar. Cursor/Codex låter människan välja;
   OpenHands kritiker är samma stack. Orqestras "Max quality" ligger här.
2. **Sömlöst övertagande mellan leverantörer mitt i ett bygge** (kvotgräns på Claude-prenumerationen → Codex tar över
   samma arbetsyta med projektminne och plan). OpenHands fallback är per anrop och inom en agent, inte mellan
   prenumerationsbaserade CLI:er.
3. **Routning över personens egna prenumerationer** (Claude Max, ChatGPT-plan) som resursbudget, med kostnad räknad
   i planens kvot och inte bara i API-kronor. Conductor nämner bara att parallellkörning tär på planen.
4. **Mätbar produktkvalitet mot fristående CLI:er** som en del av produkten (Orqestras benchmark med Playwright-bedömning,
   Wilson/bootstrap). Ingen av produkterna publicerar sådana jämförelser mot sig själva utan orkestrering.
5. **Ett gemensamt projektminne som båda familjernas CLI:er läser** (AGENTS.md + Orqestras beslut/plan) – tekniskt
   lätt att kopiera, men ingen produkt verkar positionera sig på det.

Risk: punkterna 1–3 är funktioner som Cursor, Warp, OpenHands eller Amp kan lägga till snabbt. Det som är svårare att
kopiera är **bevisen** (punkt 4) och **kalibrerad routing/domare** byggd på egna mätdata. [Hypotes]

## Viktigaste slutsatser (max 10 punkter)

1. **Alla ledande produkter har en stark agent med verktyg som kärna**; multiagent används som tillägg (läsande
   subagenter, granskare, isolerade parallella deluppgifter). Orqestras byte till `lead` som standard följer branschen. [Sannolikt]
2. **"En skrivare per arbetsyta"** är den mest konsekventa lärdomen (Cognition 2025→2026, Claude Code agent teams,
   Codex `worker`-filägarskap). Parallella skrivare endast i separata worktrees/filer. [Företagsrapport, konsistent]
3. **Verifiering är det som skiljer bra från dåligt**: deterministiska grindar (tester, build, start, Stop-hook) +
   köra och se produkten + fräsch granskare utan delad kontext. [Företagsrapport + Agentless/OpenHands]
4. **Best-of-N finns redan** (Codex cloud, Cursor över modeller) men med *människan* som domare. Automatisk domare
   finns i OpenHands (tränad kritiker, egen rapport +5.8 pp vid N=5) och Agentless (tester). [Företagsrapport]
5. **Leverantörsoberoende och att köra flera CLI-agenter är inte unikt** (Cursor, Warp Oz, OpenHands Canvas,
   Conductor, Claude Squad, Vibe Kanban). Kategorin parallell-runners konsoliderar (Vibe Kanban avvecklas, Crystal ersatt). [Bevisat: README; Sannolikt för tolkningen]
6. **Korsfamiljsgranskning finns redan kommersiellt i liten form**: Amps Oracle (OpenAI-modell som rådgivare till
   Claude-agent). [Företagsrapport, ej verifierad]
7. **Enkelhet konkurrerar**: mini-SWE-agent (bara bash, ~100 rader) rapporterar >74 % på SWE-bench Verified;
   Agentless slog agenter med fast pipeline för $0.34/ärende (2024). [Företagsrapport/projektens egna siffror]
8. **App-byggarna satsar på billig-först-verifiering och att köra produkten** (Lovable verifieringstrappa,
   v0 deterministiska/strömmande autofixers, Bolt i webbläsaren). [Företagsrapport, ej verifierad]
9. **Projektminne konvergerar mot AGENTS.md**; Orqestra bör använda det i stället för ett eget format. [Sannolikt]
10. **Möjlig differentiering**: automatisk blind korsfamiljsdomare, sömlöst övertagande mellan prenumerationer vid
    kvotgräns, routning över personens egna planer, och framför allt *publicerade mätningar* mot fristående CLI:er. [Hypotes]

## Vad som behöver testas

- [Att testa] Slår Orqestras "Max quality" (Claude-bygge + Codex-bygge + blind domare) den bästa av två **samma-familj**-
  försök till samma kostnad? Annars är korsfamiljen inte värdet, bara N.
- [Att testa] Träffar den blinda domaren rätt vinnare? Mät mot Playwright-/testutfall och mänsklig bedömning
  (jfr OpenHands: kritiker 73.8 % mot slump 57.9 %, egen rapport).
- [Att testa] Ger en fräsch korsfamiljsgranskare fler *verkliga* fel (inte stilfynd) än en samma-familjsgranskare?
- [Att testa] Kostnad/kvalitet för verifieringstrappan: tester → start → interaktionsprov → modellgranskning, jämfört med
  alltid full granskning.
- [Att testa] Ett övertagande Claude → Codex mitt i ett bygge (vid simulerad kvotgräns): behåller det kvaliteten?
- [Att testa] `lead` mot `lead_specialists` på kopplade produkter (spel): vinner specialister i tid utan att förlora sammanhållning?

## Osäkerheter

- **Många primärkällor var blockerade** i denna miljö: cursor.com, forum.cursor.com, cognition.ai/.com, docs.devin.ai,
  learn.chatgpt.com (Codex officiella dokumentation), openhands.dev, arxiv.org, huggingface.co, docs.github.com m.fl.
  Uppgifter om Cursor, Devin, Jules, Amp, Factory, Copilot, Warp, Kiro, Lovable, v0, Replit och Codex best-of-N
  bygger på sökmotorns utdrag och är märkta "ej verifierad". Siffror från dessa ska läsas om innan de används i rapporten.
- Produkterna ändras snabbt (Claude Code-dokumentationen nämner versioner v2.1.2xx–3xx; Cursor tog bort/ändrade
  best-of-N i vissa vyer 2026). Läget gäller 2027-01-01.
- Alla benchmarksiffror här är företagens eller projektens egna (SWE-bench Verified, Aiders benchmark, Terminal-Bench);
  inga är oberoende replikerade i denna genomgång.
- "Ingen gör X" bygger på vad som hittades; frånvaro i dokumentationen bevisar inte att funktionen saknas.
- Interna detaljer (routing, compaction-prompter, hur domare/kritiker kalibreras) är okända för alla proprietära produkter.
