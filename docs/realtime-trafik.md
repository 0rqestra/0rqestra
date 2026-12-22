# Realtime-trafik: slingan i december 2026 och skydden mot nästa

## Vad som hände

Mellan den 5 och 15 december 2026 skickade Dev-projektet omkring 6,6 miljoner Realtime-meddelanden, upp till 2 miljoner per dag. Supabase-organisationen gick över Realtime-kvoten med 133 %. Commercial stod för bara 17 000 av meddelandena.

Orsaken var en slinga i skrivbordsappen:

1. En arbetsyta som synkats till en ny version meddelade teamet med posten `workspace.version` (`append_work_event`).
2. Posten hamnar i samma ordnade logg som filändringarna. Därför höjer den själv versionen och skickar `workspace_changed` till alla medlemmar som är online.
3. Broadcasten startar ett nytt synkvarv, som når en ny version och meddelar den. Sedan börjar det om från steg 1.

Varje dator som hade ett delat projekt öppet drev slingan, även när ingen arbetade. Rättningen finns i PR 161 (`announceVersion` i `apps/desktop/src/main/teams/teams-service.ts`). Den meddelar versionen bara första gången och efter ett synkvarv som faktiskt flyttade filer.

## Mätning med två riktiga klienter

Mätningen gjordes med två riktiga skrivbordsappar mot Commercial, med testkontona A och B. De var vänner och arbetade i ett delat projekt med molnarbetsyta. Båda hade projektet öppet utan att göra något i 5 minuter (`tools/e2e/run.sh soak`). `tools/e2e/traffic-observer.mjs` räknade under 4 av minuterna hur många poster arbetsytans logg fick. Varje post är en skrivning i databasen och en broadcast till alla medlemmar som är online.

| Bygge | Poster på 4 minuter | Per minut | Slag |
|---|---|---|---|
| Före (main före PR 161) | 1 386 | 259, 398, 408 | bara `workspace.version` |
| Efter (PR 161 och skydden nedan) | 0 | 0, 0, 0, 0 | – |
| PR 163 (utkorg per konto och projekt), 16 dec, servern fortfarande utan trafikskydd | 4 på 6 minuter | 4, 0, 0, 0, 0 | 3 `workspace.version`, 1 `file.put`, alla vid start |

Samma dag, 16 dec, gav scenariofasen med två klienter byggda från PR 163 mot Commercial 20/20 godkända kontroller. Den omfattar avbrott och återanslutning, missat meddelande exakt en gång och samtidiga ändringar.

Före rättningen skrev två lediga klienter alltså omkring 24 000 poster i timmen. Med en sändare och två mottagare blir det omkring 72 000 Realtime-meddelanden i timmen. Det stämmer med de cirka 140 000 i timmen som Supabase visade för Dev.

Efter rättningen gör en ledig klient omkring 8–20 REST-anrop per minut. De är skyddsnätets avläsningar: vänner och inbjudningar, en gång i minuten, och arbetsytans ändringslogg, två gånger i minuten. Inget av detta skriver till databasen eller ger några broadcasts.

## Skydd

Skydden ligger i `apps/desktop/src/main/teams/traffic-guard.ts`. Inget av dem ändrar vad användaren ser vid normal användning.

| Skydd | Var | Vad det gör |
|---|---|---|
| Mätare | Varje anrop i `supabase-api.ts` och varje broadcast i `presence.ts` | Räknar per slag den senaste minuten. Om ett slag går långt över normal nivå skrivs en gång per tio minuter `[traffic] abnormal: <slag> N/min` i huvudloggen |
| Sammanslagning | Uppdateringar som en broadcast startar (`presence.ts`) | Den första uppdateringen körs direkt. Fler för samma sak inom 1 sekund blir en enda uppdatering när sekunden har gått. Om ett slag ser onormalt ut blir intervallet 15 sekunder, så att en slinga via servern bromsas till ett droppande |
| Frekvensbegränsning | Arbetsloggens utkorg (`work-log.ts`) | Högst 60 poster i minuten per projekt. Fler väntar till nästa minut, och ingenting kastas |
| Deduplicering | Arbetsloggens utkorg | Stabila operations-id som förut. Dessutom ersätts en äldre arbetsyteversion som väntar av den nyaste |
| Mindre avläsning | Skyddsnätet i `teams-ipc.ts` | Medan Realtime är anslutet läses teamen var tredje minut i stället för varje minut, och vänner var 60:e sekund i stället för var 20:e. Utan anslutning är det som förut |

`ORQ_TRAFFIC_LOG=1` skriver dessutom en sammanfattning per minut i huvudloggen. Den användes för mätningen ovan.

## Övervakning

