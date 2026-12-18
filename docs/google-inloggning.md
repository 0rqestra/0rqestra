# Continue with Google: så slås det på

**Status 18 december 2026:**
- Koden finns för både webben och skrivbordsappen, bakom flaggan `ORQESTRA_GOOGLE_SIGN_IN=1` som är **av** som standard.
- Inget är inställt i Google eller Supabase, och ingen OAuth är aktiverad.

## Hur det fungerar (beslut i koden)
1. Knappen syns bara när webbservern har flaggan på.
2. Appen gör en PKCE-verifierare och sparar den i flikens `sessionStorage`. Fönstret skickas till Supabase `/auth/v1/authorize?provider=google`. `redirect_to` är alltid appen på samma origin (`https://app.orqestra.se/app/`) och kommer aldrig från en länk.
3. Efter Google kommer fönstret tillbaka med `?code=…`. Koden tas bort ur adressen direkt och byts mot en session (`grant_type=pkce`), bara med verifieraren från samma flik och inom 10 minuter.
   - En kod från en länk eller en annan flik loggar inte in någon.
   - Avbrott visar "Sign-in with Google was cancelled. Nothing changed."
4. Sessionen hanteras som vid vanlig inloggning: refresh-token i HttpOnly-cookien (webbservern) och samma konto på webb och desktop. Ett nytt konto väljer användarnamn.
5. **Ingen e-postkod efter Google.** Google har redan bekräftat adressen. Lösenordsinloggning på bekräftad adress sker också direkt utan extra e-postkod (PR #224), medan registrering och återställning med e-post behåller sin kod som reserv.

## Befintliga konton
- Supabase kopplar en Google-identitet till en befintlig användare med samma **bekräftade** e-postadress. Då blir det samma konto, med samma projekt, krediter och plan. Det är provat mot vår Supabase-attrapp i `oauth.test.ts`, inte mot riktiga Supabase.
- Enligt Supabase-dokumentationen tas obekräftade identiteter bort vid en sådan koppling. Det skyddar mot att någon förregistrerar en adress. Det är **inte provat här** och bör provas i staging med ett testkonto.

## Panelsteg (Philip, eller CHROME efter uttryckligt godkännande)
Allt nedan är gratis. Hemligheten (Client secret) läggs av Philip direkt i Supabase, aldrig i Git eller i chatten.

1. **Google Cloud Console** (ett projekt för Orqestra):
   - OAuth-samtyckesskärm: appnamn Orqestra, supportadress, domänen `orqestra.se`, och omfången `openid`, `email` och `profile`.
   - Credentials → OAuth client ID → Web application:
     - Authorized JavaScript origins: `https://app.orqestra.se`
     - Authorized redirect URI: `https://pcvfhmoedimxzpvsybkh.supabase.co/auth/v1/callback`
2. **Supabase Commercial** (`pcvfhmoedimxzpvsybkh`, aldrig Dev eller Tentify):
   - Authentication → Sign In / Providers → Google: slå på, och klistra in Client ID och Client secret.
   - Authentication → URL Configuration → Redirect URLs: lägg till exakt `https://app.orqestra.se/app/`. Inga jokertecken. För staging också `https://staging.orqestra.se/app/`.
3. **Webbservern** (produktionsändring, kräver Philips godkännande):
   - Sätt `ORQESTRA_GOOGLE_SIGN_IN=1` i webbens miljöfil, staging först.
   - Starta om tjänsten via det vanliga driftflödet.

## Kvar att besluta (Philip)
- Att Google-inloggning inte följs av en e-postkod (rekommenderas, och det är så koden gör).
- Webbserverns gräns på nya konton per IP-adress gäller bara registrering med e-post. Konton som skapas via Google begränsas av Supabases egna gränser och av Googles kontoskapande. Det bedöms räcka för betan.
- När skrivbordsappen ska få Google-inloggning som standard: i dag krävs miljövariabeln `ORQESTRA_GOOGLE_SIGN_IN=1` (se nedan).

## Skrivbordsappen (förberedd, avstängd)
- **Flöde (RFC 8252):** "Continue with Google" öppnar systemwebbläsaren mot Supabase med PKCE. Svaret kommer till en engångsserver på `127.0.0.1`, inte till en webbsida, och verifieraren lämnar aldrig huvudprocessen. Servern svarar bara på exakt `/auth/callback` med rätt Host, bara en gång, och stängs efter svaret, efter 10 minuter eller när en ny inloggning startar. Koden: `apps/desktop/src/main/teams/oauth-loopback.ts`.
- **Portar:** 53682, 53683 och 53684, i den ordningen. Är alla upptagna säger appen det.
- **Panelsteg i Supabase Commercial**, utöver webbens: lägg till exakt dessa tre i Redirect URLs, utan jokertecken:
  - `http://127.0.0.1:53682/auth/callback`
  - `http://127.0.0.1:53683/auth/callback`
  - `http://127.0.0.1:53684/auth/callback`
- **Påslag:** `ORQESTRA_GOOGLE_SIGN_IN=1` i miljön när appen startar. Utan den visas ingen Google-knapp i skrivbordsappen.
- **Provat:** i `oauth-loopback.test.ts` med riktiga uttag på 127.0.0.1 och Supabase-attrappen:
  - koden tas emot en gång;
  - fel sökväg och fel Host vägras;
  - upptagen port går vidare till nästa;
  - avbrott och tidsgräns fungerar;
  - en kod för en annan inloggnings challenge vägras;
  - rätt kod loggar in.

  **Inte provat:** mot riktiga Google och Supabase, eller i en byggd app på Windows och macOS.
