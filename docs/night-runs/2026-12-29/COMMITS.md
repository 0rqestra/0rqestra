# Commits per pull request (2026-12-29)

Genererad från git: commitarna på varje gren som inte finns på dess bas.

## [655](https://github.com/0rqestra/0rqestra/pull/655) `claude/live-server-stabilitet` (bas `main`, +158 / -14)

- `ef142014` Live-servern: en avbruten anslutning fäller inte servern
- `14532608` Live-servern: förnyad session överlever ett sent svar om den gamla
- `d81cae8c` Live-servern: återkontrollerna staplas inte när Supabase är långsamt
- `ee84c5f7` Arbetsytans server: ett oläsbart index nollställer inte projektet

## [656](https://github.com/0rqestra/0rqestra/pull/656) `claude/synk-filskydd` (bas `main`, +384 / -51)

- `bbcd54da` Arbetsytan: en avbruten kopiering låser inte teamets filer vid en gammal version
- `9d9b9de6` Arbetsytan: en låst fil eller en försvunnen mapp raderar inte teamets filer
- `6a87dd83` Arbetsytan: ett svar som bryts halvvägs hämtas igen
- `15d910b9` Arbetsytan: hela fillistan läses i projekt med över tusen filer
- `17d51a08` Arbetsmapp: filer skrivs via en egen ny temporärfil
- `621a0def` Synk: gits egna data delas inte heller när de är en fil

## [657](https://github.com/0rqestra/0rqestra/pull/657) `claude/leverans-granskning` (bas `main`, +102 / -2)

- `2dcac540` Granskningen: hela jobbets godkännande gäller filerna i alla uppgifter
- `15820ae3` Körmotorn: en återställd version går att lägga till i projektet
- `5ab96973` Granskningen: en utlånad startfil som läggs tillbaka räknas inte som granskad

## [658](https://github.com/0rqestra/0rqestra/pull/658) `claude/filer-bibliotek` (bas `main`, +224 / -30)

- `77de99f6` Förhandsvisningen: en fil med äldre datum kopieras också till den körande appen
- `c712342d` Filer: en mapp bland de släppta filerna stoppar inte de andra
- `8c4f1f9f` Filer: en avbruten import lämnar ingen halv fil efter sig
- `a33e44fa` Biblioteket: ett namnbyte skriver aldrig över en annan fil
- `ff6890e0` Biblioteket: .GIT och andra skyddade namn stoppas oavsett skiftläge
- `1e796777` Förhandsvisningen: säger till när delar av appen inte kopierades

## [659](https://github.com/0rqestra/0rqestra/pull/659) `claude/motorn-orkestrering` (bas `claude/leverans-granskning`, +334 / -29)

- `7c472339` AI-motorn: två uppgifter som tar över varandras agent väntar inte längre på varandra för alltid
- `1d5642fc` AI-motorn: Stop under helhetsgranskningen avslutar körningen som stoppad och går att återuppta
- `ac734156` AI-motorn: granskarens fynd finns kvar när agenten först ber om en fil
- `12e72540` AI-motorn: en rättning faller tillbaka på uppgiftens egen agent när nästa agent har slut på användning
- `b556d588` AI-motorn: felande tester och filer som inte passar ihop skickas tillbaka även med en byggare
- `9dd647ae` AI-motorn: en uppgift faller inte när agenten den frågar inte kan svara
- `d53fd981` AI-motorn: kostnadstaket som nås vid en granskning visas som kostnadstaket
- `cbd0d4a2` AI-motorn: arbete två steg efter en underkänd uppgift står inte som klart
- `c950ced0` AI-motorn: två oberoende granskningar görs aldrig av samma granskare
- `763f019d` AI-motorn: stresstest med många uppgifter och agenter som felar

## [660](https://github.com/0rqestra/0rqestra/pull/660) `claude/kvot-och-betald-api` (bas `claude/motorn-orkestrering`, +410 / -54)

- `a634d002` Leverantörer: en gräns utan sluttid spärrar i en timme, inte för alltid
- `aed372a0` Codex: återställningstiden följer med när användningsgränsen är nådd
- `19bb11d8` Claude Code: skilj slut kvot från andra fel, och läs när den fylls på
- `a1d27660` Leverantörer: tre vägar till betald API-användning stängs
- `9de63ac1` Leverantörer och AI-motorn: fem fel kring slut kvot, hittade i oberoende granskning

## [661](https://github.com/0rqestra/0rqestra/pull/661) `claude/prestanda-synk` (bas `claude/synk-filskydd`, +338 / -23)

