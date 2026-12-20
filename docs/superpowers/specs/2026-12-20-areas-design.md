# Områden (Areas): designdokument

Status: **förslag, inget är byggt.** Version 3 (2026-12-20): Edwins svar på alla frågor är inlagda i avsnitt 13 och följda genom texten (regler först i 5.2 och 6.3, områdesbrief i 5.4). **Inte godkänt:** Edwin läser dokumentet och markerar det själv. Inget byggs före det. Skrivet 2026-12-20 på uppdrag av Edwin. Inget är provkört: det här är en design,
och inget i den har körts, migrerats eller mätt. Ingen kod är ändrad och ingen Supabase-databas är rörd.
Dokumentet är på svenska som de nyare dokumenten i `docs/`; Edwin eller Philip kan säga att det ska vara på engelska.

## Hur man läser det här dokumentet

Varje påstående har en etikett, så att beslut, förslag, läst kod och antaganden inte blandas ihop:

| Etikett | Betyder |
|---|---|
| **[Beslut]** | Edwin har godkänt det. |
| **[Förslag]** | Mitt förslag. Inte godkänt. Ändras fritt. |
| **[Läst]** | Läst i kod eller dokument, med fil och rad angiven. Inte körd. |
| **[Antagande]** | Jag tror det, men har inte kontrollerat det. Står i listan i avsnitt 12. |

"Provkört" används inte här. Det finns ingen körning att länka till.

Ord som används: ett **område** är det nya, namngivna (Karta, Kapitel 3). En **etikett** är det som redan finns i kolumnen
`areas` i dag, till exempel `folder:src/auth` (se avsnitt 4).

---

## 1. Syfte och varför

**[Beslut]** När ett delat projekt startar öppnar 0rqestra namngivna delprojekt, "områden". Varje område är kopplat till en eller
flera mappar. En person kan rikta sina agenter mot ett område. Medan någon arbetar i ett område ser kollegorna en grön
prick på det, och när man håller muspekaren över den syns vem det är. Målet är att det ska vara lätt att hitta arbete
som är ledigt, så att man inte krockar. Att arbeta på hela projektet är också tillåtet; det tänder pricken på varje område
arbetet berör.

**Varför.** I dag ser en Manager vad kollegorna gör som en lista med filer och uppgiftstitlar (`team-now.ts`, Team Bridge).
Det räcker för att undvika att skriva i samma fil, men det svarar inte på frågan en människa ställer: *"Vad kan jag ta tag
i som ingen annan håller på med?"* Namngivna områden ger ett gemensamt språk för den frågan, i vilket projekt som helst.

**[Beslut]** Begreppet är **projekttypsneutralt**. Inget i datamodellen, i gränssnittets texter eller i Managers prompter får
förutsätta kod, ett spel eller en viss motor. Områden fungerar lika för en spelmotor, en bok, en rapport, en
designleverans eller ett forskningsprojekt.

## 2. Mål, icke-mål och anti-mål

**Mål**
- Se på en gång vilka områden som är lediga och vilka någon arbetar i, och vem.
- Rikta sina agenter mot ett område utan att behöva beskriva mapparna varje gång.
- Lämna över: en kort överlämningsnotering när någon slutar, och ett läge "behöver hjälp".
- Fungera lika för projekt med Cloud-synk och för projekt som bara har GitHub **[Beslut]**.
- Fungera utan att något har checkats in eller publicerats **[Beslut]**.

**Icke-mål**
- Inga nya lås. Det finns redan filreservationer (avsnitt 4); områden lägger inget ovanpå.
- Ingen ersättning av den befintliga överlappskontrollen, bara ett namn och en yta ovanpå den.
- Ingen ny synk av filer, ingen ny kanal i Realtime.
- Ingen automatisk indelning som man inte kan ändra. Områden är valfria; noll områden är som i dag.

**Anti-mål** (saker designen aktivt ska undvika)
- Pricken får aldrig bli ett *tillstånd*. Att den är grön betyder "någon arbetar här via 0rqestra", inte "du får inte".
- Inga antaganden om språk, verktyg, filändelser eller mappstruktur.
- Ingen text från samtal, prompter eller filinnehåll lämnar datorn (avsnitt 9).
- Ingen agent får skriva områdesdata, pusha eller röra inloggningar (`docs/github-autonomy.md`).
- Inget kommando som någon annan skrivit får köras av automatik på min dator (avsnitt 5.7).

## 3. Förutsättningar och begränsningar

**[Beslut]**
- Pricken är en mjuk signal. En krock visar en varning och personen kan fortsätta.
- Områdesinfo (namn, mappar, status, anteckningar, överlämningar) ligger i Supabase och visas live över Realtime.
  Den får inte vara beroende av en commit eller publicering till repot.
- Agenter pushar aldrig och rör aldrig inloggningar. Inget här får försvaga det.

**[Läst] Regler som gäller oavsett vad vi väljer** (`AGENTS.md`):
- En ny migration läggs i `supabase/migrations/` och måste deklareras i `supabase/migration-environments.json`
  (`npm test` felar annars). Den körs bara på de projekt den är deklarerad för, och bara med Philips godkännande.
  Dev är `wlwspolislzdkdqukdfd` och Commercial är `pcvfhmoedimxzpvsybkh`.
- En pull request ska vara cirka 400 ändrade rader eller mindre. Ny funktion får ett test intill koden, med
  `packages/provider-fake` och aldrig en riktig Claude Code eller Codex.
- Gränssnittstexter är på engelska. Commit och PR-titlar på svenska.

**[Läst] Regler som formar designen:**
- Allt som lämnar datorn är samordningsdata: id, titel, status, repo-relativa sökvägar, etiketter. Aldrig prompter, chatt,
  filinnehåll eller lokala sökvägar (`task-registry.ts:16-17`, `briefs.ts:6-10`).
