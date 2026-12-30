# Plan: connectors och plugins för agenterna

**Status: förslag.** Inget här är byggt eller beslutat. Philip beslutar punkterna under
[Beslut som behövs](#beslut-som-behövs). Läget i dag är läst i koden på `main` (3a9d65b5), 29 december.

## Varför

Philip arbetar med connectors (Cloudflare, Context7, DigitalOcean, GitHub, Supabase) och plugins
(Superpowers, Humanizer, Ui ux pro max med flera) i Claude. En agent i 0rqestra kan i dag få skills och
projektmappar, men ingenting av det andra. Frågan är vad som kan föras över utan att agenternas
säkerhet blir sämre. AGENTS.md säger: *Agent safety is a product feature.*

## Läget i dag (verifierat i koden)

- **Skills fungerar.** En `SKILL.md` (eller en mapp med en) importeras till appens data
  (`main/capabilities/skill-store.ts`). Den ges till en agent eller till hela projektet i agentens
  Capabilities-flik (`ui/Capabilities.jsx`). Prompten får bara korta beskrivningar, och hela
  instruktionen laddas när en uppgift behöver den (`main/capabilities/registry.ts`, `neededSkills` i
  `main/team/prompts.ts`).
- **Connectors: bara Project folders fungerar.** GitHub och MCP servers visas som *Unavailable*, med
  skäl (`connectorCatalog` i `ui/capabilities-ui.mjs`).
- **Claude Code startas utan andra verktyg.** Med `--strict-mcp-config`, en fast lista i `--tools` och
  `--disallowedTools` (bland annat `WebFetch`, `WebSearch` och `mcp__*` för Managern)
  (`main/providers/claude-code.ts`). Undantaget är webbläsaren: med `--chrome` tas
  `--strict-mcp-config` bort, och bara Chromes verktyg tillåts.
- **Codex** körs med `approvalPolicy: "never"` och en sandlåda som bara får läsa eller skriva i
  arbetsmappen (`main/providers/codex.ts`).
- Agenter pushar aldrig, öppnar inte PR:er och rör inte nycklar (`docs/github-autonomy.md`,
  `main/github/agent-guard.ts`). Det ändrar inte den här planen.

## Vad plugins innehåller

En plugin kan ha skills, kommandon, agenter, hooks och MCP-servrar. Mätt med `claude plugin details`
i molnet den 29 december:

| Plugin | Innehåll | Tokens i varje tur |
|---|---|---|
| Superpowers | 15 skills, 1 hook | ~850 |
| Skills For Real Engineers (mattpocock) | 27 skills | ~1 650 |
| Ui ux pro max | 7 skills | ~1 070 |
| Humanizer, caveman, Karpathy, Agentic Prompt | 1–2 skills var | 100–280 var |
| Engineering, Design (knowledge-work) | skills och 9–10 MCP-servrar som kräver inloggning | 600–870 |
| Cloudflare, Supabase | skills och en MCP-server | 640–2 560 |

De flesta plugins i listan är alltså bara skills, och skills kan 0rqestra redan använda.

## Förslag i tre steg

### Steg 1: skills från en plugin (ingen ny åtkomst)

- **Import from a plugin** i skill-pickern: välj en plugin-mapp eller en zip. Appen läser
  `.claude-plugin/plugin.json` och `skills/*/SKILL.md`, visar dem och importerar de man kryssar i.
- Hooks, kommandon, agenter och MCP-servrar följer inte med. Pickern säger det med en rad.
- Säkerhet: skills är text, och de körs inte. Ingen ändring i hur agenterna startas.
- Prov: en fixtur-plugin i testerna, `skill-store.test.ts` och `capabilities-ui.test.mjs`.
- Storlek: en PR, uppskattat under 300 rader.

### Steg 2: plugins från GitHub

- Ange `owner/repo` för en marketplace. Appen hämtar repot, visar källa och commit och sparar den
  commit som importerades. En uppdatering visar vad som ändrats och väntar på ett klick.
- Säkerhet: appen hämtar med nätverk, inte agenten. Inget körs.
- En egen PR efter steg 1.

### Steg 3: MCP-servrar för en enskild agent (kräver ny säkerhetsmodell)

- Tekniskt möjligt i Claude Code: `--mcp-config <fil för den här körningen>` tillsammans med
  `--strict-mcp-config` ger agenten exakt de servrar som står i filen, och `--allowedTools` kan
  begränsa till valda verktyg (`mcp__<server>__<verktyg>`). Codex motsvarighet är inte undersökt.
- Förslag på regler:
  - Läsverktyg kan tillåtas per agent. Skrivverktyg frågar i appen vid varje anrop, som
    behörighetsfrågorna gör i dag.
  - Nycklar och inloggningar sparas av appen i datorns nyckelring och ges bara till MCP-servern,
    aldrig till prompten.
  - **Supabase, DigitalOcean och Cloudflare får bara läsverktyg** i första versionen. Inga migreringar,
    droplets eller DNS-ändringar från agenter (AGENTS.md: Database, Money).
  - **GitHub stannar avstängt för agenter.** Du committar och pushar själv efter granskningen, som i dag.
- En egen plan och flera PR:er. Prov med en falsk MCP-server i testerna, aldrig en riktig tjänst.

## Utanför planen

- Desktop Commander och Computer use: de ger agenten hela datorn.
- Plugins för trading, finans, Unity och andra projekt: de hör inte till 0rqestra.

## Beslut som behövs

1. Ska steg 1 byggas nu, eller efter lanseringsblockerarna (direktivet 28 december)?
2. Får appen hämta plugins från GitHub (steg 2), eller bara från en mapp på datorn?
3. Ska agenter alls få MCP-verktyg (steg 3)? I så fall: bara läsverktyg först?

## Provat och inte provat

- Provat: plugininnehåll och tokenkostnader med `claude plugin details` (Claude Code 2.1.358, i molnet).
  Att `--mcp-config` och `--strict-mcp-config` finns, med `claude --help`.
- Inte provat: ingenting är byggt. Codex stöd för MCP per körning är inte undersökt.
