# Instruktion till Claude i Chrome: kommersiell driftsättning, omgång 3

Den här filen är den samlade instruktionen till Claude i Chrome. Philip klistrar in den, eller ber sin lokala Claude
läsa den från repot. Den fortsätter exakt där [driftsättningsloggen](driftsattning-logg.md) slutar. Stegen förklaras
närmare i [driftsattning.md](driftsattning.md).

**Redan klart, gör inte om:**
- förberedelserna, avläsningen av Commercial och inventeringen i panelerna (14–15 dec);
- domänkontrollen 15 dec, med nio lediga alternativ i loggen;
- ingenting är köpt.

**Ordning:** Del 0 först, eftersom den har Philips godkännande (16 dec). Sedan del A och framåt.

## Regler som gäller hela omgången

1. **Inga köp.** Stanna före varje köpknapp. Visa pris för första året, förnyelsepris per år, skatt och total. Philip
   klickar själv.
2. **Kostnadstak:**
   - workerns droplet högst 24 USD/mån;
   - förhandsvisningsdomän högst 15 USD/år, även vid förnyelse;
   - huvuddomän cirka 10–15 USD/år;
   - Cloudflare och Resend bara gratisplan;
   - Stripe bara testläge, aldrig Live mode;
   - inga andra tillval: inga backups på workern, inga volymer, ingen lastbalanserare, ingen Cloudflare-uppgradering.
3. **Hemligheter:** nycklar, lösenord, certifikat och tokens visas aldrig i chatten. Kopiera dem inte heller till
   anteckningar, GitHub eller filer. Där en hemlighet ska in i en annan panel säger du till Philip var den ska klistras
   in, och han gör det.
4. **Databaser:** Commercial är `pcvfhmoedimxzpvsybkh`. Rör aldrig Dev (`wlwspolislzdkdqukdfd`) eller Tentify
   (`stohbiwcnyrhnsvfrrhr`).
   - Del 0 (trafikskyddet) är godkänd av Philip.
   - Annan SQL som ändrar något i Commercial kräver att Philip först skrivit "godkänd migrering Commercial" i chatten.
5. **Inloggning, tvåstegsverifiering, CAPTCHA och nya konton** gör Philip själv. Fyll aldrig i hans lösenord.
6. **Ingen offentlig lansering.** Allt ligger bakom inloggning eller lösenord tills Philip säger annat.
7. När ett steg är klart rapporterar du i chatten: datum, vad, resultat, och vad som inte är provat. Claude Code för in
   det i [driftsättningsloggen](driftsattning-logg.md).

---

## Del 0. Trafikskyddet i Commercial (godkänt av Philip 16 dec)

Migreringen `20261217100000_traffic_guard` minskar Realtime-trafiken. Det behövs, eftersom Commercial ligger över
kvoten för Realtime Messages. Kritiska händelser, som avslutade uppgifter, agentstatus och granskningar, sparas
fortfarande.

Migreringen är **fristående** från de sex migreringarna i steg 2, som väntar på eget godkännande. Den ändrar bara
tre funktioner som fanns före 8 dec och lägger till en tabell för räknare.

1. **Säkerhetskopian** (Database → Backups):
   - Läs av tiden för den senaste dagliga säkerhetskopian. Den måste vara högst 24 timmar gammal.
   - Bekräfta att knappen **Restore** finns vid den. Klicka inte på den.
   - **Stanna om ingen säkerhetskopia från de senaste 24 timmarna finns.**
2. **Återställningen** för just den här migreringen: öppna
   `supabase/deploy/rollback-commercial-20261217100000_traffic_guard.sql` på main och läs den. Kör den inte.
   - Den tar bort trafikskyddet och återställer de tidigare funktionerna i en enda transaktion.
   - Den är provad lokalt: schemat blir identiskt med före migreringen, och migreringen kan köras igen efteråt.
