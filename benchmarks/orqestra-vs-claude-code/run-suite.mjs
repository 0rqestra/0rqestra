#!/usr/bin/env node
// The product suite (Fas 2 step 11, docs/ai-arkitektur-rotorsaker.md): Orqestra from the Manager (orq-team, orq-lead)
// against Claude Code alone and Codex alone, on frozen product prompts (suite/tasks), with the same time cap, a clean
// folder that holds only PROMPT.md and nobody to answer. Then the generic graders, the rubric, the scope list and the
// blinded pairwise comparison, and the report (suite-report.mjs). Runs are interleaved (round n runs every task, with
// the arms rotated), and a round continues after an interruption with --resume.
//
//   node benchmarks/orqestra-vs-claude-code/run-suite.mjs --programme small --round 2027-01-baseline --app-ref 669733b4 --real --real-judges
//   options: --tasks racing-3d  --arms orq-team,claude  --runs 3  --time-cap-min 60  --out <results folder>  --resume
//            --skip-build  --judge-only  --report-only  --fake-judges (MOCK)  --bins <json> (fake CLIs, tests and dry runs)
//
// Real arms and real judges use Philip's subscriptions: without --real (and --real-judges) nothing real runs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { BENCH_DIR, REPO_DIR, cmdOut, copyDir, redact, subscriptionEnv, subscriptionProblems } from "./lib/common.mjs";
import { armPrompt, loadConfig, loadTask } from "./lib/suite.mjs";
import { REAL_ARMS_REFUSAL, runStandalone } from "./lib/arms.mjs";
import { appCommit, prepareAppRef } from "./lib/app-ref.mjs";
import { runOrqestra } from "./run-orqestra.mjs";
import { armOrder, prepareStarter } from "./run-all.mjs";
import { gradeProduct, productText } from "./grader/product/grade-product.mjs";
import { detectRun } from "./grader/product/detect.mjs";
import { createJudges } from "./judges/index.mjs";
import { buildPairs, judgePair, judgeRequirements } from "./lib/judging.mjs";
import { writeSuiteReport } from "./suite-report.mjs";

export function parseSuiteArgs(argv, config = loadConfig()) {
  const get = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
  const has = (n) => argv.includes(`--${n}`);
  const programme = get("programme", "small");
  const p = config.programmes[programme];
  if (!p) throw new Error(`Unknown --programme ${programme} (${Object.keys(config.programmes).join(", ")}).`);
  const list = (v, d) => (v ? String(v).split(",").map((s) => s.trim()).filter(Boolean) : d);
  const arms = list(get("arms"), p.arms);
  for (const a of arms) if (!config.arms[a]) throw new Error(`Unknown arm ${a} (${Object.keys(config.arms).join(", ")}).`);
  const round = get("round", `${new Date().toISOString().slice(0, 10)}-${programme}`);
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(round)) throw new Error("--round is a short folder name.");
  const appRef = get("app-ref", null);
  if (appRef && !/^[0-9a-f]{7,40}$/.test(appRef)) throw new Error("--app-ref takes a commit SHA.");
  return {
    programme, tasks: list(get("tasks"), p.tasks), arms, runs: Math.max(1, Number(get("runs", p.runs)) || 1), round,
    out: path.resolve(get("out", path.join(BENCH_DIR, "results"))), appRef,
    timeCapMs: (Number(get("time-cap-min", config.timeCapMin)) || 60) * 60_000, tokenCap: Number(get("token-cap", config.tokenCap)) || null,
    real: has("real"), realJudges: has("real-judges"), fakeJudges: has("fake-judges"), resume: has("resume"), skipBuild: has("skip-build"),
    judgeOnly: has("judge-only"), reportOnly: has("report-only"), bins: get("bins", null) ? readBins(path.resolve(get("bins"))) : null,
    pairing: get("pairing", config.pairing ?? "all"),
  };
}

// A bins file (fake CLIs for a dry run, test/fakes/bins.json): "node" is this Node, and a script path is read from the
// file's own folder.
export function readBins(file) {
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  return Object.fromEntries(Object.entries(raw).map(([k, b]) => [k, { cmd: b.cmd === "node" ? process.execPath : b.cmd, args: (b.args ?? []).map((a) => (/\.m?js$/.test(a) ? path.resolve(path.dirname(file), a) : a)) }]));
}

