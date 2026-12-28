# Plan: ett projekt är inte klart förrän det bevisligen fungerar

Datum: 28 december 2026. Uppdraget ”Autonomous Verification, Deployment & Automatic Recovery”
(alla 16 faser). Bygger på befintliga delar, i Dev. Commercial ändras inte.
Hur det fungerar nu står i [`verifiering.md`](verifiering.md).

## Utredningen: händelsen med `match.js`

Verifierat i Dev (tabellerna `workspace_events` och `hosting_requests`, projektet ”1v1 game”,
27 december, UTC):

| Tid | Händelse |
|---|---|
| 17:05:24 | Första körningen: alla 5 uppgifter `done`, bland dem ”Bygg striderna och de farliga djuren”. |
| 17:06:11–13 | Åtta filer når det delade projektet, bland dem `server.js` och `match.test.js`, men inte `match.js`. |
| 17:06–17:25 | Sju publiceringar misslyckas, alla bara med ”did not answer on port 3000”. |
| 17:28:33 | `match.js` sparas för första gången, tillsammans med en ändrad `server.js`, `package.json` och `package-lock.json`. |
| 17:29:13 | Publiceringen lyckas. |

Grundorsaker:

1. **Filerna når projektet bara genom ”Review changes → Apply” per körning.** Publiceringen byggde
   en ofullständig filuppsättning utan att någon sa det (`access-service.ts` `applyRun`).
2. **Serverns logg kastades bort.** `controller.ts` `launch()` kör `docker rm -f` när porten inte
   svarar, utan att läsa loggen. Orsaken syntes aldrig, så samma fel upprepades sju gånger.
3. **Ingen kontroll före start** av att lokala importer går att lösa.

Ej fastställt: om `match.js` aldrig skrevs av första körningen eller skrevs men inte fördes över.
Det kan bara körmappen och ändringsloggen på den datorn visa.

## Andra ställen där ”Done” kan vara fel i dag

- `runner.ts` (slutet av `schedule`): `unverified` räknas som klart, en blockerad
  integrationskontroll och tester som inte körts stoppar inte `done`, och appen startas aldrig.
- Ett misslyckat deploy syns bara i hosting-raden. Managern får aldrig veta det.
- `hosting_auto_deploy` gör om ett deploy bara när appen redan kör. Ett misslyckat första deploy
  provas aldrig igen.

## Återanvänds

Körmotorn och dess integrationskontroll, Managerns automatiska omplanering (`autoRecovery`, kedjor och
budget), `applyRun`, hosting-workern (kö, controller, loggar, gateway, auto-deploy), appens isolerade
spelarfönster, reservplaneringen vid användningsgränser.

## Beslut

1. **Filintegritet på workern** (`hosting/integrity.ts`), efter bygget och före start. Stoppar bara på
   säkra startfel: saknad entry-fil, saknad importerad fil, fel versaler, ESM-import utan filändelse,
   saknat beroende i startfilens importer, saknad fil som sidan laddar. Den gamla versionen fortsätter köra.
2. **Orsaken sparas** (`hosting/failure.ts`): containerns logg och exitkod läses innan den tas bort, och
   felet säger orsaken först. Loggen läggs i försökets bygglogg (ingen ny tabell).
3. **Kontroller efter start** (`hosting/app-checks.ts`), utan AI: svarar, sidan laddar, filerna sidan
   pekar på finns, processen lever kvar. Projektets egna kriterier i `orqestra.verify.json`: serversteg
   (flera klienter över HTTP, händelseström och WebSocket), webbläsarsteg och `manual`; formatet står i
   [`verifiering.md`](verifiering.md).
4. **Status** `verification` i hosting-statusen, knuten till version och arbetsytans revision. Ny revision
   ogiltigförklarar tidigare resultat. Bara `passed` för den version som kör betyder **Verified**.
5. **Webbläsarkontroller** körs på servern i en låst container (Playwright-avbildningen, gVisor), en i
   taget, på appens eget nätverk, så att de inte kräver att någons dator är igång. Får minnet slut
   avslutas den före andra processer. (Först föreslogs desktop-appen; ändrat under arbetet.)
6. **Automatisk rättning** genom Managerns omplanering: strukturerad felrapport, högst 3 försök per cykel
   (1, 3 eller 5 går att välja),
   stopp vid samma fel utan framsteg, vid användningsgräns och när en människa behövs. Bara en medlems
   app agerar (den som beställde publiceringen).
7. **Färdigt arbete förs över automatiskt** i 0rqestras egna arbetsytor, med samma spärrar som Apply.
   Kopplade egna mappar (git) ändras inte utan klick.
8. **Automatiskt nytt deploy** även efter ett misslyckat, när filer ändrats.
9. **Raderad fil** som servern saknar läggs tillbaka från arbetsytans historik, utan AI.

## Ordning

1. Orsaken sparas. 2. Integritetskontroll. 3. Kontroller efter start och kriterier. 4. Databasen
(kontrollresultat, rättningsanspråk, auto-deploy). 5. Appen: överföring, status, rättning, gränssnitt,
planerarens instruktion, och webbläsarkontrollerna på servern. 6. Säkerhetsgenomgång, fullständiga prov, mätningar.
7. PR, Dev-deploy och prov i Dev.

## Ansvar

Hosting och migrationer är Philips område, körmotorn och Managern Kevins, samarbete och multiplayer
Edwins. Ändringarna är tillägg och nämns med ägare i pull requesten.