3. **Kontroll före** i SQL Editor. Den bara läser:

   ```sql
   select (select max(version) from supabase_migrations.schema_migrations) as senaste,
          to_regclass('private.traffic_counts') is null as inte_installerad,
          (select count(*) from pg_proc where proname in ('append_work_event', 'append_workspace_event', 'announce_member_tree_change')) as funktioner;
   ```

   Väntat svar:
   - `senaste` = `20261208220000` (om de sex i steg 2 fortfarande väntar);
   - `inte_installerad` = true;
   - `funktioner` = 3.

   **Stanna och rapportera vid något annat.**
4. **Kör** hela `supabase/deploy/commercial-20261217100000_traffic_guard.sql` från main i en ny SQL-flik. Rapportera
   "Success" eller hela felmeddelandet. Vid fel: stanna, kör inget mer.
5. **Kontroll efter:**

   ```sql
   select to_regclass('private.traffic_counts') is not null as installerad,
          (select count(*) from pg_proc where proname in ('traffic_take', 'send_limited', 'work_event_critical', 'ms_to_next_minute', 'traffic_report')) as nya_funktioner,
          exists (select 1 from supabase_migrations.schema_migrations where version = '20261217100000') as i_historiken;
   ```

   Väntat svar: true, 5 och true.
6. Skriv "trafikskyddet kört" i chatten. Claude Code kör då `traffic-guard.live.test.ts` med två testkonton i ett
   testprojekt. Alla fem fallen ska gå igenom.
   - Om något går fel i appen efteråt kör Philip återställningsskriptet från punkt 2 och säger till.

**Dev** körs inte nu. Dev godkänns separat när Commercial fungerar.

## Del A. Domäner (bara läsning, inga köp)

Var: Cloudflare → Domain Registration → Register Domains. Cloudflare säljer till självkostnad och tar samma pris vid
förnyelse.

1. **Huvuddomän** för hemsidan, webbappen och e-posten.
   - Kontrollera igen att de fem från 15 dec fortfarande är lediga: `getorqestra.app`, `getorqestra.dev`,
     `orqestrahq.app`, `orqestrahq.dev`, `useorqestra.dev`.
   - Sök fram minst fem till, så att listan blir **minst tio faktiskt lediga**. Förslag att pröva: `orqestra.ai`,
     `orqestra.io`, `orqestra.co`, `orqestra.se`, `orqestraapp.com`, `tryorqestra.com`, `orqestra.studio`,
     `orqestra.team`, `orqestra.work`, `orqestrahq.com`, `joinorqestra.com`, `orqestra.so`.
   - `.se` säljs inte av Cloudflare. Om du kontrollerar en `.se`, skriv vilken registrar och vilket pris den visar.
     Köp inte där.
   - Ta med alternativ över 15 USD om de är intressanta (till exempel `.ai` eller `.io`), men märk dem **"över taket"**.
2. **Förhandsvisningsdomän.** Den ska vara skild från huvuddomänen, eftersom den kör kod som modellerna skrivit.
   - Kontrollera igen `orqestra-preview.com`, `orqestrapreview.com`, `orqestra-sites.com` och `orqestra-preview.app`.
   - Sök **kortare** namn, till exempel `orqprev.com`, `orqsite.com`, `orqbox.com`, `orq.page`, `orqpv.dev`,
     `orqlab.dev`, `orqview.app`, `orq-sites.com`.
   - Bara de vars **förnyelse** är högst 15 USD/år får föreslås.
3. **Rapportera en tabell och stanna:** domän, år 1, förnyelse/år, skatt, till vad, kommentar.
   - Philip väljer en huvuddomän och en förhandsvisningsdomän och köper dem själv.
   - Fortsätt med del B först när han har skrivit "köpt: <huvuddomän>, <förhandsvisningsdomän>".

I resten av instruktionen står `<D>` för huvuddomänen och `<P>` för förhandsvisningsdomänen.

## Del B. Workerns droplet (stopp före köp)

Följ `docs/driftsattning.md` steg 7 exakt:
- FRA1 (samma region som den befintliga dropleten) eller AMS3;
- Ubuntu 24.04;
- Basic → Regular → 2 vCPU / 4 GB / 80 GB;
- SSH-nycklar: Philips, och Edwins om han vill;
- Backups av, Monitoring på;
- User data: hela `apps/cloud/deploy/cloud-init.yaml`;
- Hostname `orqestra-worker-1`.

