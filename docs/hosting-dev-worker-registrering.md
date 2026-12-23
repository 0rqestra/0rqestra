# Dev Worker: så skapas och registreras identiteten

Status: **förslag och körordning** (2026-12-22, Edwin). Inget av detta är gjort. Det som står som verifierat är läst i koden eller i Dev-databasen
(skrivskyddat). Det som kräver Philip eller en server står som det.

**Beslut som redan är fattade:** ingen ny droplet, ingen uppgradering, ingen ny databas, ingen domän, inga betalda tjänster. Dev-workern är en separat
process på `orqestra-worker-1`, inte en ny maskin. Commercial rörs inte.

## Vad som redan finns på Dev (läst 2026-12-22, skrivskyddat)

| Fråga | Svar |
|---|---|
| Registrerade hostingworkers (`private.hosting_workers`) | 0 |
| Hostingbrytaren (`private.hosting_settings.enabled`) | av |
| Migrationerna `20261222100000` till `130000` | tillämpade (4 av 4) |
| `20261222140000_hosting_workspace_managed` | **tillämpad på Dev 2026-12-22** (på Edwins uppdrag, som uppgav att Philip godkänt; jag har inte sett det godkännandet) |
| `20261222150000_hosting_worker_heartbeat` | **tillämpad på Dev 2026-12-22**, på samma sätt |
| Arbetsrum på Dev | 11 stycken, **alla Cloud-arbetsrum** (`managed`), inga på en arbetsrumsserver |
| Hostade projekt | 0 |

Det sista om arbetsrummen är det som avgör ordningen: utan `20261222140000` kan en deploy av ett delat projekt inte läsa några filer på Dev, eftersom
biljetten från `20261222100000` bara gäller en arbetsrumsserver. Det finns ett test som visar det (`hosting-workspace-managed.pg.test.ts`).

## Varför det inte går att göra helt från den här sessionen

Auth-användaren och registreringen **kan** göras härifrån: jag har gjort exakt det med tillfälliga identiteter (en rad i `auth.users` med ett bcrypt-hash, plus `admin_hosting_worker_register`), och hooken på Dev är nu på. Det som saknas är det sista ledet:
**att lösenordet hamnar i `/etc/orqestra/worker-dev.env` på maskinen utan att passera chatten, git eller GitHub.** Det kräver att något körs på `orqestra-worker-1`, och sessionen har ingen väg dit:

- Maskinen nås bara genom CI-nyckeln i miljön `worker-production`, och den nyckeln kan **bara fyra saker** (sshd:s forced command `orqestra-worker-ssh`): `deploy`, `rollback`, `status` och `verify`. Inget av dem skriver en settings-fil eller installerar en tjänst. Det är med flit (minsta möjliga behörighet), och att ändra det är att ändra maskinens säkerhetsmodell.
- DigitalOcean-verktygen kan lista, skapa och stänga av droplets, men inte köra ett kommando på en befintlig. Det som körs som kommando är DigitalOcean:s sandlådor och MicroVM:ar, som är nya betalda resurser och inte maskinen.
- Det finns ingen SSH-nyckel, ingen dator ansluten till sessionen och inget Management-API-token. Att lägga lösenordet som en GitHub-hemlighet vore att låta det passera GitHub (och det finns ändå inget kommando på maskinen som läser det).
- Att generera lösenordet *här* och flytta det dit är samma sak: det måste passera något. Därför genereras det på maskinen.

**Lösningen är att vända på flödet:** lösenordet skapas på maskinen och lämnar den aldrig; det enda som kommer ut är dess bcrypt-hash, som inte går att logga in med. Hashen räcker för att jag ska kunna skapa och registrera kontot. Därför behövs **en enda åtgärd av någon med root på maskinen** (en SSH-nyckel eller DigitalOcean:s webbkonsol), inte Dashboard.

## Körordning

