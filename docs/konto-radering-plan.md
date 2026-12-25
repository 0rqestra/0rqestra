# Radera konto och ladda ner sin data – förslag

**Status 25 december 2026: förslag. Inget är beslutat eller byggt.** Kartläggningen bygger på att läsa
migrationerna i `supabase/migrations/` på main den 25 december. Inget är provat mot Dev eller Commercial.

## Varför

Externa användare ska kunna radera sitt konto och få ut sin data (GDPR artikel 17 och 20). `webb-0-plan.md` har punkten
"Privacy: datapolicy, export och radering" och "Juridik: villkor, integritetspolicy … före live". I dag finns varken
radering eller export i appen eller på webben.

## Vad som händer om ett konto raderas i dag

Det enda sättet i dag är att radera användaren i Supabase (i dashboarden eller med admin-API:t). Databasen tar då hand om
det mesta själv. Av 73 kolumner som pekar på `auth.users`:

- **53 försvinner med kontot** (`on delete cascade`): profilen, vänskaperna, kontosynken (`sync_items`, `sync_state`),
  krediter och betalningsrader (`billing_*`, `credit_ledger`), AI-användningen, molnkörningarna och de hostade projekten.
- **20 blir kvar utan namn** (`on delete set null`): uppgifter om vem som skapade eller ändrade något i ett delat projekt
  (checklistor, filer, beslut, områden). Innehållet finns kvar för de andra medlemmarna.

Fyra saker blir fel eller blir kvar:

1. **Vänners projekt försvinner.** `teams.owner_id` och `shared_projects.created_by` har `on delete cascade`. Den som
   raderar sitt konto raderar alltså varje team den äger och alla delade projekt i dem, även för vännerna.
   Projektraderingen i Dev (`projektradering.md`) kräver tre bekräftelser, men en kontoradering går runt dem.
2. **Gratiskrediterna kan tas ut igen (fel i dag).** Kommentaren till `private.free_claim` säger att "an account deleted
   later keeps its address's claim". Men `free_credit_claims.user_id` har `on delete cascade`, så raden försvinner med
   kontot och ett nytt konto med samma adress får gratiskrediter igen.
3. **Filer i Storage blir kvar.** Objekt i hinkarna `workspaces` och `cloud-projects` raderas inte av en cascade.
4. **Det som ligger utanför databasen blir kvar:**
   - Stripe-kunden (testläge i dag);
   - de hostade projekten hos hostingens worker (containrar och adresser);
   - det som skrivbordsappen har sparat på personens dator.

## Förslag (inte beslutat)

1. **Edge Function `account-delete`**, först i Dev och sedan i Commercial. Den kontrollerar inloggningen och kräver att
   personen nyss har loggat in eller skriver sitt lösenord. Sedan gör den följande, i ordning:
   1. Den vägrar om personen äger ett delat projekt med andra medlemmar, och säger vilka. Personen får överlåta eller
      radera dem först, som när en ägare vill lämna ett projekt.
   2. Den stoppar pågående molnkörningar och stänger hostade projekt, med hostingens befintliga funktioner.
   3. Den raderar personens filer i Storage.
   4. Den sparar spärren för gratiskrediterna utan adressen i klartext (se punkt 4).
   5. Den raderar Stripe-kunden, när betalningar är på.
   6. Den raderar användaren med `auth.admin.deleteUser`, och databasen tar resten.
2. **Export med `account-export`:** en zip med det personen redan kan läsa i dag, som JSON. Den innehåller profilen,
   vännerna, de synkade chattarna och projekten, krediterna och användningen.
3. **I appen och på webben:** Settings → Account får *Download your data* och *Delete account*.
   - Raderingen visar vad som försvinner och vad som blir kvar hos vänner.
   - Personen bekräftar genom att skriva sitt användarnamn.
   - Skrivbordsappen erbjuder att också radera det som finns sparat lokalt.
4. **Migration (kräver Philips godkännande):**
   - `free_credit_claims.user_id` får `on delete set null`.
   - När kontot raderas byts `email_key` mot en nyckelhashad version. Då finns spärren kvar utan att adressen sparas.

## Beslut som Philip behöver ta

- Ska kontot kunna raderas först när personen har överlåtit eller raderat sina delade projekt (som i förslaget)?
  Eller ska de delade projekten raderas med kontot?
- Ska kontot raderas direkt, eller efter en ångerperiod (till exempel 30 dagar)?
- Får spärren för gratiskrediterna finnas kvar efter raderingen, som hash? Det behöver stå i integritetspolicyn.
- Vilken adress tar emot en begäran om radering tills funktionen finns? Integritetspolicyn behöver den.
- Vad sparas för bokföringen när betalningar är på? Stripe har kvittona, och appens egna rader kan raderas.

## Uppdelning i pull requests (förslag)

1. Migrationen för spärren för gratiskrediterna, med SQL-test.
2. `account-delete`, med tester mot falska Supabase- och Stripe-klienter.
3. `account-export`, med tester.
4. Settings → Account i appen, bakom en flagga tills funktionerna är driftsatta.

Funktionerna och migrationen driftsätts med de vanliga flödena och kräver godkännande.