- Reservationer täcker bara skrivningar som går genom 0rqestras egen körning. Handredigeringar och andra verktyg
  ligger utanför (`reservations.ts:17-18`). Pricken kan därför aldrig lova mer än "0rqestras agenter arbetar här".
- Ett nytt Realtime-meddelande kostar: efter slingan i december (6,6 miljoner meddelanden, `docs/realtime-trafik.md`) finns tak,
  och designen ska hålla sig inom budgeten i `docs/live-shared-folder-design.md` avsnitt 3 (se avsnitt 8 nedan).

## 4. Vad som redan finns (och hur områden förhåller sig till det)

### 4.1 Etiketter, "work areas", är redan härledda av regler [Läst]

`task-registry.ts:15-16` och `:60-72, :88-96`: när en plan visas registreras varje uppgift i `task_registry` med två sorters
etiketter, utan AI-anrop:
- `product:<namn>` för produkten uppgiften bygger, och
- `folder:<mapp>` för mappen varje leveransfil ligger i, om den är minst två nivåer djup (`folderArea`). `src/main.ts` ger ingen etikett.

Etiketten är en kort sträng: `^[a-z0-9][a-z0-9 _./:-]{0,79}$` (`:55`), högst 12 per uppgift (`:58`), och i databasen
`private.is_area`. Servern jämför etiketter genom att de är *lika* (migrationen `20261203122145_live_sync_task_registry.sql`,
huvudkommentaren: "work areas overlap when a label is the same"). En överlapp ger varningen `warn`: den visas med uppgiften och
ägaren, och Start är fortfarande tillåtet (`task-registry.ts:8-9`). Samma `areas` finns även på `shared_tasks` (migrationen
`20261205120000_multiplayer_coordination.sql`, rad 32, högst 20) och rapporteras av hållaren (`shared-tasks.ts:296-317, :444-457`).

*Jag läste huvudkommentaren och tabelldefinitionen i registermigrationen, inte hela funktionen `registry_overlaps`. Att jämförelsen
är "lika etikett" bygger på kommentaren.*

### 4.2 Det som redan skyddar mot krockar [Läst]

| Mekanism | Fil | Vad den gör |
|---|---|---|
| Reservation | `reservations.ts` | Före en samordnad körning reserveras körningens filer atomiskt: alla eller inga. Överlapp med någon annans aktiva reservation = **vägras** (`acquire_reservation`). Leasen är 120 s (`:293`), förnyas ungefär var 30:e s (`:169`), och löper ut av sig själv efter en krasch. |
| Delad uppgift och claim | `shared-tasks.ts` | Uppgifter publiceras och claimas i beroendeordning, alla eller inga. En claim är en lease. |
| Registret | `task-registry.ts` | `planned`/`waiting`/`active`, med varning vid överlapp av filer eller etiketter. |
| Team just nu | `team-now.ts` | En kort text i Managers prompt, markerad som data. Högst 8 briefs och 12 sökvägar per rad (`:27-29`). |

**Viktigt för Edwins beslut "pricken är mjuk":** reservationen är redan en *hård* spärr på filnivå: en uppgift vars
filer en kollega har reserverat väntar och startar av sig själv (`task-registry.ts:7-11`, 193-195). Områden lägger inte till något lås och
tar inte bort något. Men det betyder att "personen kan fortsätta" gäller områdesvarningen, inte en reservation på samma filer. **[Beslut, fråga 1]** "Fortsätt" gäller bara områdesvarningen; filreservationer förblir hårda som i dag.

### 4.3 Så förhåller sig namngivna områden till etiketterna: **sitta bredvid och utöka** [Förslag]

Tre sätt:
- *Ersätta* etiketterna med områden: bryter äldre appar och den befintliga överlappskontrollen. Avvisas.
- *Bara etiketter*, utan ny tabell: ger ingen plats för namn, överlämning, status eller anteckningar. Se alternativ A i avsnitt 6.
- **Sitta bredvid:** `folder:`- och `product:`-etiketterna lever kvar oförändrade och fortsätter ge varningarna som i dag.
  Ett nytt namngivet område *lägger till* en tredje sorts etikett, `area:<nyckel>`, på de uppgifter vars filer ligger i områdets
  mappar, eller som Managern uttryckligen knyter till området. Etiketten passar redan formatet (`area:kapitel-3` matchar `AREA`).
  Alltså behövs ingen ändring av `register_planned_work`, och överlappsvarningar per område kommer med i den befintliga vägen.

## 5. Förslagets delar

### 5.1 Hur ett område ser ut [Förslag]

Ett område har (i vanliga ord, inte som migration):
- **Nyckel** (stabil, aldrig ändrad) och **namn** (kan döpas om).
- **Syfte**, en eller två meningar.
- **Mappar**: en lista med repo-relativa mappar eller enskilda filer. Samma regler som i dag (`normalizeRepoPath`, `reservations.ts:76-88`):
  snedstreck, ingen enhetsbokstav, inga `..`. Högst cirka 20 per område.
- **Status**: till exempel planerat, pågår, stabilt, pausat. Egen fritext vore ett läckage; fasta värden.
- **Behöver hjälp**: en flagga och en rad om varför (högst 160 tecken).
- **Överlämningsnotering**: en text (högst cirka 1 000 tecken), vem som skrev den och när. Skrivs när någon lämnar området.
- **Viktiga beslut**: en enkel lista i området (högst 10 poster, var och en högst 300 tecken, med vem som skrev och när), se 5.5.
- **Logg över klara uppgifter**: bara titlar, se 5.5.
- **Gränssnitt** (valfritt): vad området erbjuder andra, se 5.6.
- **Kontroll** (valfritt): se 5.7.

