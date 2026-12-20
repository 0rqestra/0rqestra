# Share och Areas: UI:t sett med falsk data (2026-12-20)

Status: **rapport, inga beslut.** Ingen produktkod är ändrad. Buggarna längst ner är förslag för Edwin att besluta om.

## 1. Hur det här gjordes, och vad det inte visar

- `npm run build:web -w @0rqestra/web` byggdes med Node 24.24 (gick igenom). Webbygget ger de riktiga CSS-filerna.
- Själva webbappen (som kör huvudprocessen i sidan och pratar med Supabase) startades **inte**: den skulle behöva inloggning, ett team, en molnkopia och en lokal mapp. Det går inte med "ingen riktig Supabase, ingen inloggning, inget nät".
- I stället monteras **de riktiga komponenterna** `AreasSection`, `ShareDialog`/`ShareButton` och `ApplyIncoming` (kompilerade på samma sätt som `build-ui.mjs`) mot en falsk `window.orqestra.teams` med påhittad data, med appens egna CSS-filer i samma ordning som `index.html`. Chromium och Playwright var de förinstallerade. Sidan serverades från `127.0.0.1`; inga anrop gick utanför (kontrollerat: 0 externa anrop, 0 sidfel i konsolen).
- Den falska datan har formen som testerna och komponenterna använder (`areas`, `areaDots`, `shares`, plan, förhandsvisning). Jag återanvände **inte** `fake-supabase.fixture.ts`: den ersätter Supabase för huvudprocessen, men skärmarna här behöver bara vyn som komponenterna får. Det är en avvikelse från uppdraget och en begränsning: formen på datan är läst ur koden, inte hämtad från en riktig körning.
- Verktygen ligger i `2026-12-20-share-ui-look/harness/` (ingen produktkod; sökvägarna i skripten gäller den här sessionen och måste ändras för att köras på nytt).

**Inte kontrollerat:** hela appen (TeamBridge inuti `App.jsx`, riktig data, Electron/Windows), skärmläsare, högkontrastläge, uppmätta kontrastvärden, skärmar under 390 px. Mörkt tema är bara sett för Share-dialogen (och en lista), genom att sätta `data-theme="dark"` i sidan, inte genom appens egen temaväxling.

## 2. Skärmbilder (2x)

Alla i `2026-12-20-share-ui-look/bilder/`.

| Bild | Visar |
|---|---|
| `01-areas-list-full.png` | Areas-listan med fem tillstånd: Docs = ledig, Map = någon arbetar, Engine = planerad, Art = behöver hjälp, Sound = ingen ägare; plus "Whole project", "Other files" och "What changed" |
| `02-share-button-closed.png` | Share-knappen stängd (raden för Map) |
| `03-share-menu-open.png` | Menyn öppen |
| `04-share-dialog-plan.png` | Share-dialogen med plan: fil med mellanslag och åäö, backslash-sökväg (visas med `/`), tre hållna filer, en fil på 31 MB, en krock, notering med åäö |
| `09-disabled-reasons.png` | Avstängd knapp (fyra orsaker, se 3.4) |
| `10-what-changed.png` | "What changed" med tre poster |
| `11-bring-dialog.png` | "Bring into my folder" med en konflikt (Keep mine förvald) |
| `16-menu-keyboard-focus.png` | Menyn öppnad med Enter, fokus på första alternativet |
| `17-grayscale-list.png` | Listan i gråskala |
| `19-dark-share-dialog.png` | Share-dialogen i mörkt tema |

Fler bilder togs men sparades inte här (för stora för git): bortvald plan, tom plan, laddar, resultat efter delning, resultat efter inhämtning, diff, smalt fönster (390 px). De finns inte kvar efter sessionen; kör om skripten om de behövs.

## 3. Per skärm

### 3.1 Areas-listan (`01`, `17`)
**Sett:** fem rader med namn, status, syfte, markering och fyra knappar (Focus here, Share, Bring into my folder, Notes). "Whole project" och "Other files" har bara markering.
**Färg ensam bär ingen betydelse (kontrollerat i gråskala, `17`):** ledig = streckad ring, arbetar = fylld cirkel, planerad = hel ring, behöver hjälp = romb, ingen ägare = triangel. Alla har dessutom ord. Planerad (hel ring) och ledig (streckad ring) skiljer sig litet i storlek, men orden bär betydelsen.
**Ser fel eller oklart ut:**
- Alla knappar ser ut som vanlig text, utan ram eller bakgrund (se B1). Det går inte att se vad som är klickbart, och "Share" ser likadan ut som radens text.
- "Sara and You are working here": "You" med stor bokstav mitt i meningen. Testet i `areas-ui.test.mjs` kräver exakt den texten, så det är avsiktligt. Oklart om det är önskat.
- "Free" visas även bredvid "Needs help" och "No owner". Det kan läsas som en motsägelse (ledig men behöver hjälp). Oklart, inte bugg.

