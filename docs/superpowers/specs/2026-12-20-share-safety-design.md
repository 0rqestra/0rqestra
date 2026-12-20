# Share: skyddsnät för den som testar (designdokument)

Status: **Edwin har godkänt standardsvaren på de sju frågorna (avsnitt 8, markerade [Beslut]).** Själva dokumentet är inte markerat godkänt; det gör Edwin. Ingen kod, ingen migration, inget körts eller lästs i Supabase. Bygget väntar tills Share (S1–S3, A1, G1–G3) är byggt och mergat. Skrivet 2026-12-20 på `claude/share-safety-design` (bas `main`).
Etiketter som i Areas- och Share-dokumenten: **[Beslut]** Edwin har sagt det, **[Förslag]** mitt, **[Läst]** läst i kod eller dokument (fil angiven, inte körd), **[Antagande]** ej kontrollerat.
Underlag: `2026-12-20-areas-design.md`, `…-share-cloud-design.md`, `…-share-github-design.md`, `…-share-build-order.md` (alla fyra ligger bara på grenarna `claude/areas-design` och `claude/share-github-design`, inte på `main`).

## 0. Där underlaget och uppdraget skiljer sig (tala om för Edwin)

1. **Share är en knapp en människa trycker, aldrig en agent** [Läst: share-cloud §1; Beslut]. Förslag 2 ("dela automatiskt när kontrollen går igenom") tar bort trycket. Jag föreslår därför en spärr med varning, inte automatik, tills Edwin säger annat (fråga 1). Share-dokumentet nämner redan att "dela när kontroller går igenom" är en senare uppgift.
2. **"Motorn sparar föregående version i ett dygn"** gäller bara `stale_edit` (en kollegas version som ersatte en oförändrad fil) [Läst: `docs/architecture.md:582`]. Molnets versionshistorik sparar 7/30/90 dagar (standard 30) [Läst: `architecture.md:475, 617-623`]. Jag bygger "håll tillbaka" på historiken och applicera-stegets säkerhetskopia, inte på dygnet.
3. **`verification = passed` är svagare än det låter.** Fältet kommer från uppgiftens status (`done`→`passed`, `unverified`→`not_run`) [Läst: `shared-tasks.ts:446`], och `done` inkluderar "ingen granskning behövs, appens leveranskontroll gick igenom" [Läst: `runner.ts:1710`]. Strikt "verifierad" kräver en granskare som godkänt [Läst: `mission.ts:163-169`, `isVerified`]. Fältet publiceras bara av en körning med giltig claim [Läst: `shared-tasks.ts:300-301`].
4. **Förslag 5 finns redan i Areas** (gränssnittstext, `interface_version`, "beror på", förvarning) [Läst: areas §5.6; Beslut]. **Förslag 6 överlappar** "Focus here", som är en instruktion till Managern och inte en spärr; hård begränsning är ett separat beslut [Läst: areas §5.4].
5. **S1-koden ligger bara på `claude/share-s1`** (commit `45cb6cf`), inte på `main`. Jag har läst `share/transport.ts`, `share-service.ts`, `cloud-transport.ts` där.

## 1. Vad som är vilket flöde [Läst]

Agentens filer skrivs i personens egen mapp **före** granskningen (`snapshot.before` rad 1663, `writeFiles` rad 1664), och projektets egen typkontroll/test kan köras redan då (`selfCheck`, rad 2630; Docker, eller lokala kontroller som är av som standard, `project-checks.ts:10-16`). Först Share för filerna till Cloud-kopian (Cloud tar emot av sig själv, GitHub först vid tryck, `receives`). Kollegans egen mapp ändras bara via A1 ("Bring into my folder"): diff, ett klick, Keep mine som standard [Beslut]. Skyddsnäten har därför två sidor: **avsändaren** (dela inte halvfärdigt) och **mottagaren** (pausa, kontrollera, backa).

## 2. Förslagen, ett i taget

