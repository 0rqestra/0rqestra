# Rapport 2026-12-29: nattgrenen uppdelad i pull requests

## Läget

- 33 utkast-PR:er ([655](https://github.com/0rqestra/0rqestra/pull/655) till [686](https://github.com/0rqestra/0rqestra/pull/686), och [689](https://github.com/0rqestra/0rqestra/pull/689) som gör webbläsartestets fel synligt; fristående, bara testkod). Inget är sammanslaget, släppt eller driftsatt. Ingen databas och ingen driftmiljö har rörts.
- Originalgrenen `claude/gifted-cerf-yhbmf5` är kvar som säkerhetskopia. Sedan uppdelningen har den bara fått dokument.
- Varje PR har en lokal `npm run check` som gick igenom på exakt den pushade commiten (Linux). Siffrorna finns i `NIGHT_TEST_RESULTS.md`, mätningarna i `NIGHT_BENCHMARKS.md`.
- Alla grenar går att slå samman till en, med de små konflikterna nedan.

## Sammanslagningsordning

Slå samman med en sammanslagningscommit (som repot brukar), inte squash. Byt sedan basen på nästa PR i kedjan till `main` innan den slås samman.

**Först, fristående och brådskande**

| Ordning | PR | Vad | Ägare |
|---|---|---|---|
| 1 | [670](https://github.com/0rqestra/0rqestra/pull/670) | Molnkörning: filer som körningen inte fick tas inte bort | Philip / Kevin |
| 2 | [679](https://github.com/0rqestra/0rqestra/pull/679) | Git: appens anrop går inte in i inbäddade förråd | Philip |
| 3 | [655](https://github.com/0rqestra/0rqestra/pull/655) | Live-servern. **Sammanslagningen driftsätter till Dev automatiskt** | Philip |
| 4 | [677](https://github.com/0rqestra/0rqestra/pull/677) | Beroenden (eslint) | Philip |

## Vad en sammanslagning till `main` driftsätter

Rättelse: att slå ihop är inte skilt från att driftsätta.

| Sammanslagning av | Händer av sig själv |
|---|---|
| 655, 656, 673 (ändrar `apps/live-server`) | Dev:s Live-server driftsätts (`live-dev`), utan godkännandesteg |
| alla utom 655, 670, 689 | Webbens staging driftsätts, utan godkännandesteg |

Molnworkern och webbens produktion hoppades över vid senaste sammanslagningen (styrs av repovariabler). Commercial kräver en manuell körning.

**Sedan fristående:** [665](https://github.com/0rqestra/0rqestra/pull/665) (säkerhet), [656](https://github.com/0rqestra/0rqestra/pull/656) (synk), [657](https://github.com/0rqestra/0rqestra/pull/657) (granskning), [658](https://github.com/0rqestra/0rqestra/pull/658) (filbibliotek), [669](https://github.com/0rqestra/0rqestra/pull/669) (Teams).

**Sedan kedjorna, nerifrån och upp** (varje PR bygger på den före):

| Område | Ordning | Ägare främst |
|---|---|---|
| Synk och publicering | 656 → 661 → 662 → 663 → 673 → 674 → 683 → 685 | Collaboration & Multiplayer |
| Publicering, filnamn | 663 → 684 | Collaboration & Multiplayer |
| Körningar och abonnemang | 657 → 659 → 660 → 664 → 667 → 668 → 675 → 686 | Kevin |
| Säkerhet, agentverktyg | 665 → 678 → 680 → 681 → 682 | Philip |
| Prestanda, agent | 665 → 666 | Kevin |
| Molnkörning | 665 + 670 → 671 → 672 | Philip / Kevin |
| Sist | 660 + 662 + 671 → [676](https://github.com/0rqestra/0rqestra/pull/676) | Kevin |

676 har en hjälpgren som bas (`claude/dela-bas-lagring`); byt den till `main` när 660, 662 och 671 är inne.

## Konflikter mellan kedjorna (den som slås samman sist löser dem)

| Mellan | Fil | Lösning |
|---|---|---|
| 655 och 673 | `apps/live-server/src/workspace/workspace.test.ts` | behåll båda testerna |
| 672 och 673 | `supabase/migration-environments.json` | behåll båda raderna |
| 662, 663 och 679, 680 | `github/broker.ts`, `access/git.ts` | använd `gitCommandProblemSync` och `safeGitCommand`, behåll `stdout: ""` och alla importer |
| 658 och 678 | `workspace/library.ts` | behåll `isKept` |
| 679 och 680 | `access/git.ts`, `github/broker.ts`, `docs/sakerhet-sandlada-git.md` | samma ändring två gånger: behåll 680:s sida |
| 672 och 676 | `apps/cloud/src/project-files.test.ts` | behåll båda testerna |
| [687](https://github.com/0rqestra/0rqestra/pull/687), [688](https://github.com/0rqestra/0rqestra/pull/688) (andra PR:er) och 675, 686 | `apps/desktop/src/ui/App.jsx` | inte löst; den som slås samman sist löser den |
| [654](https://github.com/0rqestra/0rqestra/pull/654) (annan PR) och 666 med flera | `context-request.ts`, `handoff.ts`, `runner.ts`, `team-service.ts`, `live-chat.mjs` | inte löst; kräver att någon som kan båda går igenom det |

## Besluten som är genomförda

- Verktygsinställningar synkas bara efter ett uttryckligt godkännande (674).
- Många borttagningar på en gång väntar på en bekräftelse (683).
- `.git` nekas i alla skrivsätt, med en migration som inte är körd (673).
- En uppgift väntar i kö på en upptagen reservagent (667).
- Körningar fortsätter av sig själv efter nollställd gräns, med en av- och på-inställning (675).

## Rättat utöver besluten

Molnsparning som skrev över en annans ändring (672), slutkontrollen som hoppades över när appen stängdes (668), Teams återanslutning (669), kontroller som bara läste 2 000 filer (686), indexets låsning och långsam omdöpning (685) och filnamn som stoppade publiceringen (684). Säkerhetsfynden har egna PR:er (678 till 682). Det som inte går att rätta härifrån står i en privat fil som inte finns i repot.

## Granskning

Commitarna har granskats av en annan AI-agent, inte av en människa. Rättningarna efter den granskningen och de två Windows-testrättningarna är inte granskade igen. Varje PR säger vad som gäller.

## Större än riktlinjen

Flera PR:er är större än cirka 400 rader, störst 680 (cirka 1 100 rader, mest tester). Många ligger i kedjor, så en ändring längre ner kan kräva att grenarna ovanför uppdateras.

## Kvar

- Mac, Windows och riktig infrastruktur: se `NIGHT_LOCAL_FOLLOWUP.md`.
- Migrationerna (672, 673) väntar på godkännande. Godkänn driftsättningen till Dev innan 655, 656 eller 673 slås ihop.
- macOS-jobben i CI köar länge hos GitHub och avbryts ibland utan att ha startat; kör då om dem.
