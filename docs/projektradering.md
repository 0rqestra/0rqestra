# Radera, lämna och överlåta ett projekt

Status 2026-12-23: **databasdelen är tillämpad på Supabase Dev, appen och workern med samma ändringar är inte släppta.** Philip och Edwin har
godkänt migrationerna `20261223100000_project_leave_and_transfer.sql` och `20261223110000_project_deletion.sql` för Dev. Commercial är ett eget
beslut och är orört. Vad som är provat, och hur, står sist.

## Vem får göra vad

| | Owner | Editor | Viewer | Agent, Manager, worker |
|---|---|---|---|---|
| Delete Project | Ja, efter tre bekräftelser | Nej | Nej | Nej |
| Transfer Ownership | Ja, till en editor som accepterar | Nej | Nej | Nej |
| Leave Project | Nej, överlåt eller radera först | Ja | Ja | Nej |

Ett delat projekts Owner är ägaren av dess team. Regeln ligger i databasen. Fönstret döljer det man inte får göra, men är inte skyddet:
direkt `DELETE` på `shared_projects` och `teams` är borttaget för alla, så den enda vägen är funktionerna nedan.

## De tre bekräftelserna

1. `project_deletion_begin` öppnar en bekräftelse för ett projekt och en person. Den gäller i tio minuter.
2. `project_deletion_acknowledge` när personen har sett vad som försvinner och kryssat i rutan.
3. `project_deletion_confirm` med projektets exakta namn. Ägarskapet kontrolleras igen, och först nu raderas något.

En bekräftelse fungerar en gång. Den upphör vid Cancel, när tiden går ut och när projektet byter ägare.

## Vad steg 3 gör

Allt i databasen försvinner i **en** transaktion: åtkomst, inbjudningar, uppgifter, reservationer, träd, chatt, historik, loggar, länkar och
hemligheter i Vault. Det SQL inte kan ta bort skrivs först upp som arbete som återstår:

| Vad | Vem tar bort det | Vid fel |
|---|---|---|
| Containrar, nätverk, byggen, projektets mapp och dess väg i gatewayen | Den worker som hade projektet (`hosting_purge_claim`, `hosting_purge_finish`) | Nytt försök allt senare, högst tio. Sedan `cleanup_failed`, och ägaren kan be om nya försök |
| Filer i Storage | Ägarens app, genom Storage API (`project_deletion_files`) | Nytt försök medan appen är igång, och nästa gång den startas |

Tillstånden är `deleting`, `cleanup_pending`, `cleanup_failed` och `deleted`. Ett projekt är `deleted` först när databasen själv har sett att
inget återstår på någon server, i Storage, i Vault eller i en tabell. Då glöms namnet. Id och tider finns kvar, som revision och som stopp
för gamla appar som annars kunde återskapa projektet.

En medlem som var offline får veta det vid nästa anslutning (`deleted_projects`). Projektet tas bort ur sidofältet på den datorn.
**Mappar, filer och GitHub-repot rörs aldrig.** Mappen kan läggas till igen som ett nytt projekt med nytt id.

## Att lämna och att överlåta

Den som lämnar förlorar åtkomst, reservationer, sitt träd, sina biljetter och de hostinglänkar hen skapat. Påbörjade uppgifter går tillbaka
till de andra. Hosting, filer, hemligheter och de andras arbete ändras inte.

Att överlåta är ett erbjudande i sju dagar. Först när mottagaren accepterar byts ägare, i en transaktion. Den tidigare ägaren blir editor.

## Beslut som togs under bygget

Inget av detta stod uttryckligen i uppdraget. Säg till om något ska vara annorlunda.

- Workern får **ingen** rätt att radera i Storage. Därför väntar filstädningen om ägarens app är stängd.
- Teamet försvinner med sitt sista projekt. Har samma team flera projekt gäller Leave och Transfer alla, och fönstret säger det.
- "Stop sharing" är borta. Det raderade det delade projektet direkt, efter en enda bekräftelse.
- "Remove from Orqestra" och "Disconnect" finns kvar och gäller bara den egna datorn.

## Kända begränsningar

- Finns en worker aldrig mer måste en administratör avsluta dess städning. Projektet står som `cleanup_failed` tills dess.
- Filer på en egen arbetsserver (remote workspace) tas inte bort.
- Commercials molnkörningar (`cloud_runs`) och kontosynk (`sync_items`) ingår inte.
- En äldre app kan inte längre radera eller överlåta efter att migrationerna tillämpats. Den får ett fel tills den uppdateras.

## Vad som är provat, och hur

| Vad | Hur | Riktig infrastruktur? |
|---|---|---|
| Behörigheter, tre steg, Leave, Transfer, kö, återförsök, återställning | `project-deletion.pg.test.ts`, `project-leave.pg.test.ts` mot en riktig PostgreSQL | Nej, lokal databas |
| Städning av containrar, nätverk och filer, också under ett pågående bygge och efter en död worker | `docker.real.test.ts` mot riktig Docker | Nej, lokal Docker utan gVisor |
| Fönstren: Project Settings, Danger Zone, tre steg, Leave, Transfer, hostingraden | `tools/lifecycle-window`: två riktiga Electron-fönster med sandlåda | Nej, backend är en lokal ersättare |
| Återställningsskripten: schemat före och efter jämfört objekt för objekt (1 140 stycken, identiskt) | Riktig PostgreSQL med alla migrationer | Nej, lokal databas |
| Dev har exakt det migrationsfilerna säger, och inget annat ändrades | Funktioner, behörigheter, policyer, triggers, villkor och index jämförda med en lokal databas | **Ja, Supabase Dev 2026-12-23** |
| Behörigheter, tre steg, Leave, Transfer, solo- och delat projekt | Tillfälliga testprojekt på Dev med databasens riktiga roller, varje steg i en egen transaktion. Allt är borttaget igen | **Ja, Supabase Dev 2026-12-23**, direkt i databasen |
| Hosting, Vault, filrader, workerns städkö och Leave för den som driftsatte först | Samma, i en transaktion som backades | **Ja, Supabase Dev 2026-12-23**, utan riktig container |
| Anrop utan inloggning nekas | REST över HTTPS | **Ja, Supabase Dev 2026-12-23** |
| Den riktiga workern (`dev-hosting-1`) hämtar ett raderat projekt, städar och svarar, och raderingen blir klar | Tillfälliga testprojekt på Dev 2026-12-23: klart 4,2 sekunder efter tredje steget, och 8,7 sekunder för ett projekt vars deploy hade nekats. Allt är borttaget igen | **Ja, Supabase Dev och Dev-workern**, men projektet hade ingen container |
| Workern tar bort en riktig container, nätverk och filer på servern | **Inte provat.** Kräver ett projekt som har körts där | |
| En inloggad persons radering över HTTPS, och filer genom Storage API | **Inte provat.** Kräver en inloggad testperson | |

Den som laddat upp en fil får själv ta bort just den ur Storage när projektet är borta (regel från `20261203170605`). Andra före detta medlemmar,
utomstående och workern får det inte. Granskningsloggen `hosting_audit` ligger kvar efter en radering, med hemligheters **namn** men aldrig deras värden.
