# Kvar att prova på Macen eller på riktiga maskiner

Förberedelse: `git fetch origin claude/gifted-cerf-yhbmf5 && git switch claude/gifted-cerf-yhbmf5 && npm ci && npm run check`,
starta sedan appen med `npm run start`.

1. Workspace Library: dra in en mapp tillsammans med filer. Väntat: filerna läggs till, mappen räknas som överhoppad.
2. Kör ett jobb med en byggare och flera uppgifter. Väntat: alla godkända filer är förikryssade i Review changes och Apply tar med alla.
3. `match.js`-incidenten: på datorn där den hände, öppna `userData/access/changes/<projekt>.json`. Står `match.js` som `pending`
   stämmer förklaringen (commit "Granskningen: hela jobbets godkännande ..."). Saknas filen i listan är förklaringen fel.
4. Delat projekt: lås en fil (eller ta rättigheten att läsa den) och vänta på synk. Väntat: filen raderas inte för andra.
5. Två datorer: vilolläge och byte av wifi under live. Byggarens brygga ska fortsätta, partnerns kopia förbli skrivskyddad.
6. Molnprojekt med fler än 1000 filer och en ny medlem: alla filer ska komma.
7. Docker: ångra en körning och se att förhandsvisningen uppdateras.
8. Windows: fillås från redigerare eller antivirus medan en partner tittar; CI-jobben för Windows och macOS kräver en PR.
