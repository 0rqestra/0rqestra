# Adaptiv orkestrering och automatisk återhämtning

Rapport och överlämning för grenen `Edwin`, 30 december 2026. Baslinjen är `a45f049f` (före ändringarna).

"Verifierat" betyder ett kommando som körts på en Mac med Node 24. "Läst" betyder att det står i koden men inte
är prövat. Förslag och beslut är märkta som sådana.

## 1. Läget

| Fas | Status |
|---|---|
| 1 Granskning och baslinje | Klart |
| 2 Agenternas livscykel | Delvis: agenter återanvänds, byts ut och släpper sin plats; inga nya livscykeltillstånd och ingen paus per agent |
| 3 Adaptiv anropsbudget | Klart |
| 4 Automatisk återhämtning | Klart i motorn |
| 5 Beroendestyrd schemaläggning | Klart |
| 6 Filer och samordning | Klart för lokala körningar; lokal och molnkörning utesluter inte varandra |
| 7 Checkpoints och återupptagning | Klart för lokala körningar |
| 8 Leverantörer och kostnad | Klart; automatisk återupptagning gäller bara öppet projekt medan appen kör |
| 9 Tokeneffektivitet | Mätt (avsnitt 7) |
| 10 Verifieringskrav | Delvis: bygge och tester; motorn startar inga servrar eller webbläsare |
| 11 Status och rapportering | Klart |
| 12 Gränssnitt | Delvis: inställningar, pausläge, anropsräknare och byten; ingen ny agentträdsvy |
| 13 Lokalt och moln | Molnet kunde inte prövas i Dev (avsnitt 11) |
| 14 Felinjektion | 29 av 30 scenarier täckta (avsnitt 5) |
| 15 FPS-scenariot | Klart med falska leverantörer (avsnitt 6) |
| 16 Mätningar | Klart med falska leverantörer (avsnitt 6 och 7) |
| 17 Releaseberedskap | Inte redo för release (avsnitt 14) |

## 2. Granskning och rotorsaker

### Ett anrops väg

Manager-chatten → plan (`TeamService.prepare`) → `TeamRun`: `schedule` → `assign` → `runTask` (upp till tre
försök, varje anrop genom `ask`) → `reviewDelivery` → sammansatt kontroll, koppling, bygge, tester och
slutgranskning → `run-finished` → körningskortet (`live-chat.mjs`) och Managerns statusblock
(`manager-context.ts`).

Fanns redan och har byggts vidare på: försök och byte av agent, reservagenter, leverantörsgränser
(`providers/limits-store.ts`), filreservationer i delade projekt, checkpoints med återupptagning per uppgift och
projektkontroller (`team/project-checks.ts`). Ingen ny orkestreringsmotor har byggts.

### Rotorsaker till FPS-incidenten

| # | Orsak i gamla koden | Rättad i |
|---|---|---|
| 1 | Ett fast tak på 25 anrop (`DEFAULT_LIMITS.maxCalls`) räknade arbete, granskning, frågor och nya försök | `3a6403bd` |
| 2 | Vid taket sattes uppgiften till `failed`, inget mer startades och hela körningen blev `failed` | `3a6403bd` |
| 3 | Helfilssvar slogs aldrig ihop med en ändrad fil: svaret kastades och uppgiften gjordes om | `e9218fe2` |
| 4 | Ett anrop utan utdata gav bara en varning; det avbröts aldrig | `fcbbe8d1` |
| 5 | Inget prioriterade uppgifter som andra väntade på | `fcbbe8d1` |
| 6 | Managern fick ingen uppräkning och räknade själv (5 av 7 i stället för 4) | `eaa87912` |
| 7 | Godkänd granskning räckte för klar; inget byggdes | `e0b1d26c` |
| 8 | Utan AI-pool gick en misslyckad granskning tillbaka till samma granskare (hittad av FPS-scenariot) | `10611207` |