**1. Pausa inkommande** [Förslag]
- *Gör:* en lokal brytare per person och projekt. Pausad: nya delningar köas som en räknare ("3 changes waiting"), live-kopian (förhandsvisningen) fryses på nuvarande läge, ingenting appliceras. "Catch up" visar kön och går in i A1, som ändå kräver ett klick.
- *Behöver:* A1; en lokal fil som `github-autonomy.json`; ändring i hur live-kopian läses (byggaren avgör hur den fryses, se §6). Ingen databas.
- *Modell:* nej. *Felfall:* pausen glöms (påminnelse efter 2 h, aldrig tyst avpausning mitt i ett test); kön är lång (A1 visar per fil, med 50-filerstaket per Share); lokala ändringar under pausen ger de befintliga valen Keep mine / Use theirs / Keep both. *Realtime:* **0** (lokalt). Att visa andra att jag pausat skulle kosta en signal: **inte** med (fråga 6).

**2. Dela när kontrollerna går igenom** [Förslag, ändrat till spärr, se §0.1]
- *Gör:* i Share-planen (`plan`) räknas områdets uppgifter. Är någon `failed`, `blocked` eller `unverified` visas "2 tasks are not verified" och knappen blir **Share anyway** (ett medvetet val). Pricken visar "arbete ej delat" i stället för att släckas när leasen går ut.
- *Behöver:* en lokal koppling uppgift→område (`areas` och `paths` finns, `shared-tasks.ts:38, 129-132`); källan är **lokal körstatus** (runner), inte Supabase-fältet, eftersom det saknas utan claim (§0.3). Ring-pricken kan läsa `shared_tasks.verification` som redan går ut (**ingen ny signal**).
- *Modell:* nej. *Felfall:* alla `passed` utan granskare (svag spärr, så texten säger "reviewed" eller "delivery-checked"); ett senare fel gör `passed` inaktuell (`markStaleDependents`), så planen räknas om vid tryck; ensamprojekt utan granskare är alltid `unverified` och får inte låsas ute (därför varning, aldrig lås). *Realtime:* **0**.

**3. Kontroll efter ankomst** [Förslag]
- *Gör:* när en delning appliceras (A1) eller live-kopian uppdateras kör appen områdets valfria kontroll. Fel ger "broke after *<uppgift>* (*<person>*)" och en knapp **Hold back**: den lokala mappen/kopian går tillbaka till föregående version (A1:s säkerhetskopia; för live-kopian en lokal fastlåsning). Ingen "Restore workspace to here", eftersom den skriver och skickar till kollegorna [Läst: `architecture.md:621-624`].
- *Behöver:* en **etikett** i områdesraden (finns: areas §7), kontrollen lokalt per person och projekt [Beslut: areas Q7; kommandot lagras aldrig i Supabase]. Två slag, i den ordningen: (a) **inbyggda regler** utan körning (fil finns och är inte tom, rad matchar/matchar inte ett mönster, JSON/CSV går att tolka), (b) de befintliga `typecheck`/`test` i `project-checks.ts` (Docker, eller lokala kontroller som personen slagit på). Fri kommandorad är en senare fråga (3): en kollegas filer kan påverka vad ett skript gör på min dator.
- *Modell:* nej. Utdata kapas till 4 000 tecken (`project-checks.ts:25`) och går bara till en agent om personen klickar "Ask an agent to fix". *Felfall:* ingen kontroll satt (inget händer, visas inte som fel); kontrollen tar för lång tid (befintliga tidsgränser, resultat `not_run`); falskt larm (knappen är ett val, inte ett lås); vilken uppgift/person orsakade det kräver att delningen bär uppgiftsnycklar (fråga 4), annars bara "after *<person>*'s share". *Realtime:* **0** lokalt. "Tell the sharer" vore 1 signal per rapport (högst 1 per 10 s och projekt): senare (fråga 5).

