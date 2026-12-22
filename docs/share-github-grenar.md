# Share via GitHub: delningsgrenar och när de tas bort

Status: **förslag till Edwin** (G3, 2026-12-21). Det som står under "Beslut i koden" är byggt; resten är förslag.

## Vad en delningsgren är
En vanlig gren `0rqestra/share/<område>/<delare>` på projektets GitHub-repo. Den skapas när en person trycker Share, aldrig av en agent. Varje person och område har en egen gren som används igen vid nästa Share, så antalet grenar är högst personer × områden, inte en per Share.

## Beslut i koden
- **Appen tar aldrig bort en gren på GitHub**, varken en delningsgren eller något annat: ingen `push --delete`, ingen tom källa i en refspec (`github-transport.test.ts` kontrollerar det). Att ta bort grenar hör till en person på github.com, som för resten av brokern (`github/broker.ts`).
- En fil som delaren raderat tas bort ur grenens innehåll vid nästa Share, men grenen finns kvar.
- Misslyckas första push tar appen bort sin *lokala* gren som aldrig publicerades. Det är det enda som tas bort.
- Fönstret säger efter varje Share att grenen ligger kvar tills någon tar bort den.
- Hämtar någon en gren som tagits bort får den "No longer on GitHub. Ask <delare> to share again." och inget ändras (G2).

## Förslag (inte byggt): när en delningsgren kan tas bort på GitHub
1. **Av en person, för hand**, när lagkamraterna hämtat filerna (annonsen under "What changed" visar vem som delat och när), eller när området tagits bort ur projektet, eller när delaren lämnat teamet.
2. **Rimlig tumregel:** äldre än 30 dagar och inte delad på nytt. Gamla filer ligger kvar i repots historik även efter borttagning, så det finns inget att vinna på att skynda.
3. **Senare, om grenarna blir många:** en rad i fönstret som listar projektets `0rqestra/share/*`-grenar äldre än 30 dagar med en länk till GitHub (ingen borttagning i appen). Det kräver `git ls-remote`, alltså nätverk, och byggs bara om Edwin vill ha det.

## Öppna frågor
- Räcker "för hand på github.com", eller vill Edwin ha listan i punkt 3?
- Ska delarens gren tas bort av *delaren* (deras egen Share-knapp, "Remove my share branch") om appen någon gång får skriva det? Det vore första gången appen tar bort något på GitHub och kräver ett eget beslut, eftersom brokern i dag aldrig gör det.
