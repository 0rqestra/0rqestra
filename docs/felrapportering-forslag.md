# Felrapportering från appen och webben – förslag

**Status 28 december 2026 (CODE): förslag.** Svar på A6 i `lanseringsblockerare.md` ("CODE kan föreslå. Kostnad och tjänst
är Philips beslut"). Inget som kräver en tjänst, en migrering eller en kostnad är beslutat eller byggt.

## Läget

Det som finns, med PR och test. Alla fem är mergade (28 december):

| Vad | Var | Provat |
|---|---|---|
| Varje fönster sparar sina senaste 20 fel i minnet på datorn. Nycklar, tokens, e-postadresser och hemmappar rensas bort. Help → Report a problem → **Copy details** kopierar dem. Ett meddelande som inte kan visas släcker inte längre hela fönstret | PR #569: `ui/problem-report.mjs`, `ui/ErrorGuard.jsx` | 10 tester, och i den riktiga appen (ett sparat trasigt meddelande) |
| Kopieringen fungerar på skrivbordet. Tidigare stoppade fönstrets behörigheter fem knappar | PR #570: `ui/clipboard.mjs` | 6 tester, och i den riktiga appen |
| En sida som kraschar laddas om. Vid den tredje kraschen inom en minut frågar appen först. Körningar stoppas när sidan försvinner | PR #571: `main/window-recovery.ts` | 9 tester, och tre krascher i den riktiga appen |
| Ett fönster som slutat svara går att stänga eller ladda om | PR #572 | 12 tester, och en stängning i den riktiga appen |
| Krascher, frysningar och huvudprocessens egna fel kommer med i Copy details, även efter en omladdning | PR #573: `main/problem-log.ts` | 7 nya tester, och en krasch i den riktiga appen följd av Copy details |

Inget samlas in. Orqestra får inte veta att något gått fel förrän någon säger till. Det enda automatiska är
drifttidskontrollen var 30:e minut (`.github/workflows/uptime.yml`), och den ser bara om tjänsterna svarar. I
`apps/desktop/src/main` finns ingen `crashReporter` (sökt 28 december).

## Vad som saknas

1. **Fel som ingen rapporterar syns inte.**
2. **Inbyggda krascher samlas inte.** Det gäller minidumpar och huvudprocessens egna krascher. PR #573 tar med
   huvudprocessens okända fel och sidans krascher i Copy details, men bara medan appen är igång.
3. **Webben** har samma lokala logg, men inget skickas därifrån heller.

## Tre vägar

| | A. "Send report" till Orqestras egen Supabase | B. Sentry (tjänst) | C. Electrons `crashReporter` till en egen server |
|---|---|---|---|
| **Vad som samlas** | Det personen själv skickar: samma rensade text som Copy details | Allt automatiskt: JavaScript-fel i sidan och huvudprocessen, inbyggda krascher och prestanda | Bara inbyggda krascher (minidumpar) |
| **Samtycke** | Personen trycker på Send varje gång och ser vad som skickas | Opt-in eller opt-out, och det måste stå i integritetspolicyn | Som B |
| **Kostnad** | Ryms i den Supabase-plan som finns: en liten tabell och en Edge Function | Developer: gratis för 1 användare och 5 000 fel i månaden. Team: 26 USD i månaden vid årsbetalning, 50 000 fel i månaden. Priserna kommer från sentry.io/pricing och prisjämförelser den 28 december 2026 och måste kontrolleras före ett beslut | En server som tar emot och sparar dumpar, plus symbolfiler för varje release. Inga nya droplets godkänns i dag |
| **Kräver** | En migrering (tabell med RLS) och driftsättning av en funktion. Båda kräver Philips godkännande | Ett konto, en nyckel bland hemligheterna, ett beslut om kostnad och ett biträdesavtal | En server och drift |
| **Tredje part** | Nej | Ja. Data i USA, eller i EU-regionen om den väljs | Nej |

## Förslag (inte beslutat)

1. **Nu, utan tjänst och utan kostnad:** krascher och frysningar från huvudprocessen kommer med i Copy details. Det
   gör PR #573, som är mergad.
2. **Före privat beta, väg A:** en knapp *Send to Orqestra* bredvid Copy details och i felrutorna.
   - Personen ser exakt den text som skickas.
   - Funktionen `problem-report` tar emot högst 20 fel och 10 kB. Den tar emot högst 10 rapporter per konto och dygn.
   - Den sparar rapporterna i `problem_reports`, som bara adminsidan läser.
   - Gäster utan konto kan bara kopiera.
   - Funktionen och tabellen byggs och testas först med falska klienter. De driftsätts i Dev och sedan i Commercial,
     med de vanliga flödena och efter godkännande.
3. **Före offentlig lansering:** ta ställning till väg B när integritetspolicyn finns (A7). B är den enda vägen som
   också fångar fel som ingen rapporterar.

Väg C rekommenderas inte nu. Den kräver en server, och minidumpar är svåra att läsa utan symbolfiler för varje
release.

## Beslut som Philip behöver ta

- **Väg A:** får tabellen och funktionen läggas till i Dev, och senare i Commercial? Vem läser rapporterna?
- **Väg B:** vilken tjänst, vilken kostnad, och får data lämna EU?
- **Lagring:** hur länge sparas rapporterna? Förslag: 90 dagar.
- **Integritetspolicyn** behöver nämna rapporterna (A7).
