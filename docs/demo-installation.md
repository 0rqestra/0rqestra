# Installation för demon: körordning med de riktiga adresserna

Status 17 dec 2026: **förberett, inte kört.** Molnsessionen har ingen SSH-åtkomst till servrarna, så Philip kör stegen
från sin dator. Kör dem i **Git Bash** (eller WSL) från repots rot på `main`, inte i PowerShell. PowerShell klarar inte `<`.
Resultaten skrivs in i [driftsättningsloggen](driftsattning-logg.md).

**Utan att köra kommandona för hand:** öppna en terminal i repomappen på datorn där SSH-nycklarna finns, kör `git pull`
och starta Claude Code med `claude`. Be den sedan:

> Läs docs/demo-installation.md och kör steg 1, och steg 2 och 3 så långt det går. Stanna där ett lösenord, en nyckel
> eller ett certifikat ska in, och låt mig skriva det själv i terminalen. Visa aldrig hemligheter i chatten.

Alternativet är Remote Control i Claude-appen (Settings → Claude Code → Remote Control) med repomappen. Då kör molnsessionen
kommandona på datorn.

| Server | IP | Vad |
|---|---|---|
| Edwins befintliga droplet | 201.79.3.175 | hemsidan `orqestra.se`, `app.`, `admin.`, `staging.` och Live-servern (orörd) |
| `orqestra-worker-1` (FRA1) | 161.35.194.152 | molnworkern och förhandsvisningarna på `*.orqestra-sites.se` |

Inga nycklar, lösenord eller certifikat i chatten. De klistras bara in i terminalen när ett kommando ber om dem.

## Vad som kräver vilket godkännande

| Steg | Kan köras nu? |
|---|---|
| 1. Serverkontroller | Ja. Bara läsning |
| 2. Webbappen, hemsidan, staging och admin på 201.79.3.175 | Ja. Edwin har godkänt (17 dec). Inloggningen och chatten med Orqestra AI är provade mot Commercial ([webbapp.md](webbapp.md)). Synken mellan webb och skrivbord kräver `account_sync` bland de sex migreringarna |
| 3. Förhandsvisningarnas HTTPS på workern | Ja |
| 4. Molnworkern | **Nej.** Workerns konto registreras med `admin_cloud_worker_register`, och den funktionen finns bara i de sex Commercial-migreringarna. Väntar på "godkänd migrering Commercial" |
| Testprenumeration (Stripe), krediter, molnkörning | **Nej.** Också de sex migreringarna |

Domänerna fungerar först när namnservrarna hos Loopia pekar på Cloudflare och båda zonerna står som Active.

## Konsolvägen (utan SSH från en dator)

Om ingen dator har fungerande SSH (Philip 18 dec: nyckeln accepteras, men lösenfrasen är glömd) görs steg 1, nycklarna för
GitHub Actions och förberedelsen av den första webbinstallationen i DigitalOceans webbkonsol. Öppna den via Droplet →
Access → Launch Droplet Console. Befintliga SSH-nycklar och användare lämnas orörda.

Ingen privat nyckel skapas, visas eller sparas på servern, och ingen agent ser den. Det sker i tre steg:

1. **Philip, på sin egen dator** (Git Bash, i repot på en uppdaterad main, med `gh` inloggad som admin):

   ```bash
   bash tools/deploy/bootstrap-ci.sh --console web   # bara webben; utan argument båda, med worker bara workern
   ```

   Workern är redan klar sedan 18 dec. Den gjordes med den första versionen av konsolskriptet, och Philip sparade
   nyckeln själv. `--console web` rör inte workerns nyckel.

   Skriptet kontrollerar GitHub-miljöerna: bara main, granskare på production och ingen driftsättningshemlighet på
   repo-nivå. Sedan skapar det de tre nycklarna lokalt. Varje privat nyckel går direkt från filen till `gh secret set`
   via standard input, aldrig till skärmen, och raderas därefter. Till sist skriver skriptet ut de två kommandona för
   konsolen, med commit, kontrollsumma och **bara de publika nycklarna**.
