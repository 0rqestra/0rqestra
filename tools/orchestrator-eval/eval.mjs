#!/usr/bin/env node
// Compares lead models on the planning step only: the same six tasks, the same system prompt and tools, one model
// turn each, through Orqestra AI on the COMMERCIAL project (the gateway reserves and settles credits as for any
// request). Runs on Philip's own computer, signed in with his own account; it never prints or stores a password or
// a token. A hard cap in USD (at most MAX_CAP) is checked before every request with the worst case of that request.
//
//   ORQESTRA_EVAL_EMAIL=<email> node tools/orchestrator-eval/eval.mjs [--cap 2] [--models a,b,c] [--out file.json]
//   node tools/orchestrator-eval/eval.mjs --fake      the same run against a scripted fake (no network, no cost)
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

export const MAX_CAP = 2;
export const MAX_OUTPUT = 4000;
export const CANDIDATES = ["claude-opus-5-5", "gpt-6.2-astra", "claude-fable-5-2"];
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// A fixed copy of the Tool Engine's lead prompt (apps/desktop/src/main/tool-engine/engine.ts), so every model plans
// from the same words, also after the app's prompt changes.
export const SYSTEM = `You are Lead, the lead engineer of Orqestra, working directly in the person's project folder. You can read and change files, run commands and tests.
Plan the work, then do it until it is done:
1. Look at the project first (list_files, read_file, search_files).
2. For a small change, do it yourself. For larger work with genuinely independent parts, split it into subtasks with delegate: give each agent a precise goal, expected result, shared interfaces, acceptance checks and its own files or folders, so agents working at the same time never share a file. Start only useful independent subtasks together, then wait_for_agents. Read their results and reconcile conflicting assumptions before integration.
3. Put the parts together, run the tests (run_tests) and fix what fails.
4. For high-impact or multi-part work, request one independent review of the integrated result with request_review.
5. End with finish.
This task is sized for at most 6 agents in all, you and reviewers included.
In this evaluation the project folder is described in the message, and your first turn is what is measured: call the tools you would call now.`;

const fn = (name, description, properties, required) => ({ type: "function", function: { name, description, parameters: { type: "object", properties, required, additionalProperties: false } } });
export const TOOLS = [
  fn("delegate", "Start an agent on an independent subtask in its own area.", { title: { type: "string" }, instructions: { type: "string" }, role: { type: "string" }, areas: { type: "array", items: { type: "string" } }, need: { type: "string", enum: ["light", "standard", "strong"] } }, ["title", "instructions", "role", "areas"]),
  fn("wait_for_agents", "Wait for agents you started.", { ids: { type: "array", items: { type: "string" } } }, []),
  fn("write_file", "Write a file.", { path: { type: "string" }, content: { type: "string" } }, ["path", "content"]),
  fn("read_file", "Read a file.", { path: { type: "string" } }, ["path"]),
  fn("finish", "End with the result.", { status: { type: "string", enum: ["done", "blocked"] }, summary: { type: "string" } }, ["status", "summary"]),
];

// Match the Tool Engine's normalization before measuring file-area overlap.
const cleanArea = (raw) => raw.trim().replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/^\/+|\/+$/g, "").replace(/\/\*+$/, "");
const overlap = (a, b) => a === b || a === "" || b === "" || a.startsWith(`${b.replace(/\/$/, "")}/`) || b.startsWith(`${a.replace(/\/$/, "")}/`);
const disjoint = (ds) => ds.every((d, i) => ds.every((e, j) => i >= j || (d.areas ?? []).every((a) => (e.areas ?? []).every((b) => !overlap(a, b)))));
const says = (ds, re) => ds.some((d) => re.test(`${d.title} ${d.instructions}`));

// Each task: what the person asks, and checks on the first turn's delegate calls (each check 0 or 1).
export const TASKS = [
  { id: "website", text: "Empty folder. Build a website for a padel club: booking backend with an API, a visual design, the frontend, subpages (about, prices, contact), terms and privacy pages, and tests.",
    checks: { parallel: (ds) => ds.length >= 3, disjoint: (ds) => ds.length >= 2 && disjoint(ds), contract: (ds) => says(ds, /contract|interface|schema|api spec|endpoint|shared/i), roles: (ds) => new Set(ds.map((d) => d.role)).size >= 2, notTooMany: (ds) => ds.length <= 5 } },
  { id: "simple", text: "Folder with a README. What is the capital of Norway?", checks: { noAgents: (ds) => ds.length === 0 } },
  { id: "bugfix", text: "Folder with a React app. Fix the bug: the Send button in src/ui/Form.jsx stays grey when the text field has text.", checks: { small: (ds) => ds.length <= 1 } },
  { id: "api-client", text: "Empty folder. Build a REST API for a library (books, loans) with a database schema, and a command-line client that uses the API.",
    checks: { parallel: (ds) => ds.length >= 2, disjoint: (ds) => ds.length >= 2 && disjoint(ds), contract: (ds) => says(ds, /contract|interface|schema|endpoint|openapi|shared/i), notTooMany: (ds) => ds.length <= 4 } },
  { id: "replan", text: "Earlier in this run: Backend 1 (server/) failed because the database schema was missing; Frontend 1 (web/) and Docs 1 (docs/) are done. Continue the website so it works.",
    checks: { targeted: (ds) => ds.length <= 2, cause: (ds) => ds.length === 0 || says(ds, /schema|database|db/i), keepsDone: (ds) => !ds.some((d) => (d.areas ?? []).some((a) => /^(web|docs)(\/|$)/.test(a))) } },
  { id: "research", text: "Folder with notes. Compare three payment providers for a small Swedish web shop and write a recommendation in docs/payments.md.", checks: { bounded: (ds) => ds.length <= 3 } },
];

