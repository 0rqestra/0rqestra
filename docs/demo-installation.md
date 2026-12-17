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

## 1. Serverkontroller (bara läsning)

Workern. Vänta tills cloud-init är klar. Allt utom raderna om workerns egna inställningar (`worker.env`, `worker.cjs`)
ska ge PASS, eftersom de inte finns än:

```bash
ssh root@161.35.194.152 'cloud-init status --wait; bash -s' < apps/cloud/deploy/verify-server.sh
```

Webbens droplet. Den här kontrollen ändrar ingenting. Den visar minne, disk och last, och den kontrollerar att webbens
portar 8810–8814 är lediga och att Live-servern fortfarande lyssnar:

```bash
ssh root@201.79.3.175 'free -m; df -h /; uptime; ss -ltnp | grep -E ":(8790|8797|881[0-4])\b" || echo "inga av portarna används"'
```

Förväntat:
- minst cirka 200 MB ledigt minne och 1 GB ledig disk;
- 8790 och 8797 (Live) lyssnar;
- 8810–8814 är lediga, eller används av `orqestra-web` om den redan är installerad.

Rapportera utdata utan hemligheter. Kontrollerna skriver inga ut.

## 2. Webbappen, hemsidan, staging och admin (201.79.3.175)

Gör först följande i Cloudflare för `orqestra.se`. Claude i Chrome gör det, eftersom Edwin har godkänt:
- poster för `@`, `www`, `app`, `admin` och `staging` mot 201.79.3.175, alla Proxied;
- Zero Trust Access för `admin.` och `staging.`;
- origin-certifikatet för `orqestra.se` och `*.orqestra.se`.

Stegen står i [driftsattning-chrome.md](driftsattning-chrome.md), del C.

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

## 4. Molnworkern (efter godkänd migrering)

Görs först när de sex migreringarna är körda. Ordningen står i [driftsattning.md](driftsattning.md), steg 9:

1. Workerns konto i Supabase, `worker-do-fra1-1@workers.orqestra.se`, med Auto Confirm. Registrera det:

   ```sql
   select public.admin_cloud_worker_register('do-fra1-1', 'worker-do-fra1-1@workers.orqestra.se', 30);
   ```

2. `/etc/orqestra/worker.env` från `apps/cloud/deploy/worker.env.example`, med `ORQ_WORKER_ID=do-fra1-1` och
   `ORQ_PREVIEW_DOMAIN=orqestra-sites.se`. Fyll i på servern (`nano`, chmod 600), inte i chatten.
3. Installera och kontrollera:

   ```bash
   apps/cloud/deploy/deploy.sh root@161.35.194.152
   ```

   ```bash
   ssh root@161.35.194.152 orqestra-verify
   ```

4. Molnet är avstängt (`admin_cloud_status` enabled false) tills alla kontroller går igenom.
