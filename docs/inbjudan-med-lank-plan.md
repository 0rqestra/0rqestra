# Bjud in en lagkamrat med en länk (del C): plan

Senast uppdaterad 19 december 2026. Gäller utvecklingsappen (Dev, `wlwspolislzdkdqukdfd`) först. **Status: förslag, väntar på Philips godkännande. Ingen kod är skriven och ingen migrering är körd.**

Det som står som **Beslut** är redan så i koden eller har Philip bestämt. Allt som står som **Förslag** är mitt förslag och ändras utan kostnad innan godkännandet.

## 1. Hur det fungerar i dag (läst i koden, inte körd mot en riktig server)

Två sätt att bjuda in finns redan:

| | Kodinbjudan | Projektinbjudan till en vän |
|---|---|---|
| Databas | `team_invitations`, `create_invitation`, `revoke_invitation`, `redeem_invitation` (`20261118174731_teams_phase1.sql`) | `project_invites`, `respond_project_invite` (`20261126212451_project_invites.sql`) |
| Vem | Vem som helst med rätt **e-postadress** (kontot måste ha just den adressen, bekräftad) | Bara en **accepterad vän** (kräver konto och en vänförfrågan först) |
| Koden | 24 hex-tecken (96 slumpade bitar), bara `sha256` sparas, visas en gång. Gäller 72 timmar (1–168), en gång, återkallas av ägaren. | Ingen kod: personen ser inbjudan i appen. |
| Vad man får | Medlem (`member`) i **hela laget**, alltså i alla lagets projekt. | Medlem i projektet, men bara om projektet är ensamt i sitt lag (`project_team_has_other_projects` annars). |
| Efter acceptans | Appen laddar om lagen. Personen måste själv länka en lokal kopia av samma GitHub-repo. | `joinProject` gör allt i ett steg: medlemskap, arbetsyta (Orqestra Cloud, egen server eller filer) och öppnar projektet. Väntar på inloggning och fortsätter av sig själv (`resumeJoins`). |
| I appen | Teams → lagets kort → "Invite by email code", mottagaren klistrar in koden under "Join with an invite code" | Kort i appen med "Accept & Join Project" (`ProjectJoin.jsx`) |

Det som saknas för studenter: att bjuda in någon som **inte har konto och inte är vän än**, utan att den personen behöver en lokal kopia av repot, och utan e-post (e-postgränserna beskrivs i `docs/klassrumsinloggning.md`). Appen har ingen egen protokollhandläggare (`orqestra://` är inte registrerad), så en länk måste vara en vanlig `https`-länk.

## 2. Förslag: en länk som bygger på kodinbjudan

**Förslag:** ingen ny kodmekanism. En länk är **samma kod** som i dag (samma 24 tecken, samma hash, samma `redeem_invitation`), med tre tillägg.

### 2.1 Skapa

- Ägaren väljer projektets ⋯-meny → **Add a teammate…** → **Copy invite link**.
- Databas (förslag): `team_invitations` får `project_id uuid null`, `max_uses int not null default 1`, `uses int not null default 0`, och `email` får vara `null` för en länk. En kontroll säger att en rad antingen har en e-postadress (som i dag) eller är en länk med ett projekt.
- Ny funktion `create_invite_link(p_project_id, p_valid_hours default 72, p_max_uses default 1)`. Bara lagets ägare. Bara för ett projekt som är **ensamt i sitt lag** (samma regel som projektinbjudan, så länken aldrig öppnar andra projekt). Högst 168 timmar och högst 10 användningar. Högst 20 aktiva länkar per lag.
- Länken: `https://<webbadress>/app/#join=<kod>`. Koden ligger i **fragmentet** efter `#`, som webbläsaren aldrig skickar till servern och som inte hamnar i serverloggar eller i `Referer`. Webbadressen kommer från appens inställda server. **Öppen fråga till Philip:** vilken webbadress Dev har (Commercial: `web.201-79-3-175.sslip.io/app/`, se `docs/epost.md`).
- Koden visas bara när länken skapas (som i dag) och finns bara som hash i databasen.

### 2.2 Gäller, löper ut, återkallas

- **Förslag:** 72 timmar som standard, som i dag. 1 användning som standard: en länk per lagkamrat. Ägaren kan välja upp till 10 användningar för en liten grupp.
- Varje inlösning räknar upp `uses` under radlåset som redan finns, så två samtidiga inlösningar av en enanvändningslänk ger en medlem (samma teknik som `redeem_invitation`).
- Ägaren ser aktiva länkar (utgång, användningar kvar) i samma lista som kodinbjudningarna och återkallar med den **befintliga** `revoke_invitation`. En återkallad länk kan inte lösas in.

