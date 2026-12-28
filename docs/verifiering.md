# Verifierad leverans: när ett publicerat projekt räknas som klart

Gäller projekt som publiceras med 0rqestra Cloud. Ett projekt som bara ligger lokalt startas inte av
servern och får därför ingen verifiering; körningens eget besked gäller som förut.

## Vad orden betyder

| I appen | Betydelse |
|---|---|
| Implementation complete | Agenterna har skrivit koden, men den publicerade appen är inte kontrollerad med de filerna |
| Deploying / Verifying | Servern bygger, startar och kontrollerar en ny version |
| **Verified** | Alla obligatoriska kontroller passerade för just den version som körs |
| Running, not verified | Appen kör, men projektet har inga egna kriterier: bara de inbyggda kontrollerna har körts |
| Waiting for a check | Något måste kontrolleras av en person (`manual`), eller webbläsaren fanns inte just då |
| Verification failed / Repairing | En kontroll eller publiceringen misslyckades. Den senast godkända versionen fortsätter köra |

Bara servern sätter resultatet. Att en agent säger sig vara klar, att koden kompilerar, att testerna
går igenom eller att porten svarar räcker inte. Varje ny version kontrolleras på nytt.

## Kontroller som alltid körs

Före start: startfilen finns, lokala importer går att lösa (även versaler, som Linux skiljer på),
beroenden som startfilen importerar finns och sidans filer finns. Efter start: startsidan svarar, det
sidan laddar finns, sidan går utan JavaScript-fel i en riktig webbläsare och processen lever kvar.

Kontrollerna körs inne på servern mot appen. Vägen genom reläet till medlemmarnas datorer
(HTTPS/WSS) kontrolleras inte vid varje publicering.

## Projektets egna kriterier: `orqestra.verify.json`

Filen ligger i projektets (eller appens) rot. Planeraren ber en agent skriva den utifrån vad
användaren bett om. Den publiceras inte till besökarna. Exempel:

```json
{ "criteria": [
  { "id": "join", "title": "En andra spelare kommer in i den förstas lobby", "steps": [
    { "client": "ann", "request": "POST /api/join", "body": { "name": "Ann" }, "save": { "ann": "token" } },
    { "client": "ann", "stream": "/api/events", "headers": { "authorization": "Bearer ${ann}" } },
    { "client": "ann", "wait": { "lobby.players.length": 2 } } ] },
  { "id": "ui", "title": "Båda spelarna ser varandra", "steps": [
    { "client": "ann", "open": "/" }, { "client": "ann", "fill": "#name", "text": "Ann" },
    { "client": "ann", "click": "#create" }, { "client": "ann", "read": "#code", "save": "code" },
    { "client": "ben", "open": "/" }, { "client": "ben", "fill": "#code-input", "text": "${code}" },
    { "client": "ben", "click": "#join" }, { "client": "ann", "see": "#players", "contains": "Ben" } ] },
  { "id": "looks", "title": "Brädet går att läsa på en telefon", "manual": true } ] }
```

- Ett kriterium är antingen serversteg (`request`, `stream`, `socket`, `send`, `wait`, `latest`,
  `close`), webbläsarsteg (`open`, `click`, `fill`, `press`, `see`, `read`, `close`) eller
  `"manual": true`. Varje klient har egna kakor och anslutningar; värden som en sparar kan en annan
  använda.
- `"required": false` gör ett kriterium frivilligt. Tar en ny version bort ett obligatoriskt
  kriterium måste en person godkänna det innan versionen blir verifierad.
- Högst 12 kriterier, 60 steg och 6 klienter per kriterium, 64 KB. Det som inte förstås gör att
  kontrollen misslyckas i stället för att hoppas över.

## Automatisk rättning

Kontrollerna körs på servern även om appen är stängd. Rättningen körs av appen på den dator som
beställde publiceringen, medan appen är öppen. Misslyckas en version:

1. Saknas en fil som historiken visar har raderats läggs den tillbaka, utan AI.
2. Annars får Managern en rapport (fas, version, fil, misslyckade kontroller, logg). Allt som citerar
   appen ligger i ett block märkt som data, inte instruktioner. Hemligheter tas bort ur loggar.
3. Rättningen publiceras och kontrolleras automatiskt.

Den stannar efter valt antal försök (1, 3 eller 5; 3 om inget valts), när samma fel återkommer två
gånger utan framsteg, när felet är serverns eget, när körningar kostar pengar (då väljer en person),
eller när rättningen stängts av i projektmenyn. En modell med användningsgräns ger reservförslag
som vanligt; ingen betald API-användning startas automatiskt.

## Inte täckt

- Vägen genom reläet (ovan) och riktiga prov från två nätverk: görs för hand, se
  [`provning-tva-datorer.md`](provning-tva-datorer.md).
- Skrivbordsprogram: bara webbprojekt startas och kontrolleras.
- Databaser kontrolleras bara genom appens egna kriterier.
- Utseende och responsivitet kontrolleras inte automatiskt.

## Prova på en dator

```bash
ORQ_CLOUD_DOCKER=1 ORQ_CLOUD_RUNTIME=runsc npx vitest run apps/cloud/src/hosting/recovery-chain.real.test.ts
```

Kräver Docker, gVisor och avbildningarna `node:22-bookworm` och `mcr.microsoft.com/playwright:v1.63.0-noble`.
Provet kör lobbyspelet i [`apps/cloud/examples/lobby-game`](../apps/cloud/examples/lobby-game): godkänt,
trasigt, rättat, raderad fil och uttömda försök. Managern är ett skript och inga AI-anrop görs.