- `57727f13` Resursindexet: slår upp beroenden och tester bara för träffarna som visas
- `dc18043b` Körhistoriken: varje händelse skriver inte längre om alla körningars loggar
- `0eee327d` Delade projekt: läser bara filer som ändrats när körmappen uppdateras
- `e0936c06` Synken: ignoreringsregler provas tillsammans, inte en i taget per fil
- `eafd3a01` Körhistoriken och synken: skriver aldrig över en logg som inte gick att läsa

## [662](https://github.com/0rqestra/0rqestra/pull/662) `claude/lagring-filer` (bas `claude/prestanda-synk`, +644 / -113)

- `6dd2b6bc` Lagringen: en fil som inte går att läsa skrivs aldrig över som om den vore tom
- `a7a0e428` Kontosynken: ett läge som inte går att läsa är inte en första synk
- `01e4f717` Förmågor: en ny import tar bort den gamla kopian sist
- `5e497183` Dela: en pausfil som inte går att läsa just nu avslutar inga pauser
- `e3fab2f3` Appen: uppdateringsval, Canvas-inloggning och fönsterplats skrivs helt eller inte alls
- `1a51c1ac` Molnprojekt: andras ändringar når teamets mapp även efter en låst fil

## [663](https://github.com/0rqestra/0rqestra/pull/663) `claude/livevy-publicering` (bas `claude/lagring-filer`, +645 / -73)

- `edb851f7` Livevyn: bryggan tar bara bort filer som verkligen är borta
- `1a9aa949` Livevyn: ändringar under pågående läsning missas inte
- `246b4003` Livevyn: ett nätavbrott stänger inte av livevyn
- `17634480` Livevyn: en omdöpt fil går att publicera
- `1f70b29e` Livevyn: ett föreslaget ändringsförslag håller sig i projektmappen
- `8fbbd303` Live-vyn: publiceringens förhandsvisning visar alla filer
- `718d1ac2` Live-vyn: ett förslag på en fil som heter "Why?.md" går att godkänna på macOS och Linux
- `6037307c` Live-vyn: förhandsvisningens godkännande ändras inte av ordningen på gits svar
- `47e75b82` Git: en fil som heter "Why?.md" går att publicera på macOS och Linux
- `4f7e15c7` Dela: en fil som heter "Why?.md" går att hämta till den egna mappen på macOS och Linux
- `d4f6fe5e` Live Sync: en anslutning som aldrig godkänns byts ut efter 15 sekunder
- `cc612307` Livekopian: en kollegas ändring skrivs aldrig över när protokollet inte går att läsa
- `32687a8b` Live: ett skadat register skriver inte över en kollegas ändring

## [664](https://github.com/0rqestra/0rqestra/pull/664) `claude/korningar-aterupptagning` (bas `claude/kvot-och-betald-api`, +578 / -49)

- `578dc101` Körningen: en ledig plats hos AI:n går till den som väntar
- `15d7a484` Körningen: en uppgift som väntar på en fil håller inte kvar sin agent
- `f3da2ce7` Körningen: en AI vars gräns återställts används igen i samma körning
- `f5d57b58` Testerna: panelens samtidiga granskningar mäts utan klocka
- `75f9b9ea` Körningen: en rättning efter omstart når det som byggts på den gamla versionen
- `8dce13c7` Körningen: det som ska rättas försvinner inte vid omstart eller fel hos AI:n
- `9eaab253` Körningen: levererat arbete byggs inte om när appen startas om
- `f68589ba` Körningen: uppgifter som väntar på slutgranskningen lämnas inte kvar
- `ee664912` Körningen: kontrollen av helheten täcker arbetet från före en omstart
- `dec78823` Testerna: körningar som avbryts när som helst och startas om
- `a219dba1` Körningen: varje uppgift får ett slutligt läge efter Stopp eller omstart

## [665](https://github.com/0rqestra/0rqestra/pull/665) `claude/sakerhet-hardning` (bas `main`, +394 / -57)

- `6d456ebc` Tool Engine: filverktygen kontrollerar sökvägen även när den används
- `c67925e7` Tool Engine: skyddade namn och verktygsinställningar jämförs likadant överallt
- `d7b596ed` Tool Engine: verktygsinställningar återställs även när de inte går att läsa
- `086a5a82` Anslutningar: modeller hämtas bara från leverantörens egen adress
- `cda39842` Sandlådan: inloggningar i verktygsmappar hålls stängda
- `d9904e3f` Tool Engine: skydd håller för länkade inloggningar, kolon i namn och stängda mappar
- `febe8ae2` Molnet: en sparpunkt innehåller bara körningens egna filer

## [666](https://github.com/0rqestra/0rqestra/pull/666) `claude/prestanda-agent` (bas `claude/sakerhet-hardning`, +366 / -50)