// The fake or real command for an arm kind: bins { claude: { cmd, args }, codex: ..., orqestra: ... } from --bins.
const binFor = (cfg, kind) => cfg.bins?.[kind] ?? null;
export function refuseReal(cfg, config) {
  const needsReal = cfg.arms.some((a) => !binFor(cfg, config.arms[a].kind));
  if (needsReal && !cfg.real && !cfg.judgeOnly && !cfg.reportOnly) throw new Error(REAL_ARMS_REFUSAL);
}

// Every run of a round in its fixed, interleaved order: for each repetition, every task, with the arms rotated.
export function suitePlan(cfg) {
  const out = [];
  for (let r = 0; r < cfg.runs; r++) for (const task of cfg.tasks) for (const arm of armOrder(cfg.arms, r)) out.push({ task, arm, n: r + 1 });
  return out;
}
export const runDir = (cfg, { task, arm, n }) => path.join(cfg.out, cfg.round, task, `${arm}-${n}`);
export const isDone = (cfg, run) => fs.existsSync(path.join(runDir(cfg, run), "run.json"));

// The workspace as it was when the arm ended, without installed packages (tar is in Windows 10+, macOS and Linux).
export function tarWorkspace(appDir, file) {
  const r = spawnSync("tar", ["-czf", file, "--exclude", "node_modules", "--exclude", ".git", "-C", appDir, "."], { encoding: "utf8" });
  if (r.status === 0) return { file: path.basename(file) };
  const copy = path.join(path.dirname(file), "workspace");
  copyDir(appDir, copy, new Set(["node_modules", ".git"]));
  return { folder: "workspace", why: redact(String(r.stderr ?? r.error ?? "tar failed")).slice(0, 300) };
}

// The first time the folder had a way to start (a start command or a page), polled during the run: the "first
// runnable build" as far as can be seen without starting it while the arm works.
function watchStartable(dir, everyMs = 15_000) {
  const t0 = Date.now();
  let first = null;
  const look = () => { if (first === null) { try { if (detectRun(dir).how !== "none") first = Date.now() - t0; } catch { /* not yet */ } } };
  const timer = setInterval(look, everyMs);
  return { stop: () => { look(); clearInterval(timer); return first; } };
}

// One number per run for cost: Claude's own reported cost, else the estimate (an Orqestra run's range by its middle).
export function runCost(r) {
  if (typeof r.costReportedUsd === "number") return r.costReportedUsd;
  const e = r.costEstimatedUsd;
  if (typeof e === "number") return e;
  if (e && typeof e.low === "number") return (e.low + e.high) / 2;
  return null;
}

async function runArm({ cfg, spec, arm, appDir, logDir, prompt, promptFile, app }) {
  const common = { appDir, logDir, timeCapMs: cfg.timeCapMs, tokenCap: cfg.tokenCap };
  if (spec.kind === "orqestra") {
    return runOrqestra({ ...common, arm, tools: spec.tools, entry: spec.entry ?? "manager", settings: spec.settings ?? null, promptFile, repo: app.dir, localChecks: true, bin: binFor(cfg, "orqestra") });
  }
  return runStandalone({ ...common, arm, spec, prompt, bin: binFor(cfg, spec.kind), real: cfg.real });
}