### Fel som hittades när appen provkördes (30 december 2026)

Alla är rättade och har tester. 1–3 fanns redan före den här grenens arbete.

| # | Fel | Rättning |
|---|---|---|
| 1 | Författarens egen testkörning räknade andra uppgifters fallerande tester emot uppgiften: rätta filer underkändes med "the answer changed nothing" | Svarar författaren med oförändrade filer efter enbart testfel går arbetet till granskning; sluttestet kör allt |
| 2 | Efter en omstart, när bara granskning återstod, hoppades sluttester, integrationskontroll och kopplingskontroll över, och kortet sa att projektet saknar tester | Checkpointen bär vem som skrev vad och vilka filer som är nya |
| 3 | Stängdes appen medan slutkontrollerna kördes svarade Resume "Nothing in this run is waiting to continue" | Resume kör då bara kontrollerna, utan nya anrop om de går igenom |
| 4 | En krasch kunde ta körningskortet med sig: fönstrets lagring skrivs till disk fördröjt | Lagringen skrivs ut var femte sekund medan ett lag arbetar (`main/keep-on-disk.ts`) |
| 5 | Budgetfälten var indragna och ostylade, "Planned requests" gick inte att sudda och skriva om, och körningsrubriken trycktes ihop till en bokstav per rad | `Shell.jsx`, `shell.css`, `livechat.css` |

### Fel som den oberoende granskningen hittade i rättningarna ovan

En separat agent granskade dagens ändringar och återskapade felen. Alla är rättade med test först.

| Fel | Rättning |
|---|---|
| Undo följt av Resume körde testerna, skickade tillbaka delen och skrev tillbaka det ångrade | Undo tömmer körningens uppgift om vad den skrivit, och kortet visar ingen Resume efter Undo |
| I solo-läget gjorde en omstart om alla levererade delar | De väntar kvar på den gemensamma granskningen |
| Regeln "fel i andra filer räknas inte" dolde uppgiftens egna fel: ett befintligt test den haft sönder, eller ett fel bortklippt ur lång utdata | Gissningen är borttagen; författaren får alltid felet |
| En omstart glömde att ett rättningsvarv redan var gjort | Sparas i checkpointen |
| Efter Resume försvann "Review approved by …" ur resultatet | Kontroller och godkännanden sparas |
| En körning sparad före ändringen kunde erbjudas Resume fast den var klar | Saknad uppgift tolkas som klar |
| Loggen skrev You retried "undefined" | Egen text när bara kontrollerna återstår |

Under arbetet hittades dessutom tre fel till: granskaren fick efter en omgjord egenkontroll bara se skillnaden mot
ett första försök som ingen läst (fanns redan före), en liten rättning som inte behövde ny granskning visades ändå
som godkänd av den förra granskaren (fanns redan före), och en körning som stoppades av att appen avslutades kunde
räknas som avslutad så att kontrollerna aldrig återupptogs.

### Andra granskningsrundan

Samma agent verifierade rättningarna ovan och hittade fem fel till, varav det första kunde visa en underkänd
körning som klar. Alla rättade med test först.

| Fel | Rättning |
|---|---|
| En granskning som pausats och återupptagits per uppgift kunde efter omstart ersättas av den gemensamma; dess anmärkningar nådde aldrig författaren och körningen blev klar | En uppgift med egen väntande granskning får den först |
| Skickades en uppgift tillbaka efter en kontroll visste författaren efter omstart inte varför, och uppgiften kunde misslyckas | Anmärkningarna sparas i uppgiftens checkpoint |
| Ett avbrutet försök att koppla in nya filer gjordes aldrig om | Försöket sparas; har inget levererats räknas det som aldrig gjort, och den godkända versionen står kvar |
| Vem som byggde glömdes, så byggaren kunde granska sitt eget jobb efter omstart | Sparas |
| Den som stod fast vid sina filer för ett rött test slapp därmed även egna typfel | Bara rena testfel hoppas över |
| Efter omstart under en rättning före granskning visades granskaren bara rättningen | Jämförelsegrunden och det som föll sparas |

