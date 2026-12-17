# Tvåanvändartest mot Orqestra Commercial

Verifierar trafikskyddet och Friends på den kommersiella backenden (`pcvfhmoedimxzpvsybkh`) med två riktiga
appinstanser, byggda som kundappen. Körs på GitHubs maskiner med arbetsflödet
[e2e-commercial.yml](../.github/workflows/e2e-commercial.yml). Inga AI-anrop, inga betalningar, ingen betald resurs, och
Orqestra Dev rörs inte.

## Vad en körning gör

| Fas | Vad som kontrolleras |
|---|---|
| launch, seed | Båda apparna startar, och båda testkontona loggar in |
| pair | A och B är vänner, A skapar ett delat projekt med Cloud-arbetsyta, och B går med |
| scenario | Teamchatt, checklista, filer åt båda hållen, samtidiga ändringar och ett nätavbrott hos B (20 kontroller) |
| live | Trafikskyddets live-test i det delade projektet. Alla fem testerna måste köras och gå igenom; ett överhoppat test räknas som underkänt |
| soak | Båda apparna står öppna i `soak_minutes` minuter (standard 15), och `traffic-observer.mjs` räknar varje ny loggpost |
| audit | Hela projektets logg läses: inga dubbletter (varken samma operation-id eller samma avslutade uppgift två gånger), högst en versionspost per medlem och 15 sekunder, och en lugn viloperiod (högst 12 poster per minut och högst 2 per minut i snitt) |

Varje loggpost utom `workspace.version` ger en broadcast till projektets kanal. Antalet poster under viloperioden är
därför också antalet Realtime-broadcasts. Närvaro och anslutningar räknas inte där. De syns i Supabase under
Reports → Realtime.

## Engångsinställning (Philip, cirka 3 minuter)

Det behövs två testkonton i Commercial, och de är redan skapade (e2e_test och e2e_test_b). Kör i repomappen på din
dator med `gh` inloggad:

```powershell
powershell -ExecutionPolicy Bypass -File .\tools\e2e\setup-e2e-dev.ps1 -Target commercial
```

Skriptet gör följande:

1. Frågar efter de två e-postadresserna och lösenorden. Lösenorden skrivs dolt.
2. Provar att logga in i Commercial med båda kontona.
3. Kontrollerar att inget av kontona är administratör. Ett adminkonto stoppar skriptet. Testkontona ska vara vanliga
   kunder.
4. Skapar GitHub-miljön `e2e-commercial` (gratis) och begränsar den till grenen `main`, så att bara körningar från
   main kan läsa hemligheterna.
5. Sparar de fyra värdena som miljöns hemligheter. Värdena skickas direkt till `gh` och hamnar aldrig på skärmen,
   i en fil eller i chatten.
6. Startar testet.

Efter det kan Claude starta om testet själv. Resultatet står i en tabell längst ner i körningens sammanfattning under
**Actions → Two-user test (Orqestra Commercial)**. Loggarna sparas i 7 dagar, men inga skärmbilder eftersom repot är
publikt.

## Tredje testkontot (Friends-demon med tre personer)

Testflödet på GitHub använder två konton. Demon med tre personer behöver ett tredje vanligt kundkonto, utan
administratörsrätt och utan att vara testare för betalningar.

1. **Philip skapar kontot** i Supabase Commercial: Authentication → Users → Add user → Create new user.
   - E-post: en adress som Philip kontrollerar, till exempel `<din adress>+orqc@…` om e-posttjänsten stöder plus-adresser.
   - Lösenord: välj ett eget och skriv det själv i formuläret. Claude i Chrome fyller inte i lösenord.
   - Bocka i **Auto Confirm User**.
2. **Lägg in det i GitHub** tillsammans med de två andra. Kommandot frågar dolt efter alla tre lösenorden, och
   kontrollerar att varje konto kan logga in och inte är administratör. Det tredje sparas som `E2E_C_EMAIL` och
   `E2E_C_PASSWORD`:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\tools\e2e\setup-e2e-dev.ps1 -Target commercial -ThirdAccount
   ```

3. Inför demon: logga in med konto C i en tredje app, till exempel webbappen eller en annan dator. Lägg till A och B
   som vänner och gå med i A:s delade projekt.

## Bara live-testet, på din egen dator

Med Node 24 och `npm ci` gjort i repot. Filerna skapas utanför repot och lösenordet skrivs dolt:

```bash
node tools/traffic-guard/live-creds.mjs
```

```bash
node tools/traffic-guard/live-creds.mjs --run <id för ett delat testprojekt>
```

## Vad en körning lämnar efter sig

- Ett delat projekt, "E2E <datum och tid>", ägt av testkonto A.
- Några små textfiler i projektets Cloud-arbetsyta.
- Några chattmeddelanden och en punkt i checklistan.
- Ungefär 300 testposter i projektets arbetslogg.

Allt hör till testkontona. Riktiga kunders data rörs inte.