### 2.3 Vad den som öppnar länken ser

1. **Inte inloggad.** Webbappen läser `#join=`, flyttar koden till minnet (tas bort ur adressraden) och visar: *"You're invited to a project on Orqestra. Create an account or sign in to join."* med de befintliga formulären för att skapa konto eller logga in. Ingen information om projektet visas före inloggning: databasen har **ingen** anonym läsning av inbjudningar (**förslag**, så att en kod ensam inte kan användas för att läsa något).
2. **Inloggad, eller efter inloggning/registrering.** Koden löses in automatiskt (samma `resumeJoins`-mönster som i dag: väntar på inloggning och fortsätter av sig själv). Personen hamnar i det delade projektet via befintliga `runJoin`, utan att välja mapp, repo eller server.
3. **Skrivbordsappen.** Länken öppnas i webbläsaren; skrivbordsappen får en ruta **Join with a link** där man klistrar in länken. **Beslut:** ingen `orqestra://`-protokollhandläggare nu (det är en separat beslutspunkt).
4. **Fel.** Ogiltig, utgången, förbrukad eller återkallad länk ger samma enkla text efter inloggning: *"This invite link doesn't work any more. Ask the person who sent it for a new one."* (De befintliga felkoderna skiljer fortfarande på orsakerna internt.)

### 2.4 Vad personen får och inte får

- Medlem (`member`) i det **ena** projektets lag, inget annat. Lagets delade data (gruppchatt, checklista, korta sammanfattningar, filreservationer) syns för medlemmar som i dag.
- **Aldrig** synligt: privata chattar (de finns bara på ägarens dator och skickas inte), andra medlemmars e-postadresser (andra ser bara användarnamn, som i dag), andra projekt i andra lag, ägarens GitHub-inloggning.
- Personen behöver ingen lokal kopia av repot: arbetsytan hämtas via det befintliga flödet (Orqestra Cloud, egen server eller filer).

## 3. Vad jag INTE gör

- Ingen andra kodmekanism, ingen ny tabell för koder, ingen kortare eller gissningsbar kod.
- Ingen anonym läsning av projektnamn eller inbjudningar före inloggning.
- Inget skickande av e-post eller SMS (inget beroende av e-postgränserna).
- Ingen automatisk inloggning eller kontoskapande utan att personen själv väljer.
- Ingen länk som öppnar flera projekt eller hela laget, och ingen länk utan utgångstid.
- Ingen ändring av inloggnings- eller e-postkod (`claude/klassrum-inloggning`).
- Ingen kod som kör mot Dev eller Commercial och ingen migrering som körs: jag skriver bara migrering, återställning och SQL-test.

## 4. Uppdelning i små pull requests (var och en klarar CI själv)

1. **Databas** (`claude/inbjudan-lank-db`): migrering, återställning, SQL-test (`supabase/tests/`), deklaration i `supabase/migration-environments.json`. Förslag: bara Dev, tills Philip beslutar om Commercial. Tester mot lokal PostgreSQL som i `docs/auth-sakerhet.md`.
2. **Appen, skapa länk** (`claude/inbjudan-lank-app`): `teams-service` (skapa, lista, återkalla), "Add a teammate…" med **Copy invite link**, ägarens lista med användningar och utgång. Tester med låtsasservern.
3. **Landning** (`claude/inbjudan-lank-landning`): webbappen läser `#join=`, "Join with a link" i skrivbordsappen, inlösen efter inloggning och felmeddelandena.

Säkerhetsgranskning (`security-review`) körs på varje del och rapporteras i dess PR.

## 5. Frågor till Philip

1. Godkänner du förslaget i avsnitt 2 (samma kod, tre tillägg, ingen anonym läsning)?
2. Vilken webbadress ska länken peka på för Dev?
3. Standard 1 användning och 72 timmar, högst 10 användningar: rimligt för en grupp om 3–5 studenter?
4. Bara Dev i första migreringen, eller både Dev och Commercial?
5. Ska länkägaren (ägaren) vara den enda som kan skapa länkar, eller även medlemmar? (Förslag: bara ägaren, som i dag.)

## 6. Det jag inte har provat

Inget av detta är körd kod. Beskrivningen av dagens beteende är läst i migreringarna och `teams-service.ts`, inte provad mot en server. Att `runJoin` kan startas från en kod i stället för en projektinbjudan är **inte verifierat**: det kan kräva att inlösen också skapar en accepterad rad i `project_invites`, eller att `runJoin` tar ett delat projekt-id. Det avgörs i del 2.