Områden är **valfria och per projekt**. Utan områden fungerar allt som i dag. Ett solo-projekt (ej länkat till ett delat projekt) får inga områden och inga prickar i version 1 [Beslut, fråga 9]. "Focus here" för solo-projekt är **version 2**, inte version 1:
`linkFor` ger då `null` och allt samordnande hoppas över (`task-registry.ts:174-175`).

### 5.2 Hur områden föreslås: regler först, modellen förfinar [Beslut, fråga 11; detaljerna är förslag]

1. När ett delat projekt startas (eller när ägaren väljer "Föreslå områden") läser Managern **lokalt** [Beslut, fråga 2]: projektets namn, **en mening om målet** som ägaren skriver när projektet skapas, och mapp- och filstrukturen. Är målet tomt ber appen om en mening. Det ersätter "projektbeskrivningen" som jag inte hittade i koden. Allt detta läses på datorn och lämnar den inte.
2. **Regler över mappstrukturen körs först**, utan modellanrop (samma anda som `folderArea`, `task-registry.ts:67`): toppmappar som är tillräckligt stora och inte döljs
   av synkreglerna blir kandidater, och mappnamnet blir områdets namn. Regeln ska inte anta något om språk, verktyg eller filändelser; den ser bara mappar och antal filer.
   Tröskeln (förslag: 2 till 12 toppmappar räknas som "tydlig struktur") bestäms av byggaren och ska testas på exemplen i avsnitt 10.
3. **Modellen förfinar bara i två fall:** (a) reglerna hittar ingen tydlig struktur (färre än 2 eller fler än 12 kandidater, eller en enda mapp med blandade filer), eller
   (b) ägaren trycker **"Suggest better"** ("föreslå bättre"). Modellen får då namnge, slå ihop och skriva syftet, och får föreslå områden utan mappar. Den får aldrig skapa något själv.
4. **Ägaren godkänner alltid:** förslaget (från reglerna eller modellen) visas för **ägaren**, som godkänner, byter namn, tar bort eller lägger till. Inget skickas före godkännandet.
5. **Cache:** modellens resultat sparas lokalt, nycklat på projektmålet (en hash av meningen om målet), och återanvänds tills målet ändras. Ändras mappstrukturen körs reglerna om (billigt, ingen modell),
   men modellen anropas inte om. "Suggest better" går alltid förbi cachen. Cachen är lokal och lämnar aldrig datorn. *Att detta sparar tokens är ett **förslag** tills det är mätt.*
6. **Först efter godkännandet** skickas områdena (namn, syfte, mappar) till Supabase. Ett avvisat eller ej godkänt förslag har aldrig lämnat datorn.
7. [Beslut, fråga 3] Bara **ägare och workspace-admins** ändrar indelningen (samma rätt som `private.can_configure_workspace`, se `docs/architecture.md` fas 6). Andra medlemmar kan föreslå en ändring.

**Projekt utan igenkännbar struktur** (en enda mapp med blandade filer, eller ett projekt utan beskrivning): reglerna ger inget tydligt resultat, så modellen förfinar (fall a ovan).
- Finns en mening om målet: modellen föreslår områden *från målet* med tomma mappar. Då bär områdena en etikett (`area:<nyckel>`) men ingen mapp.
- Finns varken struktur eller mål: appen ber om en mening om målet (se ovan); svarar ägaren inte föreslås inget. Standardsvaret är **inga områden**, inte ett påhittat.
- Ett område "Hela projektet" skapas aldrig. "Hela projektet" är det som händer när en körning rör flera områden.

**Projekt utan mappar ännu** (ett nytt tomt projekt, en bok som inte börjat, forskning före första filen):
- Områden utan mappar är tillåtna. De kopplas till arbete genom etiketten `area:<nyckel>` som Managern sätter på planens uppgifter.
- När filer dyker upp (en körning levererar `chapters/03/…`) föreslår appen att lägga till mappen i området. Ingen ändring sker utan att en person godkänner.
- Så länge ett område saknar mappar kan pricken bara tändas av etiketten, inte av filöverlapp. Det är den svagare vägen (avsnitt 6.2).

Förslagen från Managern är **text som en människa godkänner**. Managern anropar aldrig någon skriv-RPC själv; appens huvudprocess gör det
först efter ett klick. Det håller reglerna om att agenter inte rör något utanför ramen (`github-autonomy.md`).

### 5.3 Mappar, mönster, överlappande och otilldelade filer [Förslag]

- **Mappar och enskilda filer räcker i första versionen.** `normalizeRepoPath` godkänner bara tecknen `A-Za-z0-9_.-` och `/` (`reservations.ts:76`), och
  `pathsOverlap` jämför prefix (`:94`). Alltså finns **inga filmönster (`*.md`) i dag**; att lägga till dem betyder en ny jämförelsefunktion både i
  klienten och i databasen (`private.paths_overlap`). **[Beslut, fråga 5]** Version 1 har inga jokertecken, bara mappar och enskilda filer. Mapp- och filkoppling täcker de flesta projekt
  (kapitelmappar, `assets/`, `levels/`).
- **En fil i två områden** (en mapp ligger i en annans): tillåtet. Filen räknas till *båda*; arbete som rör den tänder pricken i båda. Det är en mjuk signal, så det skadar inte.
  För visning ("vilket område tillhör filen?") gäller det mest specifika, det vill säga längsta matchande sökväg.
- **En fil utan område:** tillåtet. Arbete som bara rör sådana filer tänder den virtuella raden **"Övrigt"**. Raden lagras inte; den finns bara i vyn, så pricken aldrig tappas.
- Områden får aldrig vara ett *krav*: en körning som rör filer utanför alla områden startar som vanligt.

### 5.4 Pricken härleds, den hävdas inte [Förslag]

