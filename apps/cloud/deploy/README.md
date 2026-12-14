# Molnworkern på en egen maskin (DigitalOcean)

Det här är förberett men inte driftsatt. Ingen droplet, ingen domän och ingen nyckel är skapad. Philip skapar och
betalar resurserna, och nycklarna läggs bara på servern.

## Varför en egen maskin

Workern kör kod som AI-modeller har skrivit, åt andra personer. Varje körning har sin egen gVisor-container, sitt eget
nät utan väg ut, sin egen brandvägg och sin egen disk. Ändå är en körning aldrig bättre isolerad än maskinen den körs på.
Därför körs workern **aldrig på webbappens maskin** i kommersiell drift. Maskinen har ingen databas, inga
användarsessioner och inga nycklar utom workerns egna:

- workerns JWT med rollen `cloud_worker`, som bara når kön, körningarnas tokens och projektlagringen;
- GitHub-appens nyckel, om privata repon ska stödjas;
- förhandsvisningarnas signeringsnyckel.

Workern håller inga AI-nycklar. AI-anropen går via gatewayen, med en token per körning som gäller i högst en timme.

## Filer

| Fil | Vad |
|---|---|
| `cloud-init.yaml` | Användardata för en ny droplet: Docker med gVisor (runsc), Node 24 (kontrollsummeverifierad), IPv6 av, värdbrandvägg (bara SSH in), regler som stoppar containrar från metadatatjänsten och privata nät |
| `orqestra-worker.service` | systemd-tjänsten. Den körs som root, eftersom brandväggen per körning och disken per körning kräver det |
| `worker.env.example` | Workerns inställningar. Fylls i på servern i `/etc/orqestra/worker.env` (chmod 600) |
| `Caddyfile.example` | Förhandsvisningar på egna origins (`<token>.preview.<domän>`) med wildcard-certifikat. Inte provad mot en riktig domän |

## Steg (när Philip har godkänt en droplet)

1. Skapa en droplet med Ubuntu 24.04, minst 4 vCPU och 8 GB, och `cloud-init.yaml` som användardata. Använd SSH-nyckel och inget lösenord.
2. Bygg workern lokalt och kopiera den till servern:

   ```bash
   npm --prefix apps/cloud run build
   ```

   ```bash
   scp apps/cloud/dist/worker.cjs root@<droplet>:/opt/orqestra-worker/worker.cjs
   ```

3. Lägg `orqestra-worker.service` i `/etc/systemd/system/`, och fyll i `/etc/orqestra/worker.env` utifrån exemplet.
4. Starta tjänsten och följ loggen:

   ```bash
   systemctl enable --now orqestra-worker
   ```

   ```bash
   journalctl -u orqestra-worker -f
   ```

   Saknas en inställning stoppar workern direkt och visar inställningens namn, aldrig dess värde.
5. Kontrollera gVisor på maskinen:

   ```bash
   docker run --rm --runtime=runsc node:22-bookworm dmesg
   ```

   Utskriften ska komma från gVisor, inte från värdens kärna.

## Vad som behövs från Philip

- Migreringen `20261215100000_cloud_c1.sql` i Commercial (Philip kör den själv).
- En JWT med `role: cloud_worker`, signerad med projektets JWT-hemlighet. Den läggs bara i `worker.env`.
- En droplet, när den behövs. Det första steget kostar ungefär en droplet med 4 vCPU och 8 GB.
- För förhandsvisningar: en domän eller underdomän med wildcard-DNS och en DNS-token som bara når den zonen.
- För privata repon: en GitHub App med bara `contents` och `metadata`, och appens privata nyckel som fil på servern.

## Byta leverantör

Workern kör kommandon genom gränssnittet `RunEnvironment` (`src/environment.ts`). Docker med gVisor på en egen droplet
är en implementation. E2B, Daytona eller en annan sandlåda kan läggas till som en egen `EnvironmentFactory` (alternativet
`environment` i workern), utan att kön, budgeten, journalen eller kostnadsredovisningen ändras.
