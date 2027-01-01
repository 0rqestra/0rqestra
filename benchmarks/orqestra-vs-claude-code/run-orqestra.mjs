#!/usr/bin/env node
// Arms B (0rqestra, every connected tool) and C (0rqestra, Claude only). Starts orqestra-bench.mjs in its own process
// with the caps, and turns its result into the run's numbers.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BENCH_DIR, estimateCostRange, plannerLabel, plannerSpec, redact, runCapped, subscriptionEnv, watchFirstFile } from "./lib/common.mjs";

// The model a call is priced at: the one it named, else in arms B and C (every Claude agent on the chosen model) that
// model. A call on a tool's own default model under the app's routing is not priced.
const priceModel = (c, r) => (c.model && c.model !== "default" && c.model !== "auto" ? c.model : c.tool === "claude" && !r.appRouting ? r.claudeModel : null);

// A tool's estimated cost, call by call at each call's model: { low, high, partial } (partial: some calls not priced),
// or null when none could be priced.
export function toolCost(r, tool) {
  let low = 0, high = 0, priced = 0, unpriced = 0;
  for (const c of (r.calls ?? []).filter((x) => x.tool === tool)) {
    const m = priceModel(c, r);
    const cost = m ? estimateCostRange(m, { inputTokens: c.inputTokens ?? 0, cachedInputTokens: c.cachedInputTokens ?? 0, outputTokens: c.outputTokens ?? 0 }) : null;
    if (cost) { low += cost.low; high += cost.high; priced += 1; } else unpriced += 1;
  }
  return priced ? { low, high, partial: unpriced > 0 } : null;
}

// The numbers run-all keeps for a 0rqestra run, from orqestra-bench.mjs's result.json.
export function summarizeOrqestra(arm, r, run) {
  const byProvider = {};
  for (const [tool, b] of Object.entries(r.byTool ?? {})) {
    byProvider[tool] = { ...b, models: [...new Set((r.calls ?? []).filter((c) => c.tool === tool).map((c) => c.model ?? "default"))], costEstimatedUsd: toolCost(r, tool) };
  }
  const providerOf = {};
  for (const t of r.tasks ?? []) providerOf[`${t.round}:${t.id} ${t.title}`] = { tool: t.tool, agent: t.agent, status: t.status, attempts: t.attempts };
  const capped = r.limit ? null : run.cappedBy ?? (r.status === "stopped" && /^(time|tokens)$/.test(r.why) ? r.why : null);
  const status = r.limit ? "limit" : capped ? "capped" : r.status === "done" ? "completed" : r.status === "stuck" ? "stuck" : r.status === "error" && !r.calls?.length ? "crashed" : "failed";
  const costs = Object.values(byProvider).map((p) => p.costEstimatedUsd).filter(Boolean);
  return {
    arm, status, cappedBy: capped, limit: r.limit ?? null, exitCode: run.code, wallMs: run.ms, engineWallMs: r.wallMs ?? null, firstFileMs: null, engineFirstFileMs: r.firstFileMs ?? null,
    why: redact(r.why ?? ""), tools: r.tools, team: r.team, agents: (r.team ?? []).length, taskProviders: providerOf,
    rounds: r.rounds, replans: r.replans, retries: r.retries, reviews: r.reviews, tests: r.tests,
    timeline: r.timeline, calls: (r.calls ?? []).length, byProvider, tokensTotal: r.tokensTotal ?? null,
    costEstimatedUsd: costs.length ? { low: costs.reduce((a, c) => a + c.low, 0), high: costs.reduce((a, c) => a + c.high, 0), partial: Object.values(byProvider).some((p) => !p.costEstimatedUsd || p.costEstimatedUsd.partial) } : null,
    // Benchmark part 2: the arm's name, its locked head orchestrator, and who planned each round.
    ...(r.planner ? { armName: `0rqestra, planner ${plannerLabel(r.planner)}` } : r.appRouting ? { armName: "0rqestra, Auto as in the app" } : {}),
    appRouting: r.appRouting ?? null, planner: r.planner ?? null, planners: r.planners ?? [],
    interventions: { questions: r.questions ?? 0, decisions: r.decisions ?? 0 },
    stuck: r.status === "stuck",
    statuses: r.statuses,
    // Step 4: solo or team, per round (the first round's is the run's mode).
    modes: r.modes ?? [],
    mode: r.modes?.[0]?.mode ?? null,
    // Product suite: where the run began, and each Manager reply (triage, plan, re-plans) with its model, level and route.
    entry: r.entry ?? "planner", managerTurns: (r.managerTurns ?? []).map((t) => ({ round: t.round, purpose: t.purpose, outcome: t.outcome, provider: t.provider, model: t.model, effort: t.effort, route: t.route, ms: (t.endMs ?? 0) - (t.startMs ?? 0) })),
    settings: r.settings ?? null,
  };
}