2. **I DigitalOceans konsol** på varje server, som root: klistra in respektive kommando. Skriptet är
   [`tools/deploy/console-bootstrap.sh`](../tools/deploy/console-bootstrap.sh). Det
   - vägrar köra om maskinens publika IP inte är den väntade, eller om en nyckel inte är rätt publik nyckel. Kommentaren
     måste stämma, så att staging och production inte kan förväxlas, och en privat nyckel vägras;
   - kör de skrivskyddade serverkontrollerna. På workern stoppar varje FAIL. Före den första driftsättningen ger
     `worker.env` och `worker.cjs` bara NOTE;
   - frågar innan något ändras och kör sedan `setup-ci.sh` med de publika nycklarna;
   - skriver ut maskinens värdnyckelrad, som är publik, och kommandot som sparar den;
   - för `web`, efter ett ja: bygger webbpaketet från samma commit i en tillfällig Node 24-container och packar upp det i
     `/root/orqestra-web`. Därefter körs `install.sh` (som frågar efter den publika nyckeln och beta-lösenorden, som
     Philip skriver in själv), origin-certifikatet och `domain.sh` i samma konsol, enligt avsnitt 2.
3. **Philip, på sin dator igen:** kör det utskrivna `bash tools/deploy/bootstrap-ci.sh --known-hosts web|worker '<rad>'`.
   Det kontrollerar att raden hör till rätt IP och sparar den i rätt miljöer.

Tills båda hemligheterna finns i en miljö skickar driftsättningen ingenting. Körs `--console` igen byts nycklarna, och
då körs konsolkommandona igen.

GitHub-miljöerna måste finnas först, med bara main och granskare på production ([automatisering.md](automatisering.md)).

## 1. Serverkontroller (bara läsning)

Workern. Vänta tills cloud-init är klar. Allt utom raderna om workerns egna inställningar (`worker.env`, `worker.cjs`)
ska ge PASS, eftersom de inte finns än:

```bash
ssh root@161.35.194.152 'cloud-init status --wait; bash -s' < apps/cloud/deploy/verify-server.sh
```

Webbens droplet. Den här kontrollen ändrar ingenting. Den visar minne, disk och last, och den kontrollerar att webbens
portar 8810–8814 är lediga och att Live-servern fortfarande lyssnar:

```bash
ssh root@201.79.3.175 'free -m; df -h /; uptime; ss -ltnp | grep -E ":(878[7-9]|8790|8797|881[0-4])\b" || echo "inga av portarna används"'
```

Förväntat:
- minst cirka 200 MB ledigt minne och 1 GB ledig disk;
- 8787 (Live Dev) och 8789 (Live Commercial) lyssnar. 8788, 8790 (starttestet vid en Live-driftsättning) och 8797
  (Live-testinstansen) används bara tillfälligt och är normalt lediga ([apps/live-server/deploy/README.md](../apps/live-server/deploy/README.md));
- 8810–8814 är lediga, eller används av `orqestra-web` om den redan är installerad.

Rapportera utdata utan hemligheter. Kontrollerna skriver inga ut.

## 2. Webbappen, hemsidan, staging och admin (201.79.3.175)

Gör först följande i Cloudflare för `orqestra.se`. Claude i Chrome gör det, eftersom Edwin har godkänt:
- poster för `@`, `www`, `app`, `admin` och `staging` mot 201.79.3.175, alla Proxied;
- Zero Trust Access för `admin.` och `staging.`;
- origin-certifikatet för `orqestra.se` och `*.orqestra.se`.

Stegen står i [driftsattning-chrome.md](driftsattning-chrome.md), del C.

### Via DigitalOceans konsol (18 dec, utan SSH)

Paketet finns redan i `/root/orqestra-web`. Det byggdes från f99dfff av `console-bootstrap.sh`, och `apps/web` är
oförändrad sedan dess. Kör stegen som root i konsolen på 201.79.3.175, i den här ordningen. **Philip skriver själv** in
allt som är hemligt (lösenorden och origin-nyckeln). Ingenting av det syns på skärmen. Varje steg ändrar bara det som
står och startar inte om Live, servern eller operativsystemet.

Live-kontrollen används före och efter varje steg som laddar om Caddy, eftersom Live delar Caddy med webben:

```bash
live() { curl -fsS http://127.0.0.1:8787/healthz >/dev/null && curl -fsS http://127.0.0.1:8789/healthz >/dev/null && curl -fsS https://commercial.201-79-3-175.sslip.io/healthz >/dev/null && echo "Live: ok" || echo "Live: FEL"; }
```

1. **Kontroll och säkerhetskopia.** Bara läsning, plus en kopia av Caddys huvudfil:

   ```bash
   live; bash /root/orqestra-web/deploy/install.sh --check && cp -a /etc/caddy/Caddyfile /root/Caddyfile.fore-webb
   ```