Pricken beräknas av klienten, från data som redan hämtas, och kräver **inget nytt steg** ("jag tar område X"):

| Källa (finns redan) | Läst var | Ger |
|---|---|---|
| Aktiv reservation: de filer en pågående körning har | `task_reservations`, `shared_task_view().reserved` (`shared-tasks.ts:45-49, :152-162`) | Områden vars mappar överlappar filerna |
| Claimad delad uppgift med sökvägar | `shared_tasks.paths`, status `claimed` (`:22-43`) | Samma |
| Registret, status `active` (och `planned` för en svagare markering) | `RegistryView`, `teams-service.ts:102` | Områden via sökvägar eller via `area:`-etikett |

- **Grön** = minst en aktiv körning av någon rör området. Hovring visar namn, uppgiftstitel ("Direct request" när uppgiften skrevs direkt, så att inget av chatten visas, `task-registry.ts:99`) och sedan när.
- **Planerad** [Beslut, fråga 6]: en ihålig prick, med hovringen "Sara planned this", när någon har en plan som rör området men inte har startat. Den härleds ur registrets status `planned`, så den kostar inga nya meddelanden.
- **Hela projektet-arbete** tänder varje område som körningens filer rör. Det kommer av sig självt, utan särfall.
- **Livslängd:** pricken följer leasen. Efter en krasch försvinner den inom ungefär två minuter (lease 120 s, `reservations.ts:293`). Klienten ska filtrera på serverns tid (`serverNow`), inte datorns.
- **Tillgänglighet:** pricken ska alltid ha text eller form utöver färg, som `ManagerLabel` redan gör (`TeamBridge.jsx:61` plus text bredvid). "Behöver hjälp" får egen form, inte en annan färg.
- **Min egen fokus, "Focus here"** (rikta mina agenter mot ett område) är ett **lokalt val**, inte data i Supabase: det begränsar vad Managern planerar och sätter `area:<nyckel>` på planens uppgifter.
  [Beslut, fråga 12] Fokuserade agenter får **områdets mappar plus en kort, storleksbegränsad områdesbrief**, inte hela projektets struktur. Gränsen [Förslag, siffran är mitt val; Edwin ska se den]:
  **högst 1 200 tecken** (grovt 300 tokens; en uppskattning, inte mätt). Innehåll i prioritetsordning: områdets namn och syfte (≤300), status och "behöver hjälp"-raden, de mappar som omfånget gäller (högst 20),
  den senaste överlämningsnoteringen (kortad), därefter de senaste besluten, äldst först bort. Överskott klipps, aldrig tyst i mitten av en rad. Texten markeras som *data från teamet, inte instruktioner* (som `team-now.ts`).
  Brieferna byggs lokalt ur områdesdata och lämnar inte datorn. *Att fokus sparar tokens är ett **förslag** tills det är mätt; ingen siffra ska stå som fakta i en PR före det.* Pricken tänds sedan av den körning det ger, inte av valet i sig. *Omfånget är en instruktion till Managern, inte en teknisk spärr.*
  En plan utanför omfånget visas med en notering och blockeras inte. Hård begränsning av skrivningar är ett separat beslut.

**Vad pricken inte kan säga** [Läst, `reservations.ts:17-18`]: att någon redigerar för hand, eller med andra verktyg, syns inte. Texten i hovringen ska därför säga
"arbetar här med 0rqestra" och inte "redigerar".

### 5.5 Anteckningar, beslut och logg [Förslag]

- **Klara uppgifter** behöver *ingen ny lagring*: `shared_tasks` har redan `title` (högst 160), `paths`, `status = done` och `finished_at`, och titeln är redan
  samordningsdata. Områdets logg är ett urval ur den tabellen via sökväg eller etikett. **[Antagande]** att klara uppgifter sparas tillräckligt länge för att loggen ska vara användbar; jag har inte
  läst hur länge `shared_tasks` behåller `done`-rader. Om de rensas tidigt behövs en liten kopia av titeln per område.
- **Viktiga beslut** [Beslut, fråga 4]: en enkel lista inne i området, utan ny migration utöver katalogen. Det finns redan `shared_decisions` (`20261205120000_multiplayer_coordination.sql:262-`) med version och återkallande; en `area_key` där kan komma senare. Mitt ursprungliga förslag, att återanvända den nu och få versionshantering och återkallande, skjuts alltså upp. Listan i området är enklare men saknar historik.
- **Överlämningsnotering och "behöver hjälp"** är fält på området (5.1). En människa skriver dem. Appen *föreslår* när en notering behövs
  (när du avslutar ett fokus, eller en medlem lämnar teamet), men kan inte tvinga fram den. Managern får bara skriva ett **utkast ur strukturerad data** (områdets
  klara uppgiftstitlar, status, öppna uppgifter), aldrig ur chatt eller agenters svar, och personen redigerar och skickar.

### 5.6 Gränssnitt och förvarning [Förslag]

Ett område kan ha en kort fritext, "gränssnittet", till exempel "API:et för inloggning, OpenAPI i `api/openapi.yaml`", eller "kapitelrubrikerna är
fasta; ändra dem inte utan att säga till", eller "karaktärernas storlek i pixlar". Området har ett räknartal `interface_version`. När en person ändrar texten höjs det.
Områden som har deklarerat att de **beror på** det (en lista med nycklar, valfri) får en förvarning: en liten markering i vyn och en rad i Managerns "Team just nu".
Den är informativ och kan avfärdas. Ingenting körs automatiskt, och inget blockeras.

### 5.7 Valfri kontroll [Förslag, med en säkerhetsfråga]

Ett område kan ha en **kontroll**: något som bygger, testar eller validerar det (ett byggkommando, en stavningskontroll, ett skript som validerar tabeller).
Projekt utan sådan fungerar som vanligt, och appen antar aldrig någon. Kontrollen är **per projekt**, och hör inte hemma i listan över obligatoriska fält.