export async function oneSuiteRun({ cfg, config, run, app, log = console.log }) {
  const task = loadTask(run.task);
  const spec = config.arms[run.arm];
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-suite-")));
  const appDir = path.join(root, "app"), logDir = path.join(root, "logs");
  fs.mkdirSync(appDir);
  if (task.starter) prepareStarter(task.starter, appDir, !cfg.bins);
  const prompt = armPrompt(task, config);
  const promptFile = path.join(appDir, "PROMPT.md");
  fs.writeFileSync(promptFile, `${prompt}\n`);
  const startedAt = new Date().toISOString();
  log(`[${startedAt}] ${run.task} ${run.arm}-${run.n}: starting in ${root}`);
  const startable = watchStartable(appDir);
  let r;
  try { r = await runArm({ cfg, spec, arm: run.arm, appDir, logDir, prompt, promptFile, app }); }
  catch (e) { r = { arm: run.arm, status: "crashed", why: redact(String(e?.message ?? e)) }; }
  const firstStartableMs = startable.stop();
  const dest = runDir(cfg, run);
  if (r.status === "limit") {
    // Not counted: kept apart and done again from the start after the reset.
    const aside = path.join(cfg.out, cfg.round, "_limited", `${run.task}-${run.arm}-${run.n}-${startedAt.replace(/[:.]/g, "-")}`);
    copyDir(appDir, path.join(aside, "app"), new Set(["node_modules", ".git"]));
    if (fs.existsSync(logDir)) copyDir(logDir, path.join(aside, "logs"));
    fs.writeFileSync(path.join(aside, "run.json"), JSON.stringify({ ...run, startedAt, ...r }, null, 2));
    fs.rmSync(root, { recursive: true, force: true });
    return { ...run, ...r };
  }
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  fs.copyFileSync(promptFile, path.join(dest, "prompt.md"));
  if (fs.existsSync(logDir)) copyDir(logDir, path.join(dest, "logs"));
  const workspace = tarWorkspace(appDir, path.join(dest, "workspace.tar.gz"));
  log(`  ${run.task} ${run.arm}-${run.n}: ${r.status} in ${Math.round((r.wallMs ?? 0) / 1000)} s; grading`);
  // The graders come in only now and never write into the product's folder (only its own install and build do).
  const grade = await gradeProduct({ appDir, task, outDir: dest, probe: config.probe });
  fs.writeFileSync(path.join(dest, "product-text.txt"), grade.document?.file ? fs.readFileSync(grade.document.file, "utf8").slice(0, 200_000) : productText(appDir));
  const usage = { tool: spec.kind, byProvider: r.byProvider ?? null, usage: r.usage ?? null, tokensTotal: r.tokensTotal ?? null, costReportedUsd: r.costReportedUsd ?? null, costEstimatedUsd: r.costEstimatedUsd ?? null, costUsd: runCost(r), wallMs: r.wallMs ?? null, firstFileMs: r.firstFileMs ?? null, firstStartableMs, rounds: r.rounds ?? null, replans: r.replans ?? null };
  fs.writeFileSync(path.join(dest, "usage.json"), JSON.stringify(usage, null, 2));
  const record = { ...run, startedAt, arm: run.arm, armKind: spec.kind, status: r.status, result: r, workspace, app: spec.kind === "orqestra" ? app : null, gradeOk: grade.ok, mock: Boolean(binFor(cfg, spec.kind)) };
  fs.writeFileSync(path.join(dest, "run.json"), JSON.stringify(record, null, 2));
  appendHistory(cfg, config, record, usage, task);
  fs.rmSync(root, { recursive: true, force: true });
  log(`  ${run.task} ${run.arm}-${run.n}: graded ${grade.passed}/${grade.total}`);
  return record;
}

// One line per run in results/history.jsonl: what ran, on which commit, CLIs, models and caps.
function appendHistory(cfg, config, record, usage, task) {
  const spec = config.arms[record.arm];
  const models = spec.kind === "orqestra"
    ? [...new Set([...(record.result.managerTurns ?? []).map((t) => t.model), ...Object.values(record.result.byProvider ?? {}).flatMap((b) => b.models ?? [])].filter(Boolean))]
    : [record.result.model ?? spec.model];
  const line = {
    at: new Date().toISOString(), round: cfg.round, task: record.task, promptSha: task.promptSha, arm: record.arm, n: record.n, status: record.status, gradeOk: record.gradeOk,
    appCommit: record.app?.sha ?? null, appRef: record.app?.ref ?? null, driverOverlay: Boolean(record.app?.ref), benchCommit: cfg.benchCommit ?? null,
    cli: cfg.cliVersions ?? null, models, effort: spec.effort ?? null, settings: spec.settings ?? null,
    caps: { timeMin: cfg.timeCapMs / 60_000, tokens: cfg.tokenCap, costUsd: spec.costCapUsd ?? null }, costUsd: usage.costUsd, wallMs: usage.wallMs, mock: record.mock,
  };
  fs.mkdirSync(cfg.out, { recursive: true });
  fs.appendFileSync(path.join(cfg.out, "history.jsonl"), `${JSON.stringify(line)}\n`);
}