- **I appen:** sök efter `[traffic] abnormal` i huvudloggen.
- **I Supabase:** gå till Observability → Realtime → Reports och titta på Broadcast Events per timme. Organisationens Usage visar Realtime Messages per projekt. Ett ledigt projekt ska ligga nära 0 broadcasts.
- **I databasen:** `select * from private.traffic_report(60);` i SQL-editorn visar de senaste 60 minuterna per projekt, användare och typ: hur mycket som släpptes igenom (`allowed`) och hur mycket som stoppades (`dropped`). Allt som har `dropped > 0` är onormalt.

## Skydd på servern

Migreringen `supabase/migrations/20261217100000_traffic_guard.sql` stoppar även gamla och felaktiga klienter. Den är testad mot en lokal PostgreSQL 16 med alla migreringar (`apps/desktop/src/main/teams/traffic-guard.pg.test.ts` och `supabase/tests/local/*.local.mjs`). Den körs mot Commercial först när Philip har godkänt den, och mot Dev bara med separat tillstånd.

| Skydd | Gräns | Vad klienten märker |
|---|---|---|
| `workspace.version` skickar ingen broadcast | – | Inget. Ingen behöver hämta filer för att någon annan nått en version. Detta bryter slingan från december även i gamla klienter. |
| En versionspost per medlem och projekt | var 15:e sekund | Svaret säger att posten inte sparades (`ok: false`, `stored: false`, `throttled: true`, `retry_after_ms`). Klienten behåller sin senaste version och skickar den igen efter väntetiden. |
| Kritiska arbetsposter per medlem och projekt: avslutade, misslyckade, blockerade eller stoppade uppgifter och körningar, granskningsresultat och agentstatus | 600 per minut | Över gränsen ger servern felet `rate_limited`, aldrig ett lyckat svar. Alla klienter, även gamla, behåller då posten och skickar den igen. Samma operations-id sparas en gång, så nya försök ger inga dubbletter. |
| Löpande förlopp (`task.progress` som inte är slutstatus) per medlem och projekt | 120 per minut | Svaret säger att posten inte sparades, med `retry_after_ms`. Klienten behåller bara det senaste förloppet per uppgift och skickar det igen. |
| Broadcasts `workspace_changed` och `member_tree_changed` per projekt | 120 per minut och typ | Inget i normal användning. Över gränsen skickas ingen broadcast, men ändringen finns i loggen. Klienternas återkommande kontroll, som körs varje till var tredje minut, läser också varje delat projekts arbetslogg, så ingenting fastnar. |

Taken gäller per medlem. En användare med många aktiva agenter påverkar alltså inte en annan användares poster.

### Klientens utkorg (`work-log.ts`)

- **Kritiska poster kastas aldrig av platsskäl.** Bara löpande förlopp och versionsposter kan ge vika när utkorgen har fler än 200 poster. Det enda yttre taket är ett minnesskydd på 20 000 kritiska poster per konto och projekt. Ett projekt kan alltså inte tränga undan ett annat projekts poster.
- **Ingenting försvinner tyst vid minnesskyddet.** Om taket nås ges de äldsta kritiska posterna i just det projektet upp. Antalet räknas, sparas på disk och visas i projektets Team-vy ("N updates about finished work … were not shared"). Taket motsvarar mer än en halvtimme med serverns högsta takt utan att något kommer fram.
- **Varje post hör till ett konto och en miljö.** Posten märks med backendens värdnamn och användarens id när den skapas. Den skickas bara när samma konto är inloggat mot samma backend. Efter utloggning eller kontobyte väntar den, och skickas först när det kontot loggar in igen. Dev och Commercial är olika ägare även för samma användare. En post på disk utan ägare skickas aldrig.
- **Ett projekt som väntar blockerar inte andra.** Poster skickas i ordning per konto och projekt. Om ett projekt måste vänta, på servern, den egna takten eller efter ett fel, fortsätter de andra projekten.
- **Löpande förlopp slås ihop**, så att bara det senaste per uppgift väntar. Det gäller också versionsposter (senaste per projekt).
- **Utkorgen sparas på disk** (`teams/work-outbox.json`), så poster som väntar överlever en omstart eller en krasch.
- **Nya försök startar av sig själva.** Klienten väntar den tid servern anger, eller en växande paus på 2–60 sekunder efter ett nätfel. Den väntar alltså inte på nästa händelse.
- Klienten skickar högst 60 poster per minut och projekt (`RateGate`). Det ligger under serverns tak, så taket nås bara av felaktiga eller mycket ovanliga klienter, till exempel samma konto på flera datorer samtidigt.

Den snabba kanalen (Live Event Server, `live-work.ts`) visar samma arbete direkt men glömmer det. Det är arbetsloggen ovan som är den varaktiga vägen, och det är där ingenting får försvinna.

Filändringar, versionsnummer, reservationer och behörigheter fungerar som tidigare. Räknarna ligger i `private.traffic_counts`, som ingen klient kan läsa. Rader äldre än 7 dagar rensas bort.