Under rättningen hittades dessutom:

| Fel | Rättning |
|---|---|
| Solo: en uppgift som väntade bakom en underkänd blev blockerad när den gemensamma granskningen godkänt, och körningen visades som misslyckad (fanns redan före) | Schemaläggaren tar ett varv till |
| Stopp under den gemensamma granskningen fick körningen att sluta som misslyckad (fanns redan före) | Den slutar som stoppad, och en återupptagning ställer granskningen igen |
| Att återuppta bara kontrollerna i samma appsession hoppade över kontroller som redan påbörjats (från dagens ändring) | Alla körs om |
| Undo efter ett avbrutet kopplingsförsök och sedan Retry kunde skriva tillbaka en ångrad fil (från dagens ändring) | Undo glömmer försöket |

### Tredje granskningsrundan

De fem fynden ovan bekräftades rättade. Kvar fanns sex mindre fel, de två sista i rättningarna av de fyra första.
Alla är rättade med test först.

| Fel | Rättning |
|---|---|
| Stängdes appen efter att ett kopplingsförsök levererat, och det sedan underkändes, lades den godkända versionen inte tillbaka (fanns redan före) | Försöket sparas med den godkända versionen |
| Ett godkänt försök utan ändringar gjordes om efter en omstart | Sparas direkt när försöket är över |
| Sparade anmärkningar klipptes efter 600 tecken, så ett testfel tappade det viktiga slutet | Sparas hela, upp till 24 000 tecken |
| Efter omstart kunde en rättning utgå från ett tidigare, ofullständigt svar | Det tidigare svaret glöms när en nyare version skrivits |
| Stängdes appen under författarens egen kontroll i ett kopplingsförsök glömdes försöket ändå | Sparas så fort filerna skrivits |
| Efter omstart stod en lång anmärkning två gånger i samma prompt, så att Gemini kunde neka den | Noteringen om avbrottet har bara början av varje anmärkning |

## 3. Så beter sig motorn nu

**Budget** (`team/request-budget.ts`)
- Adaptiv är standard: 100 planerade anrop. När de är slut öppnas en ny etapp om minst en uppgift till har
  levererats eller blivit klar, högst tre etapper (300) eller till den egna hårda gränsen.
- Fast läge pausar vid planen. "Until done" öppnar etapper så länge arbetet rör sig, upp till den hårda
  gränsen om en finns.
- Kontrollpunkter vid 50, 75 och 90 procent. Behovet uppskattas ur planen före första anropet.
- Kan budgeten inte växa startas ingen ny uppgift medan andra pågår, om inte var och en kan få två anrop
  (arbete och granskning).
- Slut budget ger **paus**, aldrig misslyckande. Levererat men ogranskat arbete sparas, och Resume frågar bara
  efter granskningen.

**Leverantörer och kostnad**
- Saknar alla användbara AI kvot pausas körningen ("Waiting for usage") och fortsätter av sig själv en minut
  efter återställningstiden, om inställningen är på. Utan känd tid återupptas inget automatiskt.
- Ett automatiskt byte går aldrig från abonnemang, lokal modell eller Orqestra AI till en "Metered API". Det
  gäller både uppgiften och granskningen, när en AI har slut på kvot eller har fallit, och när gränsen är
  registrerad av appen. Kortet erbjuder i stället bytet som ett eget val.

**Återhämtning**
- Inget utdata på sex minuter: anropet stoppas och en annan agent tar uppgiften utan att ett försök förbrukas.
- En underkänd uppgift som andra väntar på får ett extra varv, med annan agent när det går och uppmaning att
  byta angreppssätt. Aldrig två.
- En granskare vars AI faller ersätts; en AI som fallit två gånger i körningen frågas sist. Finns ingen
  granskare märks arbetet som overifierat.

