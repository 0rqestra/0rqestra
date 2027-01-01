// A fake orqestra-bench.mjs for the suite's tests: takes the same arguments, writes a game into --app and the result
// file bench.ts would give into --logs. Never a real model.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const get = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : null; };
const app = get("app"), logs = get("logs");
fs.mkdirSync(logs, { recursive: true });
fs.copyFileSync(path.join(here, "..", "fixtures", "game-ok", "index.html"), path.join(app, "index.html"));
const settings = get("settings") ? JSON.parse(get("settings")) : null;
const calls = [{ tool: "claude", model: "claude-opus-5-5", kind: "manager", taskId: "plan", agent: "Manager", startMs: 0, endMs: 10, inputTokens: 2000, cachedInputTokens: 1000, outputTokens: 400, outcome: "plan" }, { tool: "codex", model: "gpt-6.3-astra", kind: "worker", taskId: "game", agent: "Builder", startMs: 10, endMs: 50, inputTokens: 30000, cachedInputTokens: 20000, outputTokens: 4000, outcome: "completed" }];
const byTool = { claude: { calls: 1, inputTokens: 2000, cachedInputTokens: 1000, outputTokens: 400, unreported: 0 }, codex: { calls: 1, inputTokens: 30000, cachedInputTokens: 20000, outputTokens: 4000, unreported: 0 } };
fs.writeFileSync(path.join(logs, "result.json"), JSON.stringify({ status: "done", why: "done", rounds: 1, replans: 0, planners: [], wallMs: 50, firstFileMs: 20, team: [], tasks: [], reviews: { total: 1, rejected: 0, problems: [] }, retries: 0, questions: 0, decisions: 0, calls, byTool, timeline: { peak: 1 }, tests: [], modes: [{ mode: settings?.mode ?? "auto", why: "fake", source: "fake" }], summary: "done", entry: get("entry"), managerTurns: [{ round: 0, purpose: "triage", outcome: "project", provider: "claude", model: null, effort: null, route: null, startMs: 0, endMs: 1 }, { round: 1, purpose: "plan", outcome: "plan", provider: "claude", model: "claude-opus-5-5", effort: "high", route: null, startMs: 1, endMs: 10 }], tools: ["claude", "codex"], appRouting: "balanced", entryArgs: { promptFile: get("prompt-file"), repo: get("repo") }, settings }));
console.log("BENCH_RESULT {}");
