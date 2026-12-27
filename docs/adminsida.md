# Adminsidan: användare, besökare, intäkter, tokens och utgifter

**Status: förslag** (27 december 2026). Det som är beslut står under "Beslut".

## Varför

Philip, 27 december: "vi vill också ha en admin hemsida. för att se användare på hemsidan, besökare, intäkter, tokens,
utgifter osv osv. bra att veta grejer för admin. gör den publik hemsida. därefter senare kan vi skapa inlogg för mig
edwin och kevin".

## Beslut

- Adminsidan ska vara en egen webbplats. Philip, Edwin och Kevin ska kunna logga in (Philip, 27 december).

## Det som redan finns (läst i koden 27 december)

Adminpanelen finns redan på **admin.orqestra.se** (`apps/web/admin/`). Philip loggade in där 22 december.

- **Inloggning:** e-post och lösenord för Commercial. Bara konton i `private.admins` kommer in. Alla andra får "This
  account is not an Orqestra admin." Tvåfaktor är frivillig.
- **Översikt** (`admin_overview`, 30 dagar):
  - användare: totalt, nya, bekräftade och aktiva;
  - abonnemang och MRR;
  - intäkter med återbetalningar;
  - AI-kostnad, debiterat och marginal per leverantör och plan;
  - en rad per dag;
  - gränser, månadens förbrukning och varningar.
- **Personer** (`admin_users`, `admin_user`): konto, plan, betalningar, kreditliggare och AI-användning per modell. Där
  finns också åtgärderna Make tester och Hold free credits.
- **Molnet:** kostnader och status för molnkörningar (`admin_cloud_costs`, `admin_cloud_status`).
- **Framför sidan:** samma lösenordsspärr som resten av den privata webbmiljön (`orq_passwords` i
  `apps/web/deploy/domain.sh`).

## Förslag

### 1. Inloggning för Edwin och Kevin

Ingen ny kod behövs. Edwin och Kevin skapar konton i kundappen. Därefter lägger Philip till dem i Commercial:

```sql
insert into private.admins (user_id)
select id from auth.users where email in ('<edwins e-post>', '<kevins e-post>');
```

Det är en ändring i Commercial och görs av Philip.

### 2. "Publik": ta bort lösenordsspärren framför admin.orqestra.se

Då gäller bara admin-inloggningen. Spärren är en rad i `domain.sh`, `import orq_passwords` under `admin.$domain`. Den
ändras inte utan Philips ja, och ändringen kräver en produktionsdeploy av webben.

**Förslag:** ta bort spärren först när Philip, Edwin och Kevin har slagit på tvåfaktor. Ett läckt lösenord räcker
annars för att läsa alla kunders e-post och betalningar.

Siffrorna ska aldrig visas utan inloggning. Konkurrenter skulle se intäkter och antal användare, och sidan innehåller
personuppgifter (GDPR).

### 3. Det som saknas på sidan

| Ruta | Vad den visar | Källa | Kräver |
|---|---|---|---|
| Besökare | Gäster som chattat på orqestra.se och gästfrågor per dag | `private.guest_days` | Ett nytt fält i `admin_overview`: en migrering |
| Sidvisningar | Besök på startsidan per dag, utan IP-adresser och cookies | En räknare i `apps/web/server.mjs` | Philips ja till räknaren och en produktionsdeploy |
| Tokens | In, ut och cache per dag och per modell | `ai_usage` (kolumnerna finns) | Samma migrering |
| Utgifter | AI-kostnad (finns), molnet (finns) och fasta kostnader per månad: server, domän och Supabase | En lista i repot, utan hemligheter, som Philip fyller i | Philips belopp |

Rutorna visar bara riktiga siffror. Det som inte mäts står som "Not measured yet".

## Beslut som Philip behöver ta

1. Lägga till Edwin och Kevin i `private.admins` (SQL:en ovan).
2. Ta bort lösenordsspärren framför admin.orqestra.se, och i så fall när (punkt 2).
3. Godkänna migreringen för besökare och tokens. Den skrivs och testas lokalt och tillämpas bara i Commercial, av Philip.
4. Ja eller nej till räknaren för sidvisningar.
5. Vilka fasta kostnader som ska stå med, och beloppen.

## PR-ordning

| PR | Innehåll | Kräver Philip |
|---|---|---|
| P1 | Den här planen | – |
| P2 | Migreringen (besökare och tokens i `admin_overview`) med SQL-test, och rutorna i panelen | Att migreringen tillämpas i Commercial |
| P3 | Räknaren för sidvisningar | Ja eller nej, och en produktionsdeploy |
| P4 | Fasta kostnader i panelen | Beloppen |

## Provat och inte provat

- Provat: läst `apps/web/admin/`, `admin_overview` i `supabase/migrations/20261213100000_beta_guard.sql`, `domain.sh` och
  tabellerna ovan på main.
- Inte provat: vilka siffror som finns i Commercial. Ingen fråga har körts mot databasen.