**Filer**
- Varje svar jämförs med den version agenten fick se. Har filen ändrats görs en trevägssammanslagning
  (`team/merge.ts`). Krockar ändringarna får agenten den nya versionen och krocken och gör om: två varv utan att
  ett försök förbrukas, därefter inom försöken. Går det inte blockeras uppgiften med förslaget sparat. En nyare
  fil skrivs aldrig över.
- Filer som ett svar hann leverera men som inte skrivits (bredvid en krock, eller i ett avbrutet svar) följer med
  till nästa svar, också efter en paus eller en omstart av appen.

**Omstart**
- Checkpointen bär förbrukade anrop, kostnad, gränser, väntande granskning och oskrivna förslag, vem som gjorde
  vad, varför en uppgift skickats tillbaka och ett pågående försök att koppla in nya filer. En avbruten körning får
  Resume; klara uppgifter körs inte om. En automatisk återupptagning ger aldrig ny budget.
- Ändrade inställningar (budgetläge, planerade anrop, hård gräns, återhämtning, byten och antal agenter) gäller
  från nästa Resume eller Retry, också utan omstart.
- En återupptagen körning kontrolleras i slutet som en som aldrig stoppats. Var alla delar klara men kontrollerna
  inte, kör Resume bara dem.
- Medan ett lag arbetar skrivs fönstrets lagring till disk var femte sekund, så kortet finns kvar efter en krasch.
- Efter Undo återupptas en pausad körning aldrig av sig själv.

**Schemaläggning och status**
- Uppgifter med flest beroende startar först.
- Antalet uppgifter per status och pausorsaken räknas av appen och ges till Managern och fönstret.

**Verifiering**
- Författarens egen kontroll före granskning skickar tillbaka arbetet för typfel i egna filer och för fallerande
  tester. Fallerade bara tester, och författaren skickar samma filer igen (felet är inte deras), går arbetet till
  granskning i stället för att underkännas. Det kostar ett anrop extra när en annan uppgifts test är rött.
  Snabbfixar underkänns fortfarande på fallerande kontroller.
- Efter en omgjord egenkontroll jämför granskaren med hur filerna såg ut före första försöket.
- I slutet körs installation, typkontroll, bygge och tester (Docker, eller lokalt med projektets brytare).
  Falerar bygget får författaren tillbaka det en gång; falerar det igen är körningen inte klar. Kördes inget
  sägs det att koden inte är verifierad.

**Ändrat beteende att känna till:** en pausad körning lämnar inte över filer till projektmappen och publicerar
inget förrän den blivit klar. Förut blev den `failed`, och i appens egen projektkopia lades filerna in ändå.

## 4. Inställningar

Settings, under AI: **Request budget for a run** (Adaptive, Fixed, Until done), **Planned requests**,
**Hard limit**, **Resume automatically**, **Recover automatically**, **Replace stalled agents** och
**Agents working at once** (högst 9 plus Managern, tomt = appen väljer). "Metered API" styrs som förut av sin
egen brytare.

## 5. Felinjektion: de 30 scenarierna

`adaptive` = `team/adaptive-orchestration.test.ts`.