**4. Senast kända bra läge per område** [Förslag, fas 2]
- *Gör:* området pekar på den senaste delning som var verifierad och vars kontroll gick igenom. Personen kan "Test against last good": ett lokalt, skrivskyddat läge i A1, medan det trasiga området lagas.
- *Behöver:* ett fält `verified` på posten i `area_shares` plus uppgiftsnycklarna (en kolumn till i M-share, som ännu inte är skriven; fråga 4). Cloud: filversioner ur historiken (30 dagar, räknas i kvoten) via en versionsfastlåst `IncomingSet`; GitHub: `commit` finns redan i posten, så det är nära gratis. Efter retention-tiden finns inget att gå tillbaka till (visas, gissas aldrig) [Läst: `architecture.md:623-625`].
- *Modell:* nej. *Realtime:* **0** extra (läser raderna som redan finns). *Felfall:* ingen delning har varit verifierad (knappen saknas); historiken har rensats; delad fil som ingår i två områden kan ge två olika "bra" lägen (byggaren väljer, visar båda).

**5. Deklarerade gränssnitt** [Förslag: **släpp som eget förslag**]. Redan beslutat i Areas §5.6 (informativ markering och en rad i "Team just nu"). Enda tillägget: när en Share ändrar ett område vars `interface_version` höjts, tar förvarningen med det i posten. Realtime 0 extra (`areas_changed`, redan tak 1/10 s).

**6. Mjuka gränser** [Förslag: **skjut upp**]. Reservationer är redan hårda på filnivå och områdesomfånget är en instruktion [Läst: areas §4.2, §5.4]. En "cross-area request" kräver en ny signal, en ägare som inte alltid finns (Areas Q10) och mer brus. Realtime vid 10 förfrågningar på 3 h för två personer: ≈ 30 meddelanden. Värdet är litet över det som finns; ta upp efter 1–4 om kollegor ändå ber om det.

## 3. Rekommenderad ordning

| # | PR (≈ 400 rader var) | Innehåll | Kräver |
|---|---|---|---|
| N1 | Pausa inkommande | 1 | A1, S3 |
| N2 | Spärr vid delning | 2 | S2/S3 (planen och pricken) |
| N3 | Kontroll efter ankomst och Hold back | 3 (inbyggda regler först, sedan `typecheck`/`test`) | A1, N1 |
| N4 | Senast kända bra | 4 | N3, M-share med `verified` |

Skälet: 1 är lokalt, utan trafik och löser exemplet ensamt; 2 minskar problemet vid källan; 3 hittar det som ändå kommer; 4 behöver data som 2 och 3 skapar. **Före S2 skrivs:** besluta om `verified` och uppgiftsnycklar i M-share, så att det förblir en migration (fråga 4).

## 4. Exempel utan programvara: en rapport

Området **Chapters** (`chapters/`), kontrollens etikett **"Format"**. Regeln ligger lokalt hos Edwin och Sara: *varje `.md` i `chapters/` börjar med en rubrik (`# `) och innehåller inte `TODO`.* Sara delar bara etiketten "Format" (och inget annat) med projektet.
1. 13:40 Edwin sammanställer PDF:en till mötet 14:00 och trycker **Pause**.
2. Saras agent skriver kapitel 4 med en `TODO` på rad 12. Uppgiften blir `unverified` (ingen granskare). Hon trycker Share: planen säger "1 task is not verified"; hon väljer **Share anyway** med noteringen "draft of ch. 4". Kollegor ser "Sara shared Chapters". Hos Edwin: "1 change waiting".
3. 14:10 Edwin trycker **Catch up** och applicerar. Kontrollen kör: `04-results.md: contains TODO (line 12)`. Meddelandet: "Chapters broke after *Write chapter 4* (Sara)". Han trycker **Hold back**; kapitel 4 går tillbaka till föregående version i hans mapp. Inget skrivs till Saras eller Cloud-kopian.
4. Senast kända bra är Saras delning 12:40. Edwin kan exportera mot den medan kapitel 4 lagas. Inga modellanrop, ingen fil eller kommandorad lämnade någon dator; Supabase fick bara posten "Sara shared Chapters" och etiketten "Format".

