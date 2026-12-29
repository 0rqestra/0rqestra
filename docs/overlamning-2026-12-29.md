# Överlämning 2026-12-29: från molnsessionen till en lokal session

Skriven av molnsessionen ”0rqestra unified infrastructure redesign” omkring 15:45 UTC. All utveckling ska fortsätta i
en lokal session. Uppgifterna gäller den tidpunkten: kontrollera med `git fetch` och på GitHub innan du bygger vidare.

Under överlämningen har inget mergats, släppts, driftsatts eller raderats.

## Gör det här först

**En annan molnsession var inte klar.** ”0rqestra autonomous overnight development” (nattens serie av pull requests)
kördes fortfarande 15:39 UTC. Dess egen status var att den avslutar sig och går igenom opushade commits och PR 690,
och appen visade att den hade opushat arbete. Kontrollera att den är klar innan den lokala sessionen ändrar något.

## Läget i korthet

| Del | Läge |
|---|---|
| `main` | `ec2ce381`, alla obligatoriska kontroller gröna |
| Senaste utgåvan | v0.2.31. 104 sammanslagningar sedan dess. 0.2.32 är inte startad |
| Biblioteket | [PR 654](https://github.com/0rqestra/0rqestra/pull/654) är grön men **inte mergad**: väntar på handtestet på Mac |
| Databastestfixen | pushad på `claude/cool-rubin-opoum1`, ingen pull request |
| Dev-arbetaren | igång (puls 15:38 UTC) men äldre än `main`: en driftsättning väntar på godkännande |
| Bevakningar och automatiska omkörningar | inga aktiva från den här sessionen |

## Grenar och commits

| Gren | Topp | Innehåll | Läge |
|---|---|---|---|
| `claude/cool-rubin-opoum1` | `34835869` och commiten med den här rapporten | databastestfixen och överlämningen | pushad, ingen PR, ingen CI har körts på den |
| `claude/dazzling-allen-cnrmn3` | `b26a0cb5` | bibliotek och flera chattar | PR 654 |
| `claude/las-upp` | `6db1d39e` | Read aloud | mergad (PR 653) |
| `claude/dazzling-feynman-21piz4` | | Teams-rättningen | mergad (PR 652) |

- På `claude/cool-rubin-opoum1`, inte i `main`: `34835869` ”Databastesterna: två testfiler krockar inte längre om en
  roll” och commiten med rapporten.
- På `claude/dazzling-allen-cnrmn3`, inte i `main`: `76ca8660`, `36c5f633`, `ccc51bb3`, `a0d6731b`, `b26a0cb5`
  (och inslagningar av `main`).

## Ocommittade ändringar

**Inga.** Molnmiljöns tre utcheckningar (huvudkatalogen och två worktrees) var rena, utan stash och utan opushade
commits. Utanför git finns bara tillfälliga hjälpskript för sammanslagning och bevakning. De behövs inte, och de
försvinner när molnmiljön stängs.

## Pull requests

### Den här sessionens, mergade

| PR | Commit | Datum | Titel |
|---|---|---|---|
| [473](https://github.com/0rqestra/0rqestra/pull/473) | `a1d8025e` | 2026-12-26 | Moln och multiplayer: konfiguration, testare och flera spelare |
| [611](https://github.com/0rqestra/0rqestra/pull/611) | `97bb829d` | 2026-12-28 | Hosting: en publicerad app räknas inte som klar förrän den klarar sina kontroller |
| [628](https://github.com/0rqestra/0rqestra/pull/628) | `563c65d4` | 2026-12-28 | Planskortet: utan en AI för teamet startar planen inte av sig själv |
| [640](https://github.com/0rqestra/0rqestra/pull/640) | `af2d9821` | 2026-12-28 | Chatten: en AI med en enda modell säger det i Who answers |
| [645](https://github.com/0rqestra/0rqestra/pull/645) | `9f052760` | 2026-12-28 | Körkortet: en ångrad körning säger det överst |
| [648](https://github.com/0rqestra/0rqestra/pull/648) | `4a73e297` | 2026-12-28 | Körkortet: arbete på en enda AI heter den AI:n |
| [651](https://github.com/0rqestra/0rqestra/pull/651) | `dae0bd67` | 2026-12-28 | AI-motorn: Retry av hela jobbet även efter en omstart |
| [652](https://github.com/0rqestra/0rqestra/pull/652) | `f3ad5d92` | 2026-12-29 | Teams: en samordningsskrivning läser bara om det ändrade projektet |
| [653](https://github.com/0rqestra/0rqestra/pull/653) | `ec2ce381` | 2026-12-29 | Chatten: Read aloud och Remembered |

### Den här sessionens, öppen

[PR 654](https://github.com/0rqestra/0rqestra/pull/654) ”Bibliotek och chattar”: redo för granskning, grön 15:31 UTC,
ingen automatisk merge.

### Andra sessioners öppna pull requests (15:37 UTC)

Flera ligger ovanpå varandra. En pil betyder att den högra bygger på den vänstra, så de mergas från vänster.

- 655
- 656 → 661 → 662 → 663 → 673 → 674 → 683 → 685, och 663 → 684
- 657 → 659 → 660 → 664 → 667 → 668 → 675 → 686
- 658 → 690
- 665 → 666; 665 → 671 → 672; 665 → 678 → 680 → 681 → 682
- 669, 670, 677, 679 och 689 står för sig själva
- 676 ligger på grenen `claude/dela-bas-lagring`, som inte har någon egen pull request
- 687 → 688 (en annan session än nattens)
- 459 (Qwen i kundappen) har konflikter med `main`; 427 är ett dokumentutkast

**CI:** de obligatoriska kontrollerna är gröna utom att macOS-jobb står som avbrutna på 656, 663, 671, 676, 677, 678,
680, 682, 687 och 689. Avbrutna macOS-jobb har i dag berott på att GitHub inte hade någon ledig maskin.

**Konflikter med PR 654** (provsammanslagning): 666, 667, 668, 675, 686, 687 och 688. Den som mergas sist får lösa dem.

Nattens ordning för granskning och merge står i `docs/night-runs/2026-12-29/NIGHT_REPORT.md` på grenen
`claude/gifted-cerf-yhbmf5`, tillsammans med `NIGHT_HANDOFF.md`, `NIGHT_STATE.json` och `NIGHT_LOCAL_FOLLOWUP.md`.

## Beroenden och godkännanden

| Vad | Väntar på |
|---|---|
| Merga PR 654 | att handtestet av biblioteket blir godkänt (se sist) |
| Utgåva 0.2.32 | PR 654 om biblioteket ska med, och godkännande i releaseärendet. Kör `desktop-release.yml` med `channel=stable`, **inte** `both` (det ger också ut kundappen) |
| Utgåvans anteckningar | `main` har redan text för 0.2.32. Raderna om biblioteket och Read aloud finns bara på PR 654:s gren |
| Dev-arbetaren | godkännande i miljön `worker-dev` för [körning 52406686814](https://github.com/0rqestra/0rqestra/actions/runs/52406686814) (`97bb829d`, samma arbetarkod som `main`) |
| Inbjudningslänkar på Dev | migrationen `20261219120000_invite_links` är deklarerad för Dev men inte tillämpad. Kräver Philips godkännande |
| Databastestfixen | beslut om en pull request mot `main` |

Godkännanden som gavs i den här sessionen gäller inte automatiskt den nya.

Dev i övrigt: övriga migrationer för Dev finns (`projects_without_repo` saknas i Supabases lista, men dess ändring
finns i databasen). Hosting och automatisk driftsättning är på. Testare är påslagna sedan 2026-12-26; ingen är tillagd.

Ägare enligt tidigare rapporter: hosting och migrationer (Philip), körmotorn och Managern (Kevin), samarbete (Edwin).

## Testresultat

| Vad | Resultat |
|---|---|
| `main` `ec2ce381` | Check och Build gröna på Windows och macOS. Webben till staging; produktion och Commercial-arbetaren hoppades över |
| PR 654 `b26a0cb5` | alla fyra obligatoriska kontroller gröna. `npm run check` lokalt på `26060ee8` (samma appkod): 4764 godkända, 321 hoppade över. **Inte handtestad:** testet på Mac pågick och inget resultat har kommit |
| `claude/cool-rubin-opoum1` med den här rapporten | `npm run check`: 4706 godkända, 325 hoppade över |
| Databastestfixen `34835869` | felet återskapat före (5 av 5), 6 av 6 godkända efter. Hela Postgressviten 5 gånger på tomma kluster: 269 godkända, 2 hoppade över (cloud-e2e kräver Docker). 14 `.local.mjs`-skript gröna. `npm run check`: 4706 godkända, 325 hoppade över. CI på GitHub har inte körts |
| Riktiga containrar (gVisor), PR 611 | 23 av 23, med kedjan trasig → rättad → raderad fil → uttömda försök (Managern var ett skript, inga AI-anrop) |
| Dev, PR 611 | ”lobby test” version 2 klarade 9 av 9 kontroller med två spelare i webbläsare, 2026-12-28 22:14 UTC |
| Två datorer, 2026-12-26 | delvis. Filer synkades på 0,24–0,73 s (då på samma nät). Lobbyspelet över olika nät är rapporterat av användaren som fungerande, men spelrundan syns inte i loggarna. Inte provat med nuvarande version |

### Uppdraget ”verifierad leverans” (16 faser)

| Krav | Status | Underlag |
|---|---|---|
| En publicerad app kan inte räknas som klar utan att klara sina kontroller | VERIFIED | containerprov; en underkänd version tar aldrig över |
| Samma för skrivbordsprogram och projekt som bara finns lokalt | NOT IMPLEMENTED | kontrolleras inte |
| Managern skriver testbara acceptanskriterier | IMPLEMENTED BUT NOT VERIFIED | inte provat med riktig AI |
| Appen startas och verkliga användarflöden provas automatiskt | VERIFIED | Dev: ”lobby test” |
| Multiplayer-lobby fungerar | VERIFIED | Dev: två spelare i samma kontroll |
| Två spelare från olika nät | IMPLEMENTED BUT NOT VERIFIED | bara rapporterat, på en äldre version |
| Fel upptäcks, loggar sparas, fungerande version skyddas, försöken är begränsade | VERIFIED | containerprov |
| Fel till Managern, riktad rättning och ny publicering **med riktig AI** | BLOCKED | kräver en körning i appen med ett riktigt AI-konto |
| Slut AI-kvot hanteras | IMPLEMENTED BUT NOT VERIFIED | inte provat mot en riktig leverantör |
| Ingen betald API-användning i proven | VERIFIED | proven gjorde inga AI-anrop |
| Activity Center, Solo och Teams, samtidiga Managers, avbruten session | IMPLEMENTED BUT NOT VERIFIED | enhets- och databasprov, inte sett i appen |
| Privata källfiler syns inte i förhandsvisningen | VERIFIED | Dev 2026-12-26: privata filer gav 404 |
| Fungerar för en vanlig webbapp med backend | VERIFIED | containerprov |
| Den senaste arbetarkoden verifierad i Dev | IMPLEMENTED BUT NOT VERIFIED | driftsättningen väntar |
| Commercial opåverkad | VERIFIED | Commercial-jobben hoppades över; inga migrationer mot Commercial |
| Mätningar (fas 14) | delvis | publiceringstid och minne mätta (se PR 611); tokenanvändning inte mätt |

## Kvarstående problem

1. Biblioteket är inte handtestat.
2. Provet med två datorer på olika nät är inte gjort med nuvarande version.
3. Ingen rättning har körts med riktig AI.
4. Dev-arbetaren saknar rättningen som behåller ”misslyckat” efter en omstart av arbetaren, tills körningen godkänns.
5. Inbjudningslänkar kan inte fungera på Dev förrän migrationen är tillämpad.
6. Från moln- och multiplayeruppdraget är databas per projekt och beständigt spelläge inte byggda. Hela listan står i
   `docs/rapport-moln-och-multiplayer.md`, avsnitt 2.
7. GitHub avbryter ibland macOS-jobb i brist på maskiner. ”Re-run failed jobs” startar dem igen. Observera att
   Build-jobben ligger i arbetsflödet ”Desktop app downloads”, inte i ”CI”.

## Rekommenderade nästa steg

1. Kontrollera att den andra molnsessionen är klar och har pushat allt.
2. `git fetch origin`, läs den här filen och nattens filer på `claude/gifted-cerf-yhbmf5`.
3. Slutför handtestet av biblioteket. Om allt är godkänt: merga PR 654 och vänta på grön CI på `main`.
4. Starta 0.2.32 bara för Orqestra Dev, godkänn i releaseärendet och kontrollera nedladdning och uppdatering.
5. Godkänn Dev-arbetarens driftsättning och kontrollera puls och att en publicering klarar sina kontroller.
6. Besluta om databastestfixen.
7. Gå igenom nattens pull requests i kedjeordning.
8. Gör provet med två datorer (`docs/provning-tva-datorer.md`) och en rättning med riktig AI.

## Gränser som har gällt

Inga ändringar i Commercial eller Production. Inga extra kostnader och ingen betald API-användning. Migrationer och
ändringar i Supabase kräver godkännande. Ingen merge eller release utan att användaren sagt till, aldrig force-push.

## Handtestet av biblioteket (PR 654)

Bygg testkopian från `origin/claude/dazzling-allen-cnrmn3` med Node 24: `npm ci`,
`npm run build -w @0rqestra/desktop`, och starta med
`npx electron apps/desktop --user-data-dir=<en tom mapp>` (inte `npm run start`). Använd en tillfällig projektmapp
med en textfil och en `.env` med ett påhittat värde.

| Fall | Förväntat |
|---|---|
| a | ”Every agent may read these files” finns i Files och är av (visas när projektets arbetsmapp ligger i Computer access) |
| b | Av: en agent utan egen läsrätt kan inte svara på vad filen säger |
| c | På: samma fråga i en ny chatt får rätt svar, utan bifogad fil |
| d | På: ett teamjobb läser filen, och filen är oförändrad |
| e | På: värdet i `.env` kommer aldrig fram |
| f | Av igen: en ny chatt kommer inte åt filen |
| g | Efter omstart har kryssrutan kvar sitt läge |
| h | New chat medan en chatt svarar: båda svarar, inget hamnar i fel chatt |
