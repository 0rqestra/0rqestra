# Research: öppen källkod för AI-orkestrering

Skriven 25 december 2026. **Allt under rekommendationerna är förslag som väntar på godkännande.** Ingen
produktionskod har ändrats, inga beroenden installerats och inget har deployats.

## Hur uppgifterna ska läsas

- **Läst** betyder att jag har läst filer i en grund klon eller i vårt repo. **Ingenting har körts**: varken
  projekten, deras tester eller våra.
- Commits: t3code `99bce184`, OpenHands `14d2b52`, t3-remix `87b1e47e`, agent-orchestrator `0a7de45`,
  ai-orchestrator `743f026`, t3-code-agent-mcp `4a47996`, orch `78a7644`, awesome-agent-orchestrators `d70fe30`,
  sandbox-runtime `47408b1`.
- Projekt utanför listan är bara kontrollerade via repots förstasida eller npm. Licenserna är inte jurist­granskade.
- **Sparad tid är mina grova bedömningar** i utvecklardagar, utan mätunderlag. Räkna med stor osäkerhet.

## Sammanfattning

1. **Ersätt ingenting i kärnan.** Inget projekt jag läst har motsvarigheten till vår kombination av Manager Engine,
   verktygslösa specialister, central skrivning med versionskontroll och reservationer mellan personer.
2. **Det som är värt att ta in är protokoll och sandlåda:** ACP för leverantörer som vi i dag kör som ren text,
   `sandbox-runtime` för kommandon (särskilt Windows) och MCP:s officiella SDK när MCP ska in i produktion.
3. **Den största produktluckan** är parallellt arbete: en svarsskrivning per projekt (`chat-service.ts:375`) och en
   teamkörning per projekt (`team/team-service.ts:242`).
4. **Licenser:** MIT och Apache-2.0 går bra. Kopiera ingen AGPL-kod. Vi har ännu ingen egen licens (README).

## Vår utgångspunkt (läst)

| Område | Finns i dag |
|---|---|
| Manager och specialister | `apps/desktop/src/main/team/{runner,planner,plan,routing,handoff,communication,checkpoint}.ts`, `manager-role.ts` |
| Isolering och konflikter | `tool-engine/{areas,guard,isolation,permissions,budget,journal}.ts`, `team/{workspace,edits,execution}.ts` |
| Leverantörer | `providers/{claude-code,codex,gemini,text-cli}.ts`, `connections/{catalog,openai-compatible}.ts` |
| Token och kontext | `manager-context.ts`, sessionsåteranvändning (`team/runner.ts` `sessionFor`), `providers/usage.ts`, `team/usage-ledger.ts` |
| Multiplayer | `teams/{presence,live-sync,live-work,reservations,shared-tasks,traffic-guard}.ts`, `teams/multiplayer/`, `apps/live-server` |
| Publicering | `github/{broker,agent-guard,publish}.ts` |
| Webb och moln | `apps/web` (samma UI med shims), `apps/cloud/src/{run-box,egress-proxy,firewall}.ts`, `hosting/` |

Saknas enligt sökning i koden: ACP, MCP i leverantörsadaptrarna (`claude-code.ts:108,132-134` nekar MCP; MCP finns
bara som prototyp i `capabilities/tool-catalog.ts`), push-notiser och service worker. Teamkörningar använder
medvetet inga worktrees (`team/execution.ts:10`, `manager-fas7-specialist-execution-verification.md`).

## Repo för repo

### pingdotgg/t3code

