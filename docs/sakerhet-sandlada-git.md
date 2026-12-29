# Säkerhet: vägar ut ur sandlådan via git och verktygsinställningar

December 2026. Fyndet kom upp under arbetet med molnkörningen.

Agenternas kommandon körs i datorns sandlåda (bubblewrap, macOS-sandlådan eller Docker). Projektmappen är ändå skrivbar inifrån sandlådan, och det gäller även `.git/` och inställningsfiler för andra verktyg. Därför kunde kod som en agent skrev köras på datorn utanför sandlådan, i två steg:

1. Ett kommando i sandlådan planterar en git-krok, eller en inställning i `.git/config` som startar ett program: `core.fsmonitor`, filter, diff-drivrutiner, `gpg.program`, `credential.helper`, `core.sshCommand`, `include.path` och liknande.
2. Appen kör sedan git på datorn, utan sandlåda, i samma mapp. Planteringen körs då med personens filer, nätverk och inloggningar, i vissa fall även GitHub-inloggningen. Appen kör git på datorn i:
   - agenternas git-verktyg (gh-verktyget kör också git);
   - ändringslistan i chatten;
   - den delade checkouten (`fetch`, `merge`, `checkout`);
   - GitHub-förmedlaren (`worktree`, `add`, `commit`, `push`);
   - Commit- och Push-knapparna i access-flödet.

Detta är verifierat med regressionstester. Testerna planterar krokar och inställningar och kontrollerar att inget av det körs. Utan åtgärderna fallerar 6 av de 9 första testerna.

## Åtgärder

| Väg | Åtgärd |
|---|---|
| Agenternas git-verktyg | git körs **i sandlådan** (`permissions.ts`), med personens namn och e-post som `-c`. Före varje anrop kontrolleras att repot ligger i projektet (inte i en mapp ovanför, inte via en `.git`-fil till ett annat repo) och att repots egna inställningar inte kan starta program |
| All git som appen kör på datorn | Krokar och fsmonitor stängs av på kommandoraden, som går före alla filer. git-variabler som pekar om git tas bort ur miljön. Före varje kommando läser git själv sina inställningar (`git config --list --show-scope --includes`), och kommandot vägras om repots egna inställningar innehåller något utanför en kort lista över ofarliga inställningar (`git-safety.ts`). Personens egna globala inställningar och systeminställningar litar vi på |
| Repon inuti projektet (undermoduler, eller en mapp med eget `.git` som projektets index pekar ut) | Appens git går inte in i dem för status, diff, `fetch` eller `push`; ändringslistan visar att ett sådant repo står på en annan incheckning, men inte vad som är ändrat i det. För kommandon där git inte kan hindras (`add`, `commit`, `merge`, `checkout`) kontrolleras också de inre repornas inställningar, och kommandot vägras om någon kan starta program (`safeGitCommand` och `gitCommandProblemSync` i `git-safety.ts`) |
| gh-verktyget (läser PR och issue) | Samma kontroll av repot innan gh körs. gh körs på datorn eftersom det behöver personens inloggning |
| Lokala projektkontroller (`npm test` med flera) och godkända kontroller i access-flödet | Körs i datorns sandlåda när en sådan finns. Kundappen kräver sandlåda och vägrar annars |
| Inställningar för personens andra verktyg i projektet: `.claude`, `.mcp.json`, `.codex`, `.gemini`, `.agent(s)`, `.cursor`, `.vscode`, `.idea`, `.devcontainer`, `.envrc` | Filverktygen vägrar skriva dem. Ändrar ett kommando i sandlådan dem återställs de efteråt, och agenten får veta det. Molnkörningen publicerar dem aldrig |
| Projektets egen `.git`, som även personens git i terminalen och redigeraren använder | Efter varje kommando i sandlådan återställs krokarna, och nya inställningar som kan starta program eller skicka git någon annanstans tas bort ur `.git/config` (även för undermoduler och arbetsträd). Vanliga ändringar är kvar: grenar, fjärrar, incheckningar. Agenten får veta vad som återställdes (`tool-engine/git-folder.ts`). Detsamma gäller repon inuti projektet: alla som något index pekar ut, och övriga högst fyra mappar ner |
| Flera kommandon samtidigt i samma mapp | De delar en ögonblicksbild från före det första kommandot, så att inget kommando skriver tillbaka det som ett annat har lämnat (`tool-engine/held-folder.ts`) |
| Det som tas bort vid återställningen | Kopieras först till `put-back` i appens datamapp (30 dagar, högst 500 tillfällen, 16 MB per tillfälle). Körningen visar vad som återställdes och var kopian ligger (`tool-engine/put-back.ts`) |

Claude Code startas redan med `--setting-sources user` och `--strict-mcp-config`, så projektets `.claude/settings.json` och `.mcp.json` läses inte av den vägen.

## Tester

- `apps/desktop/src/main/tool-engine/git-escape.test.ts` (12 tester, Linux och macOS, med den riktiga sandlådan när en sådan finns):
  - vilka inställningar som släpps igenom;
  - planterade krokar, fsmonitor, filter, diff-drivrutiner, `gpg.program`, `include` och `sshCommand` mot förmedlaren, den delade checkouten, access-flödet, checkoutläsaren och ändringslistan;
  - att git-verktyget kör git i sandlådan;
  - att en `.git`-fil som pekar på ett annat repo, och ett repo i en mapp ovanför, vägras;
  - att verktygsinställningarna skyddas och återställs.
- `apps/desktop/src/main/git-nested.test.ts`: att appens git inte startar något från ett repo inuti projektet.
- `apps/desktop/src/main/tool-engine/git-folder.test.ts`: att krokar och inställningar i `.git` återställs efter ett kommando, att det git gör i vanligt arbete är kvar, och att detsamma gäller repon inuti projektet.
- `apps/desktop/src/main/tool-engine/put-back.test.ts`: kommandon som körs samtidigt, och kopiorna av det som tas bort.
- `apps/cloud/src/project-files.test.ts`: att molnet inte publicerar verktygsinställningar.

## Kvarstående risker

- **Kapplöpning:** git som appen kör på personens begäran (delad checkout, förmedlaren) kontrollerar inställningarna strax före kommandot. En process från sandlådan som lever kvar kan i teorin ändra `.git/config` mellan kontrollen och kommandot. På macOS kan bakgrundsprocesser leva kvar efter kommandot; i bubblewrap och Docker dör de. Krokar och fsmonitor är ändå alltid avstängda.
- **gh** körs på datorn med fasta läsargument efter kontrollen.
- **Graphify** (kodgrafen) körs på datorn och läser projektet. Det tolkar kod men kör den inte, enligt vad som är känt; det är inte närmare granskat.
- **Orqestra Dev utan sandlåda:** agenternas kommandon och lokala kontroller körs som användaren, som tidigare. Det är personens eget val och gäller inte kundappen.
- **Docker-sandlådan på Windows:** git körs i containern utan personens globala git-inställningar, så till exempel `core.autocrlf` kan skilja sig.
- **Verktyg som installerar git-krokar** (till exempel Husky): installeras paketen av en agent återställs krokarna och `core.hooksPath`. Personen kör då paketets installationssteg själv, en gång. Det gäller också en krok eller inställning som personen själv ändrar medan ett kommando pågår; personens version finns då i `put-back`.
- **Gränser för git-kontrollen:** högst 200 inre repon, 500 undermoduler och 200 arbetsträd följs. Går ett kommando över en gräns sägs det i körningen.
