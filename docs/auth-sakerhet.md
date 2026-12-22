# Inloggning och behörighet på servern (AUTH-SEC-01)

Senast uppdaterad 18 december 2026. Ägare: Philip. Gäller Commercial (`pcvfhmoedimxzpvsybkh`). Dev och Tentify berörs inte.

Grundregeln: **databasen och Edge Functions avgör vem som får göra vad.** Gränssnittet (webben, skrivbordsappen,
adminpanelen) visar bara vägen. Allt som en angripare kan nå direkt på `https://pcvfhmoedimxzpvsybkh.supabase.co` med
den publika nyckeln måste vara skyddat där.

## Vad som hittades

| # | Fynd | Risk | Status |
|---|---|---|---|
| 1 | Alla `admin_*`-funktioner (översikt, personer, testare, gratiskrediter, molnkostnader, workerregister, nödstopp) kontrollerade bara att `auth.uid()` finns i `private.admins`. En token från enbart lösenord räckte. Cloudflare Access skyddar adminpanelens sida, inte API:t. | Hög | Åtgärdad i kod, migreringen väntar på Philip |
| 2 | Kontrollkoden via e-post efter lösenord i appen var bara ett steg i klienten: Supabase hade redan gett en giltig session innan koden skickades. Den hindrade inte den som anropade API:t direkt. | Medel (för vanliga användare) | Beslutat av Philip 18 dec och genomfört i PR #224 (koden efter lösenord borttagen) |
| 3 | Vanliga användares data skyddas av RLS och `auth.uid()` i varje tabell och funktion. | – | Oförändrat, ingen brist hittad i denna genomgång |

## Beslut i koden (denna PR)

- **Administratörer kräver två faktorer, kontrollerat i databasen.** `private.require_admin()` kräver att tokenens
  `aal` är `aal2` (Supabase MFA med autentiseringsapp, TOTP). Alla `admin_*` och molnoperatörens funktioner går
  genom den. Migrering: `supabase/migrations/20261218120000_admin_aal2.sql`. Klistra-in-block:
  `supabase/deploy/commercial-20261218120000_admin_aal2.sql`.
- **Adminpanelen (ändrat 22 dec, beslut av Philip): tvåfaktor är frivillig tills vidare.** En administratör med en
  verifierad autentiseringsapp får ange koden efter lösenordet. Utan verifierad app räcker lösenordet, och ingen faktor
  skapas vid inloggningen. En halvfärdig (overifierad) faktor räknas inte och hindrar inte inloggningen. Knappen
  "Turn on two-step sign-in" i panelen lägger till en app (QR-kod eller nyckel) när administratören själv vill.
  Panelen skyddas fortsatt av Cloudflare Access och kontots lösenord. Databasens krav på AAL2 är inte påslaget (se nedan).
- **Webbservern** släpper igenom `/auth/v1/factors` (lägga till faktor), `/factors/<id>/challenge` och
  `/factors/<id>/verify`, inget annat under `factors`. De räknas mot samma gräns per besökare som inloggning.
- SQL-redigeraren (postgres utan token) kan fortfarande köra molnoperatörens funktioner, som förut.

## Ordning för att slå på det (kräver Philips godkännande)

> **Pausat 22 dec (beslut av Philip).** `commercial-20261218120000_admin_aal2.sql` ska **inte** köras. Den låser ute
> varje administratör som saknar en verifierad faktor. Det ska tas upp igen innan riktiga betalande kunder släpps in.
> Stegen nedan gäller när det beslutet ändras.

0. **Adminpanelen i produktion måste ha tvåfaktorskoden (PR #222) innan något annat görs.** Den 22 december var
   web-production senast driftsatt vid #215 (`5402c20`, 18 dec), alltså utan #222. Deploy web app #113 (`aa38d21`)
   väntade då på Philips godkännande. Kontrollera efter driftsättningen att admin.orqestra.se frågar efter en kod
   från autentiseringsappen. Körs SQL:en innan dess blir alla administratörer utelåsta.
1. Kontrollera i Supabase (Authentication → Multi-Factor) att TOTP är på. **Avläst 22 dec i Commercial: Enabled,
   högst 10 faktorer per användare.**
2. Varje administratör loggar in i adminpanelen efter steg 0 och lägger till sin autentiseringsapp.
   Det fungerar redan innan migreringen körs.
3. Philip kör blocket i Commercial. Från och med då vägras en adminsession utan andra faktor (`admin_needs_second_factor`).
4. Prova: logga in i adminpanelen med kod (ska fungera) och anropa `admin_overview` med en lösenordstoken (ska vägras).

**Tillbaka utan att låsa ute någon:** `supabase/rollback/20261218120000_admin_aal2_rollback.sql` återställer kontrollen
till enbart medlemskap. Den körs i SQL-redigeraren, som inte kräver adminpanelen. Har en administratör tappat sin
app tar Philip bort faktorn i Supabase (Authentication → Users), och administratören lägger till en ny vid nästa inloggning.

## Förslag: vanliga användare (beslut för Philip)

Mål enligt Philip: Google-inloggning utan extra e-postkod, och så lite friktion som möjligt.

- **Google (PR #219):** en session på nivå AAL1 direkt, ingen e-postkod. Förslag: så.
- **E-post och lösenord (beslutat av Philip 18 dec, PR #224):** den extra koden efter lösenord är borttagen för vanliga användare (registreringskod och återställningskod finns kvar). Alternativen som vägdes:
  1. *Ta bort koden* och lita på lösenord, Supabase gränser och vår gräns per besökare. Minst friktion. **Beslutat (PR #224).**
  2. Behåll koden som ett steg i gränssnittet. Det ger en känsla av säkerhet men ingen verklig spärr.
  3. Gör koden verklig: kräv att tokenens `amr` innehåller `otp` (eller Google) i databasen. Det kräver ändringar i
     varje RLS-regel eller en access-token-hook och mer provning. Inte förslaget för betan.
- Slå på **"Secure password change"** och läckta-lösenord-kontrollen i Supabase om de inte är på (inställning, ingen kostnad
  på nuvarande plan enligt Supabase dokumentation; verifiera innan).
- Ingen universell AAL2 för vanliga användare utan Philips beslut.

## Provat

Lokalt i denna session, inte mot Commercial:

- `supabase/tests/local/admin-aal2.local.mjs` mot PostgreSQL 16 med alla migreringar (både filordning och Commercials
  ordning): 23 av 23. En administratör med `aal1` eller utan `aal` vägras i `admin_overview`, `admin_users`,
  `admin_cloud_costs` och `admin_cloud_status`. Med `aal2` släpps hen in, en icke-administratör vägras även med `aal2`.
  Återställningen ger tillbaka enkel faktor, och migreringen kan köras igen.
- Adminpanelen i Chromium mot en låtsad Supabase: QR-kod visas för ny administratör, fel kod ger ett tydligt fel, rätt kod
  ger översikten, och `admin_overview` anropas bara med AAL2-sessionen.
- Inte provat: riktig TOTP mot Commercial (kräver att Philip eller en administratör gör steg 2).