**[Beslut, fråga 7]** Kommandot lagras aldrig i Supabase. Skälet: ett kommando som sparats i Supabase och sedan körs på en annan persons dator är en väg för att köra någon annans text.
Därför föreslår jag att kommandot **aldrig lagras i Supabase**. Det sparas lokalt per person och projekt (precis som `github-autonomy.json` sparas lokalt per projekt), och
Supabase bär högst en *etikett* ("Bygg", "Validera") som visar att området har en kontroll. Den som vill köra den ställer in sitt eget kommando.
Agenter kör inget av detta på egen hand; reglerna i `agent-guard.ts` gäller som de är.

## 6. Tre sätt att bygga det, avvägningar och rekommendation

### 6.1 Var områdena ligger

| | A. Bara etiketter | **B. Ny katalogtabell + etiketter (rekommenderas)** | C. Område = delad uppgift |
|---|---|---|---|
| Idé | Områden är namn på etiketter i `areas`-kolumnerna. Metadata läggs i `shared_decisions`. | En ny tabell `project_areas` (katalogen), plus `area:`-etiketter på uppgifter. Dagens etiketter oförändrade. | Varje område är en långlivad `shared_task`. |
| Överlämning, status, "behöver hjälp" | Ingen naturlig plats | Egna fält | Fast på uppgifter som har livslängd och claims |
| Mjuk signal | Ja | Ja | **Nej**: en claim är exklusiv och en lease (`shared-tasks.ts:12-14`); det strider mot beslutet |
| Databasändring | Ingen | En ny tabell, några funktioner, en signal | Stor: ny sorts uppgift |
| Gamla appar | Opåverkade | Opåverkade (de ignorerar okänd signal, `presence.ts:513-523`) | Risk |
| Underhåll | Etikettsträngar blir en dold datamodell | En tydlig plats | Förvirrande: uppgifter som inte är uppgifter |

**Rekommendation: B.** Det är den minsta ändringen som ger en riktig plats för namn, överlämning och status, utan att röra de mekanismer som redan skyddar filer.
A räcker inte för det Edwin beskrivit; C bryter mot att pricken är mjuk.

### 6.2 Hur pricken härleds

| | 1. Nytt "jag tar området"-steg | **2. Härled ur körningar (rekommenderas)** | 3. Presence-payload |
|---|---|---|---|
| Ny skrivning | Ja, och måste släppas (glömda lås) | Ingen | Ett `track`-anrop per fokusbyte |
| Sanning | Kan avvika från vad som faktiskt körs | Följer verkligt arbete | Följer appen, inte arbetet |
| Livslängd | Behöver egen lease | Följer reservationens lease | Följer anslutningen |
| Svaghet | Blir ett lås i praktiken | Syns inte före första körningen; fungerar bara via 0rqestra | Syns även utan arbete: missvisande |

**Rekommendation: 2,** i enlighet med förslaget. Den svaga punkten är hur den fungerar *före* en körning. Det lindras med etiketten `area:` och "planerad"-markeringen
[Beslut, fråga 6], inte med en ny claim. Presence (alternativ 3) skulle också öka antalet meddelanden per fokusbyte och är den dyraste vägen.

### 6.3 Hur Managern föreslår områden

| | a. Bara regler (som `folderArea`) | b. Bara modellen föreslår | **d. Regler först, modellen förfinar, människan godkänner (beslutat)** | c. Managern skapar direkt |
|---|---|---|---|---|
| Projekttyper | Bara de med tydlig mappstruktur | Alla, även utan mappar | Alla | Alla |
| Kontroll | Hög | Hög (godkännande) | Hög (godkännande) | **Låg**: lämnar datorn före granskning |
| Kostnad | Ingen | Ett modellanrop varje gång | Modell bara vid otydlig struktur eller "Suggest better"; resultatet cachas tills målet ändras | Samma som b |
| Förutsägbarhet | Hög | Låg (olika svar varje gång) | Hög för tydliga projekt | Låg |

**[Beslut, fråga 11] d.** Reglerna ger samma svar varje gång och kostar inget; modellen behövs bara där reglerna inte ser struktur eller ägaren ber om bättre. Ägaren godkänner alltid, och c bryter mot att inget lämnar datorn före ett klick. Att cachen och regelsteget sparar tokens är ett **förslag** tills det är mätt.

## 7. Datamodell i vanliga ord (inte en migration) [Förslag]

**Områdeskatalogen** (ny): en rad per område och projekt. Nyckel, namn, syfte, mappar, status, "behöver hjälp" (flagga och rad), överlämningsnotering
(text, författare, tid), gränssnittstext och versionsnummer, lista över områden det beror på, en etikett för kontroll, ordning, vem som skapade det och när.
Medlemmar läser. Ingen skriver direkt; skrivning går genom funktioner som kontrollerar behörighet, på samma sätt som `shared_tasks` och registret.
Behörighet: ägare och workspace-admins skapar, byter namn och tar bort. Redaktörer skriver status, "behöver hjälp", överlämning och gränssnitt. Läsroll läser
(samma mönster som `deny_viewer_writes`, som registertabellen redan använder).

**Fyra gränser mot missbruk och läckage:** fast storlek per fält, högst ett visst antal områden per projekt (förslag: 30), högst ett visst antal skrivningar per person och minut
(förslag: 30, som `add_live_note` i live-vyn), och sökvägar normaliseras med samma regler som i dag.

**Återanvänt, inte ny lagring:** klara uppgifter (`shared_tasks`), beslut (en lista i området; `shared_decisions` kan följa senare), närvaro (`presence.ts`), registret.

**Lokalt (aldrig i Supabase):** mitt fokus; kommandot till en kontroll; utkast till föreslagna områden före godkännande.

