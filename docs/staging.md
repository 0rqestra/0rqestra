# Privat staging

Staging är en privat kopia av webbappen på `staging.orqestra.se`. Där provas uppdateringar innan de når `app.orqestra.se`.
Den nås bara av Philip och Edwin.

## Nu: tillfälligt mot Commercial (beslut 16 dec)

Staging får tillfälligt använda Commercial (`pcvfhmoedimxzpvsybkh`) som backend, **bara så länge alla villkor nedan
gäller**. Om ett villkor inte längre gäller stängs staging av, det vill säga `staging.orqestra.se` tas bort ur Caddy, tills
den har en egen backend.

| Villkor | Hur det upprätthålls |
|---|---|
| Bara Philip och Edwin når staging | Cloudflare Access framför `staging.orqestra.se` med bara deras e-postadresser. Inget annat sätt in |
| Bara testkonton loggar in på staging | Särskilda testkonton med en egen adress per person, till exempel `philip+staging@…`. Riktiga kundkonton används aldrig på staging |
| Bara testdata | Testkontona skapar egna testprojekt. De bjuds aldrig in till kunders projekt, och kunder bjuds aldrig in till testprojekt |
| Bara testbetalningar | Stripe i Commercial är i **testläge**. Innan Stripe går över till Live mode måste staging ha en egen backend. Live-nycklar får aldrig finnas där staging når dem |
| Ingen AI på kunders bekostnad | Testkontona har egna krediter. AI under tester räknas mot taket på 5 USD |
| Ingen administration av kunder från staging | Adminpanelen på staging används bara för testkonton |
| Samma kod som ska till produktion | Staging bygger från en gren eller tagg. Den kör aldrig migreringar mot Commercial på egen hand. Migreringar körs enligt [driftsattning.md](https://github.com/SEASTICK/0rqestra-ops/blob/main/docs/driftsattning.md), efter Philips godkännande |

Begränsning: Commercial skiljer inte själv på test- och kundkonton. Isoleringen bygger på villkoren ovan, inte på en
spärr i databasen. Därför är lösningen tillfällig.

## Sedan: egen backend

På längre sikt får staging ett eget Supabase-projekt med samma migreringar och Stripe i testläge, helt skilt från
kunderna.
- Det är en ny betald resurs, så den kräver Philips godkännande innan den skapas. Ett extra projekt i samma
  organisation kostar enligt Supabases prislista för compute.
- Dev (`wlwspolislzdkdqukdfd`) används inte som staging, eftersom Dev inte får ändras.
