#!/usr/bin/env node
// The headless 0rqestra entry for arms B and C. Builds the real provider adapters (as the app's createAdapters does,
// without Electron) and runs apps/desktop/src/main/team/bench.ts: the Planner, the team the window builds, the team run
// with the connected tools as the pool, cross-review, the project's test check, and automatic re-planning.
// Needs the desktop app built first: npm run build -w @0rqestra/desktop (run-all does this before any timed run).
//
// node orqestra-bench.mjs --app <folder with SPEC.md> --logs <folder> --tools claude,codex [--claude-model claude-opus-5-5]
//                         [--time-cap-min 45] [--token-cap N] [--app-routing balanced] [--planner codex:gpt-6.3-astra:high]
// Product suite (run-suite.mjs): --entry manager --prompt-file <PROMPT.md> starts at Chats and the Manager with the raw
// prompt; --settings '<json>' is the arm's settings (suite/config.json); --repo <dir> runs the app built in another
// checkout (--app-ref: a worktree of an older commit) instead of this one.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { REPO_DIR, ROUTING_MODES, holdsProject, parsePlanner, plannerProblem, redact, taskPrompt, usageLimitIn } from "./lib/common.mjs";

const require = createRequire(import.meta.url);
const get = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const appRepo = path.resolve(get("repo", REPO_DIR));
const dist = (p) => path.join(appRepo, "apps", "desktop", "dist", "main", p);
const entry = get("entry", "planner");
if (!["planner", "manager"].includes(entry)) { console.error(`Unknown --entry ${entry} (planner, manager).`); process.exit(2); }
let settings = null;
try { settings = get("settings", null) ? JSON.parse(get("settings")) : null; } catch { console.error("--settings is not JSON."); process.exit(2); }
const promptFile = get("prompt-file", null);

const appDir = path.resolve(get("app", "."));
const logDir = path.resolve(get("logs", path.join(appDir, "..", "logs")));
const tools = get("tools", "claude,codex").split(",").map((t) => t.trim()).filter(Boolean);
const claudeModel = get("claude-model", "claude-opus-5-5");
const timeCapMs = Number(get("time-cap-min", 45)) * 60_000;
const tokenCap = Number(get("token-cap", 0)) || null;
// The project's own checks for the agents (install with scripts off, typecheck, tests): Docker when it is there, else on
// this computer only with --local-checks (the app's per-project switch, turned on explicitly for the benchmark).
const localChecks = process.argv.includes("--local-checks");
// Benchmark part 2: the app's own model choice (the router, the models each tool offers, the routing mode), and a
// head orchestrator locked to one tool, model and level. With the app's routing no model is set on the agents.
// From the Manager the app chooses every model itself (its router and the Dev app's default routing mode, balanced).
const appRouting = get("app-routing", entry === "manager" ? "balanced" : null);
if (appRouting && !ROUTING_MODES.includes(appRouting)) { console.error(`Unknown --app-routing ${appRouting} (${ROUTING_MODES.join(", ")}).`); process.exit(2); }
const planner = get("planner", null) ? parsePlanner(get("planner")) : null;
if (planner && !tools.includes(planner.tool)) { console.error(`The planner's tool ${planner.tool} is not in --tools ${tools.join(",")}.`); process.exit(2); }
fs.mkdirSync(logDir, { recursive: true });

if (!fs.existsSync(dist("team/bench.js"))) {
  console.error("Build the desktop app first: npm run build -w @0rqestra/desktop");
  process.exit(2);
}
const { runBench } = require(dist("team/bench.js"));
const claudeCode = require(dist("providers/claude-code.js"));
const { ClaudeCodeAdapter } = claudeCode;
const { CodexAdapter } = require(dist("providers/codex.js"));
const { createDockerCli } = require(dist("sandbox/docker-cli.js"));
const { chooseCheckRunner } = require(dist("team/project-checks.js"));
const ui = await import(pathToFileURL(path.join(appRepo, "apps", "desktop", "src", "ui", "live-chat.mjs")).href);