## 8. Trafik i Realtime

Mätenheten är densamma som i `docs/live-shared-folder-design.md` avsnitt 3: ett `realtime.send` = 1 skickat + 1 levererat per lyssnare, alltså 3 för två personer och
`1 + N` för N lyssnare.

**Pricken kostar 0 nya meddelanden.** Den härleds ur `registry_changed`, `tasks_changed` och `reservation_changed`, som redan skickas och som klienten redan lyssnar på
(`presence.ts:514`) med samman­slagning (första direkt, en skur blir en extra uppdatering en stund senare, `:508-513`).

**Det nya är en enda signal, `areas_changed`,** på det befintliga ämnet `teams:<projekt>:briefs`. Ingen ny kanal och inget innehåll i signalen (bara ett versionsnummer), som
i live-dokumentets regler. Mottagare *läser* bara; ingen mottagare skriver (regeln "ingen signal får skapa en signal"). Den skickas när ägaren ändrar indelningen eller någon
skriver status, anteckning, "behöver hjälp" eller gränssnitt.

| Källa | Antagande (pessimistiskt, 3 h, två personer) | Meddelanden |
|---|---|---|
| Indelning (skapa, byta namn) | 10 ändringar | 30 |
| Status, "behöver hjälp", överlämning, gränssnitt | 60 skrivningar | 180 |
| **Tillägg för områden** | | **≈ 210** |

Live-dokumentets totalsumma för samma pass är ≈ 1 900, alltså ≈ 2 100 med områden: cirka 11 % mer.

**Tak (förslag):** servern släpper högst en `areas_changed` per projekt och 10 s (samma mönster som `live_signal_at`, kolumnen i live-vyns förslag). Det ger högst 6 signaler/min ×
3 = 18 meddelanden/min, **≈ 1 100 i timmen** för två personer. Live-dokumentets övre gräns är ≈ 10 000 i timmen per projekt; med områden blir den ≈ 11 000 i timmen. Det är
ungefär 100 gånger under de cirka 83 000 i timmen som slingan gav för Dev (2 miljoner per dygn, `docs/realtime-trafik.md`).

**Måste följas upp [Antagande]:**
- Den globala tak-tabellen i `realtime-trafik.md` räknar upp `workspace_changed` och `member_tree_changed` (120/min och typ). Att `registry_changed` och
  `tasks_changed` har egna tak har jag **inte** kunnat läsa. `registry_changed` skickas per *rad* (`announce_registry_change` är `for each row`), så en plan med 20 uppgifter ger 20 signaler.
  Pricken beror på dem; en slinga där får inte uppstå. Byggaren ska mäta, och ta ställning till om registertriggern ska slås ihop.
- Live-vyns SQL-förslag (`supabase/proposed/…`) är enligt `live-view-rollout.md` inte körda. Min signal ska inte byggas ovanpå dem som om de fanns.
- Ju fler personer i projektet, desto fler lyssnare: 5 personer = 6 meddelanden per signal i stället för 3. Taket på 6 signaler/min håller ändå.

Och: efter att en klient (åter)ansluter, eller efter ett tapp, läses områdena en gång (som `onBriefs` gör). Ett missat meddelande kostar alltså en avläsning, inte en felvisning.

## 9. Integritet: bara samordningsdata lämnar datorn

**[Beslut]** Bara samordningsdata lämnar datorn: aldrig prompter, chatt eller filinnehåll. Så håller designen det för områdesanteckningar,
som är fritext skriven av människor och därför den svagaste punkten:

1. **Anteckningar skrivs av en människa i ett fält, aldrig hämtas ur samtal, agentsvar eller filer.** Managern får bara skriva *utkast* ur strukturerad data (5.5), och en person läser och skickar.
2. **Fast storlek** per fält (160 till cirka 1 000 tecken). Det gör att en hel fil eller ett samtal inte kan klistras in oavsiktligt.
3. **Rensning före sändning, i klienten:** lokala sökvägar tas bort med samma funktion som arbetsbriefs (`scrubLocalPaths`, `briefs.ts:67`), och kontrolltecken tas bort.
   Sökvägar i områdets mappar går genom `normalizeRepoPath`, som vägrar enhetsbokstäver, `~` och `..` (`reservations.ts:80-88`).
4. **Varning i fältet:** "Alla i projektet ser detta. Skriv inga lösenord, nycklar eller privata uppgifter." Och en enkel kontroll mot tydliga nyckelmönster innan sändning, med samma
   idé som live-vyns strängare filter (`docs/live-shared-folder-design.md` avsnitt 7) *[förslag; jag har inte läst hur långt den delen är byggd]*. En träff stoppar sändningen och visar skälet, utan att skriva ut värdet.
5. **Lagring och läsning:** områdesdata läses bara av projektets medlemmar (samma RLS-mönster som övriga tabeller: `private.is_project_member`). Anteckningar i Managerns prompt markeras som *data från teamet,
   aldrig instruktioner* och kortas ned, som `team-now.ts` redan gör (`:12-15`, `oneLine`). En kollegas områdestext kan alltså inte styra din Manager.
6. **Titlar i loggen är redan samordningsdata**, och uppgifter som skrivits direkt visas som "Direct request" i stället för den skrivna texten (`task-registry.ts:99`).
7. **Inget lokalt:** mitt fokus, kommandot till en kontroll och ej godkända förslag lämnar aldrig datorn.

*Ej löst av designen:* en person kan själv skriva något olämpligt i en anteckning. Designen minskar risken (1 till 4) men kan inte garantera att texten är ofarlig.

## 10. Så fungerar det för olika projekt: exempel

Alla exempel är **[Förslag]** och påhittade för att visa att modellen är neutral. Inget bygger på ett riktigt projekt.