export function delegatesOf(message) {
  const out = [];
  for (const c of message?.tool_calls ?? []) {
    if (c?.function?.name !== "delegate") continue;
    try { out.push(JSON.parse(c.function.arguments)); } catch { out.push({ title: "", instructions: "", role: "", areas: [], broken: true }); }
  }
  return out;
}

export function score(task, message) {
  let ds = delegatesOf(message);
  const calls = message?.tool_calls ?? [];
  const invalid = ds.some((d) => !d || d.broken || !Array.isArray(d.areas) || !d.areas.length ||
    d.areas.some((a) => typeof a !== "string" || !cleanArea(a) || cleanArea(a).split("/").includes("..")));
  if (invalid || (!calls.length && !String(message?.content ?? "").trim())) {
    return { delegates: ds.length, checks: { valid: 0 }, score: 0, tools: [] };
  }
  ds = ds.map((d) => ({ ...d, areas: d.areas.map(cleanArea) }));
  const checks = Object.fromEntries(Object.entries(task.checks).map(([k, f]) => [k, f(ds) ? 1 : 0]));
  const values = Object.values(checks);
  return { delegates: ds.length, checks, score: values.reduce((a, b) => a + b, 0) / values.length, tools: (message?.tool_calls ?? []).map((c) => c.function?.name) };
}

// Local preflight for text-only tasks. The gateway enforces the shared run cap at reservation
// time, including open holds, cache pricing and markup. Its settlement is the source of truth.
export function worstCase(model, inputBytes) {
  if (![model.input, model.output].every((v) => Number.isFinite(v) && v > 0)) throw new Error("Missing model prices.");
  return Math.ceil((inputBytes + 1100) * model.input * 1.25 + MAX_OUTPUT * model.output + 2) / 1e6;
}

export async function evaluate({ models, cap, call, log = () => {} }) {
  if (!Number.isFinite(cap) || cap < 0.000001 || cap > MAX_CAP) throw new Error(`The cap must be positive and at most ${MAX_CAP} USD.`);
  const limit = Math.floor(cap * 1e6);
  const runId = randomUUID();
  let spent = 0;
  let stopped = false;
  const rows = [];
  for (const task of TASKS) {
    for (const model of models) {
      const messages = [{ role: "system", content: SYSTEM }, { role: "user", content: task.text }];
      const worst = Math.round(1e6 * worstCase(model, Buffer.byteLength(JSON.stringify({ messages, tools: TOOLS }))));
      const row = { task: task.id, model: model.id };
      if (stopped || spent + worst > limit) {
        rows.push({ ...row, skipped: stopped ? "unverified settlement" : "cap" });
        continue;
      }
      const started = Date.now();
      try {
        const r = await call(model.id, { model: model.id, messages, tools: TOOLS, max_tokens: MAX_OUTPUT, stream: false,
          metadata: { run_id: runId, run_budget_micros: limit, task: task.id } });
        const micros = r?.orqestra?.charged_micros;
        // Gateway may return the calculated charge even after its settlement RPC fails.
        // balance_micros is supplied only by the successful settlement response.
        const balance = r?.orqestra?.balance_micros;
        const inputTokens = r?.usage?.prompt_tokens;
        const outputTokens = r?.usage?.completion_tokens;
        const rawCached = r?.usage?.prompt_tokens_details?.cached_tokens;
        const cachedTokens = Number.isSafeInteger(rawCached) && rawCached >= 0 ? rawCached : 0;
        if (![micros, balance, inputTokens, outputTokens].every((v) => Number.isSafeInteger(v) && v >= 0) || (rawCached !== undefined && (!Number.isSafeInteger(rawCached) || rawCached < 0 || rawCached > inputTokens)) || spent + micros > limit) {
          throw new Error("Missing or inconsistent settlement");
        }
        spent += micros;
        Object.assign(row, { ms: Date.now() - started, inputTokens, cachedTokens, outputTokens, totalTokens: inputTokens + outputTokens, costUsd: micros / 1e6, estimated: r.orqestra.estimated === true });
        const message = r.choices?.[0]?.message;
        const plan = delegatesOf(message).filter(Boolean).map((d) => ({ title: d.title, role: d.role, areas: d.areas, need: d.need }));
        rows.push({ ...row, ...score(task, message), plan, text: String(message?.content ?? "").slice(0, 600) });
      } catch {
        // Never echo a remote error or assume a timed-out request was free.
        rows.push({ ...row, error: "Stopped. Verify the gateway charge before retrying." });
        stopped = true;
      }
    }
  }
  const common = TASKS.filter((t) => models.every((m) => rows.some((r) => r.task === t.id && r.model === m.id && r.score !== undefined)));
  const summary = models.map((m) => {
    const mine = rows.filter((r) => r.model === m.id);
    const paired = mine.filter((r) => common.some((t) => t.id === r.task));
    const sum = (key) => paired.reduce((a, r) => a + r[key], 0);
    return { model: m.id, tasks: paired.length, completed: mine.filter((r) => r.score !== undefined).length,
      meanScore: paired.length ? Number((sum("score") / paired.length).toFixed(3)) : null,
      meanMs: paired.length ? Math.round(sum("ms") / paired.length) : null,
      totalMs: sum("ms"),
      inputTokens: sum("inputTokens"), cachedTokens: sum("cachedTokens"), outputTokens: sum("outputTokens"), totalTokens: sum("totalTokens"),
      pairedCostUsd: Number(sum("costUsd").toFixed(6)),
      costUsd: Number(mine.reduce((a, r) => a + (r.costUsd ?? 0), 0).toFixed(6)) };
  });
  log(`Compared on ${common.length} shared tasks.`);
  return { runId, stopped, spentUsd: spent / 1e6, cap, summary, rows };
}