### 3.2 Share-knappen stängd och menyn öppen (`02`, `03`, `16`)
**Sett:** menyn är en liten ruta under knappen med "Share Map now" och "Share with a note…", centrerad text. Fokusringen syns tydligt (`16`).
**Ser fel eller oklart ut:**
- Menyn ritas ovanpå raden under och, i smalt fönster, ovanpå radens egen text. Det är normalt för en meny, men utan synlig knappstil ser den ut som en lös ruta.
- Tangentbord, se 4.

### 3.3 Share-dialogen med plan (`04`)
**Sett:** rubrik, förklaring med gränser, "3 files to share (3.0 MB)", "1 file you removed will be removed from the live copy.", fillista, "Not shared" med skäl per fil, notering, "Share the rest: 3 files" och Cancel.
**Bra:** `map\Kartor och skisser\Östra delen.png` visas som `map/Kartor och skisser/Östra delen.png`; mellanslag och åäö är oskadade; 31 MB-filen står med storlek och regel; krocken har egen text; knappen säger "Share the rest" när något hålls tillbaka.
**Ser fel eller oklart ut:**
- Stora lodräta luckor mellan stycken (varje `<p>` har egen marginal ovanpå `gap:10px`), så dialogen blir hög och luftig (B8).
- Etiketten "Note for your teammates (optional)" ligger på samma rad som fältet och räknaren "25 of 200" sitter tätt intill fältet utan mellanrum (B8).
- Filistan klipps vid 50 poster utan "and N more" (läst i `ShareArea.jsx`, `slice(0, 50)`; **inte sett**, eftersom jag inte gjorde en plan med fler än tre filer). Gränsen är 50 per delning, så det kan vara oåtkomligt i praktiken. Oklart.
- Fel i planen (`plan.blocked`) visas som vanlig text med `role="alert"`, utan fetstil eller ikon. I min falska data låg en borttagningsrad kvar bredvid felet; om en riktig blockerad plan kan ha det vet jag inte.

### 3.4 Avstängd knapp (`09`)
Fyra orsaker syns, var och en bredvid knappen: "Share needs the project's files in Orqestra Cloud.", "This project has no folder on this computer to share from.", "You can view this project but not share changes.", "This area has no folders yet, so there is nothing to share." Texten är kopplad med `aria-describedby`.
**Ser fel ut:** den avstängda knappen ser likadan ut som en påslagen (B2).
(Samma `id` `share-why-<område>` upprepades fyra gånger på min testsida eftersom jag ritade fyra projekt på en sida. I appen finns ett projekt åt gången, så det är en konstruktion i testet, inte en bugg.)

### 3.5 "What changed" (`10`)
**Sett:** tre poster: vem, område, tid, anteckning, antal ("3 files, 1 removed, 2 held back"), filnamn (högst 8, sedan "and 3 more") och "Bring into my folder".
**Ser fel eller oklart ut:**
- En post för ett område som inte längre finns visar nyckeln: "Jonas shared gone" (B6).
- Tiden är webbläsarens språkformat med sekunder: "12/19/2026, 2:05:00 PM". Gränssnittet är engelskt men formatet följer datorn. Sekunderna är brus. Oklart om det är önskat.
- "Bring into my folder" i listan ser ut som text med oregelbundet indrag (B1).
- Hela listan är `aria-live="polite"`. Gissning: en ny delning kan få skärmläsaren att läsa upp mycket. Inte provat.

### 3.6 "Bring into my folder" med konflikt (`11`)
**Sett:** fyra filer: uppdaterad (bockad), ny binär fil (bockad), konflikt (Keep mine förvald, tre alternativ med hjälptext) och en nekad fil (`secret.key`: "Not taken"). Knappen säger "Bring 2 files into my folder".
**Bra:** konflikten kan inte skriva över något utan ett aktivt val; texten förklarar vad varje val gör; antalet i knappen stämmer (2, inte 3).
**Ser fel eller oklart ut:**
- Knappen "Difference" visas även för en binär fil, där diffen bara säger att den inte visas. Liten sak.
- Tillstånden skiljs av ord ("New file", "You changed this file too", "Not taken"); ingen betydelse bärs av färg.
- Samma knappstil-problem som B1.

### 3.7 Mörkt tema (`19`)
**Sett:** dialogens bakgrund är nästan samma mörka färg som den nedtonade sidan, utan kant, så dialogens kanter försvinner (B5).

## 4. Tangentbord (provat i Chromium)

