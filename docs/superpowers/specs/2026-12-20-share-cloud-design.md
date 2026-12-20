# Share per område för Cloud-projekt: designdokument

Status: **godkänt av Edwin (2026-12-20), tillsammans med GitHub-dokumentet `2026-12-20-share-github-design.md`.** Version 2 med Edwins svar (avsnitt 11).
Ingen Share-kod är skriven. Bygget får inte börja förrän (1) Edwin sagt till, (2) PR [#245](https://github.com/SEASTICK/0rqestra/pull/245) till [#248](https://github.com/SEASTICK/0rqestra/pull/248) (Områden) är
mergade i ordning; i dag är alla fyra öppna. Live-vyns migration (flyttad av Edwins uppdrag) ligger i PR [#249](https://github.com/SEASTICK/0rqestra/pull/249) och ska också mergas före Share-migrationen. Skrivet 2026-12-20 på branchen `claude/share-design` (bas `claude/areas-propose`).
Inget är provkört: designen bygger på läst kod, och inget har körts, migrerats eller mätts. Inget i Supabase är rört eller läst.

Etiketter som i områdesdokumentet: **[Beslut]** Edwin har sagt det, **[Förslag]** mitt förslag, **[Läst]** läst i kod (fil angiven),
**[Antagande]** inte kontrollerat.

## 1. Vad Share är

**[Beslut]** En person trycker **Share** på ett område. Då får kollegorna de ändrade filerna i det området, och ser "Edwin shared
Characters" med en valfri notering ("added hat, needs the new sprite sheet"), utan att någon publicerar till GitHub. Cloud är
live-kopian och GitHub är bara för publicering: Share gör aldrig commit eller push. Share är en knapp en människa trycker, aldrig något
en agent gör. Filerna går genom Cloud-kopian och den befintliga synkmotorn; beskedet går över Supabase Realtime. Kollegor får ändringarna
automatiskt. Share finns bara när Cloud-synk är på; annars visas knappen avstängd med en rad om varför. Bara samordningsdata och
filerna själva lämnar datorn, och filerna går bara till projektets Cloud-kopia. Pausknapp och "dela när kontroller går igenom" är en senare uppgift.
Idén ska fungera för alla projekttyper: Share ser mappar och filer, inte språk eller filtyper.

## 2. Vad som finns i dag (kontrollerat i koden, inte körd)

| Del | Finns? | Var |
|---|---|---|
| Bron "min mapp till Cloud-spegeln" | **Ja**, men bara som *automatisk, hel mapp*: den startas för byggaren när live-vyns läge inte är `off` (`LiveService`), bevakar mappen och kopierar 2,5 s efter senaste ändring. Ingen "Share"-knapp, inget stöd för att begränsa till en mapp. | `main/live/live-outbox.ts` (`LiveOutbox`, `start`, `trigger`, `copyOnce`), `live-service.ts:137-146` |
| Kopierar bara ändrade filer (hash) | Ja | `live-outbox.ts` (`there === mine`) |
| Rör inte det någon annan ändrat i spegeln | Ja: en sådan fil rapporteras som `clashes` | `live-outbox.ts` |
| Strängare filter (nycklar, `.env`, `.git`, dolda namn, nyckelmönster i innehållet) | Ja, byggt | `main/live/live-filter.ts` (`liveWithheld`, `looksLikeKey`) |
| Publicera till GitHub (användarens knapp, aldrig agent) | Ja, separat | `main/live/live-publish.ts` |
| Live-vy, förhandsvisning av en skrivskyddad kopia | Ja | `live-service.ts` (`previewCopy`, rad 382) |
| Synkmotorn (Cloud-spegeln, konflikter) | Ja | `main/workspace/workspace-sync.ts` |
| Områden, pricken och namngivna områdesmappar | **Nej, inte mergat** (PR #245–#248) | — |

**Tre fynd som formar designen:**
1. **Bron är redan automatisk.** När live-läget är på kopieras allt 2,5 s efter varje ändring, för hela mappen. Då finns inget att "dela": allt delas redan. Share per område är därför ett *annat sätt att köra bron*: en körning som sker när personen trycker, begränsad till områdets mappar.
2. **Bron startas bara för byggaren** (ägare eller workspace-admin) och bara när live-läget inte är `off` (`live-service.ts:137`). Och när live-läget är på blir **övriga medlemmars kopia skrivskyddad** (`liveReadOnly`, `teams-service.ts:2341`). En vanlig redaktör kan alltså inte skicka upp något medan live-vyn är på.
3. **Kollegans filer hamnar i *spegeln*, inte i kollegans arbetsmapp.** Bron skriver aldrig i en arbetsmapp (`live-outbox.ts`, huvudkommentaren), och förhandsvisningen läser en egen skrivskyddad kopia (`live-copy`, `live-service.ts:385`). Edwins exempel ("kollegan ser hatten när hen testar appen") fungerar alltså **bara om kollegan testar från live-kopian**, inte från sin egen arbetsmapp. Se fråga 1.

### Live-vyns migration: kontrollerat och antaget

Edwin säger att live-vyn finns i Dev som migration `20261218143256`. Jag har inte läst något i Supabase (jag får inte röra det), så jämförelsen gäller bara filerna.

- **[Läst]** Filen `supabase/proposed/20261216100000_live_view.sql` (223 rader) har inte ändrats sedan sin senaste commit `23e677e` den 16 dec: `md5` för filen i `main` och för filen i den commiten är identiska (`da208b59…`). Dev-migrationen kom två dagar senare. Det **stöder** att det som kördes är den här filen, men bevisar det inte.
- **[Läst]** Filen finns **inte** i `supabase/migrations/` och står inte i `migration-environments.json`. Steg 6 i `docs/live-view-rollout.md` ("flytta filerna till `migrations/`") är alltså inte gjort. Dev har alltså en migration som repot inte har, så repot och Dev skiljer sig åt.
- **[Läst]** Filen använder inte kolumnerna från `…090000` (`file_signal_at`, `work_signal_at`); den använder bara `live_mode` och `live_signal_at` på `shared_projects` och tabellen `live_notes`. Den beror på hjälpfunktioner som finns i äldre migrationer (`private.is_project_member` m.fl.; jag har listat namnen, inte kontrollerat varje definition).
- **[Antagande]** Att Dev-migrationen är exakt den här filen. Philip kan jämföra läsande, som `live-view-rollout.md` gör: `md5(pg_get_functiondef(...))` för `add_live_note`, `decide_live_note`, `set_live_mode` och en kontroll att `live_notes`, `live_mode` och `live_signal_at` finns. Jag kör inget av det.
- **[Antagande]** Att live-vyn inte är körd i Commercial. Rollout-dokumentet planerade Dev först; jag vet inte status.
- **[Beslut] Flytt:** Edwin har bett att live-vyns migration flyttas in i `supabase/migrations/` först. Det är gjort i PR #249 som `20261218143256_live_view.sql` (Dev-versionsnumret enligt Edwin; `20261216100000` är upptaget av `cloud_production`), deklarerad för `dev` och `commercial`, inte körd i Commercial. Philip får veta det i PR:en. Inget är körd mot Supabase.
- **Följd för Share:** Share behöver **inte** live-vyns tabeller. Den lägger en egen liten tabell och funktion (avsnitt 5), så den fungerar även om live-vyn aldrig körs i en miljö. Den delar däremot bron och spegeln.

## 3. Gränser för filer och lagring (kontrollerat i koden)

| Gräns | Värde | Var | Vad som händer i dag |
|---|---|---|---|
| Enskild fil, bron | **25 MiB** (`MAX_FILE`) | `live-outbox.ts` | Filen hoppas över **tyst**: `if (f.size > MAX_FILE) continue;`, utan rad i rapporten. Share får inte göra så. |
| Enskild fil, synkmotorn | 25 MiB | `workspace-sync.ts:146, 606-607` | Filen skickas inte upp; ingår i en "för stor"-lista. |
| Enskild fil, databasen | 26 214 400 byte (25 MiB), svaret `too_large` | `private.workspace_limits.max_file_bytes`, `20261203170605_project_workspaces.sql:33, 333-334` | Uppladdningen vägras innan den sker. |
| Enskild fil, lagringen | 26 214 400 byte | bucket `workspaces`, samma migration rad 183-185 | Vägras av Storage. |
| Per projekt (kvot) | 1 GiB som standard, högst 5 GiB (`quota_bytes`) | samma migration rad 42, 346-347 | Svaret `full`; varning vid 95 %. |
| Alla projekt tillsammans | 20 GiB som standard (`total_bytes`) | rad 14, 29 | Vägras. |
| Gamla versioner | sparas `retention_days` (30), räknas i kvoten | rad 14-16 | Kan fylla kvoten. |

**[Förslag] Tak för en Share** (egna, för att inte fylla Realtime eller kvoten): högst **50 filer** och högst **100 MiB** per Share. Skälet är att varje uppladdad fil i dag ger en `workspace_changed` (se avsnitt 7). Större arbete delas i flera Share, eller får vänta på en senare uppgift. **[Beslut] Filer över 25 MiB delas aldrig.** Det sägs tydligt i förkontrollen (avsnitt 6), och Share lovar inget stöd för stora filer. Det är ett **eget känt problem: stora tillgångar** (texturer, ljud, modeller och liknande). De måste i dag delas på annat sätt (till exempel GitHub, eller en delad mapp utanför Orqestra), och en riktig lösning (delade stora filer eller delad uppladdning) är en egen framtida uppgift som ingen här har lovat. Se avsnitt 10.

## 4. Tre sätt att bygga det

| | A. Share = en avgränsad körning av bron (rekommenderas) | B. Bron fortsätter vara automatisk, Share bara annonserar | C. Share laddar upp direkt, förbi spegeln |
|---|---|---|---|
| Filer | Bron kopierar *bara områdets* ändrade filer till spegeln när man trycker; motorn laddar upp | Allt kopieras ändå automatiskt | Egen uppladdningskod mot `sync_put_file` |
| Matchar "dela när jag trycker" | **Ja** | Nej: allt delas redan, så knappen vore bara ett meddelande | Ja |
| Ändring av bron | En liten utökning (en valfri avgränsning av `copyOnce`), ingen omskrivning, **[Beslut]** | Ingen | Ingen, men dubblerar motorn |
| Konflikter | Befintliga: `clashes` i bron, valen "Keep mine / Use theirs / Keep both" i motorn | Samma | Måste byggas om |
| Risk | Måste köras utan att live-vyns bevakning startar | Förvirrande med live-läget | Hög: två vägar upp |

**Rekommendation: A.** Edwin har bestämt att Share byggs ovanpå `LiveOutbox` och att bron inte skrivs om. Förslaget lägger till en valfri avgränsning (vilka sökvägar, vilka mappar) till `copyOnce` och en ny tjänst, `ShareService`, som kör den en gång utan att starta bevakningen. Den automatiska 2,5 s-väntan i `trigger` lämnas orörd (live-vyn använder den som förut).

**Förhållande till live-läget [Förslag]:** Share är till för projekt där live-läget är `off` (standard), där alla redaktörer kan skicka upp. Är live-läget på är bara byggaren (ägare/admin) uppladdare och bron kopierar redan allt; då visas Share avstängd för övriga ("Live view is on: only the builder shares") och för byggaren som en ren annonsering ("Announce") utan egen kopiering. Se fråga 2.

## 5. Datamodell i vanliga ord

**Ny tabell `area_shares`** (en rad per Share): projekt, områdets nyckel, vem (id och namn), tid, **noteringen** (högst 200 tecken), de **filnamnen** som delades (högst 50, repo-relativa sökvägar), antalet **borttagna** och antalet **hållna**, samt tre valfria fält för transporten: `transport` (`cloud` eller `github`), `ref` (vilken gren eller ref kollegan ska hämta) och `commit` (vilken commit). För Cloud är `ref` och `commit` tomma; de finns för att GitHub-transporten ska kunna använda samma tabell (se `2026-12-20-share-github-design.md`) (bara ett tal, inga namn eller skäl till kollegorna). Inget innehåll. Medlemmar läser; ingen skriver direkt. Behållning: de 50 senaste per projekt (städas i samma anrop, som `add_live_note`).

**Ny funktion `record_area_share`** (tar även `transport`, `ref` och `commit`): redaktörer (inte läsroll); området måste finnas; högst 30 anrop per person och minut; noteringen och sökvägarna kontrolleras igen (längd, inga lokala sökvägar, inget nyckelmönster, giltiga repo-sökvägar), som i områdesmigrationen.

**Ny signal `area_shared`** på det befintliga briefs-ämnet, med bara ett versionsnummer. **[Beslut]** högst 1 per 5 s och projekt för nya signaltyper, med samma mönster som `live_signal_at`: ett litet tillståndsbord per projekt. En Share inom fönstret annonseras inte av signalen utan hittas vid nästa avläsning (lokalt direkt hos den som delar, hos övriga inom högst en halv minut); det är en känd svaghet, inte dold.

Migrationen läggs i `supabase/migrations/`, deklareras i `migration-environments.json` (**[Förslag]** `dev` och `commercial`), med återställningsskript och SQL-test mot lokal PostgreSQL, och körs aldrig av mig: Philip godkänner. Den beror på Områden (`project_areas`, PR #245) men inte på live-vyns tabeller.

## 6. Flödet och transportgränssnittet

Knappen pratar bara med ett litet gränssnitt, så att en GitHub-transport (senare uppgift) kan pluggas in utan att knappen eller beskedet ändras:

```
ShareTransport
  kind: "cloud" | "github"
  receives: "auto" | "manual"     // Cloud: filerna kommer av sig själva. GitHub: först när någon trycker Share. Styr texten "arrives when shared".
  available(project): { ok: true } | { ok: false, reason: string }   // en rad text, visas vid avstängd knapp
  plan(paths, area): SharePlan     // vad som skulle delas, utan att skicka något
  send(plan): Promise<ShareOutcome>
  incoming(share): Promise<IncomingSet>   // mottagarsidan: vilka filer en delning innehåller, till det delade applicera-steget (avsnitt 10)
ShareOutcome = { sent[], removed[], unchanged, withheld[{path, why}], tooLarge[{path, size}], clashes[], pending,
                 failed?: { kind: "rejected" | "auth" | "offline" | "no_repo" | "blocked", message }, ref?, commit? }
```
`clashes` och `pending` är Cloud-ord (en fil någon annan ändrat i spegeln; en uppladdning som väntar). En transport utan uppladdningskö, som GitHub, lämnar dem tomma och använder `failed`, `ref` och `commit`.
`CloudTransport` använder `LiveOutbox` (avgränsad `copyOnce`) och synkmotorn. Den känner till Cloud; knappen och beskedet gör det inte.

**Stegen:**
1. **Förkontroll (`plan`), före allt skickas.** Filerna i områdets mappar som skiljer sig från spegeln (hash) räknas. Filer som filtret håller inne (nyckel, `.env`, `.git`, dolda namn, nyckelmönster) och filer över 25 MiB listas. Är summan över 100 MiB, fler än 50 filer eller ryms den inte i kvoten (`project.workspace.usage`, **[Läst]** i `ProjectWorkspaceView`) **vägras hela Share** med en rad om varför, innan något kopierats. Är bara *några* filer för stora eller hållna, visas listan och personen väljer "Share the rest" eller avbryter. Ingenting skickas halvvägs utan att personen sett det.
2. **Kopiering** av de godkända filerna till spegeln (bron, avgränsad). Filer som någon annan ändrat i spegeln hoppas över och rapporteras (`clashes`), aldrig skrivs över.
3. **Uppladdning** av synkmotorn (dess egen takt; Share kallar samma "Sync now" som finns i dag).
4. **Annonsering först när uppladdningen är bekräftad**: `record_area_share` med bara de filer som verkligen kom upp. Kollegorna ser aldrig "shared" före filerna.
5. Kollegans motor hämtar filerna av sig själv (`workspace_changed`, som i dag). Posten "Edwin shared Characters: …" visas på området och i "what changed"-listan.

Inga modellanrop någonstans. Inget kommando körs. Noteringen är text en människa skriver, och rensas (kontrolltecken, lokala sökvägar, nyckelmönster) före sändning, som områdestext.

## 7. Realtime-kostnad

Enhet som i live-dokumentet: `1 + N` meddelanden per signal (3 för två personer). **[Beslut]** högst 1 `area_shared` per 5 s och projekt, alltså högst 12 per minut, 36 meddelanden per minut för två personer, högst cirka 2 200 i timmen. Ett realistiskt pass på 3 timmar med 40 Share ger cirka 120 meddelanden för annonseringarna.

**Den verkliga risken är filerna, inte annonseringen [Antagande, ej mätt]:** varje uppladdad fil ger i dag en `workspace_changed`, och en Share på 50 filer är 50 sådana. Trafikskyddet tar 120 per minut och projekt (`docs/realtime-trafik.md`), och en sammanslagning till 1 per 2 s ligger i *förslag* (`…090000`, inte körd) och i Commercials `…20261218100000_work_log_cleanup.sql` (förslag). Därför gäller 50-filerstaket i avsnitt 3. Byggaren ska mäta signalerna för en Share på 50 filer i testet (`live-baseline.test.ts` har mönstret) och rapportera siffran; jag har ingen.

## 8. Felfall

| Fall | Vad som händer |
|---|---|
| **Anslutningen tappas efter kopiering, före uppladdning** | Filerna ligger i spegeln och motorn laddar upp när anslutningen är tillbaka. Beskedet skickas inte. Personen ser "Saved in your live copy. It uploads when you are back online; press Share again to announce." Inget går förlorat; ingen automatisk annonsering senare (det vore ett dolt tillstånd). |
| **Samma fil ändrad på båda sidor** | (a) Någon annan ändrade filen i spegeln efter bron: filen delas inte, listas som "changed by someone else in the live copy". (b) Motorn ser två samtidiga versioner: den **behåller båda** och visar de befintliga valen *Keep mine / Use theirs / Keep both*. Aldrig tyst överskrivning. |
| **Delvis Share** (några filer kommer upp, några inte) | Annonseringen listar bara de som kom upp; resten visas för den som delar som "not sent" med skäl och en knapp att försöka igen. |
| **För stor fil** | Förkontrollen listar den ("too large: 31 MB, the limit is 25 MB") innan något skickas. Den delas aldrig, och bron får inte hoppa över den tyst som i dag (`continue` utan rapport): den raden ändras i bygget, utan att bron skrivs om. |
| **Hemlig fil i området** | Hålls alltid inne (namn eller innehåll) och räknas bara som ett tal hos kollegorna. Testas (avsnitt 9). |
| **Kvoten full** (`full`) | Vägras innan kopiering, med kvotens siffror. |
| **Området saknar mappar** (bara etikett) | Share avstängd: "This area has no folders yet." |
| **Läsroll eller live-vyn på (för icke-byggare)** | Avstängd med en rad om varför. |

## 9. Test och verifiering som krävs

- **Hemlig fil i ett område delas inte:** `.env`, en nyckelfil, `id_rsa`, en fil som heter något vanligt men innehåller `-----BEGIN … PRIVATE KEY-----`, och `.git/config` ligger i områdets mapp; efter Share finns ingen av dem i spegeln, och de räknas som hållna. Testet är krav, inte önskemål.
- Förkontrollen: en för stor fil, för många filer, full kvot: ingenting kopieras.
- Avgränsningen: bara områdets filer kopieras; en fil i två områden delas av båda; borttagna filer i området tas bort från spegeln, men bara det bron själv skrivit.
- Hash: en oförändrad fil ger ingen kopia och ingen signal.
- Konflikt: spegeln ändrad av någon annan ger `clashes`, aldrig överskrivning.
- Annonseringen: kommer efter bekräftad uppladdning; en tappad anslutning ger ingen annonsering; signalen följer taket (SQL-test).
- Ingen modell, ingen git: en kontroll att Share-koden inte anropar `git`, `gh` eller en modell.
- Mot lokal PostgreSQL för databasdelen (som PR #245), och en skriptad två-personers körning med de fejkade Supabase- och arbetsrumsservrarna som `live-sim.fixture.ts` redan har.

**Manuellt kvar, två personer:** att filerna faktiskt dyker upp hos den andra och att "Keep both" visas vid en riktig krock. Följ `docs/e2e-two-user-plan.md`.

## 10. Så delas bygget (när det är godkänt)

Tre PR:er om cirka 400 rader var, en i taget: (a) bron och Share-åtgärden med tester (avgränsning, förkontroll, filter, ingen tyst överhoppning), (b) annonseringen, "what changed"-posten och databasdelen (för Philip), (c) gränssnittet: knappen med meny, notering, avstängt läge, och vad kollegan ser.

**"Bring into my folder" är det delade applicera-steget (`applyIncoming`), och det byggs före Cloud-varianten.** [Beslut, fråga 1 (b); ordningen avgjord av Edwin] Det behövs för att hatten ska synas när kollegan kör appen från sin *egen* mapp, eftersom delade filer annars bara hamnar i kollegans live-kopia. Ett enda steg används av både Cloud och GitHub-transporten (`2026-12-20-share-github-design.md`, avsnitt 4): källan är live-kopian (Cloud) eller delningsgrenen (GitHub) via `incoming(share)`; det **visar skillnaden**, **kräver ett klick** och **skriver aldrig över lokala ändringar** (Keep mine som standard, Use theirs och Keep both). Ingen modell, ingen git. Det är inte med i Share-PR:erna S1 till S3; byggordningen står i `2026-12-20-share-build-order.md`.

## 10b. Känt problem: stora tillgångar

Filer över **25 MiB** (gränsen i bron, synkmotorn, databasen och lagringen) delas aldrig av Share, och det kommer inte att ändras av den här uppgiften. Det träffar främst texturer, ljud, video, 3D-modeller och stora dokument. Beteende: förkontrollen listar filen med storlek och gräns och delar den inte; "Share the rest" delar övriga. Bron får inte längre hoppa över den tyst. Vem som äger lösningen är öppet; den ska vara ett eget förslag, inte en tyst utökning av gränsen.

## 11. Frågor och svar

Svaren är Edwins (2026-12-20). Han skriver "godkänt" själv när han läst dokumentet.

| # | Fråga | Svar | Status |
|---|---|---|---|
| 1 | Var testar kollegan? | (a) kollegan testar från live-kopian nu. (b) **"Bring into my folder"** kommer som en tydligt namngiven nästa uppgift direkt efter (avsnitt 10): visar skillnaden, kräver ett klick, skriver aldrig över lokala ändringar. | [Beslut] |
| 2 | Live-läget | Share för alla redaktörer gäller när live-läget är `off`. Är live-läget på är bara byggaren uppladdare; övriga ser Share avstängd med en rad om varför. | [Beslut] |
| 3 | Taken | 50 filer och 100 MiB per Share. Filer över 25 MiB delas aldrig; det sägs tydligt och läggs som ett eget känt problem för stora tillgångar (avsnitt 3 och 10b). | [Beslut] |
| 4 | Noteringen | Högst 200 tecken, synlig för hela projektet. Share utan notering är tillåtet. | [Beslut] |
| 5 | Migrationsläget | live_view flyttas in i `supabase/migrations/` först, och Philip får veta. Gjort i PR #249. | [Beslut]; flytten är gjord, **ingenting körd mot Supabase** |
| 6 | Vem får dela ett område? | Alla redaktörer. | [Beslut] |

**Kvar före bygget:** Edwins eget "godkänt", att PR #245 till #248 och #249 är mergade i ordning, och att Philip godkänner Share-migrationen när den skrivits. Inga nya öppna frågor har tillkommit; byggaren ska mäta signalerna för en Share på 50 filer (avsnitt 7).
