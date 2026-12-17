# Instruktion till Claude i Chrome: omgång 4 (17 dec)

Fortsätter från [driftsattning-chrome.md](driftsattning-chrome.md) och [driftsättningsloggen](driftsattning-logg.md).
Reglerna från omgång 3 gäller:
- inga köp;
- inga hemligheter i chatten;
- Dev och Tentify rörs aldrig;
- ingen migrering utan Philips "godkänd migrering Commercial".

**Läget:**
- Domänerna är köpta hos Loopia.
- Båda zonerna ligger i Cloudflare Free och har Full (strict), Always Use HTTPS och lägsta TLS 1.2.
- `*.orqestra-sites.se` pekar på 161.35.194.152, via proxy.
- Workern `orqestra-worker-1` är skapad.
- Edwin har godkänt att webben körs på 201.79.3.175.

Gör delarna i ordning och rapportera efter varje del. Rapporten förs in i loggen av Claude Code.

## Del 1. Namnservrar hos Loopia

Philip loggar in med BankID. Byt sedan namnservrar för `orqestra.se` och `orqestra-sites.se` till
`henry.ns.cloudflare.com` och `mona.ns.cloudflare.com`. Stäng av DNSSEC om det är på. Rapportera när Cloudflare visar
zonerna som **Active**. Det kan ta några timmar, så gör del 2–4 under tiden.

## Del 2. DNS för `orqestra.se`

Lägg in posterna nu. Edwin har godkänt. Alla poster ska vara **Proxied**:

| Typ | Namn | Värde |
|---|---|---|
| A | `@` | 201.79.3.175 |
| A | `www` | 201.79.3.175 |
| A | `app` | 201.79.3.175 |
| A | `admin` | 201.79.3.175 |
| A | `staging` | 201.79.3.175 |

Lägg ingen post mot workern i `orqestra.se`. Workern hör bara till `orqestra-sites.se`.

## Del 3. Cloudflare Zero Trust Access

Gör som i omgång 3, del C:
- Self-hosted-applikationer för `admin.orqestra.se` och `staging.orqestra.se`;
- Allow bara för Philips och Edwins e-postadresser, som Philip fyller i;
- inloggning med engångskod;
- gratisplanen. Om sidan begär betalkort, stanna och fråga.

## Del 4. Supabase Commercial: bara läsning inför godkännandet

Projektet är **orqestra-commercial** (`pcvfhmoedimxzpvsybkh`). Kontrollera projekt-id:t i adressfältet innan något
körs. Kör bara frågorna nedan och ändra ingenting.

1. **Säkerhetskopia:** Database → Backups. Rapportera följande:
   - tid (UTC) för den senaste kopian;
   - att den är yngre än 24 timmar;
   - att Restore-knappen finns.
2. **Förkontroll** i SQL-redigeraren. Rapportera de tre raderna exakt:

   ```sql
   select p.proname, md5(p.prosrc) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('gateway_account', 'gateway_reserve', 'my_ai_billing') order by 1;
   ```

   Väntat svar:
   - `gateway_account` `e3ba1d476e2e60883e19b5e695af61f8`
   - `gateway_reserve` `e0a928786df74e89b5597325ab1d1de2`
   - `my_ai_billing` `6b7d486489322f2cbb57d6115c2111f1`
3. **Trafikskyddets funktioner.** Rapportera alla åtta raderna:

   ```sql
   select p.proname, md5(pg_get_functiondef(p.oid)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public', 'private') and p.proname in ('append_work_event', 'append_workspace_event',
     'announce_member_tree_change', 'traffic_take', 'send_limited', 'work_event_critical', 'ms_to_next_minute', 'traffic_report')
   order by 1;
   ```

4. **Migreringshistorik.** Den senaste ska vara `20261217100000`, och ingen av de sex (`20261211120000`–`20261216100000`)
   får finnas:

   ```sql
   select version, name from supabase_migrations.schema_migrations where version >= '20261208000000' order by version;
   ```

## Del 5. Tredje testkontot

Följ [e2e-commercial.md](e2e-commercial.md), avsnittet "Tredje testkontot":
1. Öppna Authentication → Users → Add user → Create new user.
2. Philip skriver själv in e-postadressen och lösenordet.
3. Bocka i Auto Confirm User.

Fyll inte i lösenordet själv.

## Del 6. Origin-certifikat (när Claude Code säger att servrarna är redo)

Kommandona som sparar certifikaten direkt på servrarna finns i [demo-installation.md](demo-installation.md), steg 2.3
och 3.
- `orqestra.se`: SSL/TLS → Origin Server → Create Certificate för `orqestra.se` och `*.orqestra.se`, 15 år.
- `orqestra-sites.se`: samma sak för `orqestra-sites.se` och `*.orqestra-sites.se`.

Certifikat och nyckel visas bara en gång. Philip kopierar dem direkt in i sin terminal, och de visas aldrig i chatten.

## Del 7. Resend (när `orqestra.se` är Active)

Följ omgång 3, del E, för `mail.orqestra.se`. Använd gratisplanen.