// The app an Orqestra arm runs: this checkout (built once, setup, not timed) or --app-ref's worktree.
export function prepareApp(cfg, { log = console.log, prepare = prepareAppRef } = {}) {
  if (cfg.appRef) { const a = prepare(cfg.appRef, { log }); return { dir: a.dir, sha: a.sha, ref: cfg.appRef }; }
  if (!cfg.skipBuild && !cfg.bins?.orqestra) {
    log("Building the desktop app (setup, not timed)...");
    const b = spawnSync("npm", ["run", "build", "-w", "@0rqestra/desktop"], { cwd: REPO_DIR, encoding: "utf8", shell: process.platform === "win32", timeout: 15 * 60_000 });
    if (b.status !== 0) throw new Error(`Build failed:\n${redact(String((b.stdout ?? "") + (b.stderr ?? "")).slice(-1500))}`);
  }
  const c = appCommit(REPO_DIR);
  return { dir: REPO_DIR, sha: c.sha, dirty: c.dirty, ref: null };
}

// Judging after the runs: every graded run's rubric (judge.json), then each task's pairs (pairwise.json). Both keep
// what was judged before, so a round can be judged in parts.
export async function judgeRound(cfg, config, judges, { log = console.log } = {}) {
  if (!judges.length) { log("Not judged: no --real-judges (or --fake-judges)."); return; }
  for (const taskId of cfg.tasks) {
    const task = loadTask(taskId);
    const runsByArm = {};
    for (const arm of cfg.arms) for (let n = 1; n <= cfg.runs; n++) {
      const dir = runDir(cfg, { task: taskId, arm, n });
      if (!fs.existsSync(path.join(dir, "grade.json"))) continue;
      const run = { arm, n, dir, grade: JSON.parse(fs.readFileSync(path.join(dir, "grade.json"), "utf8")) };
      const judgeFile = path.join(dir, "judge.json");
      if (!fs.existsSync(judgeFile)) {
        log(`  judging ${taskId} ${arm}-${n} against the prompt's clauses`);
        const j = await judgeRequirements({ task, run, judges, workDir: fs.mkdtempSync(path.join(os.tmpdir(), "orq-judge-")) });
        fs.writeFileSync(judgeFile, JSON.stringify(j, null, 2));
      }
      (runsByArm[arm] ??= []).push(run);
    }
    const file = path.join(cfg.out, cfg.round, taskId, "pairwise.json");
    const earlier = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { pairs: [] };
    const done = new Set(earlier.pairs.map((p) => p.id));
    const pairs = buildPairs(runsByArm, { pairing: cfg.pairing }).filter((p) => !done.has(p.id));
    let k = 0;
    for (const pair of pairs) {
      log(`  comparing ${taskId} ${pair.id} (${++k}/${pairs.length})`);
      earlier.pairs.push(await judgePair({ task, pair, judges, workDir: fs.mkdtempSync(path.join(os.tmpdir(), "orq-pair-")), seed: done.size + k }));
      fs.writeFileSync(file, JSON.stringify({ task: taskId, pairing: cfg.pairing, judges: judges.map((j) => j.name), mock: judges.some((j) => j.mock), pairs: earlier.pairs }, null, 2));
    }
  }
}

