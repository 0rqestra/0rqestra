# Dev-hosting: ett isolerat testprojekt för en riktig deploy

Status: **förslag och körordning** (2026-12-23, Edwin). Inget av det här är körts på maskinen. Det som står som provat är provat på en dator mot riktiga processer, riktiga sockets och en riktig gateway (länkade tester), inte i en container på `orqestra-worker-1`.
**Beslut:** ingen publik port öppnas, ingenting provas mot Commercial, databasbrytaren slås på först efter uttryckligt ja och bara för testet. **Förslag:** ordningen och namnen nedan.

## Vad testet visar, och vad det inte visar

Ett riktigt projekt (`tools/hosting-acceptance/fixtures/probe`, en prob som bara försöker saker och rapporterar om de blockerades) går hela vägen: arbetsrummets filer, deploy-begäran, bygge, container, gateway, Dev:s proxy på loopbacken, åtkomstkontroll, WebSocket, Server-Sent Events, isolering, resursgränser, återställning, återkallad länk och städning.

| Del | Hur den kontrolleras | Verktyg |
|---|---|---|
| Deploy från arbetsrummet (riktig kö, riktiga filer, SHA-256) | statusen går Queued, Building, Starting, Running; bygglogg säger `Files from workspace version N` | databasen och raden i appen |
| Åtkomstkontroll | ingen länk nekas, fel länk nekas, ägarens länk ger en cookie, en förfalskad cookie nekas, WebSocket utan länk nekas | `real-check.mjs --phase open` |
| WebSocket och SSE genom proxy och gateway | ekot kommer tillbaka; fem händelser anländer | samma |
| Cookies | projektets egen cookie går igenom, en som försöker gälla hela domänen får sin `Domain` borttagen | samma |
| Isolering inifrån containern | metadataadressen, privata adresser, internet (adress och namn), maskinens portar (SSH, docker, proxy, spegel, gateway), inga capabilities, inte root, ingen docker-socket, inga maskininställningar, skrivskyddat, inga inställningar i miljön, inga grannar | samma, `/isolation`, `/neighbours`, `/env-names` |
| Resursgränser | 1500 processer, 1500 MB på disk och 3000 MB minne stoppas av containerns gränser och projektet kommer tillbaka | `--phase limits` |
| Återkallad åtkomst | länken och cookien den gav slutar fungera | `--phase revoked` |
| Städning | efter testet finns inget kvar av projektet: inga containrar, nätverk, brandväggsregler eller mappar | `apps/cloud/deploy/hosting-leftovers.sh` |

**Visar inte:** åtkomst för *medlemmar* (den går genom funktionen `hosting-open`, som inte är driftsatt; testet använder ägarens länk), något utifrån (allt görs från maskinen själv mot `127.0.0.1:8832`; ingen publik adress finns), flera nätverk eller flera användare, eller att Docker-bilden går att hämta i en annan miljö. Isoleringssvaren är bara rätta i en container: körda som vanlig process (`--local`) visas de och krävs inte.

## Villkor: stopp om något av det här inte stämmer

1. **Releasen som körs har rättningen i gatewayen och städningen av raderade projekt, och är verifierad.** Gatewayfelet (workerns interna namn skickades till databasen, så varje besökare nekades) är rättat i `dev-20261223-b4424f7`, och den städar också raderade projekt. `bash install-dev-release.sh status` ska visa
   `f51f2141103f1766d89b067a29ca687688c822b947f97d9f56e0516dfb3cf8e5` (tabellen i `docs/hosting-dev-worker-registrering.md` säger vilka releaser som finns och vilken som inte ska installeras). En release utan städningen skulle lämna det här testprojektets containrar, nätverk och filer kvar.
2. `bash verify-hosting.sh --before-start` och `--check-auth` har passerat, tjänsten och Dev:s Caddy är startade och `--after-start` har passerat.
3. Commercial är oförändrad: `Deploy cloud worker` med åtgärden `status` visar samma release som före, och `verify-hosting.sh` visar att inga nya portar öppnats.
4. **Databasbrytaren är fortfarande av** tills någon har sagt ja till att slå på den för det här testet.

## Körordning

