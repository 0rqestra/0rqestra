# Adminsidan: användare, besökare, intäkter, tokens och utgifter

**Status: förslag** (27 december 2026). Inget av det här är byggt eller beslutat än. Det som är beslut står under
"Beslut".

## Varför

Philip, 27 december: "vi vill också ha en admin hemsida. för att se användare på hemsidan, besökare, intäkter, tokens,
utgifter osv osv. bra att veta grejer för admin. gör den publik hemsida. därefter senare kan vi skapa inlogg för mig
edwin och kevin".

## Beslut

- Adminsidan blir först en publik sida, och sedan får Philip, Edwin och Kevin inloggning (Philip, 27 december).

## Förslag: den publika sidan visar bara summor

Så länge sidan är publik visar den bara antal och summor: inga namn, användarnamn, e-postadresser, projekt eller rader
per användare. Det är personuppgifter (GDPR), och de kommer först med inloggningen. Summorna räknas i databasen. Sidan
får aldrig se en enskild användares rader.

Varje ruta visar riktiga siffror med sin källa. Där något inte mäts står det "Not measured yet", aldrig en påhittad
siffra.

| Ruta | Vad den visar | Källa (Commercial) |
|---|---|---|
| Användare | Antal konton, nya per dag i 30 dagar | `profiles.created_at` |
| Aktiva | Användare med minst ett AI-svar de senaste 7 och 30 dagarna | `ai_usage.user_id`, `created_at` |
| Gäster på orqestra.se | Gäster som chattat och gästfrågor per dag | `private.guest_days` |
| Sidvisningar | Mäts inte i dag; se steg 4 | – |
| Intäkter | Betalt per månad, test och live var för sig (i dag bara test) | `billing_payments` (`amount_cents`, `mode`) |
| Tokens | In, ut och cache per dag och per modell | `ai_usage` |
| AI-kostnad | Vad AI-företagen tar betalt av Orqestra per dag, och hur mycket av det som är gratiskrediter | `ai_usage.provider_cost_micros`, `gateway_spend` |
| Debiterat | Vad kunderna drogs, och marginalen mot AI-kostnaden | `ai_usage.charged_micros` |
| Krediter | Utdelade krediter och gratiskrediter som hämtats | `credit_ledger`, `free_credit_claims` |
| Molnkörningar | Kostnad för körningar i molnet | `cloud_run_costs.total_micros` |
| Fasta kostnader | Server, domän, Supabase och liknande per månad | Finns inte i databasen; en lista som Philip fyller i (steg 3) |

Gästchatten använder gratismodeller på Cloudflare Workers Free och kostar därför inget inom gratiskvoten. Rutan säger
det i stället för att visa 0 kr som om det vore mätt.

## Förslag: så byggs den

1. **Sammanställningen i databasen.** En SQL-funktion, `admin_stats()`, räknar alla summor ovan och lämnar dem som en
   JSON. Bara `service_role` får köra den. Den är en migrering och ligger först i `supabase/proposed/` tills Philip har
   granskat den. Sedan flyttas den till `migrations/`, deklareras för Commercial i `migration-environments.json` och
   läggs in av Philip.
2. **Edge-funktionen `admin-stats`.** Den tar ingen indata från besökaren, så det finns inget att missbruka i frågan.
   Den kör `admin_stats()` med servicerollen och sparar svaret i fem minuter, så att många besök inte belastar
   databasen. Tester med en falsk databas. Philip deployar den med "Deploy Edge Functions (Commercial)".
3. **Sidan `/admin` på orqestra.se** i appens utseende: samma sidomeny, kort och färger. Diagrammen följer
   dataviz-metoden, med en axel per diagram och bara riktiga punkter. De fasta kostnaderna ligger i en liten lista i
   repot, utan hemligheter, med datum för när de senast stämdes av. Sidan är nya filer, och `domain.sh` släpper bara
   fram de listade filerna. Därför lägger PR:en till sökvägarna `/admin` och `/start/admin.mjs`, vilket Philip har
   bett om genom att vilja ha en publik sida.
4. **Sidvisningar (valfritt).** En räknare i `apps/web/server.mjs` som räknar besök på `/start` per dag. Den sparar
   inga IP-adresser, inga cookies och inget om besökaren, bara antalet per dag. Kräver en produktionsdeploy av webben.
5. **Inloggning för Philip, Edwin och Kevin.** Den vanliga inloggningen (Supabase Auth) och en lista över vilka
   användare som är admins. Listan sätts av Philip i funktionens inställningar i Supabase, inte i git. Först då visar
   sidan användarlistan och andra rader per användare. Den publika delen kan stängas samtidigt.

## Beslut som Philip behöver ta

1. **Får intäkter, kostnader och antal användare synas för alla tills inloggningen finns?** Konkurrenter kan också se
   dem. Alternativet är att göra steg 5 först. Det är en liten insats, eftersom inloggningen redan finns.
2. **Migreringen:** godkänna och lägga in `admin_stats()` i Commercial (steg 1).
3. **Funktionen:** deploya `admin-stats` (steg 2).
4. **Fasta kostnader:** vilka de är och vad de kostar per månad (steg 3).
5. **Sidvisningar:** ja eller nej till räknaren (steg 4).
6. **Webben:** "Deploy web app" → production när sidan ska ut.

## PR-ordning

| PR | Innehåll | Kräver Philip |
|---|---|---|
| P1 | Den här planen | – |
| P2 | `admin_stats()` som förslag i `supabase/proposed/`, Edge-funktionen `admin-stats`, tester | Granskning; senare migrering och deploy |
| P3 | Sidan `/admin` och sökvägarna i `domain.sh` | Produktionsdeploy av webben |
| P4 | Räknaren för sidvisningar | Ja eller nej, produktionsdeploy |
| P5 | Inloggning och admin-listan | Admin-listan i Supabase |

## Provat och inte provat

- Provat: tabellerna och kolumnerna ovan finns i `supabase/migrations/` på main (lästa 27 december).
- Inte provat: vilka siffror som finns i Commercial. Ingen fråga har körts mot databasen.
