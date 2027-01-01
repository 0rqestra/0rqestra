// The product suite's data (suite/config.json, suite/tasks/*.json): loaded and checked, never changed by code. A task
// is its frozen prompt and the prompt's requirement clauses; the graders are generic by product kind, so no task has
// code of its own.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { BENCH_DIR } from "./common.mjs";

export const SUITE_DIR = path.join(BENCH_DIR, "suite");
export const KINDS = ["game", "web-app", "site", "api-cli", "data-viz", "change", "document"];
// Kinds shown in a browser: probed with Playwright and compared on screenshots. The others are compared on text.
export const VISUAL_KINDS = new Set(["game", "web-app", "site", "data-viz"]);
export const ARM_KINDS = ["orqestra", "claude", "codex"];

export function loadConfig(file = path.join(SUITE_DIR, "config.json")) {
  const c = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!/^[0-9a-f]{7,40}$/.test(c.baselineRef ?? "")) throw new Error("suite/config.json: baselineRef must be a commit SHA.");
  for (const [id, a] of Object.entries(c.arms ?? {})) {
    if (!/^[a-z][a-z0-9-]{0,30}$/.test(id)) throw new Error(`Arm id ${id} is not a short slug.`);
    if (!ARM_KINDS.includes(a.kind)) throw new Error(`Arm ${id}: unknown kind ${a.kind}.`);
    if (a.kind !== "orqestra" && !a.model) throw new Error(`Arm ${id}: a standalone arm needs a model.`);
  }
  for (const [name, p] of Object.entries(c.programmes ?? {})) {
    for (const a of p.arms) if (!c.arms[a]) throw new Error(`Programme ${name}: unknown arm ${a}.`);
  }
  return c;
}

export function loadTask(id, dir = path.join(SUITE_DIR, "tasks")) {
  const file = path.join(dir, `${id}.json`);
  const t = JSON.parse(fs.readFileSync(file, "utf8"));
  if (t.id !== id) throw new Error(`${file}: id ${t.id} does not match the file name.`);
  if (!KINDS.includes(t.kind)) throw new Error(`Task ${id}: unknown kind ${t.kind}.`);
  const prompt = t.prompt ?? (t.promptFile ? fs.readFileSync(path.resolve(dir, t.promptFile), "utf8").trim() : null);
  if (!prompt) throw new Error(`Task ${id} has no prompt.`);
  if (!Array.isArray(t.requirements) || !t.requirements.length) throw new Error(`Task ${id} lists no requirement clauses.`);
  const ids = new Set();
  for (const r of t.requirements) {
    if (!/^[a-z0-9-]{1,40}$/.test(r.id ?? "") || !r.text || ids.has(r.id)) throw new Error(`Task ${id}: bad requirement ${JSON.stringify(r)}.`);
    ids.add(r.id);
  }
  return { ...t, prompt, starter: t.starter ? path.resolve(dir, t.starter) : null, promptSha: sha(prompt), visual: VISUAL_KINDS.has(t.kind) };
}

export const taskIds = (dir = path.join(SUITE_DIR, "tasks")) => fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort();
export const sha = (s) => crypto.createHash("sha256").update(s).digest("hex").slice(0, 16);

// The text every arm gets, the same for all: the raw prompt (with the config's preamble, empty by default). It is also
// the run folder's only file, PROMPT.md.
export const armPrompt = (task, config) => [config.preamble?.trim(), task.prompt.trim()].filter(Boolean).join("\n\n");
