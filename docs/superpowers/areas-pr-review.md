# Granskningslista: Områden (PR 245 till 249)

Skriven 2026-12-20 för Edwin. Ingen kod är ändrad, inget är körd mot Supabase och ingen ny PR är öppnad. Jag har inte gjort någon provmerge; det som står om
konflikter bygger på att jag läst vilka filer och vilka rader varje PR rör (se avsnitt 2). Etiketter: **Läst** = läst i koden eller via GitHub, **Antagande** = inte kontrollerat.

## 1. Ordning och baser

| PR | Gren | Bas | Innehåll |
|---|---|---|---|
| [245](https://github.com/SEASTICK/0rqestra/pull/245) | `claude/areas-db` | `main` | Databasen |
| [246](https://github.com/SEASTICK/0rqestra/pull/246) | `claude/areas-client` | `main` | Klienttjänsten |
| [247](https://github.com/SEASTICK/0rqestra/pull/247) | `claude/areas-ui` | `claude/areas-client` | Gränssnittet |
| [248](https://github.com/SEASTICK/0rqestra/pull/248) | `claude/areas-propose` | `claude/areas-ui` | Förslag på områden |
| [249](https://github.com/SEASTICK/0rqestra/pull/249) | `claude/live-view-migration` | `main` | Live-vyns migration flyttad |

**Läst via GitHub:** baserna ovan är rätt, och varje gren utgår från nuvarande `main` (`8cfedca`). 247 ligger på 246:s gren och 248 på 247:s, så de ska mergas i ordningen
**245, 246, 247, 248**. 249 beror inte på någon av dem. GitHub visar alla fem som *mergeable*; 249 stod som *unstable* för att dess kontroller ännu inte var klara när jag tittade.
`main` mergas med sammanslagningscommits (historiken har "Merge pull request #…"), så de stackade grenarnas historia förblir hel. Efter varje merge ska nästa PR få bas `main` (GitHub gör det normalt av sig självt om grenen tas bort efter mergen).

---

## PR 245: Databasen (bas `main`)

**Vad:** tabellen `project_areas`, tre funktioner (`upsert_project_areas`, `delete_project_area`, `update_project_area_notes`), signalen `areas_changed` (högst en per 10 s och projekt), ett återställningsskript och ett lokalt SQL-test (13 fall). Migrationen heter `20261221090000_project_areas.sql` och är deklarerad för `dev` och `commercial`.

**Titta på:**
1. Behörigheten: strukturen kräver `private.can_configure_workspace` (ägare och workspace-admins), anteckningarna `private.require_project_editor`; ingen skriver direkt i tabellen (RLS: bara läsning för medlemmar).
2. Skydden i `private.area_text`: längd, lokala sökvägar och nyckelmönster stoppas även i databasen, plus taken (30 skrivningar per person och minut, 30 områden, 10 beslut).
3. Återställningen (`supabase/rollback/20261221090000_project_areas_rollback.sql`) tar bara bort det migrationen lade till, och deklarationen i `migration-environments.json`.

**Inte provat:** mot någon riktig Supabase (Dev eller Commercial); riktig Realtime (signalen provades mot ett stand-in); `supabase/tests/local/fingerprint.sh`. SQL-testet körs lokalt och **inte i CI** (CI har ingen PostgreSQL): jag körde det på PostgreSQL 16.15, 13 av 13. Philips godkännande krävs innan något körs.

---

## PR 246: Klienttjänsten (bas `main`)

**Vad:** `areas.ts` läser områdena och härleder prickarna (arbetar här, planerad, behöver hjälp, saknar ägare) ur registret, reservationer och claims som redan finns. Den rensar text före sändning och har klienten mot de tre funktionerna. `areas_changed` får vyn att läsas om.

**Titta på:**
1. `deriveDots`: när räknas något som grönt (aktiv registerpost, reservation eller claimad uppgift) respektive ihåligt (planerad), och hur "saknar ägare" bestäms (den som senast avslutade en uppgift har lämnat teamet och ingen överlämning är skriven efter den).
2. `areaText` och `areaPayload`: det som får lämna datorn och hur lokala sökvägar och nyckelmönster rensas.
3. Att `fetchAreas` tyst ger inga områden på en server utan migrationen, så inget annat förändras.

**Inte provat:** mot riktig Supabase; "saknar ägare" mot riktiga data (den bygger på att `shared_task_view` bär den senaste avslutade uppgiften, ett antagande); tider jämförs med appens klocka och inte serverns. **Hittat vid den här granskningen:** koden *läser* etiketten `area:<nyckel>` men **ingenting skriver den** på planens uppgifter. Ett område utan mappar lyser därför aldrig i dag; bara områden med mappar gör det. Det sades i PR 246 och 248 som att Managern sätter etiketten, och så är det alltså inte byggt ännu.

---

## PR 247: Gränssnittet (bas `claude/areas-client`)

**Vad:** avsnittet Areas i Team Bridge: lista med prickar som har både form och ord, anteckningar (status, behöver hjälp, överlämning, vad området erbjuder, beslut), raderna Whole project och Other files, och "Focus here". Fokus ändrar bara Managerns lägesbild (områdets mappar och en brief på högst 1 200 tecken) på den här datorn.

**Titta på:**
1. Prickarna: att varje märke har text, och att hovringen visar vem och vad (`areas-ui.mjs`, `Areas.jsx`).
2. Fokus: bara lokalt, ingenting skickas, briefen kapas vid 1 200 tecken (`areaBriefText`) och markeras som data från teamet.
3. Ändringen av varningstexten i `task-registry.ts` ("the work area" blev "the area"): bara texten, inte funktionsnamn eller kolumner.

**Inte provat:** **gränssnittet är inte sett i en körande app**: ingen Electron-körning, ingen skärmbild, ingen skärmläsare och inget tangentbordstest. `updateAreaNotes` är inte provad hela vägen genom IPC. Fokus överlever inte en omstart. Ingen mätning av om fokus sparar tokens: det är ett förslag.

---

## PR 248: Förslag på områden (bas `claude/areas-ui`)

**Vad:** regler över toppmapparna ger ett förslag utan modellanrop när det finns 2 till 12 mappar. Modellen förfinar bara när reglerna inte ser struktur eller vid "Suggest better", och svaret cachas lokalt på målet. Ägaren godkänner alltid; först då sparas områdena.

**Titta på:**
1. Att inget skickas före godkännandet, och vad modellen får se: projektnamn, målet i en mening och mappnamn med antal filer (aldrig innehåll). Anropet går till användarens eget AI-verktyg, inte till Supabase.
2. `askModel` i `main.ts`: vägrar mätta API-anslutningar, kör i en tillfällig mapp, men kontrollerar inte kvarvarande användning som Planner gör.
3. Reglerna (`proposeByRules`): bara toppmappar, och mappar med blanksteg erbjuds inte.

**Inte provat:** **ingen riktig modell** (testerna använder ett skriptat verktyg, samma mönster som `team.test.ts`); gränssnittet är inte sett i en körande app; hela kedjan mot databasen. Inget automatiskt förslag vid projektets start (ägaren trycker). Målet skrivs i förslagsrutan, inte vid skapandet.

---

## PR 249: Live-vyns migration flyttad (bas `main`)

**Vad:** `supabase/proposed/20261216100000_live_view.sql` är flyttad till `supabase/migrations/20261218143256_live_view.sql` (`git` visar 100 % likhet), återställningen likaså (85 %: bara rubrikkommentaren är ändrad), deklarerad för `dev` och `commercial`, och två tester och två dokument följde med.

**Titta på:**
1. Versionsnumret `20261218143256`: det är **Edwins uppgift om vad Dev har** och inte kontrollerat mot Dev (jag får inte röra Supabase). `20261216100000` var redan upptaget av `cloud_production`. Philip kan kontrollera läsande (se PR-texten).
2. Att den är deklarerad för både `dev` och `commercial` fast den, så vitt jag vet, inte är körd i Commercial. Philip bestämmer.
3. Att `rollback-live-view.local.mjs` och `live-view.pg.test.ts` följer med flytten.

**Inte provat:** mot Dev eller Commercial; `commercial-order.local.mjs` (ordningen för Commercial) är inte körd. Lokalt: rollback-testet PASS och 75 av 75 i de berörda testfilerna. CI var inte klar när jag tittade.

---

## 2. Kontroller

### Går de att merga i ordningen 245, 246, 247, 248, med 249 oberoende?
- **Baser:** rätt, se avsnitt 1.
- **Filer som rörs:** 245 rör bara `supabase/` (4 filer). 246 rör sju filer i `apps/desktop/src/main/teams/`. 247 och 248 bygger vidare på 246 (gränssnitt och förslag). **Ingen fil förekommer i både 245 och 246**, och inget av 245/246/247/248 rör någon av 249:s filer utom `supabase/migration-environments.json` (bara 245).
- **En verklig konflikt: 245 och 249 i `supabase/migration-environments.json`.** Båda lägger till sin post på exakt samma ställe, direkt efter posten för `20261218120000_admin_aal2.sql`. Den som mergas sist får en textkonflikt. Lösningen är trivial: behåll båda posterna (läst i diffarna). Allt annat i 249 påverkar inte Områdena.
- **Migrationsordningen** avgörs av filnamnen och inte av mergeordningen: `20261218143256` (249) kommer före `20261221090000` (245) i en ny databas, och 245 beror bara på äldre migrationer.
- **Inte gjort:** en provmerge av hela kedjan. Jag försökte, men sandlådans säkerhetskontroll stoppade den, så jag nöjde mig med att läsa filer och diffar. GitHub visar *mergeable* per PR mot sin egen bas, men det täcker inte konflikter mellan PR:er (som den ovan).

### CI
Windows- och macOS-kontrollerna (Check och Build) är gröna för 245 till 248 (länkar nedan); 249:s var inte klara. De fyra tester som misslyckas i min utvecklingsmiljö (`access.test.ts`, `deploy-tools.test.mjs`) misslyckas där även på `main`, men **CI är grön**, så de beror på miljön. [245](https://github.com/SEASTICK/0rqestra/actions/runs/50615816271), [246](https://github.com/SEASTICK/0rqestra/actions/runs/50618307965), [247](https://github.com/SEASTICK/0rqestra/actions/runs/50618860019), [248](https://github.com/SEASTICK/0rqestra/actions/runs/50619775319), [249](https://github.com/SEASTICK/0rqestra/actions/runs/50621105271). CI kör inte det lokala SQL-testet i 245.

### Lagras något förbjudet i Supabase?
Det som skickas går genom tre funktioner (`upsert_project_areas`, `delete_project_area`, `update_project_area_notes`; läst i `areas.ts`). Fälten är nyckel, namn, syfte, mappar, beroenden, ordning, status, "behöver hjälp" med orsak, överlämning, vad området erbjuder, beslut och en etikett för kontroll.

| Fråga | Läst i koden |
|---|---|
| **Kommandon** | Det finns inget fält för ett kommando. `check_label` är en etikett på högst 40 tecken, och **ingenting i gränssnittet eller tjänsten sätter den** (sökning efter `checkLabel` ger bara typen och rensningen), så i dag skickas den tom. Ingen kod läser den för att köra något. Skyddet är designen, inte en kontroll av innehållet: en person kan skriva något som ser ut som ett kommando i en fri anteckning, och inget upptäcker det. |
| **Promptar och chatt** | Ingen kodväg skickar dem. Områdesbriefen och fokus byggs lokalt för Managerns lägesbild. Modellanropet i PR 248 går till användarens eget AI-verktyg (projektnamn, målet i en mening, mappnamn och antal), inte till Supabase. Målet sparas inte i klartext, bara en hash i den lokala cachen. Managern skriver inget utkast ur chatt (det som designen tillät är inte byggt). |
| **Filinnehåll** | Inget. Mappar och sökvägar (namn) skickas när ägaren godkänt, och antalet filer per mapp skickas aldrig. |
| **Lokala sökvägar** | Klienten rensar (`scrubLocalPaths`: enhetsbokstav, UNC, `~/`, `/Users`, `/home`, `/var`, `/tmp` m.fl.) och mappar går genom `normalizeRepoPath`. Databasen stoppar `C:\`, `/Users/` och `/home/` i text men **inte** UNC, `~/` eller `/var`. Eftersom ingen skriver direkt i tabellen, bara genom funktionerna och klienten, är det en smalare spärr än klientens, inte ett hål i praktiken; men en annan klient skulle kunna slippa igenom det. |
| **Nycklar och lösenord** | Klienten och databasen stoppar tydliga mönster (privat nyckel, `sk-ant-`, `ghp_`, `AKIA…`, `xox…`). En fri text kan ändå innehålla något som mönstren inte känner igen. |

Kvar att veta: anteckningar är text som människor skriver och är synliga för alla i projektet. Designen minskar risken (fält med tak, rensning, varning i rutan) men kan inte garantera att texten är ofarlig.

## 3. Sådant att ha med sig vid granskningen
- `area:<nyckel>`-etiketten skrivs inte av något än (PR 246). Områden utan mappar lyser därför inte.
- Prickarna är en mjuk signal: handredigeringar och andra verktyg syns inte, och texten säger det.
- Tokenbesparing av fokus, regler först och cachen är ett **förslag** tills det är mätt; ingen PR påstår en siffra.
