# P2: Agentramverk och deras orkestreringsmönster

Forskningsagent P2, nattlig studie 1 januari 2027. Underlag, inte beslut. Källor lästa med WebFetch/WebSearch samma natt;
Orqestras kod läst på grenen `Philip` (commit 14edc094), katalogen `apps/desktop/src/main/team/` m.fl.

Märkning: [Bevisat], [Företagsrapport], [Marknadsföring], [Sannolikt], [Hypotes], [Att testa] enligt studiereglerna.
OBS: ramverksdokumentation beskriver vad ramverket *gör*. Att ett mönster finns i dokumentationen är
[Företagsrapport]-nivå om *hur väl* det fungerar; det bevisar bara att mönstret är implementerat och stött.


## Metod och källäge

- Ramverkens dokumentation lästes **i källform från deras GitHub-repon** (sparse clone, HEAD 1 januari 2027), eftersom
  sessionens nätverk stoppar docs-webbplatserna (docs.langchain.com, google.github.io, docs.crewai.com,
  learn.microsoft.com, microsoft.github.io, arxiv.org, temporal.io, modelcontextprotocol.io). Innehållet är detsamma som
  webbplatserna bygger från, men **länkarna nedan pekar på GitHub-filerna**, som går att öppna.
- Repon: `langchain-ai/docs`, `openai/openai-agents-python`, `google/adk-docs`, `microsoft/autogen`,
  `microsoft/agent-framework`, `crewAIInc/crewAI`, `a2aproject/A2A`, `modelcontextprotocol/modelcontextprotocol`.
- Inga betalda verktyg användes (inte Firecrawl). Forskningsartiklar på arXiv kunde inte öppnas: de citeras bara om
  innehållet gick att verifiera via en annan tillåten källa, annars märks de "ej verifierad".

## 1. LangGraph / LangChain