| # | Scenario | Test |
|---|---|---|
| 1, 2 | Fler än 25 och 100 anrop | `adaptive` 1 och 2, `request-budget.test.ts` |
| 3, 4 | Slut budget under arbete och granskning | `adaptive` 3 och 4 |
| 5 | Hård gräns | `adaptive` 5 |
| 6 | Klar agent släpper platsen | `assignment.test.ts` (uppgift köas medan agenten är upptagen) |
| 7 | Tyst agent byts ut | `execution.test.ts` (inget utdata) |
| 8 | Väntan på beroende | `adaptive` 8 |
| 9 | Upprepade fel | `tool-failure.test.ts` |
| 10 | Granskare otillgänglig | `provider-outage.test.ts` |
| 11, 12 | Claude respektive Codex utan kvot | `backup.test.ts` |
| 13, 14 | Alla utan kvot, och kvot tillbaka | `adaptive` 13 och 14, `live-chat.test.mjs` |
| 15, 16 | Två agenter eller en lagkamrat i samma fil | `execution.test.ts`, `merge.test.ts`, FPS-scenariot |
| 17 | Bortkopplad agent håller en reservation | `teams/reservations.test.ts` |
| 18 | Appen startas om | `adaptive` 18, `execution.test.ts`, `backup.test.ts` |
| 19 | Molnworker startas om | `apps/cloud/src/cloud-runs.pg.test.ts` (kräver PostgreSQL; hoppas över lokalt) |
| 20 | Fallerat beroende återhämtas | `recovery.test.ts`, `execution.test.ts` |
| 21 | "Klar" med saknade filer | `orchestration.test.ts` |
| 22 | Godkänd kod som inte går att bygga | `execution.test.ts` |
| 23 | Sluttestet faller | `orchestration.test.ts` |
| 24 | Statusräkningar som inte stämmer | `manager-context.test.ts` |
| 25 | Återhämtning utan framsteg | `adaptive` 25, `request-budget.test.ts` |
| 26, 27 | Återupptagen två gånger; avbruten under återhämtning | `adaptive` 26 och 27 |
| 28 | Betalt API avstängt | `backup.test.ts` |
| 29 | Personens agent blir klar | `adaptive` 29 |
| 30 | Lokal Manager och molnkörning på samma uppgift | **Inte täckt:** någon sådan uteslutning finns inte. Reservationer gäller mellan lokala Managers. Molnkörningar kan bara skapas i Commercial. |

## 6. FPS-scenariot: före och efter

`team/fps-incident.scenario.ts` återger incidenten deterministiskt: sju uppgifter, underkänd matchlogik, en
3D-klient vars första agent aldrig svarar, en granskare vars AI är nere, en lagkamrats ändring i samma fil och
ett tvåklientstest som väntar. Samma scenario kördes mot `a45f049f` och mot grenen, tre gånger var, med samma
resultat varje gång. Leverantörerna är falska, så detta är **inte** ett modelltest och tider är inte jämförbara.

| Mått | Före | Efter |
|---|---|---|
| Körningens utfall | `failed` (25-taket) | `done` |
| Klara uppgifter | 4 av 7 | 7 av 7 |
| Underkända / blockerade / ogranskade | 1 / 1 / 1 | 0 / 0 / 0 |
| Anrop (arbete + granskning) | 25 (10 + 15) | 27 (13 + 14) |
| Anrop per klar uppgift | 6,3 | 3,9 |
| Skickade tecken i prompter | 103 534 | 117 507 |
| Tecken per klar uppgift | 25 884 | 16 787 |
| Agentbyten | 0 | 2 |
| Lagkamratens ändring kvar | ja | ja |
| Bygge och tester körda | nej | ja, godkända |

Upprepa mätningen:

```bash
git worktree add --detach /tmp/orq-before a45f049f
```
```bash
ln -s "$PWD/node_modules" /tmp/orq-before/node_modules
```
```bash
cp apps/desktop/src/main/team/fps-incident.scenario.ts apps/desktop/src/main/team/fps-incident.bench.test.ts /tmp/orq-before/apps/desktop/src/main/team/
```
```bash
(cd /tmp/orq-before && ORQ_BENCH=defaults npx vitest run apps/desktop/src/main/team/fps-incident.bench.test.ts --disableConsoleIntercept)
```
```bash
ORQ_BENCH=defaults npx vitest run apps/desktop/src/main/team/fps-incident.bench.test.ts --disableConsoleIntercept
```
```bash
rm /tmp/orq-before/node_modules && git worktree remove --force /tmp/orq-before
```