| Fråga | Bedömning |
|---|---|
| Bättre än vi | Många leverantörer (inkl. ACP), flera trådar parallellt med egna worktrees, checkpoints och återställning, mobilappar, fjärråtkomst (LAN, Tailscale, SSH, reläet T3 Connect), MCP-gateway, gästlänkar, usage och pris per tur |
| Vi är bättre | Manager som enda samtalspartner, planering med granskning och verifiering, central skrivning, delade projekt med reservationer mellan personer |
| Vi saknar | Parallella trådar, checkpoints per tur, parkoppling av mobil, vilande kompaktering innan cachen går ut |
| Moduler | `packages/effect-acp`, `packages/effect-codex-app-server`, `packages/provider-acp`, `packages/{ssh,tailscale}`, `apps/server/src/provider/{codexUsageLimits,claudeUsageLimits}.ts`, `apps/server/src/usage/usagePricing.ts`, `apps/server/src/orchestration-v2/{IdleCompaction,ContextHandoffService,CheckpointService}.ts`, `apps/server/src/provider-core` via `packages/provider-core/src/server/ProviderAdapter.ts`, `docs/internals/{03_providers,05_remote}.md` |
| Integrera eller kopiera | Varken eller i stort. Paketen är privata i monorepot och byggda på Effect, så återbruk drar in ett helt ramverk. Studera designen |
| Kompatibilitet | TypeScript och Electron passar; Effect, pnpm och egen orkestrering gör det inte |
| Licens | MIT. `TRADEMARK.md` förbjuder deras namn och logotyper |
| Säkerhetsrisker | Stor yta: fjärråtkomst, peer-länkar, molnrelä, lägen med full åtkomst |
| Sparad tid | 10–20 dagar som facit för fjärråtkomst, trådar och kapabilitetsmodell |
| Underhåll | Mycket hög förändringstakt. En fork går inte att hålla i fas |

### codingphasedotcom/t3-remix

Fork av t3code med ”företag”: VD-agent, organisationsträd, tavla i sex kolumner, inkorg, rutiner och
månadsbudget för token. **Bättre än vi:** en samlad inkorg för allt som väntar på personen och budget per månad.
**Vi är bättre:** verifiering i kod före granskning, multiplayer mellan riktiga personer, säkerhetsgränserna.
**Återbruk:** bara UX-idéer (tavlan, inkorgen, tidslinjen). **Licens:** MIT (T3 Tools), samma varumärkesvillkor.
**Risk och underhåll:** fork av en snabbrörlig kodbas, alltså dubbelt beroende. Sparad tid 2–4 dagar.

### OrchestratorInc/agent-orchestrator

| Fråga | Bedömning |
|---|---|
| Bättre än vi | Worktree och gren per uppgift, tavla (arbetar, behöver dig, granskning, klar att mergea), CI-fel och PR-kommentarer tillbaka till rätt agent, mobilapp med push, 45 agentadaptrar |
| Vi är bättre | Agenter pushar aldrig själva (brokern), konflikter stoppas innan skrivning, ingen daemon att driva, personliga reservationer |
| Vi saknar | ”Behöver dig”-vy över alla projekt, automatisk återkoppling från CI, push till telefon |
| Moduler | `backend/internal/sessionguard/guard.go` (skriv aldrig in i en session som väntar på godkännande), `backend/internal/attention/tracker.go` (tyst telefon när datorn används), `backend/internal/mobilebridge/`, `backend/internal/adapters/workspace/gitworktree/` (bl.a. `remove_windows`-hanteringen), `backend/internal/adapters/chatdriver/{kimiacp,nativeacp,codexappserver,claudeacp}/`, `CONTEXT.md` |
| Integrera eller kopiera | Skriv om idéerna i TypeScript. Att köra deras Go-daemon skulle ersätta Manager Engine |
| Kompatibilitet | Låg för kod (Go), hög för mönster |
| Licens | Apache-2.0 (behåll NOTICE och licenstext vid kopiering). `private/ao-cloud` är tom i klonen: molnet ingår inte |
| Säkerhetsrisker | LAN-lyssnare med delat lösenord på 8 tecken (`CONTEXT.md`), lägen som tillåter alla verktyg, telemetri (PostHog) |
| Sparad tid | 8–15 dagar på Activity Center, mobil och worktrees |
| Underhåll | Inget beroende om vi bara lär av koden |

### OpenHands/OpenHands

