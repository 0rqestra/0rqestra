# Delbara förhandsvisningar: privat, delad och publik

Status: **förslag** (2026-12-21, Edwin). Ingenting här är byggt, driftsatt eller godkänt. Inga migreringar är skrivna.
Under "Verifierat" står bara det som är läst i koden på `main` (`9ccdf55`). Under "Förslag" och "Öppna frågor" står
det som inte är beslutat.

## Problem

En person som bygger en webbplats, ett API eller ett spel i 0rqestra kan i dag bara se resultatet själv, på sin egen
dator. Andra kan inte öppna det via en länk, flera personer kan inte använda det samtidigt från olika nätverk, och
projektet är bara uppe så länge skaparens dator är det. Då hänvisas personen till externa tjänster som Cloudflare Tunnel
eller ngrok.

## Verifierat (läst i koden)

- **Lokalt:** `apps/desktop/src/ui/Preview.jsx` visar förhandsvisningen i en iframe mot `localhost`. Det finns ingen
  knapp för att dela, publicera eller kopiera en länk.
- **Moln:** `apps/cloud/src/preview.ts` ger varje förhandsvisning ett eget origin, `<token>.<domän>`. Den visar filer
  eller vidarebefordrar till en appserver i körningens container. Se också `docs/molnkorning.md` och
  `docs/molnproduktion.md` (avsnitt 5).
- **Bara ägaren:** en länk kräver en `owner`, och inträde kräver en signerad grant som är bunden till ägarens
  användar-id (`previewGrant`, två minuters livstid, kontrolleras av `supabase/functions/cloud-preview/core.ts`).
  Cookien gäller bara sitt eget origin och högst åtta timmar.
- **Livstid och återkallning:** en länk gäller som standard 60 minuter. `revoke(token)` och `revokeHost(host)` finns i
  workern men har inget gränssnitt.
- **Domänen får aldrig vara appens:** `previewConfig` vägrar `orqestra.se` och underdomäner.
- **Inte driftsatt (enligt `docs/molnkorning.md`):** funktionen `cloud-preview` saknar sina hemligheter i Commercial,
  domänen `orqestra-sites.se` är vald men inte köpt, och agentverktyget som startar en appserver är "inte kopplat än".
- **WebSocket:** jag hittade ingen hantering av `upgrade` i `preview.ts`. Det betyder troligen att WebSocket inte
  stöds i förhandsvisningen, men det är **inte provat**.

## Förslag

### 1. Tre nivåer

| Nivå | Vem får öppna | Inträde |
|---|---|---|
| **Privat** (standard) | Bara ägaren | Som i dag |
| **Delad** | Ägaren och de projektmedlemmar eller inbjudna personer som ägaren valt | Inloggning och en grant som kontrollerar medlemskapet, inte bara ägaren |
| **Publik** | Alla som har länken | Ingen inloggning. Skrivskyddad, tidsbegränsad, med hastighetsgräns |

Standard är alltid privat. Nivån väljs av en person, aldrig av en agent.

### 2. Separata delningslänkar

En delningslänk är ett eget token, skilt från ägarens egen förhandsvisning. Då kan ägaren återkalla den utan att
förhandsvisningen går ner, och flera länkar kan finnas samtidigt. Återkallning använder `revoke(token)` som redan finns.

### 3. Grant för fler än ägaren

I dag är grant och cookie bundna till ett användar-id. Förslag: `cloud-preview` kontrollerar att den som ber om en länk
är ägare eller medlem i projektet och signerar sedan grant för den personen. Workern behöver då en lista över tillåtna
användar-id per länk i stället för ett enda `owner`. Publik nivå skulle inte använda grant alls.
**Det här är en säkerhetsändring i Philips område och kräver hans godkännande innan något byggs.**

### 4. Gränssnitt (Edwins del, UI-text på engelska)