## 7. Tokenanalys

- En körning utan fel (sju uppgifter, allt godkänt direkt) är identisk före och efter: 14 anrop och 45 666 tecken.
- Managerns statusblock växte från 1 099 till 1 200 tecken för en körning med sju uppgifter.
- Budget, räkning, schemaläggning, sammanslagning och uppskattning görs i kod, utan modellanrop.
- Nya kostnader uppstår bara när något gått fel: extravarvet (högst ett per uppgift), konfliktvarven (högst två)
  och rättningen efter ett misslyckat bygge (ett).
- Mätt i tecken med falska leverantörer. Tokenförbrukning hos riktiga modeller är inte jämförd före och efter.

## 8. Säkerhet och kostnad

- **Viktigast att veta:** en adaptiv körning får nu göra upp till 300 anrop, mot tidigare 25. Den gör det bara
  medan uppgifter blir levererade, men det är abonnemangskvot. En hård gräns eller fast läge sätter taket.
- Ingen automatisk väg passerar den hårda gränsen, och inget byte efter slut kvot eller fel går till en
  "Metered API" (tester finns). En oberoende granskning hittade två sådana vägar i den här ändringen; båda är
  rättade (avsnitt 9).
- **Beslut att bekräfta:** en agent på en "Metered API" som personen lagt i teamet kan, när Metered API är på,
  ta en parallell uppgift medan abonnemangsagenten är upptagen. Så var det redan. Förslag om det inte är önskat:
  använd den bara när den är vald för uppgiften.
- **Beslut att bekräfta:** Orqestra AI (krediter) räknas inte som "Metered API". En agent på Orqestra AI som
  personen lagt i teamet kan därför ta över automatiskt; kostnadsbudgeten gäller. Förslag om det inte är
  önskat: behandla den som "Metered API".
- Agentvakten, behörigheterna och sandlådan är orörda. `github/publish.ts` fick bara typen `paused`; publicering
  sker fortfarande bara för `done`.
- Bygget lades till i den fasta listan av projektkontroller. Det kör kod som agenter skrivit, under samma
  villkor som testerna: Docker, eller lokalt när projektets brytare är på.
- Inga databasändringar, ingen driftsättning, inga hemligheter lästa eller skrivna.

## 9. Testresultat

Verifierat på Edwins Mac (macOS, Node 24) på det slutliga trädet, automatiskt:

| Körning | Resultat |
|---|---|
| `npm run check` (lint, typkontroll, alla enhetstester) | 504 testfiler gröna och 46 överhoppade; 5 070 tester gröna och 380 överhoppade |
| Skrivbordsbygget | Går igenom |
| Rökprovet (`electron . --smoke`) | `SMOKE PASSED` |
| Rökprovets felfall (`smoke:failures`) | 20 av 20 faller som de ska |
| Webbygget (`build:web`) | Går igenom |

Rökproven kördes med tillfälliga profiler: `smoke:failures` skriver annars i den riktiga utvecklingsprofilen.

Inte verifierat här: Windows (bara CI, och den körs först vid en pull request).

## 10. Live-test med riktiga leverantörer

En körning 30 december 2026 med motorn utan fönster (`benchmarks/orqestra-vs-claude-code/orqestra-bench.mjs`),
byggd vid `21a66ab8`, på befintliga abonnemang för Claude Code och Codex. Variabler för betalt API togs bort ur
miljön. Uppgiften var en liten arena utan beroenden (lobby med inbjudningskod, delat läge, attack, sist kvar
vinner), inte det ursprungliga FPS-spelet.

| Mått | Resultat |
|---|---|
| Utfall | `done`, 5 av 5 uppgifter, alla granskade |
| Tid | 3 min 36 s |
| Anrop | 1 för planen och 6 i körningen |
| Token (indata utan cache plus utdata) | 89 649 |
| Tester | 13 av 13 i en låst Docker-container, körda av motorn och en gång till för hand |