Simuleringen av en gammal klients slinga (40 meddelanden i rad om version) ger 0 broadcasts och 1 lagrad post i stället för 40 poster och 40 broadcasts till varje mottagare.

Tester: `traffic-guard.pg.test.ts` har 8 fall mot riktig PostgreSQL 16. De visar bland annat att en kritisk post över taket ger `rate_limited` och sparas exakt en gång vid nytt försök, och att en medlems tak inte påverkar en annan medlem. `work-outbox.test.ts` har 11 fall: en post som inte sparats skickas igen, nätfel försöks igen, 300 kritiska poster vid hög last försvinner inte, förlopp slås ihop, utkorgen överlever en omstart, poster skickas bara under sitt eget konto och sin egen backend, ett väntande projekt blockerar inte andra, och vid minnesskyddet räknas och visas varje uppgiven post.

**Återställning.** `supabase/deploy/rollback-commercial-20261217100000_traffic_guard.sql` tar bort trafikskyddet och återställer exakt de tidigare funktionerna i en transaktion. Inga rader i `workspace_events` rörs. `supabase/tests/local/traffic-guard-rollback.local.mjs` visar mot PostgreSQL 16 tre saker: att schemat efter återställningen är identiskt med schemat före migreringen (funktioner, tabeller, policyer, triggers och behörigheter), att raden i migreringshistoriken försvinner, och att migreringen kan köras igen.

**Med riktiga klienter.** `traffic-guard.live.test.ts` kör samma klientkod som appen med två testkonton i ett testprojekt. Den hoppas över i CI. Före migreringen mot Commercial, 16 dec, gick 2 av 5 igenom: samtidiga medlemmar och kontoisoleringen. De tre som kräver serverskyddet föll, som väntat.

En känd begränsning: när servern ger `rate_limited` rullas transaktionen tillbaka. Därför räknas just den stoppade kritiska posten inte i `private.traffic_counts`. Den syns i stället i Supabases API-loggar som fel 400 med `rate_limited`.

## Samordning med förslaget 20261216090000

Edwins förslag `supabase/proposed/20261216090000_stop_workspace_log_loop.sql` skrevs före trafikskyddet och skriver om
samma funktioner. Körs det efter skyddet försvinner skyddet. Det ersätts av
`supabase/proposed/20261218100000_work_log_cleanup.sql`, och den gamla filen ligger kvar oförändrad som historik.

| Förslagets punkt | Beslut | Varför |
|---|---|---|
| `workspace_changed` bara för filer, `work_changed` högst var 5:e sekund för loggposter | Inte med nu | Ingen klient på main lyssnar på `work_changed`, så alla appar skulle se arbetsloggen först vid nästa avläsning. En throttling som bara släpper den första signalen i fönstret gör också att den sista posten väntar. Skyddet stoppar redan slingan och har ett tak på 120 broadcasts per projekt och minut. Kan tas upp i två steg: först en klient som lyssnar, sedan servern med en avslutande signal |
| Högst 30 loggposter per minut, svaret `ok: true` | Nej | Tyst förlust. Skyddet svarar `stored: false` med `retry_after_ms` för löpande förlopp (120 per minut) och felet `rate_limited` för kritiska poster (600 per minut), så att ingenting försvinner utan att klienten vet det |
| En `workspace.version` per användare och 60 sekunder | Täcks | Skyddet har 15 sekunder och svarar `stored: false`, så klienten skickar sin senaste version igen |
| Rensning efter 7 dagar | Med, men bara för poster som får försvinna | `workspace.version` och löpande `task.progress`. Filposter och kritiska poster (avslutade uppgifter, granskningar, agentstatus) sparas som förut i 30 dagar |

Det nya förslaget är skyddets `private.append_workspace_event` ordagrant, med ett villkor tillagt i rensningen.
Det är provat lokalt på PostgreSQL 16 ovanpå alla migreringar i Commercials ordning: rensningen
(`supabase/tests/local/work-log-cleanup.local.mjs`, 6/6) och alla 97 PostgreSQL-tester med förslaget pålagt
(`PG_PROPOSED=20261218100000_work_log_cleanup.sql`). Det är inte kört i någon databas.

`tools/traffic-guard/guard.test.mjs` körs i CI och läser varje SQL-fil i `migrations/`, `deploy/` och `proposed/`.
Den fäller bygget om en fil definierar om `append_work_event`, `append_workspace_event` eller
`announce_member_tree_change` utan skyddets delar, gör det med en tidsstämpel före skyddet, ändrar skyddets
hjälpfunktioner, eller om det gamla förslaget flyttas ut ur `proposed/`.

## Kvar

Klienter som redan är installerade och har den gamla koden fortsätter att anropa servern tills de uppdateras eller stängs. När migreringen har körts blir anropen nästan gratis: inga broadcasts och ingen ny post.