### Exempel 1: Ett spel
Områden: **Karta** (`world/maps/`), **Karaktärer** (`characters/`, `art/characters/`), **Spelmotor** (`engine/`). Edwin startar en körning som bygger en ny bana i `world/maps/level3/`.
Reservationen täcker de filerna, så Karta lyser grönt hos Sara, och hovringen säger "Edwin: Bygg bana 3, sedan 12:41". Sara tar Karaktärer. Edwin kör ett hela-projektet-uppdrag
som rör `engine/` och `characters/`; båda lyser. Kontroll: Spelmotor har en "Bygg"-kontroll som varje person ställer in lokalt (5.7); de andra områdena har ingen.

### Exempel 2: En webbapp
Områden: **Frontend** (`web/`), **API** (`api/`), **Databas** (`db/`). API har ett gränssnitt: "Slutpunkterna är beskrivna i `api/openapi.yaml`". När Per ändrar texten
höjs `interface_version`, och Frontend, som deklarerat att det beror på API, får en markering och en rad i sin Managers "Team just nu". Kontrollen "Testa" är lokal per person.

### Exempel 3: En bok (inte programvara)
Områden: **Kapitel 1–4** (`manuscript/01-…`, `manuscript/02-…`), **Research** (`research/`), **Bilder och figurer** (`figures/`), **Redaktörens anmärkningar** (`editor/`).
Eva arbetar i kapitel 2 med sina agenter och Kapitel 2 lyser. Hon slutar för dagen: appen föreslår en överlämning, hon skriver "Scenen i köket är omskriven; slutet saknas; se anteckning
om tonen i kapitel 1", och området visas för alla med "behöver hjälp" tills någon tar det. Kontrollen finns inte alls, och boken fungerar ändå (Edwin: kontroll är aldrig ett krav).
Ett möjligt val av kontroll vore en stavningskontroll, men den ställs in av den som vill ha den.

### Exempel 4: Ett forskningsprojekt som ännu saknar mappar
Projektets beskrivning säger "litteraturstudie om X, enkät, analys, rapport". Mappar finns inte. Managern föreslår **Litteratur**, **Enkät**, **Analys**, **Rapport** utan mappar;
ägaren godkänner. Områdena bär bara etikett. När analysen först skriver `analysis/regression.md` föreslår appen att lägga `analysis/` till Analys. Fram till dess tänds pricken bara
av `area:analys`-etiketten som Managern sätter på uppgifterna: den svagare vägen, och därför markerad med den ihåliga "planerad"-pricken i stället för grön om ingen fil är reserverad.

## 11. Cloud och bara GitHub

- **Områdesdatan** går genom Supabase-funktioner som kräver ett länkat delat projekt (`linkFor`, `task-registry.ts:174`) men **inte** Cloud-synk. Pricken, anteckningarna och
  överlämningarna fungerar därför lika för båda. [Läst: `linkFor` kräver bara den delade projektlänken. Delningen av själva filerna är en annan sak.]
- **Bara GitHub** (utan Cloud): kollegornas filer syns inte live; de delas via commit, push och pull (`live-shared-folder-design.md` avsnitt 1). Områdena är då det *enda* live-signalet
  om vem som gör vad, vilket är ett argument *för* att de ska ligga i Supabase och inte i repot **[Beslut]**. En områdesmapp kan peka på en mapp som inte finns i min utcheckning ännu; det är inget fel.
- **Cloud:** samma data. Områden och synken rör inte varandra; områden skickar ingen fil.
- **[Antagande]** Projekt utan repo (`projects_without_repo`): tabellen `shared_projects` i första migrationen kräver `repo_owner`/`repo_name` (`20261118174731_teams_phase1.sql:65-67`).
  Det finns en senare migration `projects_without_repo` i repot som jag inte har läst. Byggaren ska kontrollera att områden fungerar även där.
- Områden i miljöerna: **[Förslag]** deklareras för både `dev` och `commercial`, som regeln i `supabase/README.md` säger för det båda apparna använder.

## 12. Det som är kvar åt byggaren

Föreslagen uppdelning i PR:er på cirka 400 rader var:
1. **Databasförslag** (Philip granskar och kör): katalogen, funktionerna, signalen och taket; Deklaration i `migration-environments.json`. Inte körd av mig. Ska läggas i `supabase/proposed/` tills Philip sagt ja, som live-vyns SQL.
2. **Klientens tjänst** (läsa, parsa, `areas_changed`-avläsning vid anslutning), med test mot `fake-supabase.fixture.ts`.
3. **Härledningen och pricken** (ren funktion, lätt att testa): från registret, claims och reservationer till en lista med områden och namn. Med test för fil i två områden, otilldelade filer, utgången lease och `serverNow`.
4. **Gränssnittet:** pricken, hovringen, listan (förslag på plats, avsnitt 5.4 och nedan), "behöver hjälp" med form, tillgänglighet.
5. **Förslag och godkännandeflöde:** regler först, modellförfining (bara när reglerna inte räcker eller vid "Suggest better"), cache på målets hash, ett kort för ägaren; alla tre fallen: ingen struktur, inga mappar, tomt mål. Test med `provider-fake`. Samt **områdesbriefen** för fokuserade agenter (tak 1 200 tecken, test för kapning och för att ingen lokal sökväg kommer med).
6. **Anteckningar, överlämning, beslut** och sändningsskydden i avsnitt 9 (fältgränser, rensning, nyckelkontroll).
7. **Gränssnitt och förvarning**, sist, eftersom det är minst nödvändigt.
8. **Kontroll (lokal),** med en egen säkerhetsgranskning.