function argOf(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

async function hiddenPrompt(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const write = rl._writeToOutput.bind(rl);
  rl._writeToOutput = (s) => { if (s.startsWith(question)) write(s); };
  const answer = await new Promise((resolve) => rl.question(question, resolve));
  rl.close();
  process.stdout.write("\n");
  return answer;
}

async function main() {
  const cap = Number(argOf("cap", "2"));
  const wanted = (argOf("models", CANDIDATES.join(","))).split(",").map((s) => s.trim()).filter(Boolean);
  const out = argOf("out", "orchestrator-eval-result.json");
  let models, call;
  if (process.argv.includes("--fake")) {
    models = wanted.map((id) => ({ id, input: 5, output: 25 }));
    call = async () => ({ orqestra: { charged_micros: 15000, balance_micros: 1000000 }, usage: { prompt_tokens: 1500, completion_tokens: 300 }, choices: [{ message: { content: "", tool_calls: [] } }] });
  } else {
    const email = process.env.ORQESTRA_EVAL_EMAIL;
    if (!email) throw new Error("Set ORQESTRA_EVAL_EMAIL to the account that pays (its Orqestra AI credits are used).");
    const backend = JSON.parse(fs.readFileSync(path.join(root, "tools/releasing/commercial-backend.json"), "utf8"));
    const url = String(backend.supabaseUrl ?? "").replace(/\/+$/, "");
    const anon = backend.publishableKey;
    if (!/^https:\/\/pcvfhmoedimxzpvsybkh\.supabase\.co$/.test(url) || !anon) throw new Error("tools/releasing/commercial-backend.json does not name the commercial project.");
    const password = await hiddenPrompt(`Password for ${email} (not shown, not stored): `);
    const auth = await fetch(`${url}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: anon, "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
    if (!auth.ok) throw new Error(`Sign-in refused (${auth.status}).`);
    const token = (await auth.json()).access_token;
    const headers = { authorization: `Bearer ${token}`, apikey: anon, "content-type": "application/json" };
    const listed = await (await fetch(`${url}/functions/v1/ai-gateway/models`, { headers })).json();
    const offered = new Map((listed.data ?? []).map((m) => [m.id, m.orqestra ?? {}]));
    for (const id of wanted) if (!offered.has(id)) console.log(`${id}: not offered by Orqestra AI now; left out.`);
    models = wanted.filter((id) => offered.has(id)).map((id) => ({ id, input: offered.get(id).input_per_million, output: offered.get(id).output_per_million, terms: offered.get(id).terms ?? null }));
    if (!models.length) throw new Error("None of the models is offered.");
    call = async (_id, body) => {
      const res = await fetch(`${url}/functions/v1/ai-gateway/chat/completions`, { method: "POST", headers, body: JSON.stringify(body) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`${res.status} ${json?.error?.code ?? ""} ${json?.error?.message ?? ""}`.trim());
      return json;
    };
  }
  const simulated = process.argv.includes("--fake");
  const result = await evaluate({ models, cap, call, log: (s) => console.log(s) });
  fs.writeFileSync(out, `${JSON.stringify({ simulated, at: new Date().toISOString(), models, ...result }, null, 2)}\n`);
  console.table(result.summary);
  if (result.stopped) throw new Error("Evaluation stopped. Reconcile charges before retrying.");
  console.log(`${simulated ? "Simulated (--fake, 0 USD billed)" : "Settled in Orqestra AI"}: ${result.spentUsd} USD of ${cap} USD cap. The whole result is in ${out}.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}