1. ~~Tillämpa `20261222140000` och `150000` på Dev~~ **Gjort** (på Edwins uppdrag). ~~Hooken~~ **Påslagen och verifierad** (en token fick `role: hosting_worker` och `worker_id`).
2. **Någon med root på maskinen** (inget av detta startar något):
   ```bash
   # filerna: apps/cloud/deploy/{setup-dev-worker.sh,orqestra-worker-dev.service,worker-dev.env.example} från den här grenen
   scp apps/cloud/deploy/{setup-dev-worker.sh,orqestra-worker-dev.service,worker-dev.env.example} root@161.35.194.152:/root/dev-worker/
   ssh root@161.35.194.152
   cd /root/dev-worker
   ORQ_SUPABASE_PUBLISHABLE_KEY=<Dev-projektets publishable key, den offentliga i apps/desktop/teams-config.json> bash setup-dev-worker.sh
   ```
   Skriptet skapar `/etc/orqestra/worker-dev.env` (root:root, 0600) med ett genererat lösenord och en gateway-hemlighet, lägger enheten på plats **utan att aktivera eller starta den**, rör inte `worker.env`, och skriver **en enda rad** till standard ut:
   `{"worker":"dev-hosting-1","email":"dev-hosting-1@workers.invalid","bcrypt":"$2b$10$…"}`. Den raden innehåller ingen hemlighet och klistras in i chatten. Saknas ett bcrypt-verktyg säger skriptet vilket paket som behövs
   (`python3-bcrypt`, `whois` eller `apache2-utils`); att installera ett paket är ert beslut, inte skriptets.
3. **Jag** skapar Auth-kontot med den hashen i Dev (en rad i `auth.users` och `auth.identities`) och registrerar workern med `admin_hosting_worker_register('dev-hosting-1', <id>, 30)`. Kontot är aldrig en person och ingen annan kan logga in som det, eftersom ingen känner lösenordet utom maskinen.
4. **Serverkontrollerna** på maskinen: `orqestra-verify` (finns som `verify`-åtgärden i `Deploy cloud worker`, kräver godkännande av `worker-production`), sedan `verify-hosting.sh`, och
   `set -a; . /etc/orqestra/worker-dev.env; set +a; node /opt/orqestra-worker/current/worker.cjs --check-auth` som visar att kontot loggar in och bara är en worker.
   `tools/hosting-worker-token.mjs` och `tools/hosting-storage-check.mjs` körs på samma sätt som tidigare mot riktiga Dev.
5. **Först därefter** `systemctl enable --now orqestra-worker-dev` och `update private.hosting_settings set enabled = true` (Dev). Ingen startar något tidigare.

Passerar inte en kontroll: stoppa, och `systemctl` rörs inte. `--rotate` byter lösenordet (då upprepas steg 3 med en ny hash).

## Läget på riktiga Dev, första provet (2026-12-22, hooken var då av)

En tillfällig, registrerad worker-identitet (utgång efter ett dygn, skapad utan att lösenordet passerade chatten: slumpat lokalt, bara hashen gick till databasen) loggade in genom Auth-API:t och fick en
token med livslängd 3600 s. **Dess roll var `authenticated`, inget `worker_id`: åtkomsthooken `public.hosting_access_token_hook` är inte påslagen på Dev.** Utan hooken blir workerns token aldrig
`hosting_worker`, så ingenting av det som den rollen får göra går att pröva över HTTP. Att slå på hooken görs i Dashboard (*Authentication, Hooks, Customize Access Token*) eller med en
Management-API-token, och sessionen har ingen av dem.

Genom de riktiga HTTP-API:erna med den token (utan worker-roll) nekades: att köra `hosting_claim` och `hosting_workspace_open` (403, 42501), att skriva i bucketen `workspaces` (`AccessDenied`),
att läsa ett objekt i den (`NoSuchKey`) och att nå registertabellen (404). Det visar att en registrerad identitet utan roll inte får något. Det bevisar **inte** att workern med rätt roll får läsa rätt filer.

När Philip har skapat identiteten, registrerat den och slagit på hooken körs Storage-kontrollen så här (token fångas i en variabel och skrivs aldrig ut eller sparas):

```bash
ORQ_WORKER_JWT=$(set -a; . /etc/orqestra/worker-dev.env; set +a; node tools/hosting-worker-token.mjs) \
  ORQ_STORAGE_URL=https://wlwspolislzdkdqukdfd.supabase.co node tools/hosting-storage-check.mjs <projekt-id> <sha256> <annat-projekt-id> <sha256>
```

`hosting-worker-token.mjs` vägrar skriva ut en token som saknar worker-rollen och säger då att hooken är av. Kontrollen kräver att en deploy av det första projektet pågår (workern håller den)
och att båda projekten har ett lagrat innehåll; den prövar läsning av eget och andras innehåll, skrivning och borttagning.

## Läget på riktiga Dev, andra provet (2026-12-23, hooken är på)