Repot är nu i huvudsak ”Agent Canvas”, ett webbgränssnitt mot en separat Python-agentserver
(`@openhands/typescript-client`, `software-agent-sdk`). **Bättre än vi:** byte mellan lokala, fjärr- och
molnbackends, automationer på schema och webhook, ACP, Docker och Helm för egen drift. **Vi är bättre:**
Managerflödet, verifieringen, multiplayer, godkännandegränserna. **Saknas hos oss:** automationer och val av
körplats per projekt. **Återbruk:** `scripts/mars-*.mjs` och `docs/SELF_HOSTING.md` som idéer; ingen kod.
**Integration:** nej, det skulle föra in en andra agentmotor i Python. **Licens:** MIT. **Risk:** utan sandlåda
har agenten hela filsystemet (deras egen varning). **Underhåll:** högt. Sparad tid 1–3 dagar.

### RobBrautigam/ai-orchestrator

En metod med Python-skript: en ”chair” delegerar till bakgrundssessioner i egna worktrees och läser tillbaka
resultatet från filer. **Bättre än vi:** hård tidsgräns per session och kontroll att uppdragstexten har en
definition av ”klart” (`scripts/prompt-check.py`, `scripts/fold-check.py`), och en oberoende kontrollant mot
personens egna ord (`docs/07-folding-from-files.md`). **Vi är bättre:** allt detta är produkt hos oss, inte
disciplin. **Återbruk:** reglerna, inte skripten. **Licens:** MIT. **Risk:** agenter startas utan att få fråga.
**Sparad tid:** 1–2 dagar. **Underhåll:** inget.

### gfsaaser24/t3-code-agent-mcp

MCP-server (cirka 1 700 rader TypeScript) som styr en körande T3 Code. **Bättre än vi:** en agent utifrån kan
starta och följa andra agenter; idempotensnyckel ger deterministiska id:n (`src/ids.ts`). **Vi är bättre:**
delegering går genom en motor med behörigheter. **Återbruk:** idempotensmönstret och verktygsschemat i
`src/tools.ts` om vi någon gång exponerar Orqestra som MCP-server. **Integration:** nej, kräver T3. **Licens:** MIT.
**Risk:** en bearer-token ger full styrning av T3. **Sparad tid:** 0–1 dag. **Underhåll:** bundet till T3:s API.

### adhilroshan/orch

En skill med en Node-CLI: uppgifter, beroenden, worktrees, filägarskap och pre-commit-spärr. **Bättre än vi:**
resurslås för portar och databaser (`resources` i `AGENT_STATUS.json`). **Vi är bättre:** `areas.ts`,
`dependencies.ts` och reservationerna täcker resten och kan inte kringgås av agenten. **Licens:** `package.json`
och README säger MIT, men det finns ingen LICENSE-fil. **Risk:** kör `test_command` från en fil i repot.
Senaste commit 13 mars 2026. **Sparad tid:** under 1 dag.

### andyrewlee/awesome-agent-orchestrators

En lista (CC0), ingen kod. Bra för omvärldsbevakning. Kontrollera alltid licensen hos varje post själv.

## Andra relevanta projekt

| Projekt | Licens | Varför | Omdöme |
|---|---|---|---|
| `agentclientprotocol/typescript-sdk` (`@agentclientprotocol/sdk` 2.16.1) | Apache-2.0 | Standardprotokoll med verktygshändelser och `session/request_permission`, så vi kan neka verktyg i stället för att köra Copilot och Kimi som ren text | INTEGRATE |
| `anthropics/sandbox-runtime` (0.0.84) | Apache-2.0 | OS-sandlåda med nätverksfilter för macOS, Linux och Windows utan Docker. Windows är **alfa** och skapar ett eget lokalt konto | INTEGRATE efter prov |
| `modelcontextprotocol/typescript-sdk` (1.32.3) | MIT | Ersätter eget MCP-transportarbete när katalogen ska kopplas till riktiga servrar | INTEGRATE senare |
| `openai/codex` app-server | Apache-2.0 | Används redan. `codex app-server generate-json-schema` ger scheman att typa `codex.ts` mot; den har även `windowsSandbox/*` | REUSE |
| `slopus/happy` | MIT | Mobil och webb mot agenter på egen dator, med egna prenumerationer | LEARN |
| `getpaseo/paseo` | Apache-2.0 | Orkestrering från dator och mobil | LEARN |
| `generalaction/emdash` | Apache-2.0 | Parallella agenter i worktrees (”Classic”) | LEARN |
| `anomalyco/opencode` | MIT | En till leverantör, kan nås via ACP | Senare |
| `agentclientprotocol/claude-agent-acp` | Apache-2.0 | Bygger på Claude Agent SDK, som enligt Anthropic kräver API-nyckel i tredjepartsprodukter | SKIP för abonnemang |
| `smtg-ai/claude-squad`, `777genius/agent-teams-ai` | AGPL-3.0 | Copyleft som smittar vår distribution och webbversion | SKIP |
| `BloopAI/vibe-kanban` | Apache-2.0 | README säger att projektet läggs ned | SKIP |
| `dagger/container-use` | Apache-2.0 | Arkiverat 17 december 2026 | SKIP |