// The adapters the app makes (chat-ipc.ts createAdapters), with their settings in a folder of this run.
const settingsDir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-bench-settings-"));
const all = { claude: new ClaudeCodeAdapter({ settingsDir }), codex: new CodexAdapter() };
const adapters = Object.fromEntries(Object.entries(all).filter(([id]) => tools.includes(id)));
// Only the tools this arm allows count as connected (the window's statuses).
const statuses = [];
for (const id of tools) {
  if (!adapters[id]) { console.error(`Unknown tool ${id}.`); process.exit(2); }
  const s = await adapters[id].status();
  statuses.push(s);
}
const statusInfo = statuses.map((s) => ({ provider: s.provider, version: s.version, installed: s.installed, signedIn: s.signedIn, subscription: s.subscription, plan: s.plan, problem: s.problem }));
const notReady = statuses.filter((s) => !(s.installed && s.subscription));
if (notReady.length) {
  fs.writeFileSync(path.join(logDir, "result.json"), JSON.stringify({ status: "error", why: `Not ready: ${notReady.map((s) => `${s.provider} (${s.problem})`).join(", ")}`, statuses: statusInfo }, null, 2));
  console.error("A tool is not ready:", notReady.map((s) => s.provider).join(", "));
  process.exit(3);
}
// A locked head orchestrator must run on exactly the model and level asked for, or the arm would measure something else.
const lockProblem = planner && await plannerProblem(planner, statuses, {
  efforts: claudeCode.CLAUDE_EFFORTS,
  args: (model, effort) => claudeCode.claudeArgs("settings.json", model, false, false, false, null, null, effort),
  takesEffort: () => (typeof all.claude.takesEffort === "function" ? all.claude.takesEffort() : Promise.resolve(false)),
});
if (lockProblem) {
  fs.writeFileSync(path.join(logDir, "result.json"), JSON.stringify({ status: "error", why: `The planner cannot be locked: ${lockProblem}`, statuses: statusInfo }, null, 2));
  console.error("The planner cannot be locked:", lockProblem);
  process.exit(3);
}

const events = fs.createWriteStream(path.join(logDir, "events.jsonl"));
const t0 = Date.now();
// The token cap counts uncached input and output (the ledger folds cache reads into input, so they are taken out).
let tokens = 0;
// A subscription's usage limit stops the run at once: it is not counted, and run-all does it again after the reset.
let limit = null;
const result = await runBench({
  // The product suite gives every arm the same raw prompt (PROMPT.md); the first benchmark wraps its spec.
  brief: promptFile ? fs.readFileSync(promptFile, "utf8").trim() : taskPrompt(fs.readFileSync(path.join(appDir, "SPEC.md"), "utf8"), holdsProject(appDir)),
  entry,
  ...(settings ? { settings } : {}),
  workspace: appDir,
  cwd: fs.mkdtempSync(path.join(os.tmpdir(), "orq-bench-cwd-")),
  adapters, statuses, ui,
  ...(appRouting ? { appRouting } : { models: { claude: claudeModel } }),
  ...(planner ? { planner } : {}),
  // As the app does (team-ipc.ts): Docker for the project's tests when it is installed; without it tests are not run.
  tests: { docker: createDockerCli() },
  checks: chooseCheckRunner({ docker: createDockerCli(), localEnabled: () => localChecks }),
  onEvent: (e) => {
    events.write(`${redact(JSON.stringify(e))}\n`);
    if (e.kind === "plan") for (const u of [e.usage, e.orchestrator?.usage]) if (u) tokens += (u.inputTokens ?? 0) - (u.cachedInputTokens ?? 0) + (u.outputTokens ?? 0);
    if (e.kind === "manager" && e.turn.usage) tokens += (e.turn.usage.inputTokens ?? 0) - (e.turn.usage.cachedInputTokens ?? 0) + (e.turn.usage.outputTokens ?? 0);
    if (e.kind === "team" && e.event.type === "usage") { const u = e.event.entry; tokens += (u.inputTokens ?? 0) - (u.cachedInputTokens ?? 0) + (u.outputTokens ?? 0); }
    const hit = usageLimitIn(e);
    if (hit) { limit ??= hit; return "usage_limit"; }
    if (Date.now() - t0 > timeCapMs) return "time";
    if (tokenCap && tokens > tokenCap) return "tokens";
    return null;
  },
});
await new Promise((r) => events.end(r));
const out = { ...result, tools, claudeModel, appRouting, planner, statuses: statusInfo, tokensTotal: tokens, limit, entry, settings };
fs.writeFileSync(path.join(logDir, "result.json"), JSON.stringify(out, null, 2));
console.log(`BENCH_RESULT ${JSON.stringify({ status: out.status, why: out.why.slice(0, 200), wallMs: out.wallMs })}`);
try { fs.rmSync(settingsDir, { recursive: true, force: true }); } catch { /* left for the OS */ }
process.exit(0);