**Stanna före Create Droplet** och visa priset. Philip klickar. Skriv sedan ned dropletens IP-adress i rapporten. IP:n
är inte hemlig.

## Del C. Cloudflare, DNS och HTTPS

Båda domänerna ligger redan i Cloudflare efter köpet.

**Huvuddomänen `<D>`** (DNS → Records). Alla poster ska vara **Proxied**.

| Typ | Namn | Värde | Till |
|---|---|---|---|
| A | `@` | 201.79.3.175 | hemsidan |
| A | `www` | 201.79.3.175 | omdirigering till `@` |
| A | `app` | 201.79.3.175 | webbappen |
| A | `admin` | 201.79.3.175 | administratörspanelen |
| A | `staging` | 201.79.3.175 | privat staging |

- SSL/TLS → Overview → **Full (strict)**.
- Edge Certificates: Always Use HTTPS på, minsta TLS 1.2.
- SSL/TLS → Origin Server → Create Certificate för `<D>` och `*.<D>`, 15 år.
  - Certifikat och nyckel visas en gång. Visa dem inte i chatten.
  - Säg till Philip att spara dem på den befintliga dropleten som `/etc/orqestra-web/origin.pem` och
    `/etc/orqestra-web/origin.key` (root, mode 600). Claude Code ger honom kommandot.

**Förhandsvisningsdomänen `<P>`.** Följ steg 8 i `docs/driftsattning.md`:
- en `A`-post `*` → workerns IP, Proxied;
- Full (strict);
- ett origin-certifikat för `*.<P>` och `<P>`, som Philip lägger i `/etc/orqestra/preview-origin.*` på workern.

**Cloudflare Zero Trust** (gratis upp till 50 användare). Philip skapar teamet och väljer gratisplanen. Om sidan begär
betalkort, stanna och fråga.
- Access → Applications → Self-hosted, för `staging.<D>` och `admin.<D>`.
- Policy: Allow, bara Philips och Edwins e-postadresser (Philip fyller i dem), inloggning med engångskod.
- Hemsidan och `app.<D>` ska **inte** ha Access. Webbappen har redan egen inloggning plus Caddys lösenord under den
  privata betan.

## Del D. Supabase Commercial

1. **Säkerhetskopia** (steg 1): Database → Backups.
   - Bekräfta att det finns en backup från de senaste 24 timmarna, och skriv tidpunkten.
   - PITR ska inte slås på, eftersom det kostar.
2. **Migreringar** (steg 2). **Bara efter Philips "godkänd migrering Commercial".** Kör i SQL Editor, en fil i taget,
   i den här ordningen, från `supabase/deploy/` på main:
   1. de sex filerna `commercial-20261211120000_account_sync.sql` … `commercial-20261216100000_cloud_production.sql`;
   2. trafikskyddet är redan kört i del 0, och körs inte igen.

   Före den första filen kör du md5-frågan för trafikskyddet i steg 2 och rapporterar svaret. Jämför varje fils
   SHA-256 med tabellen där. Efter varje fil rapporterar du "Success" eller hela felmeddelandet, och **stannar vid
   fel**. Kör sedan kontrollfrågorna i steg 2. De ska ge 7 rader (de sex plus trafikskyddet), visa att
   `admin_cloud_status` är enabled false, och ge samma md5-värden som före.
3. **URL Configuration** (Authentication → URL Configuration):
   - Site URL: `https://app.<D>`;
   - Redirect URLs: `https://app.<D>/**`, `https://staging.<D>/**`, `https://admin.<D>/**`, och `orqestra://**` för
     desktopappen, om den finns i `docs/epost.md` eller i appens inloggningskod.

   Claude Code bekräftar den exakta listan innan du sparar.
4. **Edge Functions** (steg 3) och hooken (steg 9) görs från Philips dator med Supabase CLI. Här gör du ingenting
   utom att läsa av vilka funktioner som finns efteråt.

## Del E. Resend (e-post och kontoverifiering)

