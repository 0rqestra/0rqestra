# Share: byggordning

Status (2026-12-20): **PR #245 till #249 och S1 ([#250](https://github.com/SEASTICK/0rqestra/pull/250), `main` på `376a85c`) är mergade; S2 är nästa.** S3, G1 och G3 startar först när Edwin skrivit att Philip kört de migrationer de kräver (M-areas, M-share). M-share skrivs i S2 men appliceras aldrig av mig. Underlag: `2026-12-20-share-cloud-design.md` och `2026-12-20-share-github-design.md` (båda godkända 2026-12-20). Inget är körd mot Supabase. En PR i taget, ungefär 400 rader var, och stopp efter varje för granskning.

## Migrationerna

| Kort namn | Fil | Från | Kommentar |
|---|---|---|---|
| **M-areas** | `20261220180824_project_areas.sql` (var `20261221090000` i repot före omdöpningen i Dev-versionens namn) | PR #245 | Tabellen `project_areas`. Philip godkänner och kör. |
| **M-live** | `20261218143256_live_view.sql` | PR #249 | Flytten av live-vyns migration. Dev har den enligt Edwin (versionsnumret är inte kontrollerat); Commercial har den inte så vitt jag vet. Philip kontrollerar och bestämmer. Share kräver den inte, men live-läget (`live_mode`) som Share respekterar finns bara med den. |
| **M-share** | ny, skrivs i PR S2 | S2 | `area_shares`, `record_area_share`, signalen `area_shared`, och **från början** de valfria kolumnerna `transport`, `ref`, `commit` som GitHub-dokumentet kräver, så att det bara blir en migration. Bygger på **M-areas** (området måste finnas). Deklareras i `migration-environments.json`, med återställning och SQL-test. Philip godkänner; jag kör den aldrig. **Ändring 2026-12-20 (Edwin, skyddsnätsdokumentet fråga 4):** tabellen får också `verified` (om delningen var verifierad) och `task_keys` (högst 5 uppgiftsnycklar), alltså två kolumner till i samma migration, så att ingen andra migration behövs. |

Ordning i databasen: M-areas före M-share. M-live är oberoende av båda.

## Före bygget (ingen av dessa är min uppgift)

1. #245, #246, #247, #248 mergade i ordning; #249 mergad (den krockar med #245 i `migration-environments.json`: behåll båda posterna).
2. Philip har godkänt M-areas och tagit ställning till M-live.

## PR:er i ordning

| # | PR | Innehåll | Kräver kod från | Kräver migration |
|---|---|---|---|---|
| 1 | **S1** Cloud: bron och Share-åtgärden | `ShareTransport` med ändringarna från GitHub-dokumentets avsnitt 2, `CloudTransport` (avgränsad `copyOnce` utan att skriva om bron), förkontroll, strikt filter och tester (hemlig fil delas inte) | #246 (områdesmapparna) | Ingen |
| 2 | **S2** Cloud: beskedet, "what changed" och databasen | `M-share` (med `verified` och `task_keys`, se ändringen ovan), `record_area_share`, signalen `area_shared` (högst 1 per 5 s), posten på området | S1 | **M-share** (skrivs här, körs av Philip), som kräver **M-areas** |
| 3 | **S3** Cloud: gränssnittet | Share-knappen med meny, notering, avstängt läge med en rad om varför, vad kollegan ser | S2, #247 (listan och prickarna) | **M-share** måste vara körd för att poster ska synas |
| 4 | **A1** Det delade applicera-steget | `applyIncoming` med diff, ett klick, Keep mine / Use theirs / Keep both; "Bring into my folder" för Cloud | S3, `access-service` (befintlig) | Ingen |
| 5 | **G1** GitHub: skicka till delningsgrenen | `GitHubTransport.plan/send`: separat arbetsträd, strikt filter, bara områdets filer, ingen force, tester mot ett lokalt bart repo | S1 | Ingen för själva pushen; **M-share** för beskedet |
| 6 | **G2** GitHub: hämta och applicera | Hämta delningsgrenen (uttrycklig refspec), `IncomingSet`, applicera via A1, felfallen | G1, A1 | Ingen |
| 7 | **G3** GitHub: gränssnittet | Knappen utan Cloud, texten "arrives when shared", vad kollegan ser, "Apply" på posten | G2, S3 | **M-share** |

**Sammanfattning av migrationskraven:** S2, S3, G1 (beskedet) och G3 kräver M-share, och M-share kräver M-areas. S1, A1 och G2 kräver ingen migration. M-live kräver ingen av PR:erna men bör vara avgjord först, så att databasen och repot inte går isär.

## Att veta

- **Graceful utan migrationen:** om M-share inte är körd i ett projekt ska Share skicka filerna men säga "shared, but the announcement is unavailable"; en fil utan besked är bättre än ett besked utan fil. (Förslag; byggs i S2.)
- Varje PR avslutas med vad som ändrats, vad som är verifierat (med körning att länka), vad som inte är körd och öppna frågor, och namnger vad som återstår för ett manuellt test med två personer (`docs/e2e-two-user-plan.md`).
- Inga modellanrop och ingen git-commit eller push i Cloud-delen. GitHub-delen gör bara en knapp-initierad push till en delningsgren, aldrig `main`, aldrig force.
- Fråga 2 till 5 i GitHub-dokumentet gäller som mitt förslag tills Edwin säger annat.
- **Ändring (Edwin, 2026-12-20): `verified` och `task_keys` i M-share.** S2 skriver kolumnerna och funktionens parametrar (`verified` sant eller falskt, högst 5 uppgiftsnycklar, samma nyckelformat som `shared_tasks`) och kontrollerar dem i databasen. Vad som *fyller* dem hör till skyddsnätsarbetet (`2026-12-20-share-safety-design.md` på `claude/share-safety-design`): tills det är byggt skickar klienten `verified = false` och inga uppgiftsnycklar. Inget som läser dem byggs i S2.
