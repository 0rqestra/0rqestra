# Gästläge på orqestra.se – förslag (inte aktiverat)

**Status:** förslag från CODE, 18 december 2026. Inget här är byggt eller påslaget. Riktiga anonyma AI-anrop kräver Philips godkännande.

## Vad som finns nu (PR "Webben: chatten först på orqestra.se")
- Startsidan har en meddelanderuta. Meddelandet skickas inte från startsidan.
- Meddelandet förs till appen i `window.name`, som webbläsaren behåller vid navigering inom samma webbplats. Det hamnar aldrig i adressen, en cookie eller en förfrågan. Appen flyttar det direkt till flikens `sessionStorage`.
- Efter betalösenord och inloggning eller registrering står meddelandet i appens meddelanderuta. Det skickas först när personen trycker på Skicka, med sitt eget konto och sin egen budget.

## Förslag: ett begränsat gästläge
1. **Server-side gräns per gäst**
   - En gäst får en anonym Supabase-session (anonymous sign-in) med en egen användare, så att gatewayens befintliga kreditreservation och avräkning gäller.
   - Gästen får en liten engångskredit, till exempel 0,02 USD.
   - Billigaste lämpliga modell. Inga verktyg, ingen molnkörning, inga filer och inga projekt.
2. **Global gräns**
   - Ett dagstak för alla gäster tillsammans, till exempel 2 USD per dygn, i gatewayen.
   - När taket nås stängs gästläget av automatiskt och visar "Skapa konto för att fortsätta".
3. **Per IP och enhet**
   - Högst 3 gästsessioner per IP och dygn, räknat på serversidan med hashad IP.
   - Hastighetsgräns per minut.
4. **Botskydd**
   - Cloudflare Turnstile, gratis i grundnivån, före varje gästsession. Turnstile-token kontrolleras på serversidan.
5. **Datahantering**
   - Gästchattar sparas inte efter 24 timmar, utom om gästen skapar konto (då flyttas chatten till kontot).
   - Ingen träning. Integritetstexten uppdateras.
6. **Uppföljning**
   - Kostnad och antal gäster per dygn visas i admin. Larm när 80 % av det globala taket är nått.

## Ägarbeslut (Philip)
- Om gästläget ska finnas alls, och vilka belopp som gäller per gäst och per dygn.
- Anonyma inloggningar i Commercial-projektets Auth-inställningar (en panelinställning, ingen kostnad).
- Turnstile-nyckel. Hemligheten läggs av Philip, aldrig i Git.
