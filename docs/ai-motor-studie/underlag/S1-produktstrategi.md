# S1: Produktstrategi och varaktig konkurrensfördel

Forskningsagent S1, nattlig studie 1 januari 2027. Gren `Philip` (commit 14edc094). Underlag, inte beslut.

Märkning: [Bevisat], [Företagsrapport], [Marknadsföring], [Sannolikt], [Hypotes], [Att testa]. "Läst" betyder att
S1 själv hämtade källan i natt (2027-01-01). Sessionens nät släppte bara fram anthropic.com, code.claude.com,
support.claude.com, openai.com, developers.openai.com och GitHub. Övriga källor (pressen, cursor.com, github.blog,
warp.dev m.fl.) kunde bara nås via sökmotorns sammanfattning och märks **(sökresultat, ej läst i original)**. Inga
betalda verktyg användes.

## 1. Utgångsläge i repot (läst i koden i natt)

| Faktum | Källa | Märkning |
|---|---|---|
| Orqestra Dev driver personens egna CLI:er: Claude Code via `claude -p`, Codex via `codex app-server`, samt Gemini-, Copilot- och Kimi-CLI. | `apps/desktop/src/main/providers/claude-code.ts` rad 133/159, `codex.ts` rad 12 och 200, `customer.ts` | [Bevisat] |
| **Kundappen (Commercial) erbjuder i dag ingen prenumeration alls.** `APPROVED_SUBSCRIPTIONS = []`; varje CLI ersätts av en adapter som säger "Signing in with a subscription is not part of Orqestra yet". Kunden har bara egna API-nycklar och Orqestra AI. | `providers/customer.ts` | [Bevisat] |
| Orqestra AI är en gateway med Orqestras egna API-nycklar, OpenAI-kompatibelt API, krediter per plan (testvärden: Pro 20 USD ger 20 USD i krediter), `GATEWAY_MARKUP` 1 (självkostnad) tills priser bestäms. Inte driftsatt. | `docs/orqestra-ai.md`, `tools/billing/plans.json` | [Bevisat] |
| Repot är publikt, "planned public, open-source", men **ingen licens är vald** (ingen LICENSE-fil). | `README.md` rad 86–90 | [Bevisat] |
| Benchmarken Orqestra mot `claude -p` och `codex exec` är byggd men **har aldrig körts med riktiga modeller**. Fas 0–1 av nya motorn är provad bara med fakes. | `docs/ai-arkitektur-rotorsaker.md`, "Genomfört i fas 0 och fas 1" | [Bevisat] |
| Tidigare villkorsutredning (läst 2026-11-17) utgick från en *gratis, lokal öppen källkods-app*. Produkten har sedan fått betalplaner, webbversion och molnarbetare. Slutsatserna där gäller därför inte automatiskt kundappen. | `docs/provider-integrations.md` §1.1, §2.2; `docs/betalning.md` | [Bevisat] |

Konsekvens: "personens egna prenumerationer" är i dag en Dev-funktion, inte en del av den kommersiella produkten. Det
kommersiella erbjudandet säljer API-token (egna nycklar eller Orqestra AI), och konkurrerar då mot förstapartsverktyg
vars prenumerationer ger fast pris. [Bevisat för koden; den ekonomiska slutsatsen är Sannolikt]

## 2. Konkurrenskarta (läge januari 2027)

Kolumner: **Modell** = flera leverantörers modeller i samma produkt. **Parallellt** = flera agenter samtidigt.
**Best-of-N** = samma uppgift flera gånger och val av bästa. **Granskning** = inbyggd AI-granskning. **Minne** =
beständigt projektminne. **Delat** = flera människor i samma projekt. Ja/nej gäller vad källan säger, inte kvalitet.

