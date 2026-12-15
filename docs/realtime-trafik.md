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
- **Ett gränsvärde på servern** för `append_work_event`, till exempel ett tak per användare och minut, skulle stoppa även gamla klienter. Det kräver en migrering och därmed Philips godkännande, för Dev separat. Det är inte gjort.

## Kvar

Klienter som redan är installerade och har den gamla koden fortsätter slingan tills de uppdateras eller stängs.
