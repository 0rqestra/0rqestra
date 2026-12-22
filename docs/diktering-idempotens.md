# Diktering: beständig begäransidentitet och återhämtning

CODE-VOICE-IDEMPOTENCY-02. Kod och migration för Commercial, inte installerad eller aktiverad i drift.
Diktering är fortsatt avstängd som standard. Denna PR ger inget tillstånd till migrering, croninstallation,
gatewaydriftsättning, aktivering eller provideranrop. Dev och Tentify är orörda.

## Kontrakt

Inspelningen får en slumpad requestId före första sändningen. Samma inspelning behåller identiteten vid Retry
och samtidig sändning. Ny inspelning får en ny identitet. IPC validerar identiteten; gatewayn använder det
autentiserade kontot, aldrig ett user_id från requestbody. Konto + requestId är unik i serverregistret.
En SHA-256-digest binder identiteten till ljud, format, språk, projekt och molnkörning. Ändrad nyttolast ger 409.

SQL-reservation och claim sker atomärt. Endast ägaren får markera begäran som skickad, innan det enda
provideranropet. Alla andra anrop får väntestatus eller ett tidigare bekräftat svar. Ingen processlokal cache
eller fallback kan öppna en andra providerbegäran. En redan inställd/nyligen avbruten signal hanteras före sändning.

Avräkning och sparat svar bekräftas i samma SQL-transaktion. Ett tappat ACK kan återförsökas utan ny debitering.
Ett kort databasfel återförsöks tre gånger. Ett bestående fel ger 503, aldrig en obekräftad HTTP 200.
Reservationen är då knuten till en beständig begäran och återhämtas utan ny klientanslutning eller ljudsändning.

Providerförsöket har 60 sekunders hård signalgräns; ägarleasen är två minuter. En osäker gammal skickad begäran
skickas aldrig igen. Återhämtning avslutar den som unknown, med konservativt uppskattad providerkostnad och
noll användardebitering. En oskickad begäran avslutas kostnadsfritt. Resultatet blir ett terminalt fel där personen
får spela in igen. Det kan inte garantera ett användbart transkript efter en permanent databasförlust.

## Migrationen och aktiveringsvillkor

**22 dec:** kandidaten är nu en riktig migration,
[supabase/migrations/20261222210000_voice_request_idempotency.sql](../supabase/migrations/20261222210000_voice_request_idempotency.sql).
Den är deklarerad endast för Commercial i `migration-environments.json` och har ett färdigt klistra-in-block,
[supabase/deploy/commercial-20261222210000_voice_request_idempotency.sql](../supabase/deploy/commercial-20261222210000_voice_request_idempotency.sql).
**Den är inte körd någonstans.** Att den finns på main tillämpar ingenting. Philip kör den i Commercial, med Chrome,
först efter eget godkännande och efter att pg_cron är påslaget där (avläst 22 dec: av, 1.6.4 finns).

Ordning i Commercial: (1) slå på pg_cron under Database → Extensions, (2) klistra in blocket och kör det,
(3) kontrollera att `cron.job` har `orqestra-voice-recovery` och att det körs varje minut, (4) först därefter
kan diktering slås på, som ett separat beslut.

Migrationen installerar service-role-RPC:er och registrerar cronjobbet orqestra-voice-recovery om pg_cron redan
är installerat. Saknas tillägget skrivs en notice; diktering får då inte aktiveras. Lokal PostgreSQL saknar tillägget:
testerna anropar samma underhållsfunktion direkt. Verklig schemaläggning är alltså inte driftverifierad här.

Underhållet körs varje minut, högst 100 gamla begäranden för det äldsta kontot per transaktion. Detta bevarar
låsordningen utan att hålla konto A:s projektbudgetlås medan konto B väntas in. Gamla klienters Retry kan också
återhämta den egna begäran efter leasen. Kontrollera efter godkänd installation:

- aktivt jobb med rätt namn, minutintervall och senaste lyckade körningar;
- inga gamla reserved/sent-rader som fortsätter ligga kvar efter upprepade underhållsvarv;
- inga kvarvarande transkriptsvar efter cachegränsen och genomfört underhåll;
- anon/authenticated saknar åtkomst till tabellen och samtliga fyra RPC:er;
- klient/gateway/version, WAV-gränser, providerstöd och budgetar är godkända innan aktivering.

Ljud lagras eller loggas inte. Bekräftade transkriptsvar cachas privat med 24 timmars giltighet för tappade svar;
efter utgång nekas återspelning med 410 och schemalagt underhåll rensar svarstexten. Identitet/digest och
holdreferens behålls som tombstones: om de raderas skulle en gammal Retry kunna bli en ny providerbegäran.
Providerns egen datahantering är ett separat aktiveringsvillkor.

Vid återställning: stäng först av diktering, återhämta öppna begäranden och kontrollera holds/usage. Behåll
identitetsregistret och bokföringen. Återgå aldrig till den gamla odeduplicerade endpointen med diktering aktiv.
Stoppa inte underhållsjobbet med öppna begäranden eller cachetext som ännu inte rensats.

## Lokal verifiering

Vanlig CI kör protokoll- och klientregressionerna utan nätverk. Den riktiga SQL-sviten är lokal och explicit:
ställ ORQESTRA_VOICE_PG_DOCKER till en egen isolerad testcontainer, eller använd befintlig PG_BIN-harness.
Testet skapar och tar bort en egen syntetisk databas, laddar alla migreringar i ordning, där dikteringsmigrationen ingår.
Det verifierar samtidighet, tappat svar, annan nyttolast/konto, temporärt och permanent avräkningsfel,
tappat ACK, avbrott, återhämtning utan klient, cacheutgång och behörigheter. Inga betalda provideranrop görs.
