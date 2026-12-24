import path from "node:path";
import { createApp } from "./app.ts";
import { Store } from "./store.ts";

const store = new Store(process.env.DB_PATH ?? path.join(import.meta.dirname, "..", "data", "list.json"));
const port = Number(process.env.PORT ?? 3000);
createApp(store).listen(port, () => console.log(`Shopping list on http://localhost:${port}`));
