# Enhetlig molndrift och multiplayer: slutrapport

Datum: 2026-12-24 (Edwin). Gren: `claude/cool-rubin-opoum1`. Plan och inventering: `docs/plan-moln-och-multiplayer.md`.

## Bedömning: **inte klart** (Not ready)

Flera delar är byggda och provade lokalt, men det sammanhängande flödet i uppdraget är inte visat. Inget är
sammanslaget, driftsatt eller tillämpat på Dev, och flera delar är inte byggda.

## 1. Vad som fanns

Molnarbetsrum med versioner och konflikthantering, inbjudningar, närvaro, Manager Bridge, reservationer, hosting
(controller, gateway, relä, fönster i appen, loggar, hemligheter, rollback) och radering fanns redan. Det som saknades:
projekttyp och plattformar, en gemensam konfiguration, Tester-roll, flera spelare, automatisk förhandsvisning,
väckning efter vila, projektdatabas och riktiga mätvärden.

## 2. Vad grenen lägger till

| Del | Nytt eller utökat | Var |
|---|---|---|
| Versionerad projektkonfiguration (16 typer, 6 plattformar) | Nytt | `packages/contracts/src/project-config.ts` |
| Nytt projekt: typ, plattformar, sammanfattning; sparas på projektet | Utökat | `ui/NewProject.jsx`, `ui/new-project.mjs`, `ui/App.jsx` |
| ”Add player”: upp till 8 fönster med egna kakor och egen lagring | Utökat | `main/hosting/hosted-windows.ts` |
| Tester: regler i databasen, bjud in, ta bort, lista, öppna | Nytt, på befintlig `hosting_check` | migrationen nedan, `main/hosting/`, `ui/HostingBar.jsx`, `ui/FriendsPage.jsx` |
| Lobby, matchning, meddelanden, återanslutning, topplista | Nytt exempel utan beroenden | `apps/cloud/examples/lobby-game/` |

Workern, gatewayen och Live-servern är oförändrade.

## 3. Databas och infrastruktur

- En migration: `supabase/migrations/20261224100000_hosting_testers.sql`, deklarerad för **bara Dev**. **Inte
  tillämpad.** Philip godkänner.
- Droplets och Supabase: inget ändrat, bara läst.
- Extra kostnader: **noll**. Ingen betald AI-API användes.

## 4. Provningar

Allt nedan är kört i en molncontainer (Linux, Node 24), inte på Dev-workern.

| Prov | Resultat |
|---|---|
| `npm run check` | 381 testfiler gröna, 34 överhoppade; 3926 tester gröna, 303 överhoppade |
| Databastesterna mot lokal PostgreSQL 16, en fil i taget | Alla gröna; `cloud-e2e` hoppar över sina 2 |
| Hosting mot riktig Docker (`docker.real.test.ts`) | 11 av 11, varav ett nytt: lobbyspelet i låst container, två spelare spelar en omgång |
| Lobbyspelet i två skilda webbläsarprofiler (Chromium) | Matchning, omgång, omladdning behöll platsen, inga sidfel |
| Electron-smoke med sandlådan på | Godkänd |
| Nytt projekt-dialogen i riktig app | Sedd; valen sparades på projektet. Webbyggets build går igenom |

**Inte kört:** CI på Windows och macOS (ingen pull request), två riktiga konton, två datorer eller nätverk, spelet
genom gatewayen, reläet och appfönstret, knappen ”Add player” och Tester-panelen på skärmen (de kräver ett körande
hostat projekt).

### Scenarierna i uppdraget

| | Scenario | Läge |
|---|---|---|
| A | Enspelarspel | Inte kört |
| B | Topplistespel | Delvis: serverkontrollerad topplista provad lokalt. Ingen databas |
| C | Lobbyspel | Delvis: lokalt och i container, inte mellan datorer |
| D | Webbapp med databas | Inte kört; projektdatabas finns inte |
| E | Två utvecklare | Inte kört |
| F | Tester | Delvis: databasreglerna provade lokalt, inte i appen mot en riktig server |
| G | Flera projekt samtidigt | Inte kört; inga resursmätningar |
| H | Fel och återhämtning | Delvis: befintliga Dockerprov (misslyckat bygge, minnesstopp, städning) |
| I | Regression | Automatiska tester gröna; ingen manuell genomgång |

## 5. Mätningar

| Vad | Värde | Underlag |
|---|---|---|
| Deploy av lobbyspelet och en spelad omgång | 2,3 s | 1 körning, hämtad image, inga beroenden |
| Omstart efter minnesstopp | 3,3 s | 1 körning, befintligt prov |
| Klick till motspelarens skärm | 37–47 ms | 5 klick, samma maskin; säger inget om nätverk |

Övriga mätvärden i uppdraget (tid till projekt, inbjudan, synk, förhandsvisning, väckning, samtidig last) är **inte
mätta**.

## 6. Säkerhet

- Tester är inte teammedlem. Lokala prov visar att hen inte läser filer, chattar, loggar eller hemligheter och inte
  styr hostingen. Borttagning, att lämna och att sluta vara vänner stänger åtkomsten; öppna anslutningar stängs vid
  gatewayens nästa kontroll, några sekunder. Den tiden är **inte uppmätt**.
- **Varning före Tester-bruk:** ett statiskt projekt utan byggsteg serverar hela mappen (läst i `detect.ts`). Den som
  får se förhandsvisningen kan då hämta alla filer i den, även källkod. Lägg det som ska visas i en egen mapp, eller
  låt Philip ändra hur statiska projekt serveras.
- Spelarfönstren är samma inloggade person för Orqestra. De skiljer bara appens egna spelare åt.
- Exempelspelets spelare är en webbläsarprofil, inte ett konto. Lobbyerna ligger i minnet, och topplistan försvinner
  vid ny deploy.

## 7. Begränsningar och det som inte är byggt

- Konfigurationen sparas bara på det lokala projektet. Den delas inte till molnet, går inte att ändra i efterhand och
  läses inte av agenter eller worker.
- Ingen automatisk förhandsvisning vid filändring, ingen väckning efter vila, ingen molnsida med CPU, minne och disk,
  ingen projektdatabas, ingen agentkontext.
- Spelmodulen är ett exempel att kopiera, inte något som väljs i guiden. Den använder en lång HTTP-ström, inte WebSocket.

## 8. Det som väntar på andra

1. **Philip:** godkänn (eller avvisa) Tester-migrationen på Dev.
2. **Philip:** projektdatabas, automatisk deploy, vila och väckning, mätvärden (P7–P9 i planen).
3. **Kevin:** agentkontext ur konfigurationen (P10).
4. **Edwin eller Philip:** hostingbrytaren i Dev står **på**, fast testdokumentet säger att den ska slås av.
5. **Edwin:** pull request när du vill; CI på Windows och macOS körs först då. Grenen är större än repots riktmärke
   på 400 rader och bör delas vid granskning. PR #459 ändrar också `migration-environments.json`.

Sidofynd: GitHub rapporterar 20 kända sårbarheter i beroenden på `main` (17 höga), som fanns före det här arbetet.

## 9. Återställning

- Koden: slå inte ihop grenen, eller backa dess commits. Ett sparat `config` på ett projekt ignoreras av äldre kod.
- Databasen: inget att backa. Om migrationen senare tillämpas, kör
  `supabase/deploy/rollback-20261224100000_hosting_testers.sql`. Rullas äldre hostingmigrationer tillbaka ska den
  köras först.
