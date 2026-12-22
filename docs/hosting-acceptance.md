# Hosting: acceptanstester A–H och de tio stegen

Status: **delvis körda, på en dator.** Allt som går att köra utan servern är körts mot riktiga projekt, riktiga processer och riktiga
sockets. Det som kräver worker-1 (egna nätverk, gVisor, DNS och TLS, en riktig droplet) är **inte körts**. Det är beskrivet här som steg
att köra, med vad som ska hända. Inget i det här dokumentet är en driftsättning.

## Vad som körts, och var

| Test | Vad | Körd | Var |
|---|---|---|---|
| A | Statisk sida, öppnad av en medlem, nekad för andra | **Ja, lokalt** | `apps/cloud/src/hosting/acceptance.test.ts` |
| B | Front end med back end: sida, API, projektets egen inloggning och cookies | **Ja, lokalt** | samma |
| C | Tre spelare på en spelserver (WebSocket), en enda instans, en fjärde nekas | **Ja, lokalt** | samma |
| D | Automatisk start utan terminalkommandon | **Delvis**: controllern startar, väntar på svar och byter version (skriptad docker). Riktig docker är inte provad | `controller.test.ts`, `service.test.ts`, `start.test.ts` |
| E | Ny version når alla, och tillbaka | **Ja, lokalt** (sidor av filer) | `acceptance.test.ts` |
| F | Serveroberoende: ägarens dator ingår inte, och en omstart av workern tar tillbaka projektet | **Ja, lokalt** | samma |
| G | Säkerhet: obehörig nekas, borttagen medlem stängs ute också ur det som är öppet, återkallad länk slutar fungera, inget korsar mellan projekt | **Ja, lokalt** (isoleringen i containern: se `verify-hosting.sh`) | `acceptance.test.ts`, `gateway.test.ts` |
| H | Återhämtning: krasch, omstart, spelare ansluter igen, tydlig status | **Ja, lokalt** (krasch i processen, inte serverkrasch) | `acceptance.test.ts`, `controller.test.ts` |

Testprojekten ligger i `tools/hosting-acceptance/fixtures/` (en statisk sida, `fullstack` och `game`). Spelet och back-enden använder bara
Nodes standardbibliotek, så de behöver varken `npm install` eller byggnätverk.

**Provet hittade ett riktigt fel** som gatewayens egna tester missade: gatewayen tog bort `Connection` och `Upgrade` när den bad ett
projekt om en WebSocket, så ett riktigt spel kunde aldrig ansluta. Det är rättat, och gatewayens testserver kräver nu samma rubriker.

## Det som måste köras på worker-1

Förutsättningar (alla kräver Philips godkännande, och inget av det är gjort): migrationerna `20261221100000` till `20261221130000` är
tillämpade, `ORQ_HOSTING=1` och de andra inställningarna i `worker.env`, Caddy enligt `Caddyfile.hosting.example`, och namnen löser
(`orqestra-sites.se` eller `sslip.io`).

1. **Serverkontroll.** På dropleten, som root, med ett hostat projekt igång:
   ```bash
   bash apps/cloud/deploy/verify-hosting.sh
   ```
   Den kontrollerar inställningarna, att gatewayen bara lyssnar på `127.0.0.1` och inte nås på maskinens egen adress, att Caddy inte
   pekar något direkt mot ett projekt, att varje hostat projekts container är låst (inte privilegierad, skrivskyddad, inga capabilities,
   gränser, ingen publicerad port, inte root, ingen docker-socket, egen internt nätverk, gVisor) och att leverantörens metadataadress inte
   svarar från ett projekts nätverk. Skriptet är provat mot 32 fall med ersättningskommandon, **inte** på en riktig maskin.
2. **A–C, E, G från riktiga webbläsare.** Skapa tre projekt av mapparna i `tools/hosting-acceptance/fixtures/`, tryck Deploy, öppna via
   Open in Browser. För C, kör detta i webbläsarens konsol på två datorer i olika nätverk, efter att projektet öppnats:
   ```js
   const ws = new WebSocket(`wss://${location.host}/play`); ws.onmessage = (e) => console.log(e.data);
   ws.onopen = () => setInterval(() => ws.send(JSON.stringify({ x: Math.random(), y: Math.random() })), 1000);
   ```
   Båda ska se varandras rörelser, och `https://<projektets adress>/players` ska visa antalet.
3. **D.** Tryck Deploy på ett projekt med `package.json` och `start`-skript. Det ska starta utan terminal. Följ status Queued, Building,
   Starting, Running i raden under förhandsvisningen.
4. **F.** Stäng av ägarens dator. Övriga medlemmar ska fortfarande öppna projektet och nå filerna.
5. **H.** Starta om worker-1 (`systemctl restart orqestra-worker`): projektet ska tas tillbaka utan att containern rivs. Provoka ett
   misslyckat bygge: det körande projektet ska fortsätta. Stoppa nätverket kort: gatewayen ska säga att projektet inte svarar, inte krascha.

## De tio stegen i uppdraget

| Steg | Vad | Täckt av |
|---|---|---|
| 1 | Edwin skapar ett multiplayer-spel i ett gemensamt projekt | Appnoden skapas av vilken medlems filskanning som helst (`artifacts.ts`, `shared-artifacts.pg.test.ts`). **Inte provat i ett riktigt fönster.** |
| 2 | Appnoden visas hos Kevin och Philip | Delad lista i databasen, händelsen `artifact_changed` till projektets medlemmar (`shared-artifacts.pg.test.ts`, `presence.test.ts`). **Realtid över Supabase är inte provad**, bara att databasen skickar händelsen och att fönstret reagerar på den. |
| 3 | Alla tre kan öppna filvyn | Befintliga Live-vyn och arbetsrummet (roller, versionskontroll): **inte ändrade och inte provade här.** |
| 4 | Alla tre öppnar samma hostade spel | `hosting-open` (`supabase/functions/hosting-open`) och gatewayen: lokalt provat. Kräver att funktionen driftsätts. |
| 5 | Alla tre ansluter till samma spelserver från olika nätverk | C lokalt (en dator). **Olika nätverk: inte provat.** |
| 6 | Edwin ändrar en projektfil och ändringen synkroniseras | Befintlig arbetsrumssynk: **inte ändrad, inte provad här.** |
| 7 | En ny version distribueras och blir tillgänglig för alla | E lokalt, kräver att filerna kan hämtas från arbetsrummet (**saknas**, se nedan). |
| 8 | Edwin stänger av sin dator | F: ingenting i vägen går genom hans dator. På servern: steg 4 ovan. |
| 9 | Kevin och Philip öppnar fortfarande spelet och når filerna | Spelet: se 8. **Filerna:** arbetsrummet ligger på Live-servern, inte på Edwins dator, men det är inte provat här. |
| 10 | En obehörig nekas | G lokalt och `shared-artifacts.pg.test.ts` (databas). |

## Det som fortfarande saknas för att alla tio ska gå

- **Filer från det delade arbetsrummet till workern.** Workern läser idag projektets filer ur ägarens molnlagring
  (`20261221120000_hosting_files.sql`). Ett delat projekts filer ligger i arbetsrummet på Live-servern. En deploy av ett delat projekt
  behöver alltså antingen att arbetsrummet speglas till lagringen, eller att Live-servern släpper in workern med en läsbehörighet för just
  den deployen. Det är ett beslut för dig och Philip, och en ändring i Live-servern.
- Allt under "Det som måste köras på worker-1" ovan.