export async function runSuite(cfg, config = loadConfig(), { log = console.log, judgeExec = null, prepare } = {}) {
  refuseReal(cfg, config);
  const judges = createJudges(config, { real: cfg.realJudges, fake: cfg.fakeJudges, exec: judgeExec });
  const roundDir = path.join(cfg.out, cfg.round);
  const setupFile = path.join(roundDir, "setup.json");
  if (!cfg.judgeOnly && !cfg.reportOnly) {
    if (!cfg.resume && fs.existsSync(roundDir) && suitePlan(cfg).some((r) => isDone(cfg, r))) throw new Error(`${roundDir} already holds runs. Continue with --resume, or choose another --round.`);
    if (cfg.resume && fs.existsSync(setupFile)) {
      // A resumed round keeps its first settings, so every run is under the same rules.
      const s = JSON.parse(fs.readFileSync(setupFile, "utf8"));
      Object.assign(cfg, { tasks: s.tasks, arms: s.arms, runs: s.runs, timeCapMs: s.caps.timeMin * 60_000, tokenCap: s.caps.tokens, appRef: s.appRef, pairing: s.pairing ?? cfg.pairing });
    }
    if (cfg.real) {
      const env = subscriptionEnv();
      const tools = [...new Set(cfg.arms.flatMap((a) => (config.arms[a].kind === "orqestra" ? config.arms[a].tools : [config.arms[a].kind])))];
      const status = (cmd, args) => { const r = spawnSync(cmd, args, { encoding: "utf8", env, shell: process.platform === "win32", timeout: 30_000 }); return (r.stdout ?? "") + (r.stderr ?? ""); };
      const problems = subscriptionProblems({ tools, claudeStatus: status("claude", ["auth", "status"]), codexStatus: status("codex", ["login", "status"]) });
      if (problems.length) throw new Error(`Not starting: ${problems.join(" ")}`);
    }
    cfg.cliVersions = cfg.real ? { claude: cmdOut("claude", ["--version"]), codex: cmdOut("codex", ["--version"]) } : { claude: "fake", codex: "fake" };
    cfg.benchCommit = appCommit(REPO_DIR).sha;
    const app = cfg.arms.some((a) => config.arms[a].kind === "orqestra") ? prepareApp(cfg, { log, ...(prepare ? { prepare } : {}) }) : null;
    fs.mkdirSync(roundDir, { recursive: true });
    const setup = { round: cfg.round, programme: cfg.programme, tasks: cfg.tasks, arms: cfg.arms, runs: cfg.runs, pairing: cfg.pairing, caps: { timeMin: cfg.timeCapMs / 60_000, tokens: cfg.tokenCap }, appRef: cfg.appRef, baselineRef: config.baselineRef, app, benchCommit: cfg.benchCommit, cli: cfg.cliVersions, armSpecs: Object.fromEntries(cfg.arms.map((a) => [a, config.arms[a]])), real: cfg.real, platform: `${os.type()} ${os.release()}`, node: process.version, sessions: [...((fs.existsSync(setupFile) && JSON.parse(fs.readFileSync(setupFile, "utf8")).sessions) || []), new Date().toISOString()] };
    fs.writeFileSync(setupFile, JSON.stringify(setup, null, 2));
    const todo = suitePlan(cfg).filter((r) => !isDone(cfg, r));
    log(`${todo.length} run(s) to do: ${todo.map((r) => `${r.task}/${r.arm}-${r.n}`).join(", ") || "none"}`);
    for (const run of todo) {
      const r = await oneSuiteRun({ cfg, config, run, app, log });
      if (r.status === "limit") {
        const progress = { stoppedAt: new Date().toISOString(), limit: r.limit ?? null, run, left: suitePlan(cfg).filter((x) => !isDone(cfg, x)) };
        fs.writeFileSync(path.join(roundDir, "progress.json"), JSON.stringify(progress, null, 2));
        log(`STOPPED: a usage limit was reached during ${run.task} ${run.arm}-${run.n} (not counted). Continue after the reset with --resume.`);
        return { stopped: progress, report: writeSuiteReport(roundDir, config) };
      }
    }
    fs.rmSync(path.join(roundDir, "progress.json"), { force: true });
  }
  if ((cfg.judgeOnly || cfg.reportOnly) && fs.existsSync(setupFile)) {
    const s = JSON.parse(fs.readFileSync(setupFile, "utf8"));
    Object.assign(cfg, { tasks: s.tasks, arms: s.arms, runs: s.runs, pairing: s.pairing ?? cfg.pairing });
  }
  if (!cfg.reportOnly) await judgeRound(cfg, config, judges, { log });
  return { stopped: null, report: writeSuiteReport(roundDir, config) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const cfg = parseSuiteArgs(process.argv);
    const { stopped, report } = await runSuite(cfg);
    console.log(`Report${stopped ? " (so far)" : ""}: ${report}`);
    process.exit(stopped ? 3 : 0);
  } catch (e) {
    console.error(String(e?.message ?? e));
    process.exit(2);
  }
}
