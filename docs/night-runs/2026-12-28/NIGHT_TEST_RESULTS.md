# Testresultat

| När | Commit | Kommando | Resultat |
|---|---|---|---|
| Baslinje | 9f05276 | `npm run check` | 465 testfiler gick igenom, 37 överhoppade; 4566 tester gick igenom, 314 överhoppade |
| Efter integration | cc504c1 | `npm run check` | exit 0: 475 testfiler gick igenom, 37 överhoppade; 4645 tester gick igenom, 314 överhoppade |
| Efter integration | cc504c1 | `npm run build:web -w @0rqestra/web` | byggd |
| Efter integration | cc504c1 | `electron . --smoke` (oprivilegierad användare, xvfb, `--no-sandbox`) | SMOKE PASSED |
| Med prestanda | a5a32f8 | `npm run check` | exit 0: 479 testfiler gick igenom, 37 överhoppade; 4669 tester gick igenom, 314 överhoppade |

Allt på Linux, Node 24.24.0. `npm run smoke` som root ger SIGTRAP (Electron kräver `--no-sandbox` då).
Inte körda: macOS, Windows, `smoke:failures`, riktig Docker, riktiga sandlådor, riktiga AI-verktyg, levande tjänster.