Källor: [multi-agent/index.mdx](https://github.com/langchain-ai/docs/blob/main/src/oss/langchain/multi-agent/index.mdx),
[checkpointers.mdx](https://github.com/langchain-ai/docs/blob/main/src/oss/langgraph/checkpointers.mdx),
[persistence.mdx](https://github.com/langchain-ai/docs/blob/main/src/oss/langgraph/persistence.mdx),
[deepagents/subagents.mdx](https://github.com/langchain-ai/docs/blob/main/src/oss/deepagents/subagents.mdx),
[deepagents/benchmarks.mdx](https://github.com/langchain-ai/docs/blob/main/src/oss/deepagents/benchmarks.mdx).

| Mönster | Hur det fungerar | Tillstånd/kontext |
|---|---|---|
| Subagents (= agent-as-tool, supervisor via verktyg) | En huvudagent anropar underagenter som verktyg; all routning går via huvudagenten | Underagenten är tillståndslös och ser bara uppgiftsbeskrivningen ("context quarantine"); huvudagenten får bara slutresultatet |
| Handoffs (swarm) | Ett verktygsanrop ändrar en tillståndsvariabel som byter aktiv agent | Delad meddelandehistorik; aktiv agent består mellan turer |
| Skills | En agent laddar specialprompter vid behov | Allt hamnar i samma kontext |
| Router | Ett klassificeringssteg skickar till en eller flera agenter, resultatet slås ihop | Tillståndslöst |
| Custom workflow | Deterministisk graf med agentnoder inbäddade | Explicit graf-tillstånd |

Fynd:
- Dokumentationens första stycke: *"not every complex task requires this approach—a single agent with the right
  (sometimes dynamic) tools and prompt can often achieve similar results."* Skälen till multiagent anges som tre:
  kontexthantering, distribuerad utveckling (olika team äger delar) och parallellisering. [Företagsrapport]
- "At the center of multi-agent design is context engineering—deciding what information each agent sees." [Företagsrapport]
- Prestandajämförelsen (anrop/tokens per mönster: t.ex. subagents 4 anrop mot 3 för en enkel uppgift, men ~9K mot ~15K
  tokens för en uppgift över tre domäner) är en **illustrativ räkning, inte en mätning**. [Företagsrapport]
- `langgraph-supervisor`-biblioteket: LangChain rekommenderar nu att bygga supervisor-mönstret *direkt med verktyg* i
  stället för biblioteket (enligt referenssidan, sedd via sökresultat, ej öppnad). [Företagsrapport, ej verifierad i källtext]
- Deep Agents (LangChains egen kodagent-harness): underagenter finns för kontextisolering. Dokumentet listar när de
  **inte** ska användas: *"Simple, single-step tasks"*, *"When you need to maintain intermediate context"*, *"When the
  overhead outweighs benefits"*. Två lägen: isolerad (bara uppgiften) eller *fork* (ärver förälderns historik, får inte
  själv delegera). [Företagsrapport]
- Deep Agents benchmarksida (körningar okt–dec 2026 mot Claude Code, Codex, Pi på Terminal-Bench 4.0 m.fl.): en
  generisk harness är "competitive with provider-native harnesses". Sidan påpekar att skillnader mellan harnesses ofta
  beror på *"the thoroughness with which they verify their work"* och att skillnader under cirka fem poäng är brus.
  [Företagsrapport] – relevant för Orqestra: verifieringsgrad, inte antal agenter, förklarar spridningen.

Durable execution och HITL:
- Checkpointer sparar hela graf-tillståndet vid varje *super-step* (en "tick" där alla schemalagda noder körs,
  eventuellt parallellt). Lyckade noders skrivningar sparas per nod ("pending writes"), så att en omstart efter ett fel
  **inte kör om lyckade parallella noder**. Replay från en äldre checkpoint kör om LLM-anrop efter den punkten.
  Tre hållbarhetslägen: `exit`, `async`, `sync`. [Företagsrapport – dokumenterad semantik]
- Human-in-the-loop = `interrupt()` i en nod + återuppta med `Command(resume=...)` på samma `thread_id`; kräver checkpointer.
- Minne: *checkpointer* = korttidsminne per tråd; *store* = långtidsminne över trådar (namnrymder, valfri semantisk sökning).

## 2. OpenAI Agents SDK

Källor: [multi_agent.md](https://github.com/openai/openai-agents-python/blob/main/docs/multi_agent.md),
[handoffs.md](https://github.com/openai/openai-agents-python/blob/main/docs/handoffs.md),
[guardrails.md](https://github.com/openai/openai-agents-python/blob/main/docs/guardrails.md),
[tracing.md](https://github.com/openai/openai-agents-python/blob/main/docs/tracing.md),
[sessions/index.md](https://github.com/openai/openai-agents-python/blob/main/docs/sessions/index.md),
[running_agents.md](https://github.com/openai/openai-agents-python/blob/main/docs/running_agents.md),
[sandbox_agents.md](https://github.com/openai/openai-agents-python/blob/main/docs/sandbox_agents.md).

| Begrepp | Innebörd | Kontext |
|---|---|---|
| Agents as tools (`Agent.as_tool()`) | En manager behåller samtalet och anropar specialister; äger slutsvaret | Specialisten får bara verktygsargumentet |
| Handoff | Triage lämnar över samtalet; specialisten är aktiv tills nästa handoff; **ingen automatisk återgång** | Mottagaren ser **hela historiken** om inte `input_filter`/`nest_handoff_history` (beta) filtrerar |
| Guardrails | Input-, output- och verktygs-guardrails; *tripwire* avbryter körningen | Körs parallellt eller blockerande |
| Tracing | Trace = hela arbetsflödet, spans = LLM-anrop, verktyg, handoffs, guardrails | Inbyggt, exporterbart |
| Sessions | Klientsidig historik (SQLite, SQLAlchemy, krypterad) | Per samtal |
| `RunState` | Serialiserbart tillstånd för HITL-pauser och återupptagning | `to_json()`/`from_json()` |
| Durable | Integrationer med Temporal, Restate, DBOS, Dapr | Utanför SDK:n |

Fynd:
- Dokumentet delar orkestrering i **"via LLM"** och **"via code"**, och säger: *"orchestrating via code makes tasks more
  deterministic and predictable, in terms of speed, cost and performance."* Kodmönstren som nämns: strukturerad
  klassificering följt av val i kod, kedjor, **en while-loop med en uppgiftsagent och en bedömaragent tills
  kriterierna är uppfyllda (evaluator–optimizer)**, och parallellkörning med `asyncio.gather`. [Företagsrapport]
- Rådet för LLM-orkestrering är att investera i prompter, övervaka och iterera, låta agenten själv förbättras, och
  **ha specialiserade agenter snarare än generella** – samt att utvärdera mot fall från traces före och efter varje
  ändring. [Företagsrapport]
- Nyare: **Sandbox Agents** – *"Modern agents work best when they can operate on real files in a filesystem."* SDK:n
  ger agenten en beständig arbetsyta med filer, skal och sparat sandlådetillstånd (snapshots). [Företagsrapport]
  Motsvarar Orqestras G1-slutsats (arbetare behöver verktyg och arbetsyta).
- Varning i dokumentet: lokal Unix-sandlåda ger ingen OS-isolering på Linux och inget nätverksskydd på macOS.
  [Företagsrapport] – relevant för Orqestras tool-workspace (kopia i temp är inte en sandlåda i säkerhetsmening).

## 3. Google Agent Development Kit (ADK)

Källor: [workflows/index.md](https://github.com/google/adk-docs/blob/main/docs/workflows/index.md),
[workflows/patterns.md](https://github.com/google/adk-docs/blob/main/docs/workflows/patterns.md),
[workflows/collaboration.md](https://github.com/google/adk-docs/blob/main/docs/workflows/collaboration.md),
[graphs/retry.md](https://github.com/google/adk-docs/blob/main/docs/graphs/retry.md),
[runtime/resume.md](https://github.com/google/adk-docs/blob/main/docs/runtime/resume.md),
[agents/models/fallback.md](https://github.com/google/adk-docs/blob/main/docs/agents/models/fallback.md).

| Byggsten | Innebörd |
|---|---|
| `LlmAgent` med `sub_agents` | LLM-styrd delegering via `transfer_to_agent` (kräver bra `description` på varje underagent) |
| `AgentTool` | Explicit anrop av en agent som verktyg (agent-as-tool) |
| Workflow agents: `SequentialAgent`, `ParallelAgent`, `LoopAgent` | **Deterministiska** mallar utan LLM i styrningen |
| Graph-/dynamic workflows (ADK 2.0) | Agenter och deterministiska noder i en graf eller i vanlig kod |
| Collaboration modes (ADK 2.0) | Underagent i läge *chat*, *task* (återgår automatiskt via `finish_task`) eller *single-turn* |
| Shared session state | Stegen kommunicerar genom `state` (`output_key`), inte genom samtal |
| Resume (Python 1.16+) | Arbetsflödet kan återupptas efter avbrott |
| Retry/timeout per nod | Omförsök med backoff och tidsgräns per nod |
| Model fallback (v2.9, experimentell) | Ordnad lista av modeller; byte vid 429/503, även till **annan leverantör** |

Dokumenterade mönster (patterns.md): coordinator/dispatcher, sequential pipeline, parallel fan-out/gather, hierarchical
task decomposition, **generate and review** (generator + kritiker), **iterative refinement** (loop tills kvalitetsgräns
eller max varv), human-in-the-loop (inkl. `PolicyEngine` som kräver bekräftelse före verktygsanrop). [Företagsrapport]

- ADK:s motivering för arbetsflöden är **förutsägbarhet, tillförlitlighet och struktur** och *"limiting data contexts
  for given tasks"* – inte kvalitet i sig. [Företagsrapport]
- ADK har inget eget dokument om "när man inte ska använda multiagent" som jag hittade; workflows/index.md motiverar
  uppdelning när en monolitisk agent blir svår att *utveckla, utvärdera och underhålla*. [Sannolikt – inget
  kvalitetspåstående]

## 4. Microsoft: AutoGen → Magentic-One → Microsoft Agent Framework

Källor: [autogen README](https://github.com/microsoft/autogen/blob/main/README.md),
[Magentic-One-orkestratorn i AutoGen](https://github.com/microsoft/autogen/blob/main/python/packages/autogen-agentchat/src/autogen_agentchat/teams/_group_chat/_magentic_one/_magentic_one_orchestrator.py),
[agent-framework README](https://github.com/microsoft/agent-framework/blob/main/README.md),
[orchestrations README](https://github.com/microsoft/agent-framework/blob/main/python/packages/orchestrations/README.md),
[_magentic.py](https://github.com/microsoft/agent-framework/blob/main/python/packages/orchestrations/agent_framework_orchestrations/_magentic.py),
Magentic-One-artikeln [arXiv 2411.04468](https://arxiv.org/abs/2411.04468) (ej öppnad: arxiv.org är stoppad i sessionen; siffror nedan bara via sökresultatets sammanfattning).

- **AutoGen är arkiverat** (README: *"Project archived and no longer maintained"*, inga säkerhetsfixar); nya användare
  hänvisas till Microsoft Agent Framework (MAF). [Bevisat – läst i repot] Lärdom: ramverk i detta fält byts ut på 1–2 år;
  Orqestra bör inte bygga på ett tredjepartsramverk för kärnorkestreringen utan kunna byta.
- **Magentic-One-orkestratorn (källkod läst):** en yttre loop bygger en *Task Ledger* (fakta + plan) och en inre loop
  fyller i en *Progress Ledger* varje varv med fälten `is_request_satisfied`, `is_progress_being_made`, `is_in_loop`,
  `instruction_or_question`, `next_speaker`. Ingen framsteg eller en loop → `n_stalls += 1`; framsteg → `n_stalls - 1`.
  Vid `n_stalls >= max_stalls` (standard **3**) uppdateras fakta och plan och den yttre loopen startar om (omplanering).
  [Bevisat – kod läst]
- Enligt sökresultatets sammanfattning av artikeln: "statistically competitive" mot state of the art på GAIA,
  AssistantBench och WebArena (38 % GAIA, 32,8 % WebArena). [Företagsrapport/forskningsrapport, ej verifierad i källtext]
- **MAF** (aktivt, HEAD 31 dec 2026): orkestreringsbyggare `Sequential`, `Concurrent` (fan-out/aggregering),
  `Handoff` ("decentralized agent routing where agents decide handoff targets"), `GroupChat` (orkestratorstyrt samtal med
  valfri `selection_func` i kod) och `Magentic` (manager-agent med `max_stall_count=3`, `max_reset_count`,
  `max_round_count` och valfri `require_plan_signoff` – människan godkänner den första planen). Checkpointing,
  human-in-the-loop, time travel och OpenTelemetry är inbyggda; durable körning via en separat Durable Task-utökning.
  [Företagsrapport – dokumenterat/kod läst]
- MAF:s README säger att ramverket passar om man *"need[s] orchestration beyond a single prompt or stateless chat loop"*
  – dvs. en uttalad tröskel, inte ett standardval. [Företagsrapport]

## 5. CrewAI

Källor: [concepts/processes.mdx](https://github.com/crewAIInc/crewAI/blob/main/docs/edge/en/concepts/processes.mdx),
[learn/hierarchical-process.mdx](https://github.com/crewAIInc/crewAI/blob/main/docs/edge/en/learn/hierarchical-process.mdx),
[introduction.mdx](https://github.com/crewAIInc/crewAI/blob/main/docs/edge/en/introduction.mdx),
[concepts/flows.mdx](https://github.com/crewAIInc/crewAI/blob/main/docs/edge/en/concepts/flows.mdx).

- Två processer: **sequential** (standard) och **hierarchical** (en `manager_llm`/`manager_agent` delegerar, "validerar"
  resultat). Delegering är numera **avstängd som standard** ("Delegation is now disabled by default to give users
  explicit control"). [Företagsrapport]
- CrewAI:s egen rekommendation: *"For any production-ready application, start with a Flow."* En Flow (händelsestyrd,
  deterministisk kod med tillstånd och `@persist`) är ryggraden; en Crew (autonoma agenter) används *inom* ett steg som
  behöver autonomi. [Företagsrapport] – Samma riktning som OpenAI ("orchestrate via code") och ADK (workflow agents).
- Kända problem med hierarchical: forumtrådar och en Towards Data Science-artikel ("Why CrewAI's Manager-Worker
  Architecture Fails — and How to Fix It", [länk](https://towardsdatascience.com/why-crewais-manager-worker-architecture-fails-and-how-to-fix-it/))
  beskriver att managern delegerar till fel agent, inte hittar sina medarbetare och gör jobbet själv, eller kör alla
  agenter. Exempel: [forumtråd 3179](https://community.crewai.com/t/manager-agent-delegates-task-to-wrong-agent-in-a-hierarchical-process/3179),
  [tråd 2690 "Does hierarchical process even work?"](https://community.crewai.com/t/does-hierarchical-process-even-work-your-experience-is-highly-appreciated/2690).
  **Ej verifierad** – jag kunde bara läsa sökresultatens sammanfattning, inte sidorna. [Hypotes om mönstret: en
  LLM-manager som väljer arbetare är skör]

## 6. Anthropic: Claude Agent SDK och Claude Code (subagents, agent teams, dynamic workflows)

Källor: [Agent SDK: Subagents](https://code.claude.com/docs/en/agent-sdk/subagents),
[Agent teams](https://code.claude.com/docs/en/agent-teams.md),
[Dynamic workflows](https://code.claude.com/docs/en/workflows.md) (alla lästa 1 jan 2027).

| Mekanism | Vem håller planen | Var mellanresultat bor | Avbrott | Skala |
|---|---|---|---|---|
| Subagents | Claude, tur för tur | Huvudagentens kontext (bara slutrapporten) | Turen startar om | Några per tur |
| Agent teams (experimentell) | Lead-agenten | Delad uppgiftslista + brevlådor | Teammates fortsätter | En handfull |
| Dynamic workflows | **Ett skript (kod)** | Skriptvariabler | **Återupptas** (cache per agent) | Dussintals–hundratals |

(Tabellen återger dokumentets jämförelse.) [Företagsrapport]

Detaljer som direkt berör Orqestra:
- **Subagent-kontext:** en icke-fork-subagent får *inte* förälderns historik eller systemprompt; den får sin egen prompt,
  uppgiftstexten, CLAUDE.md och verktygen. Bara slutrapporten går tillbaka. En *fork* ärver hela samtalet. Per subagent:
  `tools`, `model`, `effort`, `permissionMode`, `maxTurns` (partiell rapport + återupptagning). [Företagsrapport]
- **Gränser:** djup 3, upp till 64 samtidiga, `maxBudgetUsd`. *"Claude Opus 5 delegates to subagents more readily than
  earlier models"* – därför lägger Claude Codes egen systemprompt för Opus 5 till en rad om att **inte anropa Agent-verktyget
  om inte användaren ber om det**. [Företagsrapport] → Leverantören själv bromsar delegering i sin kodagent.
- **Agent teams:** *"add coordination overhead and use significantly more tokens than a single session. They work best
  when teammates can operate independently. For sequential tasks, same-file edits, or work with many dependencies, a
  single session or subagents are more effective."* Råd: 3–5 teammates, 5–6 uppgifter var, undvik att två redigerar samma
  fil, *"Start with research and review"* (inte parallell implementation). Kända problem: leaden börjar själv
  implementera i stället för att vänta, uppgiftsstatus släpar, leaden avslutar för tidigt. [Företagsrapport]
- **Dynamic workflows:** *"A workflow moves the plan into code."* Skriptet (JavaScript) håller loop, förgrening och
  mellanresultat; Claudes kontext får bara svaret. Kvalitetsmönster som uttryckligen nämns: **oberoende agenter granskar
  varandras fynd adversariellt** och **planer från flera vinklar vägs mot varandra**. Körningen är **återupptagbar**
  (färdiga agenter returnerar sparade resultat; deterministisk omspelning, därför är `Date.now()`/`Math.random()`
  förbjudna i skriptet), **pausar vid prenumerationens användningsgräns och fortsätter efter återställning** (högst två
  väntor, inom 24 h), startar om en agent som tystnat (högst 5 omstarter), och varnar vid >25 agenter eller >1,5 M
  tokens. Strukturerade svar valideras mot schema med upp till 5 försök. [Företagsrapport]
- **Konkurrensbetydelse:** Flera av Orqestras "egna" tillförlitlighetsfunktioner (watchdog för tysta anrop, paus och
  fortsättning vid kvotgräns, återupptagning efter omstart, adversariell granskning, parallella agenter i isolerade
  kopior, godkännande av plan före körning) **finns nu inbyggda i Claude Code**. [Bevisat – dokumentation läst] Orqestras
  unika del kan därför inte vara dessa mekanismer i sig, utan det Claude Code *inte* gör: flera leverantörer, oberoende
  granskning från en annan modellfamilj och övertagande mellan leverantörer. [Sannolikt]

## 7. Protokoll och durable execution (kort)

- **MCP** ([spec 2026-07-28](https://github.com/modelcontextprotocol/modelcontextprotocol/tree/main/docs/specification/2026-07-28)):
  agent ↔ verktyg/resurser. Senaste versionen har bl.a. *elicitation* (servern frågar användaren) och *Tasks* (asynkrona,
  långa körningar) som utökning. [Företagsrapport]
- **A2A** ([a2a-and-mcp.md](https://github.com/a2aproject/A2A/blob/main/docs/topics/a2a-and-mcp.md),
  [life-of-a-task.md](https://github.com/a2aproject/A2A/blob/main/docs/topics/life-of-a-task.md)): agent ↔ agent mellan
  *ogenomskinliga* agenter. Agent Card (JSON-visitkort med förmågor), `Message` för enkla utbyten och `Task` med livscykel
  (`working`, `input-required`, `auth-required`, `completed`, `failed`, `canceled`, `rejected`), `contextId` för
  sammanhang. A2A och MCP beskrivs som kompletterande. [Företagsrapport]
  → För Orqestra: Claude Code och Codex *är* ogenomskinliga agenter bakom CLI. A2A:s uppgiftslivscykel är en färdig
  vokabulär för Orqestras uppgiftstillstånd; inget behov att implementera protokollet nu. [Hypotes]
- **Durable execution** (Temporal, DBOS, Restate, Dapr): OpenAI Agents SDK har officiella integrationer med alla fyra
  ([running_agents.md](https://github.com/openai/openai-agents-python/blob/main/docs/running_agents.md)); MAF har en Durable
  Task-utökning. Idén: varje steg (LLM-anrop, verktyg) loggas, och efter en krasch spelas arbetsflödet om deterministiskt
  från loggen. [Företagsrapport] För en skrivbordsapp är en extern motor (Temporal-server) överdimensionerad; DBOS-liknande
  "loggat steg i SQLite" är den lätta varianten. [Sannolikt]

## 8. Jämförelse över ramverken

| Dimension | LangGraph | OpenAI SDK | Google ADK | MS Agent Framework | CrewAI | Claude Code / Agent SDK |
|---|---|---|---|---|---|---|
| Centraliserad | Supervisor / subagents | Agents as tools | Coordinator + `AgentTool` | GroupChat, Magentic | Hierarchical | Subagents, agent-team-lead |
| Decentraliserad | Swarm / handoffs | Handoffs | `transfer_to_agent` | Handoff | – | Agent teams (peer-meddelanden) |
| Statiskt flöde i kod | Graf / custom workflow | "Orchestrating via code" | Sequential/Parallel/Loop, graf | Sequential/Concurrent, graf | **Flows (rekommenderas först)** | **Dynamic workflows (skript)** |
| Kontext till underagent | Isolerad eller delad state | Handoff: hela historiken (filter valfritt); tool: bara argument | Delad session-state | Delad konversation | Task `context` | Isolerad (eller fork) |
| Fel/omstart | Checkpoint per super-step, pending writes | `RunState` + Temporal/DBOS/Restate/Dapr | Resume, retry/timeout per nod, model fallback | Checkpoints, time travel, Durable Task | `@persist` | Workflow-cache per agent, paus vid kvot, stall-omstart |
| HITL | `interrupt()` + `Command(resume)` | Verktygsgodkännande, `RunState` | `PolicyEngine`, confirmation | `require_plan_signoff`, request info | Human feedback i Flows | Plangodkännande, permission prompts |
| Tracing | LangSmith | Inbyggd trace/span | Observability-integrationer | OpenTelemetry | Telemetri | Transkript per subagent, `/workflows`-vy |

(Alla celler: [Företagsrapport – dokumenterad funktion], inte mätt kvalitet.)

**Handoff kontra agent-as-tool** – vad dokumenten faktiskt säger:
- Agent-as-tool: en ägare av slutsvaret, isolerad kontext, parallellt möjligt, ett extra anrop för att samla ihop
  (LangChain, OpenAI). Lämpar sig för "bounded subtask".
- Handoff: kontrollen flyttas, mottagaren ser historiken, sekventiellt, **ingen automatisk återgång** (OpenAI). Exemplen
  i alla ramverk är **kundtjänst/triage** – samtalsrouting, inte mjukvarubygge. [Sannolikt]
- För kodbygge återfinns nästan uteslutande agent-as-tool/subagent-mönstret (Claude Code, Deep Agents, OpenAI Sandbox
  Agents, Codex). [Sannolikt]

**Centraliserat kontra decentraliserat:** Ingen av ramverksdokumentationerna påstår att decentraliserad (swarm/peer)
orkestrering ger högre kvalitet. Decentraliserat motiveras med färre anrop vid upprepade frågor (LangChain-räkningen)
och direkt användarkontakt. Claude Codes agent teams (decentraliserat) är **experimentellt** och rekommenderas främst för
research och granskning. [Företagsrapport/Sannolikt]

## 9. Återkommande mönster (beprövade i betydelsen "oberoende implementerade överallt")

| # | Mönster | Finns i | Status |
|---|---|---|---|
| M1 | **En agent med verktyg som standard**; multiagent bara för kontextisolering, parallellitet eller separat ägarskap | LangChain, Claude (agent teams, Opus 5-bromsen), MAF-README, Deep Agents | [Sannolikt – konsensus i dokumentation] |
| M2 | Subagent/agent-as-tool med **isolerad kontext som returnerar en sammanfattning** | Alla sex | [Sannolikt] |
| M3 | **Orkestrering i kod** (sekvens, fan-out/gather, loop) med LLM inuti stegen | Alla sex; trenden 2025→2026 går *mot* kod (CrewAI Flow-först, Claude workflows, ADK 2.0-grafer, LangChain avråder från sitt supervisor-bibliotek) | [Sannolikt] |
| M4 | **Generator + granskare i loop med maxantal varv** | ADK (generate-and-review, iterative refinement), OpenAI (while-loop), Claude workflows (adversariell verifiering), Magentic-One | [Sannolikt] |
| M5 | **Checkpoint + återupptagning**, deterministisk omspelning | LangGraph, MAF, ADK, OpenAI, CrewAI, Claude workflows | [Sannolikt] |
| M6 | **HITL = paus på sparat tillstånd**, ofta godkännande av planen | LangGraph, MAF Magentic, Claude workflows, OpenAI | [Sannolikt] |
| M7 | **Hårda tak**: max varv, max stalls (3), djup, samtidighet, budget | Magentic-One, MAF, Claude SDK, CrewAI | [Sannolikt] |
| M8 | **Modellreserv vid 429/503**, även till annan leverantör | ADK (experimentell), Claude workflows (väntar på återställning) | [Sannolikt] |
| M9 | **Tracing med spans** per LLM-anrop/verktyg/handoff; konvergens mot OpenTelemetry | OpenAI, MAF, ADK, LangSmith | [Sannolikt] |
| M10 | **Per-agent verktygs- och behörighetsbegränsning** | Claude (`tools`, `permissionMode`), OpenAI (tool guardrails), ADK (`PolicyEngine`) | [Sannolikt] |
| M11 | **Arbetsyta med riktiga filer och skal** för kodagenter | OpenAI Sandbox Agents, Deep Agents backends, Claude Code | [Sannolikt] |

Vad som **inte** återkommer: LLM-styrd manager som själv väljer arbetare utan kodregler (CrewAI hierarchical – har
dokumenterade problem och är avstängd som standard för delegering), fria peer-to-peer-samtal mellan skrivande agenter,
och konsensus "tills alla godkänner". [Sannolikt]

## 10. Vad ramverken själva säger om när man INTE ska använda multiagent

| Källa | Citat / innehåll | Märkning |
|---|---|---|
| LangChain multi-agent | "not every complex task requires this approach—a single agent with the right (sometimes dynamic) tools and prompt can often achieve similar results" | [Företagsrapport] |
| Deep Agents | Inte för "Simple, single-step tasks", "When you need to maintain intermediate context", "When the overhead outweighs benefits" | [Företagsrapport] |
| Claude agent teams | "For sequential tasks, same-file edits, or work with many dependencies, a single session or subagents are more effective"; "Start with research and review" | [Företagsrapport] |
| Claude Agent SDK | Claude Codes systemprompt för Opus 5 säger åt modellen att inte anropa Agent-verktyget om inte användaren ber om det | [Företagsrapport] |
| Claude workflows | En körning "can use meaningfully more tokens than working through the same task in conversation"; prova på en liten del först | [Företagsrapport] |
| OpenAI SDK | Kod-orkestrering är "more deterministic and predictable, in terms of speed, cost and performance" | [Företagsrapport] |
| CrewAI | "For any production-ready application, start with a Flow" (deterministisk ryggrad) | [Företagsrapport] |
| MAF | Passar när man behöver "orchestration beyond a single prompt or stateless chat loop" | [Företagsrapport] |
| Cognition (Devin), juni 2025, ["Don't Build Multi-Agents"](https://cognition.ai/blog/dont-build-multi-agents) | Dela hela kontexten (spår, inte bara meddelanden); handlingar bär implicita beslut; parallella skrivande agenter fattar motstridiga beslut. Uppföljning april 2026 ([länk](https://cognition.ai/blog/multi-agents-working)): invändningen gäller fortfarande svärmar av parallella *skrivare*; dela källor och plan, men **håll skrivandet enkeltrådat**. | **Ej verifierad** (bara sökresultat; sidan ej öppnad) |

Sammantaget: dokumenten är ovanligt samstämmiga. Multiagent motiveras av **kontextgränser, parallell läsning/utforskning
och oberoende delar**, inte av att fler agenter ger bättre produkter. Parallell *implementering* i samma kodbas är det
område där samtliga källor som berör saken varnar. [Sannolikt]

## 11. Kartläggning mot Orqestras koncept

Läst i `apps/desktop/src/main/` (gren `Philip`). Storlek: `team/` har cirka 15 300 rader kod utan tester (30 700 med),
varav `runner.ts` 5 378 rader. [Bevisat – räknat]

| Orqestra-koncept (fil) | Vad koden gör | Motsvarande etablerat mönster | Bedömning |
|---|---|---|---|
| **Triage / trafikpolis** (`triage.ts`) | Regler i kod, osäkra fall till billigaste modellen som strikt JSON; vid osäkerhet alltid orkestrera | Router (LangChain), klassificera-och-välj-i-kod (OpenAI) | **Etablerat** [Sannolikt]. Att felsäkert välja *den dyraste* vägen strider mot M1 (en agent som standard). [Att testa] |
| **Manager** (`manager-role.ts`, `orchestration.ts`) | Strikt koordinator: planerar, delegerar, pratar, skriver aldrig kod (verktygssteg avbryts i adaptrarna). Anropas bara vid *beslutspunkter*; allt rutinmässigt (kö, beroenden, omförsök, budget, reserv) sköts av deterministisk kod med fingeravtryck så samma blockerare aldrig frågas två gånger | Orkestrering i kod (M3) + Magentic-One:s yttre loop (omplanering bara vid stopp) | Kärnan (kod styr, LLM vid undantag) är **etablerad och i linje med trenden** [Sannolikt]. Att koordinatorn *aldrig får se eller röra koden* är en **egen produktregel**; ramverkens supervisors har normalt verktyg. Claude Codes agent teams ser "leaden börjar själv implementera" som ett problem, vilket ger visst stöd. Risk: planering utan kodförståelse (jfr G7). [Hypotes] |
| **Planner** (`planner.ts`, beslut A6) | Egen modell gör planen av Managerns brief; planen valideras i kod | Plan-and-execute; Magentic-One Task Ledger | **Etablerat** som mönster. Men kedjan användare → Manager → brief → Planner → plan → uppgift → agent har **fyra överlämningar** med sammanfattning; det är precis den kontextförlust Cognition varnar för (ej verifierad källa) och som G9 (ambitionen försvinner) visade i Orqestras egen analys. [Sannolikt] |
| **Tilldelning i kod** (`assignment.ts`) | Managern anger förmågor; kod väljer agent efter roll, behörighet och prioritet. "No model call chooses an agent." | MAF `GroupChat` med `selection_func`; motsats till CrewAI hierarchical | **Etablerat och klokt** – undviker CrewAI:s kända felbild. [Sannolikt] |
| **Lead builder** (`work-mode.ts` `lead`, `tool-prompts.ts`) | En huvudutvecklare med verktyg gör alla uppgifter i *en* beständig kopia | M1 + M11: en agent med verktyg och arbetsyta (Claude Code, Codex, Deep Agents) | **Det mest etablerade valet av alla.** Borde vara standard för kopplade produkter. [Sannolikt] |
| **Lead + Specialists** (`lead_specialists`) | Lead bygger skelett/kontrakt; specialister med verktyg i egna kopior tar separerbara områden parallellt; lead integrerar | Orchestrator–workers med filägarskap (Claude agent teams: "each teammate owns a different set of files") | **Delvis etablerat.** Parallell *läsning/granskning* har brett stöd; parallell *skrivning* är det som alla varnar för (Claude agent teams, Cognition). Skelett-först och lead-integrerar är rimliga motmedel men **inte belagda med mätning någonstans jag hittade**. [Att testa] |
| **Team (textläge)** (`team-mode.ts`, `execution.ts`) | Arbetare utan verktyg levererar filer som text, ett varv, högst 3 filer | Inget ramverk rekommenderar detta för kodbygge 2026 | **Utan stöd.** Orqestras egen rotorsaksanalys (G1) kom till samma slutsats. Bör avvecklas, inte förbättras. [Sannolikt] |
| **Granskare per uppgift + helhetsgranskning** (`review.ts`, `runner.ts`) | Varje uppgift granskas; i teamläge granskas helheten, helst av en annan modellfamilj än byggarna ("when the team has one") | Generator + granskare (M4): ADK generate-and-review, OpenAI evaluator-loop | **Etablerat.** Att granskaren kommer från *en annan leverantör* finns inte som standard i något enleverantörsramverk → möjlig differentiering [Hypotes]. Obs: tvärfamiljsgranskning är i koden ett *förstahandsval*, inte en garanti. [Bevisat – kod läst] |
| **Panel** (`plan.ts` `panel`, `PANEL_ROUNDS = 4`) | Alla anslutna AI:er granskar samtidigt; författaren rättar tills **alla godkänner**, högst 4 varv | Ingen direkt motsvarighet; närmast Claude workflows "vote on each claim" | **Egen uppfinning.** Konsensuskrav multiplicerar kostnad och kan fastna på den strängaste domaren. [Hypotes] |
| **Max quality** (`best-of.ts`) | Två byggen från olika familjer i egna kopior, blind domare (A/B i slumpordning, poäng räknas i kod), vinnaren + en förbättringsrunda | Best-of-N / generate-then-verify (test-time scaling), LLM-as-judge | **Etablerat i forskningen** (se P1:s litteratur), men *över leverantörer* finns det inte i något ramverk → differentiering [Sannolikt]. Blind ordning och kodräknad poäng är god praxis mot domarbias. |
| **Checkpoint** (`checkpoint.ts`) | Liten checkpoint per uppgift (referenser, steg: started/delivered/...), så att en reservagent kan fortsätta och körningen återupptas efter omstart | M5: LangGraph checkpointer/pending writes, ADK resume, Claude workflow-cache | **Etablerat koncept, egen implementation.** Luckor Orqestra själv dokumenterat: Max quality går inte att återuppta efter omstart. Ramverken sparar per *steg* (super-step/agent) med deterministisk omspelning. [Sannolikt] |
| **Reserv vid kvotgräns / leverantörsavbrott** (`runner.ts`, `recovery.ts`) | Backup-agent (annan familj) tar över med checkpointen; blockerare som bara personen kan lösa visas som kort | M8: ADK model fallback, Claude workflows (väntar på återställning) | **Etablerat**; att ta över *till en annan leverantörs agent* med bevarat arbete är Orqestras fördel – Claude Code kan bara vänta. [Sannolikt] |
| **Watchdog** (`watchdog.ts`) | Livstecken, proportionell gräns, en varning och grace period, hårt tak | Claude workflows stall-omstart (högst 5) | **Etablerat.** [Sannolikt] |
| **Mission / result / return-brief** (`mission.ts`, `return-brief.ts`) | Strukturerad uppgift och resultat; runner märker agentens egna påståenden "agent-reported" och sina observationer "runner" | Strukturerad output (OpenAI, Claude workflows `schema`); A2A Task/Artifact | **Etablerat**, och märkningen av overifierade påståenden är ett bra eget tillägg. [Sannolikt] |
| **Context request** (`context-request.ts`) | Agenten ber om saknad kontext; runnern svarar ur plan/filer utan modellanrop, eller frågar en tidigare uppgifts agent | Närmast MCP-resurser / "pull"-kontext | **Egen variant**; med verktyg (filer i kopian) blir behovet mindre. [Hypotes] |
| **Kommunikation** (`communication.ts`) | Frågor till personen dedupliceras till ett kort; specialister kan dela kontrakt/scheman med berörda uppgifter | Claude agent teams (brevlåda, delad uppgiftslista), A2A `input-required` | **Etablerat** (men experimentellt hos Anthropic). [Sannolikt] |
| **Dynamic Lead** (`lead.ts`, `SWITCH_MARGIN = 0.3`) | Vilken modell som leder projektet kan flyttas mellan modeller när en annan väntas vara klart bättre; tillståndet ägs av Orqestra | Inget ramverk har ledarbyte mellan leverantörer; Claude agent teams: "Lead is fixed" | **Egen uppfinning.** Strategiskt intressant (leverantörsoberoende), men värdet är omätt och bygger på routerns uppskattade kvalitetsskala. [Hypotes] |
| **Chat-ensemble** (`chat-ensemble.ts`) | Komplex chattfråga delas: en modell förklarar, en annan ritar, en tredje från annat företag kontrollerar | Ingen motsvarighet | **Egen uppfinning**, omätt. [Hypotes] |
| **Arbetsläge före planering** (`work-mode.ts`) | Deterministiska ordheuristiker (svenska/engelska) + signaler väljer lead/lead_specialists/team | Ramverken låter utvecklaren välja; Claude Code låter modellen (eller användaren via "ultracode") välja | **Egen**, men förutsägbar och testbar. Felklassning är den uppenbara risken. [Att testa] |
| **Usage ledger / export** (`usage-ledger.ts`) | En post per anrop: tokens, nivå, tider, promptstorlek per sektion | M9 tracing | **Etablerat i sak**, men inte i standardformat (OpenTelemetry GenAI-spans). [Sannolikt] |
| **Säkerhet** (`agent-guard.ts`, nycklar ur miljön, kopia i temp) | Agenter får aldrig pusha/öppna PR/röra nycklar | M10 | **Etablerat**; obs OpenAI:s varning att en lokal kopia inte är OS-isolering. [Sannolikt] |

### Kritisk sammanfattning av kartläggningen

- **Etablerat och bör behållas:** orkestrering i kod med LLM vid beslutspunkter, tilldelning i kod, lead builder med
  verktyg, generator+granskare med tak, checkpoint/återupptagning, reserv vid kvotgräns, watchdog, strukturerade
  resultat, agentvakten. [Sannolikt]
- **Etablerat men överlagrat:** Orqestra har *samtidigt* triage, Manager, Planner, Lead, arbetsläge, missions,
  kontextförfrågningar, delad information, granskning per uppgift, helhetsgranskning, panel och visuell granskning.
  Inget ramverk rekommenderar så många lager som standard; varje lager är en överlämning med kontextförlust och egen
  felbild. [Sannolikt]
- **Egna uppfinningar utan externt stöd:** textlägets team, panel-konsensus, Dynamic Lead, chat-ensemble,
  ordheuristisk lägesväljare, strikt kodlös Manager. Några kan vara differentierande (Dynamic Lead, tvärfamiljsgranskning),
  men **inget av dem är mätt**. [Hypotes]
- **Det Orqestra har som ingen enleverantörsplattform kan ha:** oberoende granskning och best-of-N *över leverantörer*,
  och övertagande till en annan leverantörs agent med bevarat arbete. Det är här ramverkens dokumentation lämnar ett
  tomrum. [Sannolikt]

## Viktigaste slutsatser (max 10 punkter)

1. **Ramverken är samstämmiga: en agent med verktyg är standard.** Multiagent motiveras av kontextgränser, parallell
   utforskning och oberoende ägarskap – inte av högre kvalitet i sig. Anthropic bromsar till och med delegering i Claude
   Codes egen systemprompt för Opus 5. [Sannolikt – konsensus i sex ramverks dokumentation] → Orqestras `lead` bör vara
   standard för alla kopplade produkter.
2. **Trenden 2025→2026 är att flytta orkestreringen från LLM till kod** (CrewAI "start with a Flow", Claude dynamic
   workflows "moves the plan into code", ADK 2.0-grafer, OpenAI "orchestrating via code"). Orqestras deterministiska
   runner med Manager bara vid beslutspunkter ligger rätt. [Sannolikt]
3. **LLM-styrd manager som väljer arbetare är skör** (CrewAI hierarchical: delegering avstängd som standard, många
   rapporterade fel – ej verifierade källor). Orqestras tilldelning i kod är rätt val och bör behållas. [Sannolikt/Hypotes]
4. **Parallell skrivning i samma kodbas är den punkt där alla källor varnar** (Claude agent teams, Cognition).
   `lead_specialists` är därför Orqestras mest riskfyllda läge och ska bara aktiveras när mätning visar vinst. [Att testa]
5. **Textlägets team saknar stöd i samtliga ramverk** för kodbygge; alla ger kodagenter en arbetsyta med filer och skal.
   Avveckla det snarare än att förbättra det. [Sannolikt]
6. **Orqestra har fler lager än något ramverk rekommenderar** (triage → Manager → Planner → arbetsläge → mission →
   agent → granskning per uppgift → helhetsgranskning → panel → visuell granskning). Varje överlämning tappar kontext;
   G9 i Orqestras egen analys är ett exempel. Minska antalet överlämningar i standardflödet. [Sannolikt]
7. **Claude Code har nu inbyggt mycket av Orqestras tillförlitlighetsmaskineri**: subagents med isolerad kontext,
   agent teams, skriptade workflows som återupptas, paus och fortsättning vid kvotgräns, stall-omstart, adversariell
   verifiering och plangodkännande. Det är inte längre differentierande. [Bevisat – dokumentation läst 1 jan 2027]
8. **Det ingen enleverantörsplattform kan erbjuda** är oberoende granskning och best-of-N *över leverantörer* samt
   övertagande till en annan leverantörs agent med bevarat arbete. Där bör Orqestras komplexitetsbudget läggas. [Sannolikt]
9. **Beprövade mekanismer att behålla men förenkla mot standard:** generator+granskare med hårt tak (Magentic-One:
   `max_stalls = 3`), checkpoint per steg med deterministisk omspelning, modellreserv vid 429/503, tracing med spans
   (gärna OpenTelemetry-format för export). [Sannolikt]
10. **Orqestras egna uppfinningar (Dynamic Lead, panel-konsensus, chat-ensemble, ordheuristisk lägesväljare) är omätta.**
    De ska antingen visa effekt i ablation eller tas ur standardflödet. [Hypotes]

## Vad som behöver testas

| # | Test | Varför | Hur (utan riktiga modeller först) |
|---|---|---|---|
| T1 | `lead` mot `lead_specialists` på samma uppgifter | Parallell skrivning är omstridd (slutsats 4) | Benchmarkens spår orq-lead mot ett nytt spår med specialister; mät kvalitet, tid, tokens, integrationsfel. Kräver Philips godkännande för riktiga körningar |
| T2 | Ablation av lager: utan Planner-steget (Manager/lead planerar själv), utan granskning per uppgift (bara helhetsgranskning), utan panel | Slutsats 6 | En flagga per lager; samma 8 uppgifter; Wilson-intervall enligt befintlig plan |
| T3 | Granskare från annan familj mot samma familj | Enda påstådda differentieringen som går att mäta billigt | Samma bygge, två granskare; räkna fel som hittas (seedade fel i fixturer med fakes, sedan riktiga) |
| T4 | Max quality (best-of-2 över leverantörer) mot best-of-2 inom samma leverantör | Skiljer "två försök" från "två leverantörer" | Samma budget; blind domare + dolda Playwright-prov |
| T5 | Triagens felsäkra val "orkestrera" mot "en lead" | M1 säger motsatt standard | Route-bench med märkta meddelanden (finns: `benchmarks/routing`) |
| T6 | Lägesväljarens träffsäkerhet | Ordheuristik kan felklassa | Märkt testmängd av prompter, offline, inga modeller |
| T7 | Återupptagning efter krasch mitt i `lead_specialists` och Max quality | Dokumenterad lucka | Fakes + `recovery-stress`-mönstret |

## Osäkerheter

- **Nätverket stoppade de flesta docs-webbplatser och arXiv.** Dokumentationen lästes i källform på GitHub (samma
  innehåll, HEAD 1 jan 2027), men Magentic-One-artikelns siffror, CrewAI:s kända problem och Cognitions inlägg är
  **bara verifierade via sökresultatens sammanfattningar**. LangChains supervisor-avrådan likaså.
- **Ramverksdokumentation är inte evidens för kvalitet.** Den visar vilka mönster som byggts och stöds, och tillverkarnas
  egna råd. Inget av ramverken publicerar kontrollerade jämförelser mellan sina egna orkestreringsmönster på
  kodbyggeuppgifter; LangChains anrop/tokens-tabell är en räkning, inte en mätning.
- **Snabb förändring:** AutoGen arkiverades inom cirka två år; Claude Codes agent teams är experimentella; ADK:s model
  fallback är experimentell. Slutsatserna gäller läget 1 januari 2027.
- **Proprietära delar okända:** hur Claude Code och Codex internt väljer att delegera eller verifiera utöver det
  dokumenterade är okänt.
- **Orqestra-kartläggningen bygger på kodläsning** (kommentarer och utvalda rader) i `team/` och några filer i `main/`,
  inte på körning. Detaljer i `runner.ts` (5 378 rader) kan ha undantag jag inte såg.
