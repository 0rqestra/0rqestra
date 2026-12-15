# Driftsättningslogg

Löpande logg över vad som är gjort enligt [driftsattning.md](driftsattning.md), så att arbetet kan återupptas utan
dubbelarbete. Den som gör ett steg skriver in datum, vad som gjordes och resultatet. Inga nycklar, lösenord eller
personuppgifter här.

## Godkänt av Philip (15 december 2026)

| Vad | Tak |
|---|---|
| DigitalOcean-droplet för workern, 2 vCPU, 4 GB, 80 GB | 24 USD/månad |
| Hemsidan och webbappen på den befintliga dropleten | 0 (om Edwin godkänner och kapaciteten räcker) |
| Förhandsvisningsdomän | 15 USD/år |
| Hemsidans domän | cirka 10–15 USD/år, efter Philips val bland alternativ |
| Cloudflare, Resend | gratisplan |
| Stripe | bara testläge |
| Supabase | befintlig plan |
| AI under driftsättning och tester | 5 USD totalt |

Inga köp görs av Claude. Philip klickar själv på köpknappen efter att ha sett totalpriset och förnyelsepriset.

## Status

| Steg | Status | Datum | Anteckning |
|---|---|---|---|
| Förberedelser | Klart | 14–15 dec | PR 152, 153, 154 och 157 mergade. Workern loggar in med eget konto och access token hook (ES256) |
| Avläsning av Commercial | Klart | 14 dec | Bara läsning: alla migreringar till och med 20261208220000 finns, de sex nya saknas (72 objekt) |
| 1. Säkerhetskopia | Väntar | | Kräver Supabase-panelen |
| 2. Migreringar | Väntar | | Efter steg 1 och Philips godkännande |
| 3. Edge Functions | Väntar | | Kräver Supabase CLI på Philips dator |
| 4. Admin, testare, e-post | Väntar | | |
| 5. Stripe (testläge) | Väntar | | Philip har inget Stripe-konto än |
| 6. Webbappen på befintliga dropleten | Väntar | | Edwins godkännande och kapacitetskontroll först |
| 7. Workerns droplet | Väntar | | Köp: Philip |
| 8. Domäner, Cloudflare, HTTPS | Väntar | | Köp: Philip |
| 9. Workern, kontroller, påslag | Väntar | | Molnet är avstängt tills alla kontroller går igenom |
| 10. Tester | Väntar | | |
| 11. Övervakning | Väntar | | |

## Kostnader hittills

| Datum | Vad | Belopp |
|---|---|---|
| – | Inget köpt ännu | 0 |

AI-testbudget använd: 0 av 5 USD.