- En Share-knapp i förhandsvisningen med nivåval (Private, Shared, Public) och "Copy link".
- En rad som visar läget: "Only you", "3 people can open this", "Anyone with the link", plus tid kvar.
- En knapp för att stänga av delningen direkt.
- Tydliga fel: "The server is not running", "The link has expired", "You do not have access".
- Förslag, ej beslutat: visa i Live vilka som tittar just nu, via den befintliga närvaron.

### 5. Lagring

Nivå, delningslänkar och medlemslista behöver sparas på serversidan. Det är sannolikt en ny tabell eller nya kolumner
bredvid `cloud_runs`. **Det kräver en ny migration som deklareras i `supabase/migration-environments.json`, och Philip
godkänner den innan den skrivs eller tillämpas.** Den här designen skapar ingen.

### 6. Ändringar syns i den delade vyn

- Filbaserade förhandsvisningar: den lokala vyn laddar om vid ändring (`reloads` i `Preview.jsx`). Om den delade vyn gör
  samma sak är **inte verifierat**.
- Appservrar: beror på agentverktyget som startar servern (Kevin) och på hur workern vidarebefordrar.

### 7. Säkerhetsprinciper

- Ingen agent skapar, ändrar eller återkallar en delning. Det följer `docs/github-autonomy.md`: agenter publicerar
  aldrig själva.
- Publik nivå kräver ett uttryckligt klick och en bekräftelse som säger vad som blir synligt.
- Förhandsvisningar kör kod som modeller har skrivit och ligger kvar på en egen domän, aldrig under appens.
- Hastighetsgräns och storlekstak per publik länk. Siffrorna är öppna frågor.
- Ingen ny betald resurs skapas av det här dokumentet. Domän och droplet köper Philip.

## Ansvar och överlämningar

| Del | Ansvarig | Beroende |
|---|---|---|
| Delningsgränssnitt, nivåval, status, återkallning, närvaro | Edwin | Allt nedan |
| Grant för medlemmar, publik nivå, migration, `cloud-preview`, domän och DNS, driftsättning, WebSocket i workern | Philip | Philips godkännande av grant-modellen |
| Agentverktyg som startar appservern, Manager får bara säga "nåbar" när det är verifierat, upptäckt av serverkommando | Kevin | Ett gränssnitt som visar serverstatus |

Överlämningarna skrivs som GitHub-ärenden när du har godkänt det här förslaget.

## Förslag på uppdelning i pull requests

1. Det här dokumentet (bara docs).
2. Philip: grant-modellen och migrationen, efter godkännande.
3. Edwin: Share-knapp, nivåval och "Copy link" bakom ett flagg-skydd, mot den nya grant-modellen.
4. Edwin: status, felmeddelanden och återkallning.
5. Edwin med Philip: provning mellan olika nätverk enligt `docs/e2e-two-user-plan.md`, när något är driftsatt.

Varje steg ska hålla sig under cirka 400 ändrade rader och klara CI på egen hand.

## Öppna frågor

1. Ska delade länkar gälla längre än 60 minuter, och hur länge får en publik länk gälla?
2. Ska "Delad" bygga på projektmedlemskap, på en separat inbjudan, eller på båda? Inbjudningslänkarna i PR #238,
   #242 och #243 rör att gå med i ett projekt och är ett annat flöde.
3. Behöver publika förhandsvisningar ett botskydd (som i `docs/gastlage-forslag.md`) eller räcker hastighetsgränser?
4. Vad kostar trafiken från publika länkar, och vilken gräns per länk är rimlig? Det avgör Philip.
5. Ska en förhandsvisning leva kvar efter att körningen är klar, och hur länge?

## Ej verifierat

- Att workern klarar WebSocket och annan realtidskommunikation.
- Att den delade vyn laddas om vid ändringar.
- Att flera personer kan använda samma förhandsvisning samtidigt från olika nätverk. Det går inte att prova förrän
  `cloud-preview` och domänen är driftsatta.
- Om pågående arbete i grenarna `product-previews`, `preview-select` och `preview-errors` (49–58 commits före `main`,
  fem veckor gamla) överlappar. Jag har inte kunnat se någons ocommittade arbete.