| Steg | Resultat |
|---|---|
| Tab genom listan | Fyra knappar per rad, **och dessutom ett stopp på varje markering** (`span` med `tabindex=0`, nio stopp i listan). Markeringens ord syns redan; stoppet ger bara `title`-texten (vem och vilka uppgifter), som inte visas vid fokus. |
| Enter på Share | Menyn öppnas, fokus flyttas till "Share Map now" (bra). `aria-expanded=true`. |
| Pil ned i menyn | Ingenting händer (B3). |
| Esc i menyn | Menyn stängs, men fokus hamnar på `BODY`, inte på Share-knappen (B3). |
| Tab ur menyn | Menyn stannar öppen (B3). |
| Klick utanför menyn | Menyn stannar öppen (B3). |
| Enter på "Share Map now" | Dialogen öppnas och själva dialogen får fokus. |
| Tab i dialogen | Två stopp (Share, Cancel), sedan lämnar fokus dialogen och går till sidan bakom (B4). |
| Esc med fokus utanför dialogen | Dialogen stängs inte (hanteraren sitter på dialogen). |
| Esc i "Bring…"-dialogen | Dialogen stängs, fokus hamnar på `BODY`, inte på knappen som öppnade den (B4). |
| Enter på avstängd Share | Inget händer, ingen dialog. Knappen är fokuserbar och kopplad till orsaken (bra). |

Mellanslag aktiverar knapparna som vanligt.

## 5. Buggar och förslag att besluta om

Tolkning: **Bugg** = är fel enligt vad som sågs. **Att besluta** = kan vara avsiktligt eller en smaksak. "Sett" = i webbläsaren; "läst" = i koden.

| # | Vad | Bugg? | Hur säkert |
|---|---|---|---|
| B1 | Klassen `secondary-button` finns i **ingen** CSS-fil (sökt i hela repot: används bara i `Areas.jsx`, `ShareArea.jsx`, `ApplyIncoming.jsx`). Appens grundregel är `button{border:0;background:none}`, så alla knappar i Areas, Share och Bring ser ut som text. Resten av appen använder `className="button"`. Följd: ingen synlig klickbarhet, "Cancel" och "Share the rest" ser lika viktiga ut. | Ja | Sett + sökt |
| B2 | `aria-disabled`-knappen "Share" ser påslagen ut: beräknad opacity 1 och markör `pointer` (påslagen knapp: samma). Den äkta `disabled`-knappen "Share the removals" tonas ner (opacity .4). Orsaken står bredvid, så innehållet förloras inte, men utseendet ljuger. | Ja (utseende) | Sett (beräknade stilar) |
| B3 | Share-menyn: Esc flyttar inte tillbaka fokus till knappen; pil upp/ned fungerar inte trots `role="menu"`; Tab ur menyn och klick utanför stänger den inte. | Ja (tillgänglighet) | Sett |
| B4 | Dialogerna har `aria-modal="true"` men ingen fokusfälla: Tab lämnar dialogen, och då fungerar inte Esc. När en dialog stängs går fokus till `BODY`, inte tillbaka till knappen som öppnade den (sett för "Bring…"; för Share-dialogen sågs bara att Esc inte fungerade utanför dialogen). | Ja (tillgänglighet) | Sett |
| B5 | `--pt-card` definieras bara inom `.project-tree` (`tree.css:3`), men `.apply-dialog` och `.share-items` använder `var(--pt-card, Canvas)`. Team-panelen ligger utanför trädet (läst: `AreasSection` renderas från `TeamBridge.jsx`, som `App.jsx` monterar; `.project-tree` sitter i `ProjectTree.jsx`). I mörkt tema blir dialogen `Canvas`, nästan lika mörk som den nedtonade sidan, utan kant. Sett i testsidan med `data-theme="dark"`, inte i hela appen. | Troligen ja | Sett i test + läst |
| B6 | Post i "What changed" för ett borttaget område visar den råa nyckeln ("Jonas shared gone"). `entryLine` använder `areaName \|\| areaKey`. | Att besluta | Sett + läst |
| B7 | Tiden i "What changed" har datorns språkformat med sekunder. | Att besluta | Sett |
| B8 | Dialogens luckor mellan stycken är stora; räknaren "25 of 200" sitter tätt mot fältet; etiketten och fältet på samma rad. | Utseende | Sett |
| B9 | Markeringarna är `tabindex=0` utan roll; `title` visas inte vid tangentbordsfokus. Antingen ta bort tabindex eller visa texten på ett sätt som når tangentbord. | Att besluta | Sett + läst |
| B10 | Filistan i Share-dialogen klipps vid 50 utan "and N more". | Oklart | Läst, inte sett |
| B11 | "Sara and You are working here" (stort Y). | Att besluta | Sett; testet kräver texten |

## 6. Vad jag inte gjorde

- Ändrade ingen produktkod, öppnade ingen pull request, rörde inte Supabase. Gren: `claude/share-ui-look` (baserad på `main`, `70f1695`).
- Pekade inte ut vilka fel som är värda att fixa först; B1 och B2 syns mest, B3 till B5 påverkar tangentbords- och mörkerläge.