- `b7adca47` Sökning i stora projekt: hittar allt, och låser inte fönstret
- `25b8098b` Agenternas read_file: hela rader, och vilken rad som kommer härnäst
- `b0daee7c` Teamet: projekt med fler än 200 filer nekas inte längre filer som finns
- `ee27e6db` Planeraren: fillistan i prompten skriver varje mapp en gång

## [667](https://github.com/0rqestra/0rqestra/pull/667) `claude/ko-reservagent` (bas `claude/korningar-aterupptagning`, +204 / -11)

- `56cf661d` Körningen: en uppgift väntar i kön på en upptagen reservagent

## [668](https://github.com/0rqestra/0rqestra/pull/668) `claude/slutkontroll` (bas `claude/ko-reservagent`, +326 / -34)

- `abdc686e` Körningen: slutkontrollen körs även om appen stängdes före den
- `ad8c6214` Körningen: ett godkännande gäller bara filen som granskades

## [669](https://github.com/0rqestra/0rqestra/pull/669) `claude/teams-ateranslutning` (bas `main`, +124 / -5)

- `6c9f75a2` Teams: det som ändrades medan anslutningen var nere läses in direkt

## [670](https://github.com/0rqestra/0rqestra/pull/670) `claude/molnkorning-radering` (bas `main`, +268 / -22)

- `78bb515b` Molnkörning: filer som aldrig sparas tillbaka tas inte bort ur projektet
- `c052657b` Molnkörning: länkar och stängda mappar räknas inte som borttagna filer
- `b679f6b2` Molnkörning: en omstart glömmer inte vilka filer som doldes av länkar

## [671](https://github.com/0rqestra/0rqestra/pull/671) `claude/molnkorning-filer` (bas `claude/sakerhet-hardning`, +731 / -68)

- `e0f308e2` Chatten: Read aloud läser upp ett svar, och Remembered öppnar minnet
- `3f5cc7da` Merge remote-tracking branch 'origin/claude/forgrena-chatt' into claude/las-upp
- `7d01258f` Grenen: senaste main inslagen
- `6db1d39e` Grenen: senaste main inslagen
- `0549199d` Hosting: en fil som inte går att läsa stoppar publiceringen i stället för att hoppas över
- `13f60be1` Molnkörning: en ny konflikt skriver inte över den förra kopian
- `9416476a` Molnkörning: en fil som inte går att läsa stoppar starten i stället för att hoppas över
- `78b41664` Molnkörning: en fil som inte går att läsa skrivs inte över när arbetet sparas
- `ec2ce381` Merge pull request #653 from 0rqestra/claude/las-upp
- `78bb515b` Molnkörning: filer som aldrig sparas tillbaka tas inte bort ur projektet
- `c052657b` Molnkörning: länkar och stängda mappar räknas inte som borttagna filer
- `0f910ff1` Molnkörning: raderingsfixarna från main förs in i molnstacken
- `b679f6b2` Molnkörning: en omstart glömmer inte vilka filer som doldes av länkar
- `4adfa61c` Molnkörning: omstartsfixen från split/moln-radering förs in i molnstacken

## [672](https://github.com/0rqestra/0rqestra/pull/672) `claude/molnkorning-skrivskydd` (bas `claude/molnkorning-filer`, +344 / -39)

- `a87244da` Molnkörning: en fil som ändras medan arbetet sparas skrivs inte över
- `a13ef433` Molnkörning: en markering för borttagning gäller inte ett nyare innehåll
- `8b88f74b` Molnkörning: omstartsfixen förs in i grenen med det villkorade skrivskyddet

## [673](https://github.com/0rqestra/0rqestra/pull/673) `claude/synk-gitnamn` (bas `claude/livevy-publicering`, +255 / -20)

- `53e32c58` Synk: gits egna data tas inte emot under något namn
- `17721369` Arbetsytans server: en äldre fil med ett namn som nu nekas går att ta bort

## [674](https://github.com/0rqestra/0rqestra/pull/674) `claude/synk-verktygsval` (bas `claude/synk-gitnamn`, +439 / -26)

- `91c2fc75` Synk: kollegors verktygsinställningar kräver ett godkännande
- `3a4f0996` Synk: en återställd fil skickas även när en kollegas ändring väntade

## [675](https://github.com/0rqestra/0rqestra/pull/675) `claude/auto-aterupptagning` (bas `claude/slutkontroll`, +453 / -19)

- `4e000087` Körningen: fortsätter av sig själv när abonnemangets gräns nollställts
- `aeb59bc4` Körningen: automatisk fortsättning behåller sin anropsgräns efter omstart
- `65aa86c8` Gränssnittsbygget: autoResume på en egen rad