Följ `docs/epost.md` punkt 2–8 exakt.

1. Philip loggar in eller skapar ett gratiskonto. Om sidan begär betalkort, stanna.
2. Domains → Add Domain → `mail.<D>`, region EU (Ireland).
3. Lägg in DNS-posterna som Resend visar i Cloudflare för `<D>`. DKIM `TXT`, SPF `MX` och `TXT`, och DMARC `TXT`
   `_dmarc` `v=DMARC1; p=none;` ska alla vara **DNS only** (grått moln). Vänta tills Resend visar Verified.
4. API Keys → Create:
   - Sending access;
   - bara domänen `mail.<D>`;
   - namnet `supabase-commercial-smtp`.

   Philip klistrar in nyckeln direkt i Supabase → Authentication → Emails → SMTP Settings, med värdena i tabellen i
   `docs/epost.md`. Visa inte nyckeln.
5. Mallar från `supabase/templates/`, och gränsen på 30 brev i timmen.
6. **Prov:** skapa ett testkonto i webbappen med en adress som Philip anger. Bekräfta att koden kommer fram och att
   inloggningen fungerar. Skriv resultatet.

## Del F. Stripe i testläge (komplett prenumerationssystem)

Följ `docs/betalning.md`.

1. Philip skapar Stripe-kontot och verifierar e-posten. Företagsuppgifter och bankkonto behövs inte för testläge.
   Hoppa över allt som gäller aktivering av Live mode.
2. Kontrollera att knappen **Test mode** är på i varje steg. Gör ingenting i Live mode.
3. Developers → API keys:
   - Philip skapar en **restricted key** för testläge med de behörigheter som står i `docs/betalning.md`.
   - Han lägger den bara i Supabase → Edge Functions → Secrets (Commercial), under namnet som står i dokumentet.
4. Produkter och priser skapas av `tools/billing/stripe-setup.mjs --portal`, som Philip kör på sin dator. Efteråt
   kontrollerar du i panelen att produkterna och priserna matchar `tools/billing/plans.json`. Rapportera avvikelser.
5. Developers → Webhooks → Add endpoint, i testläge:
   - `https://pcvfhmoedimxzpvsybkh.supabase.co/functions/v1/billing/webhook`;
   - de händelser som står i `docs/betalning.md`.

   Signeringshemligheten klistrar Philip in i Supabase Secrets.
6. Customer portal (testläge): aktivera att man kan avsluta och byta plan, enligt dokumentet.
7. **Prov i testläge:**
   - teckna en plan med testkortet 4242 4242 4242 4242;
   - byt plan, avsluta;
   - prova kortet 4000 0000 0000 0341 för en misslyckad betalning.

   Kontrollera i Stripe → Events att webhooken svarade 200, och i webbappen att planen och krediterna ändrades.
   Inga riktiga kort.

## Del G. Hemsidan, webbappen, admin och staging på 201.79.3.175

**Staging mot Commercial är tillfälligt** och tillåts bara med villkoren i [staging.md](staging.md). Kort:
- bara testkonton;
- bara Stripe i testläge;
- bara testprojekt;
- bakom Cloudflare Access för Philip och Edwin.

Om något villkor inte kan uppfyllas, till exempel om Stripe ska gå över till Live mode, stängs staging tills den har
en egen backend.


Kommandona körs av Philip på sin dator, från repots rot på main, eftersom molnsessionen inte har SSH till dropleten.
`<D>` är huvuddomänen.

1. Bygg paketet med webbappen. Inga nycklar ingår.

   ```bash
   bash apps/web/deploy/bundle.sh
   ```

2. Kopiera paketet och packa upp det:

   ```bash
   scp orqestra-web.tar.gz root@201.79.3.175:/root/ && ssh root@201.79.3.175 'rm -rf /root/orqestra-web && mkdir /root/orqestra-web && tar -xzf /root/orqestra-web.tar.gz -C /root/orqestra-web'
   ```