Hooken tog **inte** effekt vid de första fyra inloggningarna (sista 00:12 UTC) och tog det vid nästa (00:22 UTC). Orsaken syns inte i något jag kan läsa: Auth-konfigurationen kan inte läsas härifrån (ingen Management-API-token),
funktionen och dess behörigheter var hela tiden korrekta (anropad direkt gav den rätt claims, `supabase_auth_admin` har `EXECUTE`, funktionen körs som ägaren), Auth-loggarna visar ingen hook-aktivitet och inget fel,
och tokens `iss` bekräftade att det är Dev-projektets Auth. Det mest troliga är att inställningen slogs på eller sparades efter det fjärde provet. **Det är en slutsats, inte något jag har sett.**
Jag installerade tillfälligt en probe-version av funktionen som loggade varje anrop (som `postgres`, med händelsens nycklar `claims, user_id, metadata, authentication_method`, utan något dolt fel), och återställde sedan originalet.

Med hooken på och en registrerad identitet gav Auth en token med `role: hosting_worker` och `worker_id` och körde hela Storage-provet över HTTPS: se `docs/hosting-verifieringsrapport.md`. **Edge-cachen:**
Supabase svarar på samma URL med samma token från sitt edge-cacheminne (`cf-cache-status: HIT`, `Vary: Authorization, apikey`) även efter att deployen avslutats. Cachen är per token, så en annan användare eller anon får den inte
(provat), men workern kunde läsa om en fil den redan läst tills token går ut (högst en timme). Workerns läsningar av ett Cloud-arbetsrum använder därför en egen URL varje gång (`?fresh=…`, bara för den bucketen), och kontrollskriptet gör det också.

## Hur det går att kontrollera utan att något läcker

Det här är skrivskyddade frågor som Edwin eller jag kan köra mot Dev när stegen är gjorda (de returnerar antal och sant eller falskt, aldrig ett värde):

```sql
select (select count(*) from private.hosting_workers where revoked_at is null and expires_at > now()) as live_workers,
       (select enabled from private.hosting_settings) as hosting_enabled,
       (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'hosting_workspace_open') as open_function;
```

Efter att workern har gått att logga in (och `150000` är tillämpad): att `last_seen_at` på workerns rad flyttar sig var några sekunder visar heartbeat, och att den
flyttar sig igen efter `systemctl restart orqestra-worker-dev` visar återanslutning. Provat i Postgres (`dev-hosting-worker.pg.test.ts`: bara den egna raden, bara med
workerns egen token, inte för en återkallad worker, och att den kan tas bort igen). **Inte verifierat mot en riktig worker**, eftersom ingen finns.

## Återkalla

`select public.admin_hosting_worker_revoke('dev-hosting-1', 'varför');` (service-rollen). Workerns token slutar fungera vid nästa anrop, och det den höll stängs som
misslyckat i stället för att lämnas vidare. Provat i Postgres (`dev-hosting-worker.pg.test.ts`), inte mot en riktig worker.

## Vad som skiljer Dev från Commercial (separationen)

| | Dev | Commercial |
|---|---|---|
| Databas | `wlwspolislzdkdqukdfd` | `pcvfhmoedimxzpvsybkh` |
| Workerns roll i databasen | `hosting_worker` (sex funktioner, inga tabeller, inget `private`/`auth`) | `cloud_worker` |
| Workerns Auth-användare, lösenord och token | egna, bara i Dev | egna, bara i Commercial |
| Systemd-tjänst och env-fil | `orqestra-worker-dev`, `/etc/orqestra/worker-dev.env` | `orqestra-worker`, `/etc/orqestra/worker.env` |
| Arbetsmappar | `ORQ_WORK_ROOT=/var/lib/orqestra-dev/runs`, egen, mode 0700 | egen |
| Containrar | märks `dev.orqestra.worker=<id>` och städas bara av den workern | märks med Commercials id |
| Nätverk | egna Docker-nätverk per projekt (`--internal`) | egna |
| Hostingbrytare | `private.hosting_settings` på Dev | på Commercial |

**Det som delas, och därför inte är fullständig isolering:** maskinen, kärnan, Docker-daemonen, gVisor, minnet och disken. En flykt ur en projektcontainer kan nå
bådas workers. Det är accepterat för utvärdering (beslut), men det är lägre än en egen maskin, och Dev-workern ska inte startas om Commercial riskerar att
påverkas. **Att brandväggsreglerna inte krockar mellan de två processerna är inte verifierat.**