2. **Webbappen och staging.** Installationen frågar efter Commercials publika nyckel (`sb_publishable_…`) och
   lösenorden för `philip` och `edwin`, minst 12 tecken vardera. Inget av det visas. Caddy valideras före omladdningen:

   ```bash
   bash /root/orqestra-web/deploy/install.sh && bash /root/orqestra-web/deploy/install.sh --staging; live
   ```

3. **Origin-certifikatet** för `orqestra.se` och `*.orqestra.se`, från Cloudflare. Klistra in certifikatet och tryck
   Ctrl-D, klistra sedan in nyckeln och tryck Ctrl-D. Inmatningen syns inte. Sist kontrolleras att nyckeln hör till
   certifikatet:

   ```bash
   install -d -m 700 /etc/orqestra-web && (umask 077; stty -echo; cat > /etc/orqestra-web/origin.pem; cat > /etc/orqestra-web/origin.key; stty echo) && chmod 600 /etc/orqestra-web/origin.* && openssl x509 -in /etc/orqestra-web/origin.pem -noout -subject -enddate && [ "$(openssl x509 -in /etc/orqestra-web/origin.pem -pubkey -noout | sha256sum)" = "$(openssl pkey -in /etc/orqestra-web/origin.key -pubout | sha256sum)" ] && echo "nyckeln hör till certifikatet"
   ```

4. **Domänen.** Kontrollen först, sedan installationen och Live-kontrollen:

   ```bash
   bash /root/orqestra-web/deploy/domain.sh orqestra.se --check && bash /root/orqestra-web/deploy/domain.sh orqestra.se; live
   ```

5. **Utifrån** (Chrome, del G). `https://orqestra.se` visar hemsidan och `https://app.orqestra.se` frågar efter
   lösenordet. `admin.` och `staging.` går till Cloudflare Access. Därefter sätts variabeln
   `WEB_PUBLIC_URL=https://orqestra.se` i miljön `web-production`.

**Ångra.** Den första installationen har ingen tidigare version, så `install.sh --rollback` fungerar inte där.
Kommandot nedan stoppar webbens tjänster och lägger tillbaka Caddys huvudfil. Live påverkas bara av den mjuka
omladdningen:

```bash
systemctl disable --now orqestra-web orqestra-web-staging orqestra-web-admin 2>/dev/null; cp -a /root/Caddyfile.fore-webb /etc/caddy/Caddyfile && (set -a; . /etc/default/caddy; set +a; caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null) && systemctl reload caddy; live
```

Det som installationen lägger till (`/opt/orqestra-web*`, `/etc/orqestra-web/`, `/etc/caddy/orqestra-*.caddy` och
`/etc/caddy/orqestra-web/`) används inte efter ångringen och kan ligga kvar.

### Via SSH från en dator

1. Bygg och kopiera paketet. Det innehåller inga nycklar:

   ```bash
   bash apps/web/deploy/bundle.sh
   ```

   ```bash
   scp orqestra-web.tar.gz root@201.79.3.175:/root/ && ssh root@201.79.3.175 'rm -rf /root/orqestra-web && mkdir /root/orqestra-web && tar -xzf /root/orqestra-web.tar.gz -C /root/orqestra-web'
   ```

2. Kontrollera och installera webbappen och staging. Första gången frågar installationen efter den publika nyckeln och
   betans två lösenord, utan att visa dem:

   ```bash
   ssh -t root@201.79.3.175 'bash /root/orqestra-web/deploy/install.sh --check && bash /root/orqestra-web/deploy/install.sh && bash /root/orqestra-web/deploy/install.sh --staging'
   ```

3. Spara origin-certifikatet för `orqestra.se`:
   1. Kör kommandot nedan.
   2. Klistra in certifikatet och tryck Ctrl-D.
   3. Klistra in nyckeln och tryck Ctrl-D.

   ```bash
   ssh -t root@201.79.3.175 'install -d -m 700 /etc/orqestra-web && umask 077 && cat > /etc/orqestra-web/origin.pem && cat > /etc/orqestra-web/origin.key && chmod 600 /etc/orqestra-web/origin.* && openssl x509 -in /etc/orqestra-web/origin.pem -noout -subject -enddate'
   ```

4. Domänen. Den här kontrollen ändrar ingenting innan installationen körs:

   ```bash
   ssh root@201.79.3.175 'bash /root/orqestra-web/deploy/domain.sh orqestra.se --check && bash /root/orqestra-web/deploy/domain.sh orqestra.se'
   ```

5. Automatiska uppdateringar. Kör `setup-ci.sh` enligt [webb-uppdateringar.md](webb-uppdateringar.md), och sätt
   `WEB_PUBLIC_URL=https://orqestra.se` i miljön `web-production`.