| Produkt | Typ | Modell | Parallellt | Best-of-N | Granskning | Minne | Delat | Källa och märkning |
|---|---|---|---|---|---|---|---|---|
| **Claude Code** (Anthropic) | CLI, desktop, webb, moln | Nej (bara Claude; via gateway/Bedrock andra värdar) | Ja: subagenter, experimentella *agent teams* (lead + teammates, delad uppgiftslista), parallella sessioner i Desktop, molnsessioner, "Projects" som kör relaterade uppgifter som parallella molnsessioner | Nej som knapp (manuellt via worktrees) | Ja: Code Review, `/code-review`, "ultrareview" (flera agenter i molnet) | Ja: CLAUDE.md/AGENTS.md + *auto memory* | Delvis: delade sessioner, Slack (Claude Tag), Team/Enterprise | [code.claude.com/docs/en/agent-teams](https://code.claude.com/docs/en/agent-teams), [llms.txt](https://code.claude.com/docs/llms.txt). Läst. [Företagsrapport] |
| **OpenAI Codex** (CLI, app, moln) | CLI, desktop-app (feb 2026, Windows mars 2026), moln | Nej (OpenAI) | Ja: "command center for agents", trådar per projekt, inbyggda worktrees | Ja i molnet: flera försök per uppgift (`--attempts`, manuellt val) | Ja: GitHub-granskning (`@codex review`) | Skills, AGENTS.md | Skills delas via repot | [openai.com/index/introducing-the-codex-app](https://openai.com/index/introducing-the-codex-app/) läst; best-of-N och granskning (sökresultat, ej läst i original) |
| **Cursor** | IDE + agenter | Ja: flera leverantörer + egen modell (Composer) | Ja: upp till 8 agenter på en prompt (2.0, okt 2025) i worktrees eller fjärrmaskiner | Ja: `/best-of-n` kör samma uppgift på flera modeller, var sin worktree (Cursor 3). Forumrapporter om att det faller tillbaka till en agent | Ja (Bugbot) | Regler/minne | Team-planer | cursor.com/changelog/2-0, forum.cursor.com (sökresultat, ej läst i original) [Företagsrapport] |
| **GitHub Copilot** | IDE, CLI, moln, **Agent HQ** | Ja: Claude, GPT, Gemini m.fl.; *auto model selection* som från 2026 väger in uppgiftens svårighet | Ja: "mission control" för flera agenter | Nej känt | Ja (Copilot code review) | Nej känt | Ja (GitHub) | **Agent HQ** (okt 2025): Claude Code, Codex, Jules, Devin m.fl. i samma GitHub-vy; Claude och Codex i public preview för Pro+/Enterprise (feb 2026). github.blog (sökresultat, ej läst i original) [Företagsrapport] |
| **Devin / Windsurf** (Cognition) | Molnagent + IDE | Ja (flera modeller) | Ja: "Devin can manage Devins", var och en i egen VM (mars 2026) | Nej känt | Ja | Ja (knowledge) | Ja (team) | cognition.ai/blog (sökresultat, ej läst i original) |
| **Factory (Droid)** | CLI/moln, "model-independent harness" | Ja | Ja | Nej känt | Ja | Ja | Ja (företag) | Egen Terminal-Bench-siffra, se §5. factory.ai/news/terminal-bench (sökresultat, ej läst i original) [Företagsrapport] |
| **Amp** (avknoppat från Sourcegraph dec 2025) | CLI/IDE-agent | Ja: olika modeller för olika roller (t.ex. en GPT-"Oracle" som rådgivare, Claude som huvudmodell) | Ja (subagenter) | Nej känt | Ja | Trådar delas | Ja | ampcode.com/news (sökresultat, ej läst i original). Modellval per roll är *produktens kärna*, inte ett tillägg |
| **Warp** (Oz) | Terminal + molnorkestrering | Ja, och sedan maj 2026 **flera harness**: kör Claude Code och Codex som agenter i molnsandlådor | Ja | Nej känt | Ja | Ja | Ja (företag) | warp.dev/blog/multi-harness-cloud-agent-orchestration (sökresultat, ej läst i original). **Närmast Orqestras idé** bland de stora |
| **Kiro** (AWS) | IDE, spec-driven | Begränsat | Ja (hooks i bakgrunden) | Nej | Via hooks | "Steering"-filer | Nej känt | kiro.dev (sökresultat, ej läst i original) |
| **Zed** | Editor + ACP | Ja: kör *externa* agenter (Claude Code, Codex, Gemini CLI) via Agent Client Protocol; JetBrains stöder ACP; ACP-register jan 2026 | Begränsat | Nej | Nej | Nej | Samarbete i editorn | zed.dev/acp (sökresultat, ej läst i original). Visar att "kör personens egna agenter" blir en öppen standard |
| **Lovable, Bolt, v0, Replit Agent** | App-byggare i webbläsaren för icke-utvecklare | Döljer modellen | Internt | Nej känt | Internt | Projektkontext | Ja | Jämförelser (sökresultat, ej läst i original). ARR-siffror i pressen går isär; används inte här |
| **Conductor** (Melty Labs) | Mac-app: parallella Claude Code/Codex i worktrees | Ja (personens egna CLI:er och nycklar) | Ja | Manuellt | Diff-granskning av människa | Nej känt | Teams-plan | Gratis nivå, Pro 50 USD/mån (conductor.build/pricing, sökresultat, ej läst i original) |
| **Claude Squad** | TUI: flera CLI-agenter i tmux + worktrees | Ja (Claude Code, Codex, Gemini, Aider) | Ja | Nej | Människan | Nej | Nej | [README](https://github.com/smtg-ai/claude-squad) läst [Bevisat] |
| **Vibe Kanban** (Bloop) | Kanban + 10+ CLI-agenter | Ja | Ja | Nej | Inline-kommentarer | Nej | Ja (moln, nu borttaget) | [README](https://github.com/BloopAI/vibe-kanban) läst: **"Vibe Kanban is sunsetting"**. Skäl enligt pressen (10 april 2026): tusentals dagliga användare, nästan alla gratis, ingen affärsmodell (sökresultat, ej läst i original) |
| **Crystal** (Stravu) | Electron-app: parallella Claude Code-sessioner | Delvis | Ja | Nej | Människan | Nej | Nej | [README](https://github.com/stravu/crystal) läst: **avvecklad februari 2026**, ersatt av Nimbalyst [Bevisat] |

### Vad kartan säger

1. **Parallella agenter i isolerade worktrees är standard.** Claude Code, Codex-appen, Cursor, Copilot, Devin, Conductor
   och Claude Squad har det. Det är ingen differentiering. [Sannolikt, ur tabellen]
2. **Best-of-N över flera modeller finns redan som knapp** i Cursor (`/best-of-n`) och som flera försök i Codex moln.
   Men valet av vinnare görs av människan eller okänd logik. Ingen stor aktör visar *automatisk, blind, mätt* val mellan
   leverantörer med publicerad effekt. [Sannolikt; att ingen gör det är ett negativt fynd i de källor S1 nådde]
3. **Leverantörsöverskridande orkestrering har fått stora spelare:** GitHub Agent HQ (Claude + Codex + Copilot i en vy),
   Warp Oz (kör Claude Code och Codex som harness), Zed/JetBrains via ACP. Det GitHub gör ingår i en Copilot-plan som
   många företag redan betalar. [Företagsrapport]
4. **Små oberoende "wrappers" runt CLI:erna har svårt att överleva:** Vibe Kanban lägger ned, Crystal avvecklat,
   Conductor lever på en betald nivå. [Bevisat för README-texterna; orsaken för Vibe Kanban är sökresultat]
5. **Leverantörerna bygger själva uppåt i stacken:** Claude Code har fått agent teams, Projects, auto memory,
   multiagentgranskning och delade sessioner under 2026. Varje förmåga som Orqestra bygger *runt* en CLI riskerar att
   dyka upp *i* CLI:n. [Företagsrapport + Sannolikt]

## 3. Plattformsrisker: villkor, gränser och vad som hänt

### 3.1 Tidslinje

| Datum | Händelse | Källa | Märkning |
|---|---|---|---|
| 2025-06-03 | Anthropic drar in nästan all förstapartskapacitet för Claude 3.x till Windsurf med mindre än fem dagars varsel, efter rapporter om att OpenAI skulle köpa Windsurf. Anthropics medgrundare: "it would be odd for us to be selling Claude to OpenAI"; nämner också kapacitetsbrist. Användare fick använda egen API-nyckel. | techcrunch.com 2025-06-03 och 2025-06-05 | Sökresultat, ej läst i original |
| 2025-07-28 (gäller 2025-08-28) | Veckogränser för Claude Code i Pro och Max, utöver femtimmarsgränsen. Skäl: användning "24/7", kontodelning och vidareförsäljning. Anthropic: påverkar under 5 % av prenumeranterna. | techcrunch.com 2025-07-28 | Sökresultat, ej läst i original |
| 2026-01-09 | Serverspärr: prenumerationens OAuth-token fungerar bara i Claude Code och Claude.ai. OpenCode, Cline, RooCode m.fl. slutar fungera för prenumeranter. | piunikaweb.com 2026-01-09, venturebeat.com | Sökresultat, ej läst i original |
| 2026-02-19/20 | Anthropic förtydligar dokumentationen: prenumerations-OAuth i tredjepartsverktyg är inte tillåtet. | theregister.com 2026-02-20 | Sökresultat, ej läst i original |
| 2026-04-04 | Prenumerationen täcker inte längre tredjeparts-"harnesses" (t.ex. OpenClaw); engångskredit som plåster. Skäl enligt pressen: tredjepartsverktyg går förbi Claude Codes prompt-cache och belastar infrastrukturen. | venturebeat.com, computerworld.com | Sökresultat, ej läst i original |
| 2026-05-13 | Anthropic aviserar att Agent SDK och **`claude -p`** ska dra från en separat månadskredit från 15 juni (rapporterat 20/100/200 USD för Pro/Max 5x/Max 20x) i stället för prenumerationens gränser. | theregister.com 2026-05-14, infoworld.com | Sökresultat, ej läst i original |
| 2026-06-15 | **Ändringen pausas**: "We've paused the previously-announced changes to Claude Agent SDK usage." Agent SDK, `claude -p` och tredjepartsappar drar tills vidare från prenumerationen. | [support.claude.com/…/15036540](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan), sidan daterad 2026-10-30 | Läst [Företagsrapport] |
| 2026-10-07 | Max, Ultra och Team får månatliga API-krediter; `claude -p` med en API-nyckel från den kopplade organisationen drar från dem. | Samma sida | Läst [Företagsrapport] |
| Gäller nu | Claude Code-villkoren (se 3.2). | [code.claude.com/docs/en/legal-and-compliance](https://code.claude.com/docs/en/legal-and-compliance) | Läst |
| 2026-12-08 | Anthropics Usage Policy förbjuder att "resell, proxy, or otherwise provide access to Claude through unauthorized means, including services that route requests through consumer subscriptions or misrepresent the product or client being used". | [anthropic.com/legal/aup](https://www.anthropic.com/legal/aup) | Läst |
| 2026 (hösten) | OpenAI går motsatt väg: "Sign in with ChatGPT" låter appar använda personens ChatGPT-plan. Öppet för "all open-source partners and selected private clients"; för kommersiella partner "a limited trial". Pressen rapporterar att tredjepartsanvändning drar från planens Codex-kvot (sept 2026). | [developers.openai.com/siwc/quickstart](https://developers.openai.com/siwc/quickstart) läst; thenewstack.io (sökresultat) | Läst / sökresultat |
| Läst 2026-11-17 | Codex-dokumentationen: "App-server authentication has never been permitted for commercial or hosted services." | Citerat i `docs/provider-integrations.md` (O1). learn.chatgpt.com var spärrad i natt | **Ej omverifierat i natt** |
| 2026-12-17 | OpenAIs Usage Policies: den som driver "a model-access intermediary platform or other service that enables third parties to directly access OpenAI models" behöver OpenAIs förhandsgodkännande. | [openai.com/policies/usage-policies](https://openai.com/policies/usage-policies/) | Läst |

### 3.2 Vad Anthropics text säger i dag (läst 2027-01-01)

- **Vägen finns, med villkor.** "preinstalling or running Claude Code in your products or services (e.g. in hosted
  sandboxes or other agent infrastructure) requires agreeing to our Commercial Terms of Service" och två villkor: binären
  får inte ändras, och "Customers may not pay for, resell, or intermediate Claude usage on their end users' behalf. Each
  end user must authenticate with their own Anthropic API key, Claude subscription plan credentials, or 3P inference
  provider credential". [Läst]
- **Undantaget som bär Orqestras modell:** förbudet mot att "route requests through Free, Pro, Max, or Ultra plan
  credentials on behalf of their users" hindrar inte "an end user from signing in to the unmodified Claude Code binary
  with their own Claude subscription, including where a platform hosts Claude Code". [Läst]
- **Men:** "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of Claude Code and
  the Agent SDK" och "Anthropic reserves the right to take measures to enforce these restrictions and may do so without
  prior notice." [Läst]
- Commercial Terms (gäller från 2025-06-17) tillåter att "power products and services Customer makes available to its
  own customers", men förbjuder att "resell the Services except as expressly approved by Anthropic" och att "build a
  competing product or service". [Läst, [anthropic.com/legal/commercial-terms](https://www.anthropic.com/legal/commercial-terms)]

**Tolkning (S1, inte juridisk rådgivning):** Orqestras mönster, att starta personens egen, oförändrade `claude` som
personen själv loggat in i, ligger närmare det uttryckligen tillåtna undantaget än OpenCode gjorde (OpenCode använde
prenumerationens token i en *egen* klient). [Sannolikt] Ändå är tre saker oklara: om en kommersiell Orqestra måste godta
Commercial Terms, om parallella agentträd och best-of-N är "ordinary, individual usage", och om Usage Policyns
"services that route requests through consumer subscriptions" omfattar en lokal app. [Att testa: skriftlig fråga till
Anthropic]

### 3.3 Riskerna för Orqestra, rangordnade

| # | Risk | Sannolikhet | Effekt | Skäl |
|---|---|---|---|---|
| P1 | **Ekonomisk omklassning av `claude -p`.** Anthropic har redan en gång aviserat att headless-användning ska ur prenumerationen (maj 2026) och pausat det. Görs det, drar varje Orqestra-agent från en liten kredit i stället för planen. | Medel–hög | Hög för Dev-modellen | Aviserat och pausat, inte återkallat [Företagsrapport]. Orqestra använder just `-p` [Bevisat] |
| P2 | **Kvot och "ordinary use".** Ett agentträd med granskare och best-of-N förbrukar många gånger mer än en session. Anthropic mätte själv att agenter använder "about 4× more tokens than chat" och multiagentsystem "about 15×" ([anthropic.com/engineering/multi-agent-research-system](https://www.anthropic.com/engineering/multi-agent-research-system), 2025-06-13, läst). Orqestras värde "bättre än en CLI" kan därför kosta personens veckokvot snabbare. | Hög | Medel–hög | [Företagsrapport + Sannolikt] |
| P3 | **Ensidig spärr utan varsel.** Anthropic har gjort det mot Windsurf (2025) och tredjepartsklienter (jan 2026) och förbehåller sig rätten i texten. | Låg–medel för Orqestras mönster | Mycket hög | Texten tillåter mönstret i dag, men kan ändras [Läst] |
| P4 | **OpenAI: kommersiell användning av app-server-inloggning.** Enligt citatet från november har den "never been permitted for commercial or hosted services"; SIWC för kommersiella appar är en begränsad test. En betald Orqestra som driver `codex app-server` med personens plan behöver troligen SIWC-partnerskap. | Medel | Hög för Codex-delen | Ej omverifierat i natt |
| P5 | **Orqestra AI som mellanhand.** Gatewayen talar OpenAIs format och tar emot "any OpenAI-compatible client" med Orqestra-inloggning (`docs/orqestra-ai.md`). Det kan klassas som "model-access intermediary" (OpenAI kräver förhandsgodkännande) och som vidareförsäljning (Anthropic kräver uttryckligt godkännande). | Medel | Medel–hög | [Läst villkor + Bevisat kod/dok]; tolkningen är [Hypotes] |
| P6 | **Leverantören blir konkurrent.** Båda bygger själva orkestrering (agent teams, Projects, Codex-appen). När en partner konkurrerar har Anthropic tidigare strypt tillgången (Windsurf). | Medel | Hög | [Sannolikt] |
| P7 | **Prisnackdel i kundappen.** Kundappen säljer API-token (egna nycklar eller Orqestra AI till självkostnad + påslag) mot förstapartsprodukter med fast månadspris. Skillnaden i pris per utfört jobb är inte mätt. | Hög | Hög | [Sannolikt] [Att testa: kostnad per godkänt bygge i benchmarken] |

**Slutsats om plattformsrisken:** affärsmodellen "kör personens prenumerationer" är *tillåten på papperet* för
Anthropic-delen med villkor, *oklar* för OpenAI-delen i kommersiellt bruk, och *ekonomiskt sårbar* för båda, eftersom
leverantören ensidigt bestämmer vad en prenumeration räcker till. Orqestra ska därför inte bygga sin konkurrensfördel på
prenumerationsarbitrage. Fördelen måste sitta i det som fungerar lika bra med API-nycklar. [Sannolikt]

## 4. Differentieringsbedömning

Ramverk: Hamilton Helmers *7 Powers* (2016): en varaktig fördel kräver både ett *värde* (bättre eller billigare) och en
*spärr* som hindrar andra från att kopiera. De sju spärrarna: skalfördelar, nätverkseffekter, motpositionering,
bytkostnader, varumärke, kontrollerad resurs, processförmåga. För ett litet bolag är bara motpositionering,
bytkostnader, processförmåga och (på sikt) en kontrollerad dataresurs realistiska. [Sannolikt]

Testfrågan per förmåga: *kan Anthropic, OpenAI, GitHub eller Cursor bygga samma sak inom 6–12 månader, och har de skäl
att inte göra det?*

| Förmåga | Bedömning | Skäl | Möjlig spärr |
|---|---|---|---|
| Leverantörsoberoende | **Ingen som funktion; svag som position** | Cursor, Copilot, Warp, Amp, Zed/ACP, Conductor har det redan. Förstapartsleverantörerna *vill* inte erbjuda konkurrentens modell, så neutralitet skiljer Orqestra från dem, men inte från GitHub eller Cursor. | Motpositionering mot Anthropic/OpenAI |
| Intelligent modellval (routing) | **Tillfällig** | Copilot har *auto model selection* som från 2026 väger in uppgiften; Cursor och Amp väljer modell per roll. Blir standard. Varaktigt bara om valet bygger på egen utfallsdata (vilken modell klarade vilken uppgift, verifierat) som andra saknar, och Orqestra har i dag ingen sådan data. | Kontrollerad resurs (utfallsdata), först vid volym |
| Adaptiv orkestrering (lead/team/specialister) | **Tillfällig, och kanske negativ** | Claude Code har agent teams, Devin "managed Devins". Anthropic skriver själv att "most coding tasks involve fewer truly parallelizable tasks than research" (läst, se §3.3) och att team "use significantly more tokens". Orqestras egen rotorsaksanalys visar att teamet byggde *sämre* än en ensam Claude Code. | Ingen |
| Gemensamt projektminne | **Tillfällig som funktion** | Claude Code har auto memory och "Projects" med delat minne; AGENTS.md är en portabel standard som sänker inlåsning. Blir varaktigt först om minnet följer projektet *mellan leverantörer och människor* och innehåller verifierade beslut, inte bara anteckningar. | Bytkostnad (svag) |
| Modellöverskridande granskning | **Delvis varaktig mot förstapartsleverantörerna, inte mot Cursor/Copilot** | Anthropic och OpenAI har strukturella skäl att inte låta konkurrentens modell granska sina resultat (motpositionering). Cursor och Copilot kan, men gör det inte som standard enligt de källor S1 nådde. **Effekten är inte mätt** för Orqestra. | Motpositionering + processförmåga |
| Resursfördelning över flera prenumerationer | **Ingen varaktig; hög risk** | Värdet bygger på prenumerationsarbitrage som leverantören styr (P1, P2). Att rotera flera konton *hos samma leverantör* vore att kringgå gränser (OpenAI förbjuder "circumventing any rate limits", Anthropic kontodelning). Att fördela mellan *olika* leverantörer är tillåtet men lätt att kopiera. | Ingen |
| Sömlöst övertagande vid kvot | **Tillfällig** | Nyttigt och uppskattat, men en funktion som Conductor, Warp eller Cursor kan bygga på veckor. Kräver gemensamt projekttillstånd, vilket Orqestra redan har. | Ingen egen; stärker bytkostnaden |
| Samarbete människa–AI i delade projekt | **Möjligen varaktig i en nisch** | GitHub äger samarbetet för utvecklare. För icke-utvecklare och små team som bygger en produkt tillsammans (Orqestras mål i `docs/lanseringsblockerare.md`: "bjuda in en vän och arbeta tillsammans") är konkurrenterna Lovable, Replit och Bolt, inte Claude Code. | Bytkostnad + svag nätverkseffekt inom teamet |
| Bevisad kvalitet via publika benchmarkar | **Tillfällig fördel, varaktig som arbetssätt** | Ett enskilt resultat kopieras eller överträffas vid nästa modellsläpp. En *löpande*, publicerad mätning med samma protokoll vid varje modellsläpp bygger förtroende och är svår att fejka. | Processförmåga + varumärke |

**Den enda kombinationen som S1 bedömer kan bli varaktig** [Hypotes]:

> *Verifierad leverans, oberoende av leverantör:* varje bygge körs, provas och granskas av en annan modellfamilj än den
> som byggde, resultatet är en fungerande produkt med bevis (prov, skärmbilder, logg), och Orqestra publicerar löpande
> hur ofta det stämmer. Utfallsdatan gör sedan modellvalet bättre än konkurrenternas.

Den fungerar med API-nycklar lika väl som med prenumerationer, är det förstapartsleverantörerna har minst skäl att bygga
(motpositionering), och blir bättre med volym (kontrollerad resurs). Den är också exakt den del av motorn som
rotorsaksanalysen visade saknades (G1, G8, G10, G13). [Sannolikt för logiken; effekten är Att testa]

## 5. Vad krävs för att säga "bättre än Claude Code/Codex"

### 5.1 Hur andra har gjort (och vad det är värt)

| Aktör | Påstående | Hur | Värde som bevis |
|---|---|---|---|
| Factory | "Droid … state-of-the-art on Terminal-Bench" 58,75 % (sept 2025); senare 65,2 % mot bl.a. Claude Code 57,6 % på samma modell | Egen körning, egen jämförelse mellan harnesses på samma modell | [Företagsrapport]; sökresultat, ej läst i original. Pressen påpekar att Factory körde jämförelserna själv |
| Warp | 52 % Terminal-Bench, 71 % SWE-bench Verified (juni 2025) | Inskickat till publika topplistor | [Företagsrapport]; sökresultat |
| Anthropic | Multiagent "outperformed single-agent Claude Opus 4 by 90.2% on our internal research eval" | Intern eval, forskning, inte kod | [Företagsrapport], läst |
| OpenAI | Slutade rapportera SWE-bench Verified 2026-02-23: av 138 granskade problem hade 59,4 % bristfälliga prov eller beskrivningar, och alla testade toppmodeller kunde återge lösningar för vissa uppgifter. Rekommenderar SWE-bench Pro tills vidare. | Egen granskning | [Företagsrapport], läst: [openai.com/index/why-we-no-longer-evaluate-swe-bench-verified](https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/) |

Lärdomar: (1) harness-jämförelser på *samma modell* är det branschen själv använder för att visa att orkestreringen, inte
modellen, gör skillnaden; (2) självrapporterade siffror godtas av marknaden men granskas av pressen; (3) publika
benchmarkar åldras snabbt och kontamineras; (4) ingen av de nådda källorna visar en *oberoende* jämförelse där en
orkestrator slår förstapartsverktyget på färdiga produkter. [Sannolikt]

### 5.2 Minimikrav före ett publikt påstående

1. **Förregistrerat protokoll**: uppgifter, mått, antal körningar och stoppregler publiceras *innan* körningen.
2. **Starkaste baslinjen, inte en halmgubbe**: Claude Code och Codex med sin bästa modell och högsta rimliga nivå, i
   sin egen standardkonfiguration. Dessutom samma modell i båda armarna för att isolera orkestreringens effekt.
3. **Lika budget eller redovisad kostnad**: tokens, kronor och väggklocktid per *godkänt* bygge, och en Pareto-bild.
   Orqestras fördel får inte vara "vi använde fyra gånger så mycket".
4. **Objektiva prov först**: dolda acceptansprov och Playwright-interaktion; AI-domare bara blint och som komplement,
   och en mänsklig panel på ett slumpat urval med rapporterad samstämmighet.
5. **Tillräckligt många körningar** (beräknat av S1, normalapproximation för två andelar, α = 0,05, styrka 0,8,
   skript `exp/S1/power.py`): att skilja 60 % från 80 % godkända kräver cirka **82 byggen per arm**; 50 % mot 70 %
   cirka 93; 70 % mot 80 % cirka 294. Philips baslinje på cirka 12 byggen (3 per spår) ger för 9 av 12 ett
   Wilson-intervall på 47–91 %. **Baslinjen kan visa grova fel och ge riktning, men inte bära ett marknadspåstående.**
   Parade jämförelser (samma uppgift i alla armar) sänker behovet något.
6. **Okontaminerade uppgifter**: egna, nya uppgifter som inte ligger publikt före körningen, plus ett publikt mått
   (t.ex. Terminal-Bench eller SWE-bench Pro) inskickat till den officiella topplistan så att någon annan kan kontrollera.
7. **Publicera allt**: harness, uppgifter, råloggar och domarnas motiveringar, så att påståendet kan upprepas.
8. **Smal och daterad formulering**, till exempel: "På 40 nya webbappsuppgifter, december 2026, med Opus X och GPT Y,
   levererade Orqestra fungerande produkt i N % av fallen mot M % för Claude Code, till K gånger kostnaden (95 % KI …)."
9. **Juridik**: EU:s direktiv om jämförande reklam (2006/114/EG) kräver enligt S1:s kunskap att jämförelsen är objektiv
   och gäller väsentliga, kontrollerbara och representativa egenskaper. Anthropics text tillåter att nämna att en
   produkt "runs Claude Code" men inte att antyda samarbete. [Sannolikt; direktivet ej läst i natt, låt en jurist
   granska formuleringen]

Orqestras benchmark (`benchmarks/orqestra-vs-claude-code/`) har redan spår för `claude -p` och `codex exec`, dolda
prov, Playwright, Wilson, bootstrap och Pareto [Bevisat, enligt `docs/ai-arkitektur-rotorsaker.md` steg 11]. Det som
saknas för ett publikt påstående är punkterna 1, 5, 6 och 7.

## 6. Rekommenderad positionering (förslag)

Två vägar finns. Kartan och plattformsriskerna talar för B med A som tillval.

| | **A. Kraftverktyg för utvecklare** ("kör dina Claude Code och Codex tillsammans") | **B. Verifierad produktstudio** ("från idé till fungerande, provad produkt, tillsammans") |
|---|---|---|
| Köpare | Utvecklare med egna prenumerationer | Små team, grundare, icke-utvecklare och utvecklare som vill ha färdig produkt |
| Konkurrenter | Claude Code, Codex-appen, Cursor, Copilot Agent HQ, Warp Oz, Conductor | Lovable, Replit Agent, Bolt, v0, och Claude Code som stark baslinje |
| Kostnadsläge | **Nackdel**: Orqestra lägger overhead på personens egen kvot, eller säljer API-token mot subventionerade prenumerationer (P7) | **Paritet**: app-byggarna betalar också API-pris; Orqestra AI-krediter är normal affärsmodell |
| Plattformsrisk | Hög (P1–P4, P6) | Lägre: API-nycklar och Orqestra AI, prenumerationer som valfritt tillval |
| Differentiering | Svag: funktionerna blir standard, wrappers läggs ned | Möjlig: verifierad leverans + granskning från annan modellfamilj + delade projekt + publicerad träffsäkerhet |
| Vad Orqestra redan har | Dev-flödet | Förhandsvisning, sandlåda, publicering/hosting, Teams, live, tvådatorsflöde, Max quality (två familjer + blind domare) [Bevisat i dokumentationen; inget av det är provat med riktiga modeller i stor skala] |

**Föreslagen kärnmening** [Hypotes, att testa med användare]: *"Orqestra bygger din app med flera AI:er, provar att
den fungerar innan du ser den, och visar beviset."* Inte: "mer avancerat än Claude Code", "flest agenter" eller "alla
modeller", som andra redan säger.

Vad det betyder för motorn (i linje med rotorsaksanalysens fas 1, inget nytt stort bygge):

1. **En stark huvudutvecklare med verktyg som standard** (läget `lead`), inte ett team. Det är det som enligt egen
   analys och Anthropics text vinner på kod. [Sannolikt]
2. **Verifiering som produkt**: starta, prova, skärmbild, dolda acceptansprov, och granskning av *annan* modellfamilj.
   Visa beviset i gränssnittet. [Att testa: ger det färre trasiga leveranser per krona?]
3. **Best-of-N bara där mätningen visar att det lönar sig** (Max quality som tillval, inte standard). [Att testa]
4. **Prenumerationer som tillval** för utvecklare i Dev, inte som grund för kundappens värde eller pris.
5. **Utfallsdata från början**: spara (med samtycke, anonymiserat) vilken modell och vilket läge som gav godkänt bygge
   för vilken uppgiftstyp. Det är den enda väg S1 ser till ett modellval som andra inte kan kopiera.

## 7. Strategiska beslut för Philip

| # | Beslut | Alternativ | S1:s förslag | Brådska |
|---|---|---|---|---|
| B1 | **Målgrupp och positionering** | A (utvecklare) / B (produktstudio) / båda | B som kommersiell kärna, A i Dev och som tillval | Före lansering |
| B2 | **Prenumerationer i kundappen** | Behåll av (i dag) / slå på efter godkännande / slå på utan | Behåll av tills skriftligt svar. Skicka fråga till Anthropic (kontaktlänken i legal-and-compliance) om en betald app som startar personens oförändrade `claude -p` under Commercial Terms, och om parallella agenter är "ordinary, individual usage". Ansök om OpenAIs SIWC-test för kommersiella appar. | Nu (svar tar tid) |
| B3 | **Orqestra AI-gatewayen: öppen eller stängd** | OpenAI-kompatibel för alla klienter / bara Orqestras egen app | Bara Orqestras app (eller ansök om OpenAIs förhandsgodkännande och Anthropics godkännande av vidareförsäljning). Låt en jurist läsa båda. | Före driftsättning |
| B4 | **Prismodell** | Krediter till självkostnad + påslag / fast månadspris / per levererad produkt | Besluta efter att benchmarken visat kostnad per godkänt bygge. Ett pris per *fungerande* leverans vore konsekvent med positioneringen men kräver mätt träffsäkerhet. | Efter baslinjen |
| B5 | **Licens för det publika repot** | Öppen källkod (MIT/Apache) / källtillgängligt / privat | Beslutet påverkar villkoren: OpenAI ger "all open-source partners" plananvändning via SIWC; en privat, betald app räknas som kommersiell. Väg detta uttryckligen. | Före lansering |
| B6 | **Publika kvalitetspåståenden** | Inga / smala och daterade / breda | Inga tills protokollet i §5.2 är kört med minst ~80 byggen per arm; därefter smala, daterade och med publicerade data. | Efter fas 2 |
| B7 | **Utfallsdata** | Samla inte / samla lokalt / samla centralt med samtycke | Samla centralt med samtycke, utan kod och hemligheter. Kräver integritetspolicy (A7 i lanseringsblockerarna). | Före lansering |
| B8 | **Beroendet av två leverantörer** | Två / lägg till en tredje familj (t.ex. Google) via API | Minst tre modellfamiljer via API i Orqestra AI, så att en spärr hos en leverantör inte stoppar produkten. | Medel |

## Viktigaste slutsatser (max 10 punkter)

1. Kundappen erbjuder i dag **ingen** prenumeration (`APPROVED_SUBSCRIPTIONS = []`); den kommersiella produkten bygger
   redan på API-nycklar och Orqestra AI. [Bevisat]
2. Anthropics nuvarande text tillåter att en produkt kör den oförändrade Claude Code med personens egen prenumeration,
   med villkor (Commercial Terms, ingen vidareförsäljning), men "ordinary, individual usage" och spärr "without prior
   notice" gör det osäkert för tunga agentträd. [Läst]
3. Anthropic har 2025–2026 stramat åt fem gånger (Windsurf, veckogränser, OAuth-spärr, tredjeparts-harnesses,
   aviserad men pausad flytt av `claude -p` till separat kredit). Den sista träffar Orqestras exakta mönster. [Läst +
   sökresultat]
4. OpenAI är öppnare (Sign in with ChatGPT), men kommersiell användning är en begränsad test och app-server-inloggning
   har enligt novembercitatet aldrig varit tillåten för kommersiella tjänster. [Läst / ej omverifierat]
5. Parallella agenter, worktrees, modellval och best-of-N är redan standard hos Cursor, Copilot, Codex och Claude Code.
   GitHub Agent HQ och Warp Oz orkestrerar Claude Code och Codex. Inget av detta är varaktigt differentierande. [Sannolikt]
6. Små wrappers runt CLI:erna läggs ned (Vibe Kanban, Crystal). [Läst README]
7. Det som kan bli varaktigt är *verifierad leverans, granskad av en annan modellfamilj, med publicerad träffsäkerhet
   och egen utfallsdata*: det fungerar utan prenumerationer och är det förstapartsleverantörerna har minst skäl att
   bygga. [Hypotes]
8. Positionera mot app-byggarna (Lovable, Replit, Bolt), där kostnadsläget är lika, i stället för mot Claude Code/Codex,
   där prenumerationerna ger dem ett prisövertag. [Sannolikt]
9. Ett publikt "bättre än Claude Code" kräver förregistrerat protokoll, starkaste baslinje, redovisad kostnad, objektiva
   prov och runt 80 byggen per arm. Philips baslinje på 12 byggen räcker för riktning, inte för påstående. [Bevisat
   för räkningen]
10. Orqestra AI-gatewayens öppna, OpenAI-kompatibla API kan kräva förhandsgodkännande av OpenAI och godkännande av
    vidareförsäljning av Anthropic. [Läst villkor; tolkningen är Hypotes]

## Vad som behöver testas

- Kostnad per *godkänt* bygge: Orqestra (`lead` och Max quality) mot `claude -p` och `codex exec`, i kronor och i andel av
  veckokvoten. Avgör P2, P7 och B4.
- Effekten av granskning från annan modellfamilj mot granskning från samma familj, med samma budget.
- Om best-of-N över två familjer slår en enda körning med dubbel budget.
- Hur snabbt ett agentträd når Claude Pro/Max-gränserna jämfört med en ensam session (mätt på Philips konto, med
  godkännande).
- Användartest av kärnmeningen i §6 med fem till tio personer ur målgrupp B.
- Skriftligt svar från Anthropic och OpenAI (B2) innan prenumerationer slås på i kundappen.

## Osäkerheter

- De flesta marknadsfakta (Cursor, Copilot, Warp, Devin, Kiro, Amp, app-byggarna, och pressens tidslinje för Anthropics
  åtstramningar) kommer från sökmotorns sammanfattningar; originalen var spärrade i sessionens nät. Siffror därifrån bör
  kontrolleras innan de används externt.
- OpenAIs app-server-citat kunde inte läsas om i natt.
- Om Anthropics pausade kreditflytt återupptas, och när, är okänt.
- S1 är inte jurist. Tolkningarna i §3.2 och §3.3 (P5) och om jämförande reklam behöver juridisk granskning.
- Proprietära system (Cursors best-of-N-val, Copilots routing, Devins orkestrering) beskrivs bara så långt deras egna
  sidor säger; hur de fungerar internt är okänt.
- Att verifierad leverans ger mätbart bättre produkter per krona är en hypotes. Ingen körning med riktiga modeller finns.