// Product suite: entry "manager" with promptFile (the run's PROMPT.md), the arm's settings, and repo (another checkout's
// built app, --app-ref). bin replaces `node orqestra-bench.mjs` (a fake in the tests).
export async function runOrqestra({ arm, appDir, logDir, tools, claudeModel = "claude-opus-5-5", timeCapMs, tokenCap, localChecks = false, appRouting = null, planner = null, entry = null, settings = null, promptFile = null, repo = null, bin = null }) {
  fs.mkdirSync(logDir, { recursive: true });
  const out = fs.createWriteStream(path.join(logDir, "stdout.log"));
  const err = fs.createWriteStream(path.join(logDir, "stderr.log"));
  const args = [path.join(BENCH_DIR, "orqestra-bench.mjs"), "--app", appDir, "--logs", logDir, "--tools", tools.join(","), "--claude-model", claudeModel, "--time-cap-min", String(timeCapMs / 60_000), ...(tokenCap ? ["--token-cap", String(tokenCap)] : []), ...(localChecks ? ["--local-checks"] : []),
    ...(appRouting ? ["--app-routing", appRouting] : []), ...(planner ? ["--planner", plannerSpec(planner)] : []),
    ...(entry ? ["--entry", entry] : []), ...(settings ? ["--settings", JSON.stringify(settings)] : []), ...(promptFile ? ["--prompt-file", promptFile] : []), ...(repo ? ["--repo", repo] : [])];
  if (bin) args.splice(0, 1, ...bin.args);
  const watch = watchFirstFile(appDir, promptFile ? ["PROMPT.md"] : ["SPEC.md"]);
  // The engine stops itself at the cap and writes its result; the hard kill a minute later is only for a hang.
  const run = await runCapped(bin?.cmd ?? process.execPath, args, { cwd: BENCH_DIR, env: subscriptionEnv(), timeCapMs: timeCapMs + 60_000, onLine: (l) => { out.write(`${redact(l)}\n`); }, onStderr: (t) => err.write(redact(t)) });
  const firstFileMs = watch.stop();
  await new Promise((r) => out.end(r));
  await new Promise((r) => err.end(r));
  const file = path.join(logDir, "result.json");
  const r = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { status: "error", why: run.timedOut ? "Killed at the hard time limit." : `No result (exit ${run.code}).` };
  return { ...summarizeOrqestra(arm, r, run), firstFileMs };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const get = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
  const appDir = path.resolve(get("app", "."));
  const tools = get("tools", "claude,codex").split(",");
  const r = await runOrqestra({ arm: tools.length > 1 ? "B" : "C", appDir, logDir: path.resolve(get("logs", path.join(appDir, "..", "logs"))), tools, timeCapMs: Number(get("time-cap-min", 45)) * 60_000, tokenCap: Number(get("token-cap", 0)) || null });
  console.log(JSON.stringify(r, null, 2));
}