## [676](https://github.com/0rqestra/0rqestra/pull/676) `claude/lagring-kvot-moln` (bas `claude/dela-bas-lagring`, +124 / -44)

- `c6d1a0bf` Lagringen: fem små filer skrivs helt eller inte alls
- `ba0ee54d` Lagringen: en misslyckad skrivning av anslutningar ändrar inte vad appen visar

## [677](https://github.com/0rqestra/0rqestra/pull/677) `claude/beroenden-eslint` (bas `main`, +123 / -83)

- `bfe7a4f7` Beroenden: eslint och typescript-eslint uppdaterade för kända sårbarheter

## [678](https://github.com/0rqestra/0rqestra/pull/678) `claude/sakerhet-filverktyg` (bas `claude/sakerhet-hardning`, +169 / -34)

- `650e2321` GitHub-förmedlaren: namnreglerna gäller oavsett stavning
- `c9b40876` Biblioteket: samma regler för gömda mappar oavsett stavning och länk
- `4100e3e1` Filverktygen: skriv och ta bort i den mapp som kontrollerades

## [679](https://github.com/0rqestra/0rqestra/pull/679) `claude/git-anrop` (bas `main`, +228 / -19)

- `04c48dd8` Git: appens egna anrop stannar i projektets repo

## [680](https://github.com/0rqestra/0rqestra/pull/680) `claude/sandlada-git` (bas `claude/sakerhet-filverktyg`, +1127 / -41)

- `d3812926` Sandlådan: git-krokar och programinställningar i .git återställs efter kommandon
- `a89a205f` Git: appens egna anrop stannar i projektets repo
- `c47f03ff` Sandlådan: återställningen gäller även inre repon och samtidiga kommandon
- `ea85acc1` Sandlådan: testet för .git kan köra på Windows
- `0422d6ab` Sandlådan: testet för en submoduls .git kan köra på Windows

## [681](https://github.com/0rqestra/0rqestra/pull/681) `claude/hemligheter` (bas `claude/sandlada-git`, +275 / -16)

- `aff87684` Agenternas kommandon: hemligheter känns igen på värdet och döljs i utskriften
- `dd1039a0` Agenternas kommandon: vanliga inställningar räknas inte som hemligheter
- `02cc8717` Merge branch 'split/sandlada-git' into HEAD
- `c73bf9b9` Merge branch 'split/sandlada-git' into HEAD

## [682](https://github.com/0rqestra/0rqestra/pull/682) `claude/godkannande` (bas `claude/hemligheter`, +79 / -10)

- `10f22467` Förhandsvisning: godkännandet av en datorapp gäller skriptets innehåll
- `cab23cb4` Förhandsvisning: godkännandet av en datorapp gäller alla skript i package.json
- `f1c72715` Merge branch 'split/hemligheter' into HEAD
- `a7b954b3` Merge branch 'split/hemligheter' into HEAD

## [683](https://github.com/0rqestra/0rqestra/pull/683) `claude/synk-massradering` (bas `claude/synk-verktygsval`, +627 / -28)

- `9f201609` Synk: många borttagningar på en gång väntar på en bekräftelse
- `fbabec4d` Synk: en låst fil glöms inte bort, och egna verktygsval läggs tillbaka utan fråga
- `ca5efa47` Synk: egna osända ändringar blir ingen konflikt när borttagna filer behålls

## [684](https://github.com/0rqestra/0rqestra/pull/684) `claude/publicering-filnamn` (bas `claude/livevy-publicering`, +138 / -7)

- `7b0fa305` Publicering: ett filnamn som inte går att publicera hålls undan, resten går igenom
- `e43cb424` Publicering: inga borttagningar skickas medan ett filnamn hålls undan

## [685](https://github.com/0rqestra/0rqestra/pull/685) `claude/prestanda-resursindex` (bas `claude/synk-massradering`, +184 / -36)

- `986007eb` Resursindexet: den första sökningen i ett stort projekt låser inte appen
- `777ea291` Synk: omdöpta filer hittas utan att varje fil jämförs med alla andra

## [686](https://github.com/0rqestra/0rqestra/pull/686) `claude/slutkontroll-hela-projektet` (bas `claude/auto-aterupptagning`, +402 / -46)

- `b343082f` Körningen: slutkontrollerna läser hela projektet eller säger vad de inte läste
- `6a6944fb` Körningen: testerna räknas inte som godkända när bara en del har körts

## [689](https://github.com/0rqestra/0rqestra/pull/689) `claude/webblasarprov-felorsak` (bas `main`, +14 / -2)

- `ff6515a1` Hosting: webbläsarprovet säger varför körningen misslyckades