## De 13 områdena

| Område | Läget hos oss | Bästa förebild | Förslag |
|---|---|---|---|
| 1. Multiagent | Stark | t3code `orchestration-v2` | Behåll |
| 2. Manager och specialister | Starkare än listan | t3-remix (UX) | Behåll |
| 3. Parallella chattar | **Lucka** | t3code trådar | Flera chattar per projekt, en skrivande körning i taget som första steg |
| 4. Activity Center | Per körning och live work; ingen samlad kö | agent-orchestrator tavla, t3-remix inkorg | Bygg ”Behöver dig” på befintliga `TeamEvent` |
| 5. Token och kontext | Stark | t3code `IdleCompaction`, `usagePricing` | Mät först; Codex bär cirka 18 000 fasta token per anrop (fas 7) |
| 6. Abonnemang | Fungerar | t3code `ProviderAdapter` med kapabiliteter | ACP för nya leverantörer |
| 7. API-nyckel | Finns separat (`connections/`) | t3code providerinstanser | Behåll separationen |
| 8. Worktrees | Medvetet inga i teamkörningar | agent-orchestrator `gitworktree` | Bara för ”Work directly” och parallella chattar |
| 9. Kommunikation och konflikter | Stark | AgentBridge och liknande i listan (inte läst) | Behåll; resurslås för portar |
| 10. Fjärr, hosting, Docker | Egen hosting och run-box | t3code `ssh`, `tailscale` | Behåll; utvärdera sandbox-runtime |
| 11. Multiplayer | **Vår styrka** | t3code gästlänkar (`docs/user/guest-links.md`) | Gästförslag som godkänns av ägaren |
| 12. Mobil och webb | Webbapp finns; ingen push; iOS planerad | t3code, happy, agent-orchestrator | Responsiv webb och push före en egen app |
| 13. Skills, plugins, MCP, ACP | Skills finns; MCP prototyp; ACP saknas | t3code `mcp/McpGateway.ts` | ACP först, MCP sedan |

## Autentisering och villkor

- Villkoren finns redan i [`provider-integrations.md` §1.1](provider-integrations.md). Jag hämtade sidan igen i dag:
  slutanvändaren får logga in i den **omodifierade** `claude`-binären med eget abonnemang. Produkten får inte
  erbjuda Claude.ai-inloggning, hantera tokens eller låta någons abonnemang betjäna andra.
- Följd för multiplayer, hosting och mobil: **en persons abonnemang får aldrig köra en lagkamrats begäran.** En
  fjärrstyrning av ägarens egen dator är en annan sak än att köra åt andra, men gästlänkar av t3codes typ bör
  prövas juridiskt före bygge.
- **Öppen fråga:** `providers/process.ts` tar bort bland annat `ANTHROPIC_*` för att tvinga fram abonnemanget,
  medan villkoret säger att inloggningssätt i binären inte får stängas av eller begränsas. Jag vet inte om det
  omfattar vår miljörensning. Fråga Anthropic eller en jurist före kommersiell lansering.

## Prioriterad lista (förslag)

Ägarområden: **Samarbete**, **AI-motor**, **Plattform/säkerhet**.

### INTEGRATE