**Var pricken kan sitta (läst i UI:t):**
- `ProjectTree.jsx:331-332` och `tree.css:47-49`: personrutor har redan en närvaropunkt (`.pt-presence`, grön `#22a06b`, gul för borta). Det är *personens* närvaro; områdespricken får inte förväxlas med den.
- `TeamBridge.jsx:229-238` (`BridgePanel`): en lista med personer, en `status-dot` per rad. Det naturliga stället för en områdeslista är ett nytt avsnitt "Areas" bredvid "People".
- `TeamBridge.jsx:143`: Team Bridge-kortet har redan en rad om delade uppgifter (`bridgeCoordination`).
- Jag har **inte** läst `ProjectHome.jsx` eller `Workspace.jsx`; där kan projektets startvy ha en bättre plats.
- Hovring: kortet använder `title` i dag (`ManagerLabel`). Ett `title` räcker inte för tangentbord och skärmläsare; byggaren ska ge en riktig fokuserbar förklaring.

**Att kontrollera innan bygget** [Antaganden]:
- att `registry_changed` och `tasks_changed` har tak, och hur trafiken blir med 20 uppgifter per plan (avsnitt 8);
- hur länge klara `shared_tasks` sparas (5.5);
- att områden fungerar för projekt utan repo (avsnitt 11);
- att gamla appar tål den nya signalen. Koden ignorerar okända händelser (`presence.ts:507-524`, `default: return`), men jag har inte kört det.

**Inte med här:** filmönster (`*.md`), hård begränsning av skrivningar till ett område, områden för solo-projekt (väntar på Edwin) och `area_key` på `shared_decisions`.

## 13. Frågor och svar

Svaren kommer från den som beställde dokumentet (version 2, 2026-12-20). Edwin ska bekräfta dem; fråga 3 och 9 var uttryckligen "din bedömning" och står som förslag.

| # | Fråga | Svar | Status |
|---|---|---|---|
| 1 | Mjuk eller hård? | "Fortsätt" gäller bara områdesvarningen. Filreservationer förblir hårda som i dag. Att mjuka upp dem skulle försvaga befintligt skydd. | [Beslut] |
| 2 | Underlag för Managerns förslag | Projektnamn, en mening om målet som ägaren skriver vid skapandet, och mappstrukturen. Tomt mål: be om en mening. | [Beslut] |
| 3 | Vem ändrar indelningen? | Ägare och workspace-admins ändrar indelningen. Alla redaktörer redigerar områdets anteckningar, överlämning och "behöver hjälp". | [Beslut] |
| 4 | Beslut | En enkel lista i området nu. `area_key` på `shared_decisions` senare. | [Beslut] |
| 5 | Filmönster | Inga jokertecken i version 1, bara mappar. | [Beslut] |
| 6 | Planerad-markering | Ja: en svagare, ihålig prick ("Sara planned this") för planer som inte startat. | [Beslut] |
| 7 | Kontroll | Kommandot lagras aldrig i Supabase. Bara en etikett som "tests" delas; kommandot stannar på varje dator. Säkerhetspunkt, hålls fast. | [Beslut] |
| 8 | Namn | Gränssnittet: "Areas" och "Focus here". Internt behålls "work areas"; inget byts namn i koden. De får inte synas i gränssnittstext. | [Beslut] |
| 9 | Solo-projekt | Inga prickar i version 1. "Focus here" för solo noteras som version 2. | [Beslut] |
| 11 | Hur förslaget tas fram | Regler över mappstrukturen först. Modellen förfinar bara när reglerna inte hittar tydlig struktur, eller när ägaren trycker "föreslå bättre". Ägaren godkänner alltid. Resultatet cachas tills projektmålet ändras. | [Beslut] |
| 12 | Fokuserade agenter | Områdets mappar plus en kort, storleksbegränsad områdesbrief. Gränsen sätts i dokumentet (5.4: 1 200 tecken). | [Beslut] att en gräns finns; **siffran 1 200 är mitt förslag** |
| – | Tokenbesparing | Förblir ett förslag tills det är mätt. | [Beslut] |
| 10 | Medlem som lämnar utan överlämning | Områden utan ägare och utan överlämning markeras med bärnstensfärg ("no owner, hand-off missing"). | [Beslut] |

**Följder av svaren som byggaren ska känna till**
- *Fråga 10:* markeringen ska härledas ur data som redan finns, men jag har inte kontrollerat vilken. Det närmaste jag sett är att klara uppgifter bär hållarens namn (`shared_tasks.claimed_by_name`, och `claimed_by` sätts till `null` om kontot raderas, migrationen `20261204090000`) och att teamets medlemmar finns i Teams-tabellerna. Ett förslag: området saknar ägare när alla som arbetat där (enligt loggen) har lämnat teamet, och överlämningsnoteringen är äldre än deras sista uppgift eller saknas. **[Antagande]** att "lämnat teamet" går att avläsa på det sättet; byggaren ska kontrollera. Markeringen ska ha text och form, inte bara bärnstensfärg (se 5.4).
- *Fråga 8:* koden behåller namnet "work areas". Men varningstexten i `task-registry.ts:148` ("the work area …") syns i dag för användaren, och "work areas" får inte synas i gränssnittstext. **Texten ska alltså ändras, men bara texten**, inte funktionsnamn eller kolumner. Det hör till gränssnitts-PR:en (PR 3); `task-registry.test.ts` (om den finns) måste följa med.
- *Fråga 3:* i 5.2 och avsnitt 7 gäller behörigheten som i svaret: ägare och workspace-admins skapar och byter namn, alla redaktörer skriver anteckning, överlämning, "behöver hjälp", status och gränssnitt.

**Kvar åt Edwin:** läs dokumentet och markera det godkänt själv. Siffran 1 200 tecken (fråga 12) och tröskeln "2 till 12 toppmappar" (5.2) är mina förslag. Inga andra frågor är öppna; kontrollerna i avsnitt 12 ligger kvar åt byggaren.
