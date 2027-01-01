# Körning: den lilla baslinjen på Windows

> **Kräver Philips godkännande.** Varje riktig körning drar av Philips Claude- och ChatGPT-prenumerationer. Kör inget
> med `--real` eller `--real-judges` innan Philip har sett upplägget och sagt ja till just den rundan
> (docs/ai-arkitektur-rotorsaker.md, "Philips beslut" punkt 4). Torrkörningen i steg 3 använder bara fakes och kostar
> ingenting.

Programmet (beslut): racingprompten exakt × 4 spår × 3 upprepningar = 12 byggen, en gång med den gamla arkitekturen
(`--app-ref 669733b4`) och en gång efter fas 1. Spåren:

| Spår | Vad som körs |
|---|---|
| `orq-team` | Appen som den levereras: prompten går till Chats, blir ett projekt, Managern väljer modell och nivå och planerar, teamet bygger. |
| `orq-lead` | Samma, med huvudutvecklarläget (`mode: solo`, `agentTools: true` i `suite/config.json`). På den gamla commiten finns inget sådant läge: där blir det bara solo. |
| `claude` | Claude Code ensam: `claude -p`, Opus 5.5, nivå high, högst $40 per körning (`--max-budget-usd`). |
| `codex` | Codex ensam: `codex exec --json`, GPT-6.3 Astra, nivå high, `workspace-write` med nätverk för npm. |

Alla spår får samma text (bara prompten, i en tom mapp med `PROMPT.md`), samma tidstak (60 minuter inklusive
installationer) och ingen som svarar på frågor.

## 1. Förutsättningar

- Node 24 (`node -v`), git, och Chrome eller Edge installerat.
- Claude Code inloggat med claude.ai-prenumerationen: `claude auth status` ska visa `"loggedIn": true` och
  `"authMethod": "claude.ai"`.
- Codex inloggat med ChatGPT: `codex login status` ska säga "Logged in using ChatGPT".
- Inga API-nycklar i miljön (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`): harnessen tar bort dem, men de ska inte finnas.
- Playwright för webbläsarprovet, utan att ladda ner någon webbläsare (den använder Chrome eller Edge):

```powershell
npm install --no-save --prefix $env:USERPROFILE\orq-bench-tools playwright-core
$env:BENCH_PLAYWRIGHT = "$env:USERPROFILE\orq-bench-tools\node_modules\playwright-core"
```

- Obs: produkterna som agenterna bygger installeras och startas på datorn (npm install, npm start), precis som när
  Claude Code eller Codex körs för hand. Kör gärna i ett eget Windows-konto.

## 2. Hämta koden

```powershell
cd C:\kod\0rqestra
git fetch origin
git switch Philip
git pull
npm ci
```

## 3. Torrkörning med fakes (gratis, gör den först)

```powershell
node benchmarks\orqestra-vs-claude-code\run-suite.mjs --round torrkorning --runs 1 --bins benchmarks\orqestra-vs-claude-code\test\fakes\bins.json --fake-judges --skip-build
```

Den ska ta några minuter och sluta med `Report: ...\results\torrkorning\REPORT.md`. Rapporten är märkt **MOCK**.
Fungerar inte webbläsarprovet står det "Playwright is not installed" i `grade.json`: kontrollera `BENCH_PLAYWRIGHT`.

## 4. Baslinjen före fas 1 (kräver godkännande)

```powershell
node benchmarks\orqestra-vs-claude-code\run-suite.mjs --programme small --round 2027-01-baslinje-fore --app-ref 669733b4 --real --real-judges
```

- `--app-ref 669733b4` bygger den gamla appen en gång i en egen worktree under `%TEMP%\orq-bench-apps` (ingår inte i
  tiden). Den nuvarande benchmark-drivrutinen (`team/bench.ts`, `bench-manager.ts`) läggs ovanpå, så båda rundorna
  startar i Managern på samma sätt.
- Avbrott, omstart eller ett nått användningstak: kör samma kommando med `--resume` efteråt. Färdiga byggen görs inte om;
  ett bygge som stoppades av taket räknas inte och görs om.
- Bara byggen nu, bedömning senare: utelämna `--real-judges`, och kör sedan samma kommando med `--resume --real-judges`
  (eller `--judge-only --real-judges`).

## 5. Efter fas 1 (kräver godkännande)

```powershell
git pull
npm ci
node benchmarks\orqestra-vs-claude-code\run-suite.mjs --programme small --round 2027-01-efter-fas1 --real --real-judges
```

## Tid och prenumerationer (uppskattning, inte mätt)

- Byggen: 12 per runda, vart och ett högst 60 minuter. Räkna med 4–10 timmar per runda. Kör gärna över natten.
- Bedömning per runda: 12 × 2 rubrikanrop (Claude- och GPT-domare) och parvisa jämförelser. Med standardparningen
  (varje körning mot varje körning i ett annat spår) blir det 6 spårpar × 9 par × 2 ordningar × 2 domare = 216 korta
  anrop med bilder. `--pairing matched` ger 72 anrop men bara 3 jämförelser per spårpar.
- Claude-spåret har taket $40 API-ekvivalent per bygge. Orqestra-spåren drar från både Claude och ChatGPT. Säg till om
  en runda ser ut att ta slut på veckogränsen: stoppa med Ctrl+C och fortsätt med `--resume` efter återställningen.

## Var resultaten hamnar

`benchmarks\orqestra-vs-claude-code\results\<runda>\`:

- `REPORT.md`, `chart.html` (kvalitet mot kostnad, Pareto) och `results.json`.
- `racing-3d\<spår>-<n>\`: `prompt.md`, `logs\` (händelser), `usage.json`, `workspace.tar.gz` (det byggda),
  `grade.json`, `screenshots\`, `frames\`, `judge.json`, `product-text.txt`. `racing-3d\pairwise.json`: alla parvisa domar.
- `results\history.jsonl`: en rad per bygge med commit, CLI-versioner, modeller och tak.

## Skicka tillbaka resultaten

```powershell
cd benchmarks\orqestra-vs-claude-code\results
Compress-Archive -Path 2027-01-baslinje-fore, history.jsonl -DestinationPath $env:USERPROFILE\Desktop\baslinje-fore.zip
```

Ladda upp zip-filen i sessionen (eller lägg den på en gren, aldrig på `main`). Innehållet har inga nycklar: loggarna
maskeras, men titta gärna igenom `logs\` innan du delar dem.

## Vad rapporten säger

Målet (Fas 2): ett Orqestra-spår vinner mot det bästa ensamma spåret med nedre 95 %-gräns (Wilson) över 50 %, till
högst 1,2 gånger dess mediankostnad. Rapporten skriver **pass**, **fail** eller **insufficient data**. Med 3
upprepningar och en uppgift blir svaret ofta "insufficient data" eller ett brett intervall: det är ärligt, inte ett fel.
