# Driftsättningslogg

Löpande logg över vad som är gjort enligt [driftsattning.md](driftsattning.md), så att arbetet kan återupptas utan
dubbelarbete. Den som gör ett steg skriver in datum, vad som gjordes och resultatet. Inga nycklar, lösenord eller
personuppgifter här.

## Godkänt av Philip (15 december 2026)

| Vad | Tak |
|---|---|
| DigitalOcean-droplet för workern, 2 vCPU, 4 GB, 80 GB | 24 USD/månad |
| Hemsidan och webbappen på den befintliga dropleten | 0 (om Edwin godkänner och kapaciteten räcker) |
| Förhandsvisningsdomän (`orqestra-sites.se`) | 15 USD/år, även vid förnyelse (se steg 8: Loopias förnyelse ligger över) |
| Huvuddomän (`orqestra.se`) | cirka 10–15 USD/år |
| Cloudflare, Resend | gratisplan |
| Stripe | bara testläge |
| Supabase | befintlig plan |
| AI under driftsättning och tester | 5 USD totalt |

Inga köp görs av Claude. Philip klickar själv på köpknappen efter att ha sett totalpriset och förnyelsepriset.

## Status

| Steg | Status | Datum | Anteckning |
|---|---|---|---|
| Förberedelser | Klart | 14–15 dec | PR 152, 153, 154 och 157 mergade. Workern loggar in med eget konto och access token hook (ES256) |
| Avläsning av Commercial | Klart | 14 och 17 dec | Bara läsning. 17 dec kördes `live-api-probe.py` med den publika nyckeln. Allt till och med 20261208220000 och trafikskyddet finns, utom `shared_orchestration_resources`, som avsiktligt inte körs i Commercial. Alla 70 objekt från de sex väntande migreringarna saknas, som väntat. Läget stämmer alltså med utgångsläget för återställningsfilen |
| Inventering i panelerna | Klart | 15 dec | Philips Claude i Chrome, bara läsning. Se avsnittet nedan |
| 1. Säkerhetskopia | Delvis | 15 dec | Daglig fysisk backup finns, senast 15 dec 02:07 UTC. PITR är av. Ny backup tas före migreringen |
| 2. Migreringar | Kört i Commercial | 18 dec | Alla sex migreringar är körda i Commercial med Philips godkännande (Philip bekräftade uttryckligen 18 dec att `account_sync` och `billing_stripe` kördes med hans godkännande; Claude i Chrome körde dem). Avläsning 18 dec 06:43 UTC med `live-api-probe.py` och den publika nyckeln, bara GET: alla objekt finns (account_sync 4/4, billing_stripe 15/15, beta_guard 21/21, cloud_runs 13/13, cloud_c1 6/6, cloud_production 16/16, trafikskyddet 1/1, totalt 76/76). Varje objekt räknas bara som närvarande på positivt bevis: 200, 42501 (saknar rättighet) eller 22P02 (typfel i dummyvärdet); inget nät- eller serverfel räknades. De enda tre som saknas är `shared_orchestration_resources` (`shared_decisions.resource`, `shared_orchestration_view`, `write_shared_orchestration`), som avsiktligt inte körs i Commercial. Dev: inte rört |
| Trafikskyddet (20261217100000) | Kört i Commercial | 16 dec ca 19:10 | Claude i Chrome, del 0. Backup 16 dec 02:07 UTC med Restore-knapp. Kontroll före: 20261208220000 / true / 3. Filen identisk med main (SHA-256), "Success". Kontroll efter: true / 5 / true, senaste migrering 20261217100000. Supabase föreslog RLS på `private.traffic_counts`; inte gjort, eftersom schemat `private` inte nås via API:t och filen återkallar alla rättigheter. **Live-testet med två testkonton godkänt 18 dec** (e2e-commercial körning 11, 5 av 5). Återställning: `supabase/deploy/rollback-commercial-20261217100000_traffic_guard.sql`. Dev: inte kört |
| 3. Edge Functions | Migreringen klar, väntar på Philips granskning av fingeravtrycket | 17 dec | Driftsätts via GitHub Actions (`supabase-functions.yml`, en funktion per körning, miljön `supabase-commercial` med granskare). Philip godkände 17 dec en **begränsad token: bara Commercial och Edge Functions, ingen åtkomst till Dev eller Tentify**. Före driftsättningen bevisar arbetsflödet att tokenen når Commercial (200) och **inte** Dev eller Tentify (401/403/404; 200 stoppar). Det kontrollerar också att projektlistan bara visar Commercial och att tokenens fingeravtryck är det som Philip har granskat (`SUPABASE_TOKEN_REVIEWED`). Ingen CLI behövs på Philips dator. `billing` med `--no-verify-jwt`. Inget är driftsatt än |
| 4. Admin, testare, e-post | E-post klar, admin väntar | 17 dec | **Resend och SMTP i Supabase Commercial är klara** (Claude i Chrome), med `mail.orqestra.se`. **Det tredje testkontot är skapat** (Claude i Chrome och Philip). Kvar: ett provbrev vid registrering. Admin och testare kräver migreringen `beta_guard` |
| 5. Stripe (testläge) | Webhook och hemligheter klara | 17 dec | Webhooken finns i testläge, och **funktionens hemligheter är inlagda** (Claude i Chrome och Philip). Kvar, i den här ordningen: migreringen `billing_stripe` och `beta_guard`, sedan driftsättningen av `billing` med `--no-verify-jwt` (rättat i steg 3), sedan ett testköp med kort 4242. Fram till dess svarar webhooken med fel, och Stripe försöker igen |
| 6. Webbappen på befintliga dropleten | Godkänd, redo att installeras | 17 dec | **Edwin har godkänt** att webbappen, hemsidan, admin och staging körs på 201.79.3.175 (17 dec). Kapacitetskontrollen och installationen står i [demo-installation.md](demo-installation.md), steg 1–2, och Philip kör dem från sin dator. Portarna är 8810–8814, eftersom 8790 är Live-serverns kontrollport. Uppdateringar sker sedan via GitHub Actions med staging, acceptanstester och rollback ([webb-uppdateringar.md](webb-uppdateringar.md)). Nycklarna sätts efter den första installationen. Ingenting är installerat än |
| 7. Workerns droplet | Skapad | 17 dec | `orqestra-worker-1`, 161.35.194.152, FRA1, 2 vCPU / 4 GB / 80 GB, 24 USD/mån. Inga backups. Monitoring är på. Cloud-init kommer från main. Köpt av Philip. **Kvar:** serverkontrollen (`verify-server.sh`, [demo-installation.md](demo-installation.md), steg 1). Workern installeras först efter godkänd migrering, eftersom `admin_cloud_worker_register` finns bara i de sex migreringarna. Worker-id `do-fra1-1` |
| 8. Domäner, Cloudflare, HTTPS | Köpta, namnservrar bytta 17 dec | 17 dec | **Köpta av Philip hos Loopia:** `orqestra.se` (huvuddomän: hemsida, app, admin, staging, e-post) och `orqestra-sites.se` (bara användargenererade webbplatser, wildcard `*.orqestra-sites.se`). Pris 22,50 kr inklusive moms för första året. Förnyelse 289 kr/år per domän. **Det är över taket:** cirka 26–29 USD/år per domän, med 10–11 kr/USD, mot taket på 15 USD/år. Planen är att flytta båda till Inleed (179 kr/år) före förnyelsen. Även det är cirka 16–18 USD/år, alltså fortfarande något över taket. Philip beslutar före förnyelsen. Köpet av getorqestra.app och orqestra-preview.com hos Cloudflare avbröts innan något betalades. Båda zonerna ligger i Cloudflare Free med Full (strict), Always Use HTTPS och lägsta TLS 1.2. Inga gamla DNS-poster följde med. Namnservrar: `henry.ns.cloudflare.com` och `mona.ns.cloudflare.com`. A-posten `*.orqestra-sites.se` → 161.35.194.152 (proxied) är sparad 17 dec. **Namnservrarna är bytta** till Cloudflare (17 dec, enligt Philip). **Cloudflare och Zero Trust Access är klara** (17 dec, Claude i Chrome): DNS för `orqestra.se`, Access för `admin.` och `staging.`. Därefter skapas webbposterna för `orqestra.se` mot 201.79.3.175 (Edwin har godkänt 17 dec), origin-certifikaten, Resend och Zero Trust Access ([demo-installation.md](demo-installation.md)) |
| 9. Workern, kontroller, påslag | Väntar | | Molnet är avstängt tills alla kontroller går igenom |
| 10. Tester | **e2e-commercial godkänd** | 18 dec | e2e-commercial mot Commercial med två testkonton. Körning 1–2: hemligheter saknades. Körning 3: byggfel (PR 185). Körning 4, 6 och 7 stoppade i testets egna steg, eftersom gränssnittet hade ändrats: två knappar hette "New project", Docker-steget visas vid första starten, och dialogen för nytt projekt hade blivit en guide (PR 188, 192 och 195). Körning 8–9: allt gick igenom utom viloperioden, som stoppades av stegets tidsgräns (PR 198). **Körning 11** (18 dec, main 69081ad): **49 av 49 kontroller gick igenom.** Där ingick vänskap, ett delat projekt med Cloud-arbetsyta och inbjudan, teamchatt, checklista, filsynk, samtidiga ändringar, nätverksavbrott och återhämtning, och **live-testet av trafikskyddet: 5 av 5, inga överhoppade**. Viloperioden på 15 minuter: båda var anslutna ("Connected · Live") före och efter, med 5 loggposter på 15 minuter (4 workspace.version och 1 file.put). Granskningen fann inga dubbletter, inga upprepningar, högst en arbetsyteversion per medlem och 15 sekunder och varje avslutad uppgift lagrad en gång. Inga AI-anrop |
| 11. Övervakning | Väntar | | |