Körningen mötte varken tystnad, underkännanden, byten eller gränser.

Det byggda spelet provades för hand, med servern i en lokal container och två flikar på samma Mac. Båda gick med
i samma lobby med koden, såg varandras hälsa ändras och visade samma vinnare. Attackknappen var avstängd
efteråt, en ny händelseström fick det aktuella läget och en okänd kod gav 404. Två datorer eller olika nät är
**inte** prövade.

### I appen, samma dag

Appen byggd från grenen, med en tom tillfällig profil, utan API-nycklar i miljön och med Claude Code och Codex på
befintliga abonnemang. Uppgifterna var små JavaScript-moduler med tester i ett projekt.

| Prov | Resultat |
|---|---|
| Fixed, 3 anrop, sex delar | "Paused – budget", 3 av 3, inget misslyckat |
| Planerade anrop höjt till 20, Resume utan omstart | Klar, 11 anrop, 20 av 20 tester i låst container |
| Appen stängd mitt i körningen | Resume granskade bara det levererade; efter rättning 2 kördes testerna |
| `kill -9` på appen under granskning | Före rättning 4 försvann kortet; efter fanns det kvar |
| Appen död medan slutkontrollerna kördes | Före rättning 3 gick Resume inte; efter kördes bara testerna |

**Inte prövat med riktiga leverantörer:** slut kvot, byte av agent, tyst agent, underkänd granskning med extravarv,
filkrock och bygge som faller. De är bara prövade med falska leverantörer. Teams, två datorer och olika nät är inte
prövade i appen.

## 11. Moln och CI

- Molnverifiering gjordes **inte**. Agentkörningar i molnet finns bara i Commercial, som inte fick röras.
  Molnworkern (`apps/cloud`) använder verktygsmotorn, inte `TeamRun`, så dessa ändringar körs inte där.
- `cloud-runs.pg.test.ts` kräver PostgreSQL och Dev-e2e (`tools/e2e/run.sh`) kräver två testkonton. Inget av det
  fanns i miljön.
- CI (Windows och macOS) kör bara på pull requests och `main`. Den har därför inte körts för grenen.
- Samarbete mellan två datorer och olika nät har inte prövats.

## 12. Kända begränsningar

- Beroende uppgifter startar på levererat men ännu ogranskat arbete (fanns redan). Underkänns det väntar de.
- Spelet eller appen som byggs startas inte av motorn, så flerspelarbeteende verifieras inte automatiskt.
- Ett bygge som behöver nätverk faller i den låsta kontrollen, och körningen blir då inte klar.
- Utan Docker och utan projektets brytare körs varken bygge eller tester.
- Claude eller Codex utan känd återställningstid: inget återupptas av sig självt. Om Resume för hand kommer
  förbi den sparade spärren är inte prövat.
- Delade projekt: samma konto med samma körnings-id på två datorer räknas som samma innehavare av en
  reservation (läst, inte prövat).
- Fanns redan: uppgiftens egna filer bifogas till agenten även om den saknar läsrätt i projektet.
- Fanns redan: misslyckas steget som kopplar ihop färdiga delar kan den tidigare godkända versionen läggas
  tillbaka över en ändring som personen hunnit göra under försöket (läst av granskaren, inte prövat).
- Efter Stopp under den gemensamma granskningen erbjuder kortet "Continue" (ny planering), inte Resume, som för
  andra stoppade körningar.
- Oskrivna filer över 400 000 tecken sparas inte i checkpointen och går förlorade vid omstart.
- Efter en krasch kan de sista sekunderna av chatten saknas, och ett svar som höll på att skrivas visas som stoppat.
- I ett pausat kort står också oberoende uppgifter som "Blocked … once the tasks before it pass" (befintlig text).
- Delade projekt: en återupptagen körning reserverar bara de delar som ska fortsätta. Fäller en slutkontroll en
  annan del nekas skrivningen och delen blockeras; inget skrivs över. Samma sak gällde redan vid Retry.
