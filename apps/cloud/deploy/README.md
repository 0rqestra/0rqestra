# Molnworkern på en egen maskin (DigitalOcean)

Det här är förberett men inte driftsatt. Ingen droplet, ingen domän och ingen nyckel är skapad. Philip skapar och
betalar resurserna, och nycklarna läggs bara på servern.

## Varför en egen maskin

Workern kör kod som AI-modeller har skrivit, åt andra personer. Varje körning har sin egen gVisor-container, sitt eget
nät utan väg ut, sin egen brandvägg och sin egen disk. Ändå är en körning aldrig bättre isolerad än maskinen den körs på.
Därför körs workern **aldrig på webbappens maskin** i kommersiell drift. Maskinen har ingen databas, inga
användarsessioner och inga nycklar utom workerns egna:

- workerns eget Supabase-konto, registrerat och återkallbart. Dess tokens får rollen `cloud_worker` av databasens
  access token hook, signeras med projektets vanliga nyckel och förnyas varje timme. Den når bara de körningar som workern själv
  håller just nu: deras filer, journaler och AI-tokens;
- GitHub-appens nyckel, om privata repon ska stödjas;
- förhandsvisningarnas signeringsnyckel.

Workern håller inga AI-nycklar. AI-anropen går via gatewayen, med en token per körning som gäller i högst en timme.

## Filer

| Fil | Vad |
|---|---|
| `cloud-init.yaml` | Användardata för en ny droplet: Docker med gVisor (runsc), Node 24 (kontrollsummeverifierad), IPv6 av, värdbrandvägg (bara SSH in), regler som stoppar containrar från metadatatjänsten och privata nät |
| `orqestra-worker.service` | systemd-tjänsten. Den kör `/opt/orqestra-worker/current/worker.cjs` som root, eftersom brandväggen och disken per körning kräver det |
| `worker.env.example` | Workerns inställningar. Fylls i på servern i `/etc/orqestra/worker.env` (chmod 600) |
| `deploy.sh` | Från en dator med repot: testar, bygger och installerar en ny version på servern, och kan gå tillbaka (`rollback`) eller visa läget (`status`) |
| `install-release.sh` | På servern: kontrollerar kontrollsumman, byter version atomiskt och går tillbaka själv om den nya inte startar |
| `verify-server.sh` | På servern: prövar gVisor, IPv6, brandväggen, metadataregler, isolering mellan körningar, diskkvoten och workerns inställningar |
| `orqestra-health.sh`, `.service`, `.timer` | Hälsokontroll var femte minut. Skriver till journalen och kan larma via en webhook. Stoppar workern vid full disk |
| `preview-cloudflare.sh` | På servern: Caddy på 443 med Cloudflares origin-certifikat för förhandsvisningarna, och 443 öppen bara för Cloudflares adresser |
| `verify-costs.sql` | Efter riktiga körningar: skrivskyddade kontroller av att rätt person debiterades, en gång, inom budget |
| `orqestra-worker-dev.service`, `worker-dev.env.example` | Dev-hosting-workern på samma maskin, med egen release, egna inställningar (`/etc/orqestra/worker-dev.env`), eget id, egna portar och ett eget Supabase-projekt. Startas inte förrän kontrollerna har passerat (`docs/hosting-dev-worker-registrering.md`) |
| `install-dev-release.sh` | På servern: lägger en kontrollsummeverifierad `worker.cjs` med hosting-stöd i `/opt/orqestra-worker-dev/releases/<version>/` och pekar Dev:s egen `current` på den. Rör aldrig Commercials `/opt/orqestra-worker`, och startar, stoppar eller laddar om ingenting |
| `setup-dev-worker.sh` | På servern, en gång: skapar `/etc/orqestra/worker-dev.env` med ett lösenord som genereras där och aldrig lämnar maskinen, lägger enheten på plats utan att starta den och skriver bara ut lösenordets bcrypt-hash. Ändrar inte rättigheterna på `/etc/orqestra` |
| `verify-hosting.sh` | På servern: kontrollerar Dev-hostingen och att Dev och Commercial hålls isär (id, projekt, portar, release, brandväggsregler, körnätverk). Skrivskyddad |
| `Caddyfile.hosting-dev.example`, `orqestra-caddy-dev.service` | Dev-hostingens egen Caddy: bara loopbacken (`127.0.0.1:8832` till gatewayen), inga certifikat, ingen adminport, och ingen koppling till Commercials Caddy. Inte en publik adress |
| `Caddyfile.example` | Förhandsvisningar på egna origins (`<token>.orqestra-sites.se`) med wildcard-certifikat. Inte provad mot en riktig domän |

## Steg

Hela ordningen, med migreringar, token, förhandsvisningar och testplanen, finns i
[docs/molnproduktion.md](../../../docs/molnproduktion.md). Kortversionen:

1. Skapa en droplet med Ubuntu 24.04, 2 vCPU och 4 GB, och `cloud-init.yaml` som användardata. Använd SSH-nyckel och
   inget lösenord, och slå på Monitoring.
2. Skapa workerns konto i Supabase (Authentication → Users → Add user), registrera det med
   `select public.admin_cloud_worker_register('do-fra1-1', '<kontots e-post>', 30);` och slå på access token hooken.
3. Fyll i `/etc/orqestra/worker.env` utifrån exemplet.
4. Driftsätt från en dator med repot:

   ```bash
   apps/cloud/deploy/deploy.sh root@<droplet>
   ```

5. Kontrollera maskinen:

   ```bash
   ssh root@<droplet> orqestra-verify
   ```

   Saknas en inställning stoppar workern direkt och visar inställningens namn, aldrig dess värde.

## Vad som behövs från Philip

Se listan i [docs/molnproduktion.md](../../../docs/molnproduktion.md#10-externa-konton-resurser-och-kostnader-att-godkänna).

## Byta leverantör

Workern kör kommandon genom gränssnittet `RunEnvironment` (`src/environment.ts`). Docker med gVisor på en egen droplet
är en implementation. E2B, Daytona eller en annan sandlåda kan läggas till som en egen `EnvironmentFactory` (alternativet
`environment` i workern), utan att kön, budgeten, journalen eller kostnadsredovisningen ändras.