3. Uppdatera webbappen och installera staging:
   - Den första körningen frågar efter den publika nyckeln och lösenorden för betan.
   - Staging får samma publika inställningar, se [staging.md](staging.md).

   ```bash
   ssh -t root@201.79.3.175 'bash /root/orqestra-web/deploy/install.sh && bash /root/orqestra-web/deploy/install.sh --staging'
   ```

4. Origin-certifikatet från del C. Klistra in certifikatet och nyckeln direkt i terminalen, inte i chatten:

   ```bash
   ssh -t root@201.79.3.175 'install -d -m 700 /etc/orqestra-web && cat > /etc/orqestra-web/origin.pem && cat > /etc/orqestra-web/origin.key && chmod 600 /etc/orqestra-web/origin.*'
   ```

   Klistra in certifikatet och tryck Ctrl-D. Klistra sedan in nyckeln och tryck Ctrl-D.
5. Domänen. Kontrollera först, och kör sedan:

   ```bash
   ssh root@201.79.3.175 'bash /root/orqestra-web/deploy/domain.sh <D> --check && bash /root/orqestra-web/deploy/domain.sh <D>'
   ```

   Skriptet gör följande:
   - Hemsidan, `app.`, `admin.` och `staging.` svarar bara på trafik som kommer via Cloudflare. Ett direktanrop mot
     IP-adressen får inget svar, så ingen kan gå runt Access.
   - `app.`, `admin.` och `staging.` kräver dessutom betans lösenord.
   - Den gamla sslip.io-adressen och Live-servern lämnas orörda.

Din del i Chrome:

1. När Philip säger att installationen är klar öppnar du:
   - `https://<D>` (hemsidan, `apps/web/site`);
   - `https://app.<D>` (webbappen);
   - `https://admin.<D>`, som ska kräva Cloudflare Access och sedan visa admin bara för konton med adminroll;
   - `https://staging.<D>`, som ska kräva Cloudflare Access.

   Bekräfta för varje adress att HTTPS-låset visar ett giltigt certifikat, att sidan laddar och att konsolen saknar
   fel.
2. Gå inte förbi Access eller lösenord på något annat sätt än genom Philips inloggning.

## Del H. Kontosynkronisering webb ↔ desktop

Med två testkonton (Philips och Edwins testkonton, inga riktiga kunddata):

1. Logga in i webbappen. Skapa ett projekt och skriv ett meddelande.
2. Philip öppnar desktopappen (Dev-bygget) med samma konto.
   - Projektet och meddelandet ska synas inom en minut.
   - Ändra något i desktop och bekräfta att det syns på webben.
3. Ett Friends-projekt delat mellan de två kontona:
   - uppgifter och agentstatus syns hos båda;
   - en privat Manager-chatt syns **inte** hos den andra.

## Del I. Säkerhets- och acceptanstester (läsning och prov)

Rapportera PASS eller FAIL per rad, med en mening om varför.

| # | Prov |
|---|---|
| 1 | `http://<D>` och `http://app.<D>` går till https |
| 2 | `https://201.79.3.175` direkt svarar inte med appen. Bara Cloudflare når origin |
| 3 | `admin.<D>` och `staging.<D>` kräver Access. Ett konto utan adminroll ser ingen admindata |
| 4 | `https://<x>.<P>` visar en förhandsvisning bara med giltig signerad länk och har ingen cookie från `<D>` |
| 5 | Registrering kräver bekräftad e-post innan Free-krediter ges |
| 6 | Stripe Dashboard står i Test mode och har inga Live-händelser |
| 7 | Supabase → Advisors → Security: rapportera alla varningar (åtgärda inget själv) |
| 8 | Cloudflare → Security → Events: inga oväntade blockeringar av Philips egna prov |
| 9 | Inga hemligheter syns i sidkällan eller i nätverksfliken: bara den publika nyckeln |
| 10 | Molnet är fortfarande avstängt (`admin_cloud_status` enabled false) tills steg 9 i `driftsattning.md` är klart |

## Rapport

Rapportera i chatten efter varje del. Inga hemligheter, och inga personuppgifter utom domännamn och IP-adresser.
Claude Code för in resultaten i [driftsättningsloggen](driftsattning-logg.md).