Sedan provar Claude i Chrome del G och del I.

## 3. Förhandsvisningarnas HTTPS (161.35.194.152)

Gör först följande i Cloudflare för `orqestra-sites.se`. Posten `*` → 161.35.194.152 finns redan:
- skapa origin-certifikatet för `*.orqestra-sites.se` och `orqestra-sites.se` (15 år).

Spara certifikatet på workern:
1. Kör kommandot nedan.
2. Klistra in certifikatet och tryck Ctrl-D.
3. Klistra in nyckeln och tryck Ctrl-D.

```bash
ssh -t root@161.35.194.152 'install -d -m 700 /etc/orqestra && umask 077 && cat > /etc/orqestra/preview-origin.pem && cat > /etc/orqestra/preview-origin.key && chmod 600 /etc/orqestra/preview-origin.* && openssl x509 -in /etc/orqestra/preview-origin.pem -noout -subject -enddate'
```

Installera Caddy med certifikatet. Port 443 öppnas bara för Cloudflare. Skriptet vägrar `orqestra.se`:

```bash
scp apps/cloud/deploy/preview-cloudflare.sh root@161.35.194.152:/usr/local/sbin/orqestra-previews && ssh root@161.35.194.152 'bash /usr/local/sbin/orqestra-previews orqestra-sites.se'
```

Tills workern är igång svarar `https://<något>.orqestra-sites.se` med 502 från Cloudflare. Det är väntat.

## 4. Efter "godkänd migrering Commercial": Stripe, workern och påslag

Så mycket som möjligt går via GitHub Actions. Varje körning mot produktion väntar på Philips godkännande i Actions.
SSH behövs bara för `bootstrap-ci.sh` (en gång) och för `worker.env` (en gång).

| # | Vem | Vad |
|---|---|---|
| 1 | Claude i Chrome | De sex blocken i SQL-redigeraren, i ordning, och kontrollerna efteråt ([driftsattning.md](driftsattning.md), steg 2). Claude Code kör `live-api-probe.py` och ska få 3 saknade, bara `shared_orchestration_resources`, som inte körs i Commercial |
| 2 | Philip | En scopad Supabase-token (bara Commercial, bara Edge Functions, med utgångstid) som `SUPABASE_FUNCTIONS_TOKEN` i miljön `supabase-commercial` ([automatisering.md](automatisering.md)) |
| 3 | Actions | **Deploy Edge Functions** → `billing`. Den första körningen stoppar och skriver ut tokenens fingeravtryck. Philip sätter `SUPABASE_TOKEN_REVIEWED` och kör igen |
| 4 | Philip eller Claude i Chrome | Testarna: Philip och Edwin i `billing_testers`, via adminpanelen (Make tester) eller SQL ([beta-skydd.md](beta-skydd.md)) |
| 5 | Philip | Ett testköp av Pro med kortet 4242 i appen. Adminpanelen ska visa betalningen och krediterna ska komma en gång |
| 6 | Claude i Chrome och Philip | Workerns konto `worker-do-fra1-1@workers.orqestra.se` (Auto Confirm, lösenord genererat på servern). Registrering med `admin_cloud_worker_register('do-fra1-1', …, 30)` och påslag av hooken `cloud_access_token_hook` ([driftsattning.md](driftsattning.md), steg 9). Logga sedan ut och in i appen och kontrollera att inloggningen fungerar som förut |
| 7 | Philip (SSH, en gång) | `/etc/orqestra/worker.env` på workern enligt `worker.env.example`, med `ORQ_WORKER_ID=do-fra1-1` och `ORQ_PREVIEW_DOMAIN=orqestra-sites.se`. Mode 600, fylls i på servern och aldrig i chatten. Origin-certifikatet för förhandsvisningar och `preview-cloudflare.sh` enligt steg 3 ovan |
| 8 | Philip | `ORQ_PREVIEW_DOMAIN` och `ORQ_PREVIEW_SECRET`, samma värde som på servern, som hemligheter för funktionerna i Commercial. Sedan **Deploy Edge Functions** → `cloud-preview` |
| 9 | Actions | **Deploy cloud worker** → `deploy`. Sedan `verify`, som körs med `--previews` när `ORQ_PREVIEW_DOMAIN` är satt. Varje rad ska vara PASS. Ett enda FAIL betyder att molnet förblir avstängt |
| 10 | Claude i Chrome | Påslag med låga gränser: `update private.cloud_settings set max_concurrent = 1, runs_per_day = 5; select public.admin_cloud_resume();` |
| 11 | Claude Code | En molnkörning med testkontot, inom AI-budgeten på högst 5 USD totalt, och en förhandsvisning på `<token>.orqestra-sites.se` |

