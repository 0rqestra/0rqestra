import express from "express";
import path from "node:path";
import type { Store } from "./store.ts";

// The HTTP API and the page. Every error answer is JSON: { "error": string }.
export function createApp(store: Store) {
  const app = express();
  app.use(express.json());
  app.use(express.static(path.join(import.meta.dirname, "..", "public")));

  app.get("/api/items", (_req, res) => {
    res.json(store.list());
  });

  app.post("/api/items", (req, res) => {
    const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
    if (!text || text.length > 100) {
      res.status(400).json({ error: "The text must be 1 to 100 characters." });
      return;
    }
    res.status(201).json(store.add(text));
  });

  app.patch("/api/items/:id", (req, res) => {
    if (typeof req.body?.done !== "boolean") {
      res.status(400).json({ error: "done must be true or false." });
      return;
    }
    const item = store.setDone(Number(req.params.id), req.body.done);
    if (item) res.json(item);
    else res.status(404).json({ error: "No such item." });
  });

  app.delete("/api/items/:id", (req, res) => {
    if (store.remove(Number(req.params.id))) res.status(204).end();
    else res.status(404).json({ error: "No such item." });
  });

  return app;
}
