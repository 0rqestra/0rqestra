# Lanseringsblockerare: privat beta och offentlig lansering

**Läge 27 december 2026, kväll (CODE). Uppdaterat 28 december 00:45 svensk tid, efter PR #553–#567, och för A6 efter PR #569–#573. A8, B8, C och D uppdaterade 28 december 20:40 svensk tid efter CODE-05 del 1 i #201.** Det här är ett underlag. Varje rad säger vad som **verifierats** (en körning,
ett test eller en läsning av koden som går att följa) och vad som bara är **rapporterat**. Ägarbeslut är markerade.

Målet (Philip, 27 december): en ny extern användare ska på egen hand kunna skapa ett konto, starta ett projekt, använda
Orqestras AI-agenter, få en fungerande produkt, bjuda in en vän och arbeta tillsammans med hen.

## A. Blockerar privat beta (externa testare)

| # | Blockerare | Evidens | Vem | Läge |
|---|---|---|---|---|
| A1 | Acceptanstestet mot Commercial är inte gjort | `docs/beta-acceptans.md`: ingen av raderna har Ja eller Nej (räknat 27 dec) | Philip och Edwin kör det | Öppet |
| A2 | Körningen ger upp för lätt: ett leverantörsfel tog ett av uppgiftens tre försök, och granskarens fel skickade tillbaka arbetet | Philips skärmbild 27 dec ("Not finished: 1 of 4"). Återskapat med falska leverantörer i `provider-outage.test.ts`, som föll före rättningen | CODE | Rättat i PR #553 (mergad 27 dec). Inte provat i appen: kräver nästa release |
| A3 | Tvådatorprovet är inte klart. Steg 6 (den andra datorns Manager kunde inte läsa `public/game.js`) är rättat (`workspace/run-folder.ts`, med i Dev 0.2.31) men inte provat igen. Återanslutning, ny version vid ändring, paus och Testare är inte provade | `docs/rapport-moln-och-multiplayer.md`, "Tvådatorprovet". Release v0.2.31 publicerad 27 dec 16:41 UTC | Edwin, med två datorer | Öppet. Sedan PR #566 körs samma flöde automatiskt med två simulerade datorer, falska leverantörer och den riktiga synkmotorn (`team/two-computers.test.ts`): väntan på en väns filer, ett synkavbrott, ett leverantörsfel och uppladdning efter avbrottet. Det ersätter inte provet med två riktiga datorer |
| A4 | Commercial saknar Devs fyra hostingmigreringar. Webbens staging går mot Commercial och har haft Edwins hostingkod sedan sammanslagningarna 26 december. Hur den beter sig mot Commercial är inte provat | Rapporten, avsnitt 4b. Deploy web app-körningar på main 26 dec (`801a1bdc`, `4478b4e0`, `bb695046`) | Philip (beslut om migreringar) och Edwin | Öppet |
| A5 | Varje arbete har ett tak på 25 AI-anrop, och det gäller även Continue och nya planer i samma kedja. Längre byggen kan stanna på taket | `DEFAULT_LIMITS.maxCalls = 25` i `team/runner.ts`, och kontrollen i `team-service.ts` | **Ägarbeslut (Philip).** Förslag: taket växer med planens storlek | Öppet |
| A6 | Ingen insamling av fel från appen eller webben. Orqestra får inte veta att något gått fel förrän någon säger till. Det enda automatiska är drifttidskontrollen var 30:e minut (`uptime.yml`) | Ingen Sentry, `crashReporter` eller motsvarande i `apps/desktop/src/main` eller `apps/web` (sökt 28 dec). Det som finns lokalt, med test och prov i den riktiga appen: en fellogg och Copy details i Help (#569), kopiering som fungerar på skrivbordet (#570), omladdning efter en krasch (#571), ett fryst fönster som går att stänga (#572), och kraschen och appens egna fel i Copy details även efter en omladdning (#573) | CODE: förslaget i `felrapportering-forslag.md`. **Ägarbeslut (Philip):** tjänst, kostnad och migrering | Förslag klart. Lokalt: mergat 28 dec |
| A7 | Integritetspolicy och användarvillkor finns inte, och det finns inga länkar till dem vid registreringen | Inga träffar på "Privacy Policy" eller "Terms" i `apps/desktop/src/ui` eller `apps/web/site` | Texterna: Philip (jurist). Länkar och godkännande: CODE, när texterna finns | Öppet |
| A8 | orqestra.se kör den gamla webbplatsen (deploy 22 dec). Det nya (PR #550 och de två som följer) kräver en produktionsdeploy | Kontrollerat 28 dec 20:15 svensk tid: `orqestra.se/start/config.js` säger fortfarande `gh-83eccc65a231`, och sidans filer skiljer sig från main. Staging har main `3b38a4dc` ([Deploy web app #452](https://github.com/0rqestra/0rqestra/actions/runs/52366334555)); produktionssteget hoppades över | Philip ("Deploy web app" → production) | Mergat 27 dec (#550, #556, #557). Väntar på produktionsdeploy |
| A9 | Commercial saknar databasuppdateringar som appen redan använder. Inbjudningslänkar, live view och områden fungerar därför inte där, och troligen inte heller överlåtelse och radering från Project Settings. Målet "bjuda in en vän" kräver då att vännen redan har ett konto | CHROME-VERIFY-01 i #201: 16 funktioner saknas enligt migreringshistoriken, bland annat `create_invite_link`, `upsert_project_areas` och `set_live_mode`. Vilka migreringar det motsvarar är inte avstämt mot databasen. Sedan PR #567 ser kunden en kort text ("Orqestra's server cannot do this yet.") i stället för serverns meddelande, provat med en skriptad server | **Ägarbeslut (Philip).** Förslag på ordning i #201 (8131900800) | Öppet |

## B. Blockerar offentlig lansering (utöver A)

| # | Blockerare | Evidens | Vem | Läge |
|---|---|---|---|---|
| B1 | Kontoradering och dataexport finns inte | `docs/konto-radering-plan.md` (#541, förslag). Ingen kod | CODE bygger efter Philips beslut i planen | Öppet |
| B2 | Gratiskrediterna kan hämtas igen när ett konto raderas och skapas på nytt | Återskapat mot PostgreSQL 16 i `free-claim-deletion.pg.test.ts` | Philip godkänner och tillämpar förslaget i PR #554 | Förslag klart |
| B3 | Riktiga betalningar: Stripe är i testläge | `docs/beta-acceptans.md` avsnitt 4. Beslut: "aktivera inga riktiga betalningar" | **Ägarbeslut (Philip)** | Avsiktligt |
| B4 | Tvåfaktor för administratörer (AAL2) är pausad och ska tas upp igen före betalande kunder | #201, 22 dec | **Ägarbeslut (Philip)** | Pausad |
| B5 | Repot är publikt. Frågan ska tas upp igen före betalande kunder | #201, 22 dec | **Ägarbeslut (Philip)** | Avsiktligt |
| B6 | Projektdatabasen (beständig data för appar som byggs) finns inte. Två vägar beskrivs | Rapporten, avsnitt 2. Appens container har inget nät ut (`host-box.ts`) | **Ägarbeslut (Philip)**, beslutsunderlag efterfrågat från Edwin i #201 | Öppet |
| B7 | Kapacitet: Dev och Commercial delar en worker. En statisk app pausar aldrig och kan hålla Devs enda plats | Rapporten, "Hittat vid provningen" | Edwin | Öppet |
| B8 | Webbappen ligger bakom ett lösenord. Knapparna Log in, Sign up for free och Start free på orqestra.se leder till `/app/`, som en besökare utan lösenordet inte kommer förbi | 28 dec: `orqestra.se/app/` ger 301 till `app.orqestra.se/app/`, som svarar 401 `Basic realm="restricted"`. Avsiktligt i privat beta (`docs/beta-acceptans.md` 0.5) | **Ägarbeslut (Philip)**, ändringen görs av Edwin | Avsiktligt |

## C. Verifierat i kväll

- Efter #553–#567 (Linux, Node 24): `npm run check` godkänd på grenen för PR #567, 417 testfiler och 4276 tester.
  Tvådatortestet (`team/two-computers.test.ts`) gick fem gånger i rad och tre gånger parallellt utan fel.

- `npm run check` på main med PR #553 (Linux, Node 24): 410 testfiler godkända, 35 överhoppade; 4218 tester godkända.
- AI-motorn: 49 testfiler i `apps/desktop/src/main/team/` godkända (448 tester), med falska leverantörer. Antal tester per
  område: Stop 4, återupptagning och checkpoint 10, budget och anropstak 7, Retry 11, fastnade körningar och tidsgränser
  29, beroenden 3, kontext och överlämning 14. Räknat från testnamnen 27 december.
- Betaskydden mot PostgreSQL 16: 18 av 18 tester i `beta-guard.pg.test.ts`, med och utan förslaget i PR #554.
- 28 dec kväll, CODE-05 del 1 ([#201](https://github.com/0rqestra/0rqestra/issues/201#issuecomment-8161624457)):
  - **Lokalt:** 319 tester godkända och 3 överhoppade, i de 37 testfiler som täcker acceptanstestets regler (alla `*.pg.test.ts`, betalningar,
    sessioner, adminpanelen, priser, kundappen, tvådatorprovet), på main `eb634fba` mot PostgreSQL 16. Stripe-proven gick mot stripe-mock.
    De överhoppade är `cloud-e2e` (2, kräver Docker med gVisor, grön i CI) och `transcribe-cron` (1, kräver pg_cron).
  - **Commercial, skrivskyddat utan inloggning:** `billing/checkout` och `billing/portal` ger 401. Pricing på orqestra.se visar
    samma fyra planer och priser som `public_plans` och raden om testpriser. Ingen sidledsrullning vid 390 och 1440 px.
  - **Iakttagelse:** CSP:n på orqestra.se stoppar Cloudflares analysskript (`static.cloudflareinsights.com`), vilket ger ett konsolfel.
    Ingen funktion påverkas.

## D. Inte verifierat av CODE

- Ingenting har körts med riktiga AI-modeller eller mot Commercial, utom skrivskyddade anrop utan inloggning (CODE-05 ovan):
  inga nya AI-kostnader och inga ändringar i Commercial. Registrering, inloggning, testbetalning och molnkörning i Commercial är
  inte provade av CODE.
- Tvådatorprovets resultat och Dev-workerns prov kommer från Edwins rapport.