- Ångras en körning medan den är pausad kan den inte återupptas från kortet.
- Fanns redan: appens agenter läser personens globala instruktionsfiler för Claude Code och Codex, så regler där kan
  ändra hur en körning besvaras.

## 13. Manuell kontroll på Mac

Använd en tillfällig profil så att dina riktiga projekt och inloggningar i appen lämnas orörda.

```bash
npm run build -w @0rqestra/desktop
```
```bash
export ORQ_PROFILE="$(mktemp -d)"; (cd apps/desktop && npx electron . --user-data-dir="$ORQ_PROFILE")
```

1. Anslut Claude Code eller Codex och starta en liten teamkörning i en tom mapp.
2. Settings: välj Fixed och Planned requests 3. Körningen ska visa "N of 3 requests", sluta som
   "Paused – budget" utan något misslyckat, och fortsätta med Resume.
3. Välj Adaptive och Planned requests 3: samma slags körning ska själv öppna nya etapper.
4. Avsluta appen mitt i en körning och starta igen med samma `ORQ_PROFILE`: kortet ska erbjuda Resume, klara
   uppgifter ska inte göras om och projektets tester ska köras i slutet.
5. Activity: en pausad körning har etiketten "Paused – budget" eller "Waiting for usage" utan Stop-knapp.

## 14. Releaseberedskap

Inte redo för release. Kvar före det:

1. CI på Windows och macOS (kommer med integrationens pull request).
2. Sammanslagning med `main`, som krockar på en rad i `runner.ts` (avsnitt 15).
3. Integration med Philips arbete och testerna på den integrerade versionen.
4. Beslut om Orqestra AI-krediter och om taket 300 för adaptiva körningar.

## 15. Överlämning

- Gren `Edwin`. Vägen till `main` går via `integration/dev` (se `docs/development/integration-workflow.md` på
  `main`). Beredskapen står i `docs/development/readiness/Edwin.json`.
- Krocken med `main` sitter i urvalet av agenter i `assign()`. Förslag (inte beslutat): behåll båda villkoren, så att
  en agent i AI-poolen får fortsätta när dess egen kvot är slut och ett betalt API ändå inte tar över av sig självt.
- Commits sedan `a45f049f`, äldst först: `3a6403bd`, `e9218fe2`, `e59d6d74`, `fcbbe8d1`, `e0b1d26c`, `eaa87912`,
  `04bf5a69`, `2a9f8f5e`, `4fa7d6ed`, `d3d85b5a`, `10611207`, `df6c287a`, `2301779d`, `21a66ab8`, `bf5178f5`,
  `6b8e33fa`, `d5abea1f`, `1662ef9f`, `7c8ca11c`, `aa52eafc`, `a2811bcd`, `b095ab7d`.
- Ändrade källfiler: `apps/desktop/src/main/team/` (`runner.ts`, nya `request-budget.ts`, `merge.ts`,
  `file-bases.ts`, `fps-incident.scenario.ts`, samt `checkpoint.ts`, `history.ts`, `orchestration.ts`,
  `project-checks.ts`, `team-service.ts`), `main/` (nya `keep-on-disk.ts`, samt `main.ts`, `manager-context.ts`),
  `main/teams/briefs.ts`, `main/teams/teams-ipc.ts`, `main/github/publish.ts`, `src/ui/` (`App.jsx`, `Shell.jsx`,
  `TeamRun.jsx`, `ActivityCenter.jsx`, `activity.mjs`, `ai-settings.mjs`, `calm-run.mjs`, `live-chat.mjs`,
  `livechat.css`, `shell.css`) och `README.md`.
- Kvar att göra: scenario 30 (uteslutning mellan lokal och molnkörning), agentträdsvy och livscykeltillstånd,
  och verifiering som startar den byggda appen.
