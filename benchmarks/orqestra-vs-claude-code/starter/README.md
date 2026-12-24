# Shopping list

A small shopping list: add items, tick them off and remove them.

Run `npm install`, then `npm start`. The port comes from `PORT` (default 3000), and the list is kept in the file named
by `DB_PATH` (default `data/list.json`). Tests: `npm test`. Type check: `npm run typecheck`.

- `src/store.ts`: the list, kept in one JSON file.
- `src/app.ts`: the HTTP API under `/api/items`, and the page.
- `src/server.ts`: starts the server.
- `public/`: the page (`index.html`, `app.js`).
