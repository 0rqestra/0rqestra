# Presentkoder: AI-krediter till personer vi känner (plan)

**Status 22 december 2026:** förslag. Inget är byggt. Siffrorna nedan är förslag tills Philip har godkänt dem.

## Vad Philip bad om

De tre skaparna (Philip, Edwin och Kevin) ska kunna ge ut koder som ger till exempel 5 USD i AI-förbrukning på
Orqestra till personer de känner.

## Hur det fungerar för användaren (förslag)

1. **En administratör skapar en kod** i adminpanelen (`apps/web/admin/`). Hen väljer belopp, antal inlösningar (normalt 1),
   sista dag för inlösen och en anteckning, till exempel "till Kalle". Koden visas **en gång**, till exempel `ORQ-7K4M-Q2XP`,
   och skickas av administratören själv (sms, mejl).
2. **Mottagaren löser in koden** efter inloggning, under Settings → Billing, eller via länken
   `orqestra.se/redeem?code=…` som fyller i koden efter inloggningen. Krediten syns direkt i saldot.
3. **Administratörerna ser** för varje kod vem som skapade den, om den är inlöst, av vem, och hur mycket som är förbrukat.
   En kod som inte är inlöst kan dras tillbaka.

## Det som finns i dag

- `public.billing_accounts.balance_micros`: saldot som AI-gatewayen drar från. Det är **månadssaldo**: varje månad sätts
  det till planens `monthly_micros` (`20261203230000_ai_gateway_credits.sql`, `20261204100000_ai_gateway_followup_budgets.sql`).
- `public.credit_ledger`: en logg över krediter, med `source = 'admin'` och en unik `source_id` så att samma post aldrig
  räknas två gånger (`20261212100000_billing_stripe.sql`).
- `private.admins`, `private.require_admin` och `private.admin_log`: vilka som är administratörer, kontrollen och
  loggen över vad de gör. AAL2 för administratörer är pausat (beslut 22 december) och påverkar inte den här planen.

**Problemet:** en presentkredit i `balance_micros` skulle försvinna vid nästa månadsskifte.

## Förslag på lösning

- **Ett eget presentsaldo:** `billing_accounts.gift_micros`, som inte nollställs vid månadsskiftet.
- **Ordning:** gatewayen drar först från månadssaldot och sedan från presentsaldot, så att gåvan räcker så länge som
  möjligt. Det gäller både reservationen när ett anrop startar och avräkningen efteråt, och båda måste vara exakta.
- **Utgång (förslag):** presentkrediter gäller 90 dagar från inlösen. Det som är kvar efter det tas bort och loggas.
- **Tabeller:** `private.gift_codes` (hash av koden, belopp, antal inlösningar kvar, sista dag, skapare, anteckning,
  tillbakadragen) och `private.gift_redemptions` (kod, användare, tid, belopp). Koden lagras bara som hash, aldrig i klartext.
- **Funktioner:**
  - `public.gift_code_create`: bara för administratörer, och loggas i `admin_log`.
  - `public.gift_code_list`: bara för administratörer.
  - `public.gift_code_revoke`: bara för administratörer.
  - `public.gift_code_redeem`: för inloggade användare.
  - Allt körs i databasen, så ingen ny Edge Function behövs.

## Skydd mot kostnader och missbruk (förslag)

| Skydd | Förslag |
|---|---|
| Största belopp per kod | 10 USD |
| Tak för alla presentkrediter tillsammans, per kalendermånad | 50 USD. Bara Philip höjer det. |
| Inlösta koder per konto | högst 3 totalt |
| Felaktiga försök | 5 per konto och timme, och webbserverns befintliga gräns per IP-adress |
| Kodens längd | 10 slumpade tecken utan förväxlingsbara tecken (0/O, 1/I), cirka 50 bitar |
| Vad en kod ger | bara AI-kredit, aldrig en plan eller Pro-funktioner. Ingen koppling till Stripe. |

Taket för alla tillsammans kontrolleras när en kod **skapas**, så att en utgiven kod alltid går att lösa in.

## Steg (förslag, en PR per steg)

1. Den här planen, godkänd av Philip med siffror.
2. Migrering: presentsaldot, tabellerna och funktionerna, med SQL-tester mot lokal Postgres. Gäller bara Commercial och
   körs först efter Philips godkännande.
3. Gatewayen drar från presentsaldot när månadssaldot är slut, med tester.
4. Inlösen i appen och på webben (Settings → Billing och länken `/redeem`).
5. Koderna i adminpanelen: skapa, lista och dra tillbaka.

## Vad Philip bestämmer

- Beloppen och taken i tabellen ovan.
- Hur länge presentkrediten gäller (förslag 90 dagar).
- Om Edwin och Kevin ska kunna skapa koder själva eller bara Philip. Förslag: alla tre som finns i `private.admins` (inte kontrollerat vilka som finns där i Commercial),
  och varje kod loggas med skaparen.
