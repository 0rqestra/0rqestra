# Överlämning: lokal macOS-verifiering, 2026-12-29

Till den session som tar över all utveckling. Skriven omkring kl. 17. Inget är sammanslaget, släppt eller
driftsatt, och ingen databas eller driftmiljö har ändrats.

Sammanslagningsordningen för molnets pull requests står i `NIGHT_REPORT.md` och molnets lista över lokala
prov i `NIGHT_LOCAL_FOLLOWUP.md` (samma mapp, på `claude/gifted-cerf-yhbmf5`). De upprepas inte här.

## Läget i korthet

- Tre pull requests med rättningar, alla öppna: [687](https://github.com/0rqestra/0rqestra/pull/687),
  [688](https://github.com/0rqestra/0rqestra/pull/688), [690](https://github.com/0rqestra/0rqestra/pull/690).
- **Viktigaste kvarvarande felet:** teamkörningar fungerar inte på ett projekt skapat från en befintlig
  mapp (F1, F2 nedan).
- 687 är blockerad tills dess macOS-bygge har körts om.
- En rättning (`25559f13`) finns bara på grenen `claude/macos-verify-local`, inte i någon pull request.

## Grenar

| Gren | Senaste commit | Bas | PR |
|---|---|---|---|
| `claude/macos-verify-local` | `7a5ef052` + detta dokument | nattgrenen `b596bce4` | ingen |
| `claude/avstangda-modeller-och-atkomst` | `a08e2f31` | `main` `ec2ce381` | 687 |
| `claude/team-pa-tillgangliga-verktyg` | `826f7d92` | grenen för 687 | 688 |
| `claude/avbruten-import` | `bee2cc43` | `claude/filer-bibliotek` (658) | 690 |
| `claude/integrationstest-lokal` (bara lokal) | `150f6fd4` | `main` + öppna pull requests | ingen |

Alla utom den sista är pushade.

## Commits

| Commit | Innehåll | Var |
|---|---|---|
| `91c52746` | En avstängd modell används inte av chatt eller team | 687 |
| `c3c3c93c` | Ett verktyg med alla modeller av nås inte via "default" | 687 |
| `72181d36` | En borttagen agents väntande filer går att godkänna | 687 |
| `a08e2f31` | En ändring i teamet under körning följer avstängningarna | 687 |
| `e5b3a021` | Appens egna agenter flyttas från ett verktyg som inte kan arbeta | 688 |
| `826f7d92` | En granskningsuppgift kräver inte själv en granskare | 688 |
| `bee2cc43` | En avbruten import lämnar ingen halv fil | 690 |
| `25559f13` | En fil utan läsrätt sägs vara det, inte en mapp | **ingen PR** |
| `5c7fac04`, `265ef9bf`, `7a5ef052` | Nattgrenens versioner av de tre första i 687 | bara `claude/macos-verify-local` |

`25559f13` går att lägga på 658:s gren utan konflikt (provat mot ett tillfälligt index, inte byggt eller
testat där). `claude/macos-verify-local` ligger fem dokumentcommits efter nattgrenen och går att slå ihop
med den utan konflikt.

## Beroenden och konflikter

- 688 bygger på 687: byt basen till `main` när 687 är inne.
- 690 bygger på 658: byt basen till `main` när 658 är inne.
- Provat med `git merge-tree` 2026-12-29:
  - 688 mot 675 och mot 686: `apps/desktop/src/ui/App.jsx`.
  - 690 mot 678: `apps/desktop/src/main/workspace/library.ts`.
- I testgrenen gick kedjan till 682, samt 679, 672 och 670, inte att slå ihop rent med de övriga.
- **En sammanslagning till `main` driftsätter.** `web-deploy.yml` körs vid push till `main` för all kod utom
  bland annat `docs/`, `supabase/`, `apps/live-server/` och `apps/cloud/`, alltså även för 687, 688 och 690.
  Enligt molnrapporten går det till webbens staging utan godkännandesteg.

## CI, kontrollerat omkring kl. 17

- 687: tre gröna. `Build (macos-latest)`
  [avbröts i kön](https://github.com/0rqestra/0rqestra/actions/runs/52507731761) efter 1 h 36 min utan att ha
  kört ett enda steg. Pull requesten är därför blockerad (fyra kontroller krävs, ingen granskning).
- 688: alla fyra gröna (macOS-bygget efter en omkörning).
- 690: gröna.

## Testresultat (`npm run check`, macOS 14.5, Node 24.18.0)

| Kod | Godkända | Överhoppade | Fel |
|---|---|---|---|
| Nattgrenen `b596bce4` | 4 821 | 375 | 6 |
| `claude/macos-verify-local` `7a5ef052` | 4 831 | 375 | 6 |
| 687 | 4 655 | 373 | 6 |
| 688 | 4 662 | 373 | 6 |
| 690 | 4 651 | 373 | 6 |
| Testgrenen `150f6fd4` | 4 941 | 375 | 6 |

Samma sex fel finns på ren `main`: `door.test.ts` ×2 (orsaken inte utredd), `git-escape.test.ts` ×2
(git-verktyget nekar ett förråd under en länkad sökväg, `/var` → `/private/var`; orsaken inte bekräftad) och
`supabase-token-scope.test.mjs` ×2 (`sha256sum` saknas på macOS).

På nattgrenen gick också webbygget, skrivbordsbygget och smoke igenom. `smoke:failures` betedde sig som
väntat men **skriver i utvecklarens riktiga dev-profil**. Starttid och minne i vila skilde inte mätbart mot
`main` (tre körningar). Tokens, modellanrop, CPU och agenttid är inte mätta.

## Verifierat i appen

Utvecklingsbygge med isolerad testprofil. De appbyggda körningarna i den andra omgången gick på Codex.

- Projekt från befintlig och från tom mapp, även med å, ä, ö och mellanslag. Inga filer ändrades när
  projektet skapades.
- Workspace Library: verkliga filer och undermappar, `.git` dold, flerimport, dubblettnamn, mapp och filer
  tillsammans, namnbytesskydd, papperskorg, ny mapp, avbruten import. En symlänk ut nekas.
- Teamkörning, paus, stopp, fortsätt. Review changes och Apply.
- Webbplats, frontend med backend (19/19 tester, data kvar efter omstart) och en lobby med två spelare.
- Buggfix i ett befintligt projekt: bara i direktläge, inte med team (se F1).
- Modellbyte och omstart mitt i en körning. Simulerad slut kvot med automatisk fortsättning.
- Litet fönster, ljust tema och System. En andra appinstans avslutas.
- Sandlådan med ofarliga testfiler: läsning och skrivning utanför projektet, symlänk ut och localhost
  nekades. Det är inte en säkerhetsgranskning.

## Inte testat

- Förslag på ersättare när ett annat verktyg finns, och byte av själva agenten mitt i en körning.
- Claude Code som agent i appen i den andra omgången, och riktig (inte simulerad) slut kvot.
- Filreservationer och flera agenter mot samma fil.
- Windows, paketerad app, SSH- och nätverksmappar, disk utan hårda länkar, avbruten Apply.
- Molnets pull requests var för sig.
- Prov 1, 3 och 4 i `NIGHT_LOCAL_FOLLOWUP.md` (synkpanelerna, sandlådans git-skydd, godkännandefrågan).
  Prov 2 (automatisk fortsättning) är gjort med inställningen på.

## Kvarstående problem

| Id | Allvar | Problem | Förslag (inte beslutat) |
|---|---|---|---|
| F1 | Hög | Teamkörningar ser inte en vald mapps filer (`main/workspace/resolver.ts`). Nya filer hamnar i appens mapp och kortet säger "Done". Finns på `main`. | Designval först, t.ex. kopiera in i körmappen |
| F2 | Hög | Apply blockeras fil för fil tills varje agent har fått skrivrätt i Computer access. Finns på `main`. | En knapp i Review changes, aldrig automatiskt |
| F3 | Medel | Codex får bara ändra direkt om frågan nämner att köra något. Felet pekar på en inställning som inte finns. Finns på `main`. | |
| L4 | Medel | "Always a team" frågar ändå "Allow access", och "Allow once" kör en ensam agent. | Beslut om beteendet |
| L5 | Medel | Appens Codex-agenter läser användarens globala `~/.codex/AGENTS.md`. | Beslut |
| L6 | Medel | `smoke:failures` kör mot den riktiga profilen. | Sätt `--user-data-dir` |
| L12 | Medel (var hög) | 688 flyttar bara appens egna agenter. Dina egna agenter på ett avstängt verktyg stoppar körningen med en förklaring. | |
| L14 | Medel | Granskningen varnar inte att en körning bygger på filer som ännu inte applicerats. Det var orsaken till den saknade `./history`. | |
| L3, L7–L10, L15 | Låg | Tom `.gitkeep` avvisas. "GitHub project" visas för lokalt git. Mappväljaren listar appaket och hittar inte en inklistrad sökväg. Library uppdateras inte medan panelen är öppen. Teamet syns inte före start. Projektvida granskningen förkryssar ogranskade filer. | |
| Banner | Låg | "Use both" räknar verktyg vars modeller alla är av. | |
| L11 | Begränsning | Agenter kan inte prova nätverksservrar i sandlådan på macOS. | |
| `match.js` | Okänt | **Grundorsaken är inte fastställd.** Inte samma orsak som `./history`. | Underlag i de lokala anteckningarna |

## Rekommenderade nästa steg (förslag)

1. Kör om 687:s avbrutna bygge: `gh run rerun 52507731761 --repo 0rqestra/0rqestra --failed`.
2. Granska och slå ihop enligt `NIGHT_REPORT.md`, med godkännande först eftersom det driftsätter. 687 före
   688, 658 före 690.
3. Öppna en pull request för `25559f13` ovanpå 658.
4. Besluta hur F1 ska lösas. Ta F1 och F2 i var sin pull request.
5. Därefter F3 och L14.
6. Gör de Mac-prov som återstår i `NIGHT_LOCAL_FOLLOWUP.md` (1, 3 och 4).
7. Valfritt: peka `origin` på `https://github.com/0rqestra/0rqestra.git`. Den gamla adressen omdirigerar i dag.

## Kräver två datorer eller Dev-miljön

Delat projekt och synk mellan två personer, närvaro och återanslutning (669), live-servern utifrån och
samtidiga ändringar i samma fil kräver två datorer på olika nätverk. Inloggade team och live-servern kräver
dessutom Dev.

## Inte committat eller bara lokalt

- Inga ocommittade ändringar i den här sessionens tre worktrees.
- `.local-verification/` i worktreen för `claude/macos-verify-local`: detaljerade anteckningar och bugglistan
  med reproduktionssteg. Utelämnad ur git med flit, eftersom den innehåller lokala sökvägar och uppgifter om
  ägarens egna projekt. **Ta inte bort worktreen, och arkivera inte sessionen, innan anteckningarna är lästa.**
- `claude/integrationstest-lokal` är bara lokal och kan återskapas.
- Inte den här sessionens arbete, och orört: en ospårad fil i huvudutcheckningen.
- Biblioteksarbetet har en egen överlämning: `docs/overlamning-bibliotek-2026-12-29.md` på grenen
  `claude/teamjobb-olasbar-fil` (ingen pull request när detta skrevs).

## Aktivt arbete vid överlämningen

Inga cron-jobb eller bakgrundsprocesser från sessionen kör. Auto-fix och auto-merge är av för 687, 688 och
690. Förslaget om en separat session för F1 och F2 är tillbakadraget.

## Starta appen isolerat

```bash
npm run build -w @0rqestra/desktop
cd apps/desktop && ../../node_modules/electron/dist/Electron.app/Contents/MacOS/Electron . --user-data-dir=/tmp/orqestra-verify
```

I en ny worktree kan Electrons binär saknas efter `npm ci`. Använd då binären från en worktree som har den.

## Gränser som gällde

Endast Dev. Inga betalda API-anrop och ingen extra debitering. Ingen sammanslagning eller release.
Commercial och databaser orörda. Privata säkerhetsfynd läggs inte i det publika repot och finns inte i det
här dokumentet.