| # | Vad | Var hos oss | Ägare | Sparad tid | Underhåll och risk |
|---|---|---|---|---|---|
| 1 | `@agentclientprotocol/sdk` för Copilot (`--acp`) och Kimi (`kimi acp`) | ny adapter bredvid `providers/text-cli.ts` | AI-motor | 5–10 d | Låg–medel. Varje CLI:s ACP-stöd måste provas; alla verktyg nekas som standard |
| 2 | `anthropics/sandbox-runtime` | `tool-engine/isolation.ts`, `command-sandbox.ts` | Plattform/säkerhet | 10–20 d (Windows) | Medel–hög. Beta, Windows alfa, adminsteg vid installation. Byt inte förrän ett prov slår Docker-vägen |
| 3 | `@modelcontextprotocol/sdk` | `capabilities/tool-catalog.ts` | AI-motor + Plattform/säkerhet | 5–8 d | MCP-servrar är ny attackyta: per agent, per projekt, godkännande |

### REUSE

| # | Vad | Källa | Ägare | Sparad tid |
|---|---|---|---|---|
| 4 | Scheman för app-server-protokollet | `openai/codex`, `codex app-server generate-json-schema` | AI-motor | 1–3 d |
| 5 | Tabeller och tolkning av användningsgränser och pris | t3code `provider/{codex,claude}UsageLimits.ts`, `usage/usagePricing.ts` (MIT, kopiera med notis, skriv utan Effect) | AI-motor | 2–4 d |
| 6 | Närvarolease så telefonen är tyst när datorn används | agent-orchestrator `attention/tracker.go` (portas, Apache-2.0); jämför med `teams/activity.ts` | Samarbete | 1–2 d |

### LEARN

| # | Vad | Källa | Ägare | Sparad tid |
|---|---|---|---|---|
| 7 | Samlad ”Behöver dig”-vy | agent-orchestrator tavla, t3-remix inkorg | Samarbete (UI), AI-motor (händelser) | 3–5 d |
| 8 | Parkoppling, fjärråtkomst och push | t3code `docs/internals/05_remote.md`, `apps/server/src/auth/PairingGrantStore.ts`, `dpop.ts`; agent-orchestrator `mobilebridge/`; happy | Plattform/säkerhet | 8–15 d |
| 9 | Parallella trådar, checkpoints, worktrees | t3code `orchestration-v2/`, `checkpointing/`; agent-orchestrator `gitworktree/` | AI-motor | 5–10 d |
| 10 | Kapabilitetsmodell för leverantörer | t3code `docs/internals/03_providers.md`, `provider-core` | AI-motor | 2–3 d |
| 11 | Gästlänkar med godkännande av ägaren | t3code `docs/user/guest-links.md`, `orchestration-v2/GuestShareDecider.ts` | Samarbete | 3–5 d |
| 12 | Skriv aldrig in i en väntande session; uppdrag måste ha definition av ”klart” | agent-orchestrator `sessionguard/`, ai-orchestrator `prompt-check.py` | AI-motor | 1–2 d |

### SKIP

- T3 Code, t3-remix, agent-orchestrator eller OpenHands **som bas eller fork**: ersätter vår motor och säkerhetsmodell.
- t3-code-agent-mcp (kräver T3), orch (tunn, ingen LICENSE-fil), awesome-listan som kod.
- AGPL-projekten, vibe-kanban, container-use, `claude-agent-acp` för abonnemang.

## Föreslagen ordning om något godkänns

Varje steg är en egen liten PR med tester mot `packages/provider-fake`.

1. ACP-prov med en falsk ACP-agent, sedan Copilot (AI-motor).
2. ”Behöver dig”-vyn på befintliga händelser (Samarbete och AI-motor).
3. Tidsbegränsat prov av sandbox-runtime på en riktig Windows-dator (Plattform/säkerhet).
4. Plan för parallella chattar innan någon kod (AI-motor).

## Inte verifierat

- Inget projekt är startat eller provkört. Funktioner beskrivna i README kan vara mindre färdiga än de låter.
- OpenHands agentserver (`software-agent-sdk`), happy, paseo och emdash är inte kodgranskade.
- Ingen säkerhetsgranskning av beroendeträden och ingen kontroll av transitiva licenser.
- Om parallella chattar ryms i leverantörernas gränser för ett abonnemang är inte mätt.