Staging får tillfälligt använda Commercial enligt villkoren i [staging.md](staging.md) (Philip, 16 dec). På sikt får den en egen backend.

**Varning, 16 dec:** förslaget `supabase/proposed/20261216090000_stop_workspace_log_loop.sql` skriver om
`public.append_work_event` och `private.append_workspace_event`, samma funktioner som trafikskyddet. Om det körs som det
är tas trafikskyddet bort. **Samordnat 16 dec:** det ersätts av `supabase/proposed/20261218100000_work_log_cleanup.sql`,
som behåller skyddet ordagrant och bara lägger till den del som inte krockar (rensning efter 7 dagar av poster som får
försvinna). Se [realtime-trafik.md](realtime-trafik.md#samordning-med-förslaget-20261216090000). Inte kört någonstans; kräver
Philips godkännande per databas. Testet `tools/traffic-guard/guard.test.mjs` fäller CI om en fil som kan köras skulle ta
bort skyddet, eller om det gamla förslaget flyttas till `migrations/` eller `deploy/`.

## Kostnader hittills

| Datum | Vad | Belopp |
|---|---|---|
| – | Inget köpt ännu | 0 |

AI-testbudget använd: 0 av 5 USD.

## Inventering 15 december (bara läsning)

**Supabase Commercial**

- Planen är Pro. Organisationen ligger över kvoten för Realtime Messages (6,63 M av 5 M) med spend cap på, så Realtime kan strypas. Allt annat ligger långt under gränserna. Orsaken utreds separat, eftersom 9 aktiva användare inte borde ge så många meddelanden.
- Dagliga backups finns för 8–15 dec. Point in Time Recovery är av.
- JWT: den aktuella nyckeln är ECC P-256 (ES256). Den gamla HS256-hemligheten står som "previously used" och är inte återkallad. Om den ska återkallas avgörs efter att vi har kontrollerat att inget längre använder de gamla JWT-baserade nycklarna.
- Inga Auth hooks finns än. Workerns hook slås på i steg 9.
- Edge Functions: bara `ai-gateway`, som driftsattes omkring 11 dec.
- Databasen: 3 användare (alla bekräftade), 3 betalkonton, 905 rader i `ai_usage`, 39 migreringar, den senaste 20261208220000.
- E-post: egen SMTP är av, så projektet använder Supabase inbyggda e-post. Site URL är `http://localhost:3000` och det finns inga Redirect URLs. Båda måste ändras när webbappen har en domän (steg 4 och 8).

**DigitalOcean**

- Det finns en droplet, 201.79.3.175 i FRA1, med 2 vCPU, 4 GB RAM och 120 GB disk. Den kostar cirka 32 USD/mån plus backup cirka 6,40 USD/mån, exklusive moms.
- Senaste 7 dagarna: CPU oftast under 1 %, minne 18–19 %, disk 2–3 %. Det finns gott om plats för webbappen och hemsidan.
- Veckovisa backups och övervakning är på.

**Domäner (Cloudflare Registrar, USD, utan moms).** Historik från 15 dec. Slutligt val 17 dec: `orqestra.se` och `orqestra-sites.se` (se steg 8).

Alla `orqestra.*` och `getorqestra.com`, `orqestrahq.com` och `useorqestra.com` är upptagna. Lediga inom budget:

| Domän | År 1 | Förnyelse/år | Till |
|---|---|---|---|
| getorqestra.app | 8,20 | 14,20 | webbappen och hemsidan |
| getorqestra.dev | 8,20 | 12,20 | webbappen och hemsidan |
| orqestrahq.app | 8,20 | 14,20 | webbappen och hemsidan |
| orqestrahq.dev | 8,20 | 12,20 | webbappen och hemsidan |
| useorqestra.dev | 8,20 | 12,20 | webbappen och hemsidan |
| orqestra-preview.com | 11,17 | 11,17 | förhandsvisningar |
| orqestrapreview.com | 11,17 | 11,17 | förhandsvisningar |
| orqestra-sites.com | 11,17 | 11,17 | förhandsvisningar |
| orqestra-preview.app | 8,20 | 14,20 | förhandsvisningar |

Inget är köpt.