### Steg 6–8 via DigitalOceans konsol (utan SSH)

Ingen agent ser något av det här. Philip gör de hemliga delarna själv, och Chrome tittar inte på skärmen under tiden.

1. **Två slumpvärden på Philips dator**, till exempel i Git Bash. Skriv aldrig in dem i chatten eller i GitHub:

   ```bash
   openssl rand -base64 33   # workerns lösenord, 44 tecken
   ```

   ```bash
   openssl rand -base64 48   # ORQ_PREVIEW_SECRET, 64 tecken
   ```

2. **Philip i Supabase Commercial:**
   - Authentication → Users → Add user: `worker-do-fra1-1@workers.orqestra.se`, med lösenordet från steg 1 och Auto Confirm.
   - Edge Functions → Secrets: `ORQ_PREVIEW_DOMAIN=orqestra-sites.se` och `ORQ_PREVIEW_SECRET` med värdet från steg 1.

   Registreringen (`admin_cloud_worker_register`) och hooken (steg 6 i tabellen) innehåller inga hemligheter och kan göras av Chrome.
3. **Philip i konsolen på workern** (161.35.194.152), som root. Inget som skrivs in syns, värdena kontrolleras och
   filen får mode 600. En fil som redan finns skrivs inte över:

   ```bash
   f=/etc/orqestra/worker.env; install -d -m 700 /etc/orqestra; if [ -e "$f" ]; then echo "STOPP: $f finns redan"; else read -rsp "Commercials publika nyckel (sb_publishable_...): " pk; echo; read -rsp "Workerns lösenord: " pw; echo; read -rsp "ORQ_PREVIEW_SECRET: " ps; echo; if [[ "$pk" =~ ^sb_publishable_[A-Za-z0-9_-]+$ && "$pw" =~ ^[A-Za-z0-9+/=]{24,}$ && "$ps" =~ ^[A-Za-z0-9+/=]{32,}$ ]]; then (umask 077; printf '%s\n' ORQ_WORKER_ID=do-fra1-1 ORQ_SUPABASE_URL=https://pcvfhmoedimxzpvsybkh.supabase.co "ORQ_SUPABASE_PUBLISHABLE_KEY=$pk" ORQ_WORKER_EMAIL=worker-do-fra1-1@workers.orqestra.se "ORQ_WORKER_PASSWORD=$pw" ORQ_WORK_ROOT=/var/lib/orqestra/runs ORQ_RUNTIME=runsc ORQ_ISOLATION=on ORQ_LISTEN_HOST=0.0.0.0 ORQ_EGRESS_PORT=3128 ORQ_MIRROR_PORT=3129 ORQ_PREVIEW_DOMAIN=orqestra-sites.se "ORQ_PREVIEW_SECRET=$ps" ORQ_PREVIEW_PORT=8080 > "$f"); chmod 600 "$f"; echo "skriven: $f"; else echo "STOPP: ett värde har fel format; ingenting skrevs"; fi; unset pk pw ps; fi
   ```

4. **Kontrollen**, som bara läser. Den hämtas för den granskade commiten på main (`<commit>`, 40 tecken):

   ```bash
   d=$(mktemp -d) && curl -fsSL https://codeload.github.com/SEASTICK/0rqestra/tar.gz/<commit> | tar -xz -C "$d" --strip-components=1 && bash "$d/apps/cloud/deploy/verify-server.sh"; rm -rf "$d"
   ```

   Raderna för `worker.env` ska vara PASS. Inloggningskontrollen körs först när workern är driftsatt (steg 9).

Origin-certifikatet för förhandsvisningar (avsnitt 3) klistras in på samma sätt som för webben. Inmatningen döljs och
det kontrolleras att nyckeln hör till certifikatet:

```bash
install -d -m 700 /etc/orqestra && (umask 077; stty -echo; cat > /etc/orqestra/preview-origin.pem; cat > /etc/orqestra/preview-origin.key; stty echo) && chmod 600 /etc/orqestra/preview-origin.* && openssl x509 -in /etc/orqestra/preview-origin.pem -noout -subject -enddate && [ "$(openssl x509 -in /etc/orqestra/preview-origin.pem -pubkey -noout | sha256sum)" = "$(openssl pkey -in /etc/orqestra/preview-origin.key -pubout | sha256sum)" ] && echo "nyckeln hör till certifikatet"
```