Allt som rör databasen görs av Claude (Dev, syntetiska data); allt på maskinen görs av den som har root. Ingen hemlighet passerar chatten: länkens hemlighet skapas på maskinen och bara dess hash skickas.

1. **Syntetiskt underlag i Dev** (Claude): ett team `tmp hosting realtest` med en byggare som inte är en riktig person, ett delat projekt med ett Cloud-arbetsrum och fixturens två filer (`package.json`, `server.js`), uppladdade genom de riktiga API:erna.
   **Det här steget skapar ett nytt, slumpat engångslösenord** (för den syntetiska byggaren, inte för något riktigt konto och inte för workern): det slumpas lokalt, hålls i en fil som bara ägaren kan läsa, skrivs aldrig ut och raderas efter testet, tillsammans med kontot. Det kräver **Edwins uttryckliga ja**; "generera inga nya lösenord" gäller tills dess. Utan ett inloggat konto går Storage-uppladdningen inte att göra (bara databasens rader går att skapa utan), så det finns ingen väg runt det.
2. **Slå på brytaren för testet** (Claude, efter ja): `update private.hosting_settings set enabled = true, max_pending = 1;` Det är första gången hosting aktiveras. `ORQ_HOSTING_MAX_PROJECTS=1` gäller redan, så ett projekt och en build åt gången.
3. **Be om en deploy** (Claude, som byggaren): `hosting_request_shared(<delat projekt>, '<delat projekt>-<16 hex>', 'deploy')`. Följ `hosting_status` och loggarna (`hosting_logs`): Queued, Building, Starting, Running, och `Files from workspace version N` där N är arbetsrummets version.
4. **Skapa ägarens länk.** På maskinen (hemligheten lämnar den inte):
   ```bash
   export ORQ_TEST_LINK=$(head -c 24 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=\n')
   printf '%s' "$ORQ_TEST_LINK" | sha256sum | cut -d' ' -f1     # det här (hashen) skickas till Claude
   ```
   Claude anropar `hosting_create_link('<projektet>', 60, '\x<hashen>')` som byggaren. Länken gäller en timme.
5. **Åtkomst, realtid, cookies, isolering** (på maskinen, projektets namn står i `hosting_status`/raden i appen):
   ```bash
   node real-check.mjs --host <projektets namn> --phase open --save-cookie /root/dev-worker/realtest.cookie
   ```
   Allt ska passera, också isoleringen i containern (varje rad "blocked: …") och att inga grannar och inga inställningar finns.
6. **Gränser:** `node real-check.mjs --host <namn> --phase limits`. Containern stoppar processerna, disken och minnet; projektet kommer tillbaka av workerns omstart. Bara på testprojektet.
7. **Återkalla:** Claude anropar `hosting_revoke_link(<länkens id, den uuid som `hosting_create_link` svarade med>)`. Sedan: `node real-check.mjs --host <namn> --phase revoked --cookie-file /root/dev-worker/realtest.cookie`: cookien och länken ska sluta fungera inom ungefär en halv minut.
8. **Städa.** Claude: `hosting_request_shared(..., 'stop')` **först** (när brytaren är av nekar databasen också `stop`), sedan tar bort projektets rad i `hosted_projects`: en trigger (`20261223110000`) köar då en städning (`private.hosting_purges`) som workern tar med `hosting_purge_claim` var 15:e sekund och svarar `done` på först när Docker och disken visar att inget är kvar. Claude väntar tills raden är `done`, tar bort resten av det syntetiska underlaget i Dev, **slår av brytaren igen** (`enabled = false`) och kontrollerar att inget annat ändrats (0 testanvändare, workern fortfarande registrerad, ingen länk kvar).
   På maskinen: `bash hosting-leftovers.sh --project <projektets nyckel>` visar vad som finns kvar och skriver ut exakt de kommandon som tar bort det (den kör ingen av dem). Efter att de körts ska `bash hosting-leftovers.sh` ge **"Nothing is left"** och `bash verify-hosting.sh --after-start` passera.
   Ta också bort `realtest.cookie` och `ORQ_TEST_LINK`.
