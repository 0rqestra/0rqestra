# Gästläge på orqestra.se – plan

**Status 22 december 2026:** riktningen och siffrorna i punkt 1–4 är godkända av Philip. Inget är byggt eller påslaget.
Riktiga anonyma AI-anrop kräver Philips godkännande av den färdiga lösningen.

## Beslut (Philip, 22 december)

- orqestra.se ska fungera som chatgpt.com: man kommer direkt till en chatt och kan skriva utan konto. Sidan ska inte
  längre se ut som en vanlig hemsida.
- En gäst utan konto får väldigt lite: motsvarande några få enkla chattar. Vid fler eller tyngre chattar stängs chatten
  och en ruta ber personen logga in eller skapa konto.
- Gästläget får inte kosta något, och det får inte finnas en risk att det plötsligt kostar mycket.

## Så blir det gratis och säkert

1. **Bara gratismodeller.** Gäster får bara Cloudflare Workers AI på gratisplanen (Mistral Small 3.1, med GLM 4.7
   Flash och Llama 3.3 som reserv; ordningen ändrad av Philip 22 december eftersom GLM tänker länge innan den svarar), som gatewayen redan har stöd för. Cloudflare stoppar med 429 när dygnets gratiskvot är
   slut, i stället för att debitera. Gästläget går **aldrig** vidare till en betald modell: när kvoten är slut visar
   sidan "Skapa konto för att fortsätta". Cloudflare-kontot måste ligga kvar på gratisplanen.
2. **Gräns per gäst** (godkänt): 3 meddelanden och högst 6 000 tokens per dygn. Varje svar högst 600 tokens, varje
   meddelande högst 2 000 tecken. Inga verktyg, filer, bilder, sökningar, projekt eller molnkörning.
3. **Gräns för alla gäster tillsammans** (godkänt): 500 gästmeddelanden per dygn, så att gästerna inte förbrukar den
   gratiskvot som också används som reserv för inloggade.
4. **Per IP-adress** (godkänt, ändrat 22 december): högst 20 nya gäster per IP och dygn (inställbart med `ORQESTRA_GUEST_NEW_PER_DAY` i webbserverns env-fil, 1–1000) och 5 meddelanden per minut. Gränsen var först 2, men en skola, ett kontor eller ett wifi delar en adress, och då stoppades alla efter två gäster. Nätverksgränsen svarar `guest_network` och minutgränsen `guest_slow_down`, så sidan inte säger att frågorna är slut till någon som inte har frågat. IP-adressen sparas bara som
   hash med ett salt som byts varje dygn.
5. **Botskydd:** Cloudflare Turnstile (gratis) innan första meddelandet. Token kontrolleras på serversidan.
6. **Ingen inloggning för gäster.** En egen Edge Function (`guest-chat`) svarar gäster utan Supabase-konto, så Auth
   behöver inte ändras och gäster räknas inte som användare. Bara räknare sparas (tabellen `guest_usage`), aldrig text.
7. **Inget sparas.** Gästens chatt finns bara i webbläsarfliken. Skapar gästen konto följer det senaste meddelandet
   med till appen som utkast, som i dag.
8. **Av som standard.** Funktionen svarar bara när `GUEST_CHAT_ENABLED=true` är satt i Commercial, och startsidan
   visar gästchatten bara när sidans config säger det. Annars fungerar sidan som i dag: meddelandet följer med till
   inloggningen.

## Ordning (en PR per steg)

1. Den här planen.
2. Startsidan i chattstil: sidomeny, chatten i mitten, "Log in" och "Sign up" uppe till höger. Inga AI-anrop. Resten av
   webbplatsen (priser, nedladdning, hur det fungerar) nås från sidomenyn.
3. Migreringen `guest_usage` (bara Commercial, inte tillämpad) och Edge Function `guest-chat` bakom flaggan, med tester.
4. Startsidan kopplas till `guest-chat` när flaggan är på, med rutan "Log in / Sign up" när gränsen är nådd.

## Vad Philip gör innan gästläget slås på

- Bekräftar att Cloudflare-kontot är på gratisplanen.
- Skapar en Turnstile-widget för orqestra.se (gratis) och lägger dess hemlighet som secret. Aldrig i Git.
- Godkänner migreringen för Commercial och sätter `GUEST_CHAT_ENABLED=true`.
- Driftsätter `guest-chat` med den manuella knappen (Supabase functions, `--no-verify-jwt`).
- På webbservern: `ORQESTRA_GUEST_CHAT=1` och `ORQESTRA_TURNSTILE_SITE_KEY=<widgetens publika site key>` i
  webbserverns env-fil (`/etc/orqestra-web/*.env`, se `apps/web/deploy/install.sh`). Site key är publik och ingen hemlighet. Utan båda visar startsidan ingen gästchatt, och webbservern
  vägrar anrop till `guest-chat`.

## Första svaret (22 december, kväll)

**Uppmätt av Chrome i produktion** (gh-83eccc65a231): fråga 1 tog 10,5 s. Av det gick 6,3 s åt till att vänta på Turnstile, 1,9 s till `action=start` och 2,2 s till `action=chat`. Fråga 2 och 3 tog 1,0 s var.

**Ändrat (beslut av Philip):**
- Turnstile startar när sidan har laddats, och widgeten hämtar själv en ny token om den gamla går ut (`refresh-expired: auto`).
- `action=start` körs i bakgrunden när besökaren börjar skriva, aldrig vid sidladdning, så att sidvisningar inte förbrukar gästplatser. Fliken skapar högst en gäst.
- Trycker besökaren Enter innan starten är klar, väntar sidan på den start som redan pågår. Misslyckas starten görs den om vid Enter, utan någon felruta i förväg.
- Robotkontrollen och alla gränser är oförändrade.

**Mätning av `action=start`:** funktionen skickar headern `x-orqestra-timing`. Den innehåller:
- `verify`: Turnstiles siteverify, i ms;
- `db`: `guest_chat_start`, i ms;
- `function`: hela funktionen, i ms;
- `cold`: 1 om det var funktionskopians första anrop;
- `age_s`: hur länge kopian har körts.

Webbservern lägger till `server-timing: backend;dur=…`. Det är tiden från webbservern till Supabase och tillbaka. Kallstart och nätverk motsvarar ungefär `backend` minus `function`. Headrarna innehåller bara tider.