## 5. Trafik, integritet, token

**Realtime** (enhet `1 + N` per signal, som i live- och Areas-dokumenten): förslag 1, 2, 3, 4 och 5 lägger **0 nya meddelanden**; de läser data och signaler som redan finns (`area_shared`, `areas_changed`, `tasks_changed`). Enda nya trafiken är de två uppskjutna: "Tell the sharer" (≈ 1 signal per rapport, ≤ 6/min) och förslag 6 (≈ 30 per pass). *[Antagande, ej mätt]*: att `tasks_changed` redan går ut vid `update_shared_task_state` (`shared-tasks.ts:304-310`, `this.c.changed()`) och att pricken kan läsa det; byggaren mäter.

**Integritet [Beslut]:** bara etikett, status och noteringen (≤ 200 tecken) lämnar datorn. Kommandon, regler, kontrollens utdata, filinnehåll och lokala sökvägar förblir lokala. Agenter pushar och rör inga inloggningar; inget här körs av en agent. Kontroller körs aldrig utan att personen själv ställt in dem.

## 6. Token cost [Förslag, ej mätt]

Inga modellanrop i något förslag. Den enda påverkan på token är **text i Managerns prompt**: högst tre korta rader (≈ 300 tecken, grovt 75 token, uppskattning) i "Team just nu" när en delning väntar eller en kontroll fallerat; **noll** när inget händer, och kapad och markerad som data som `team-now.ts`. Ett modellanrop sker bara på uttryckligt klick ("Ask an agent to fix", kapad utdata ≈ 1 000 token, uppskattning).
*Möjlig besparing (proposal tills mätt):* färre onödiga omförsök när en agent slipper jaga ett fel i en kollegas halvfärdiga ändring. Mät antalet `selfCheck`-omgångar och omförsök per uppgift (`MAX_SELF_FIXES`, runner) med och utan pausen. Ingen siffra får stå som fakta i en PR före dess.

## 7. Kvar åt byggaren

Hur live-kopian fryses vid paus (fastlåst läsning, eller att synkmotorns hämtning stoppas, vilket är mer invasivt); uppgift→område-kopplingen; den slutliga listan inbyggda regler (stängd lista, inga jokertecken i sökvägar, som Areas Q5); engelska gränssnittstexter; tester med `packages/provider-fake` (inget i koden anropar `git`, `gh` eller en modell); mät signalerna; PR-uppdelningen ovan, en i taget.

## 8. Frågor och svar

Svaren är Edwins (2026-12-20): han godkände mina standardsvar.

| # | Fråga | Svar | Status |
|---|---|---|---|
| 1 | Automatik (förslag 2) | Spärr med varning och "Share anyway". Ingen automatisk delning; Share förblir en knapp. | [Beslut] |
| 2 | Vad pausen stoppar | Live-kopian och A1-meddelanden. Den delade arbetsmappens synk rörs inte. | [Beslut] |
| 3 | Kontrollens slag | Inbyggda regler och `typecheck`/`test` först; fri kommandorad senare. | [Beslut] |
| 4 | M-share | `verified` och högst 5 uppgiftsnycklar läggs i `area_shares` redan i S2. | [Beslut] |
| 5 | "Tell the sharer" | Senare, inte i första versionen. | [Beslut] |
| 6 | Andra ser att jag pausat | Nej. | [Beslut] |
| 7 | Förslag 5 och 6 | 5 släpps (finns i Areas §5.6), 6 skjuts upp. | [Beslut] |

**Följd för bygget:** punkt 4 ändrar S2 i `…-share-build-order.md` (M-share får två kolumner till); det ska föras in där innan S2 skrivs. Inga nya öppna frågor.