9. **Commercial:** kör `status` i `Deploy cloud worker` igen och jämför: samma release, tjänsten kör, och `verify-hosting.sh` visar att Commercials portar och Caddyfile inte rörts.

## Vad som gör att testet inte skadar något

- Projektet är en dependency-fri Node-fil: inget `npm install`, ingen paketspegel, ingen hemlighet. Probens gränsprov har tak (4096 MB minne, 2000 processer, 2048 MB disk, 5 s CPU) och är gjorda för att containerns egna gränser ska stoppa dem.
- Det skriver inget, skriver aldrig ut ett värde ur miljön (bara namn och antal) och tar bort en testfil direkt om en plats visar sig vara skrivbar.
- `real-check.mjs` skickar bara till loopbacken på maskinen (den vägrar en annan `--base`) och skriver aldrig ut länken eller en cookie.
- Städningen visar och räknar upp, och en människa kör borttagningen; den rör bara det som bär Dev-workerns egen etikett.

## Provat hittills, och hur

- Probens egna svar, WebSocket, SSE, tak och att den inte skriver ut något: `apps/cloud/src/hosting/probe-fixture.test.ts` (tre medvetna fel fångades).
- Hela `real-check.mjs` mot den **riktiga gatewayen** och den riktiga proben som process: `apps/cloud/src/hosting/real-check.test.ts`. Det visade ett fel i mina antaganden: projektet ser *gatewayens* adress i `Host`, och det publika namnet kommer i `X-Forwarded-Host`; kontrollen och proben är rättade.
- `hosting-leftovers.sh` mot falska docker- och iptables-kommandon: `apps/cloud/src/hosting-leftovers.test.ts` (rör inget, nämner aldrig Commercials saker).
- **Inget av detta är körts i en container på maskinen.**

## Fynd under den första riktiga körningen (2026-12-23)

**Verifierat mot riktiga Dev** (Postgres-loggen och en skrivskyddad transaktion på Dev; ingenting ändrades av provet) **och mot den riktiga workern** (den tog begäran och körde bygget). Inte provat: att projektet startar i en container, för det nådde körningen aldrig.

- **Deployen begärdes 09:45:02 UTC** av den syntetiska byggaren (steg 3). Dev-workern tog begäran, hämtade filerna och körde `npm install` (4 s), men startade inte projektet. Den skrev: *"The project's secrets could not be read, so it was not started. Try again."*
- **Orsak:** `public.hosting_secrets_for_project` (20261222120000) var deklarerad `STABLE`, och PostgREST kör en `STABLE`-funktion i en skrivskyddad transaktion. Funktionen börjar med workerns kontroll (`private.cloud_worker_check`), som sedan 20261222150000 skriver att workern är sedd (en `UPDATE`). Postgres-loggen 09:45:12: *"cannot execute UPDATE in a read-only transaction"*. Samma anrop i en skrivskyddad transaktion på Dev ger felet, med funktionen som anropare. **Varje deploy på Dev slutade alltså här**, för projektets hemligheter läses vid varje start, även när projektet inte har några.
- **Varför inget test såg det:** alla pg-tester anropade funktionen från `psql`, som är skrivande. De lokala testerna visade vad rollen får göra, inte vilket transaktionsläge API:et väljer. Provet fanns inte förrän en riktig worker gjorde anropet.
- **Rättning:** `20261223130000_hosting_secrets_volatile.sql` (bara deklarationen ändras till `VOLATILE`; kroppen och vem som får köra den är desamma), med återtagning. Nya tester i `dev-hosting-worker.pg.test.ts` anropar varje workerfunktion i det läge PostgREST väljer för dess deklaration, visar felet med den gamla deklarationen och att ingen funktion en worker kan köra är skrivskyddad men skriver. Med den gamla deklarationen faller tre av dem med exakt felet från Dev.
- **Min egen miss i körningen, ingen systemfel:** mitt uppföljningsskript läste kolumnerna `id` och `worker` ur `hosting_requests`, som en person inte har SELECT på (skrivbordsappen läser bara `action`, `status` och `message`). Det gav cirka 140 felrader i Dev-loggen under åtta minuter ("permission denied for table hosting_requests") innan skriptet gav upp. Det är rättat i skriptet; ingenting i databasen berördes.
