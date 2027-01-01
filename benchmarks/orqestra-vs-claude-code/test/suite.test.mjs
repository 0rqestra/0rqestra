// The product suite (run-suite.mjs and its parts), with fakes only: fake CLIs for every arm, a fake judge, canned
// screenshots. No real Claude Code, Codex or paid API is ever called. The browser tests need Playwright and are
// skipped where it is not installed (the CI runners); everything else runs everywhere.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { bootstrapMean, bradleyTerry, medianIqr, paretoFront, successCriterion, wilson } from "../lib/stats.mjs";
import { VISUAL_KINDS, armPrompt, loadConfig, loadTask, taskIds } from "../lib/suite.mjs";
import { REAL_ARMS_REFUSAL, claudeArmArgs, codexArmArgs, parseCodexEvents, runStandalone } from "../lib/arms.mjs";
import { DRIVER_FILES, prepareAppRef } from "../lib/app-ref.mjs";
import { detectRun, findDocument } from "../grader/product/detect.mjs";
import { decodePng, encodePng, imageDiff, imageStats, isBlank } from "../grader/product/png.mjs";
import { loadPlaywright } from "../grader/product/probe.mjs";
import { gradeProduct, productChecks } from "../grader/product/grade-product.mjs";
import { REAL_JUDGES_REFUSAL, assertRealJudges, createJudges, fakeJudge } from "../judges/index.mjs";
import { checkRequirements, claudeJudge, gptJudge, parseJudgeJson } from "../judges/real.mjs";
import { buildPairs, judgePair, judgeRequirements } from "../lib/judging.mjs";
import { parseSuiteArgs, refuseReal, runCost, runSuite, suitePlan } from "../run-suite.mjs";
import { runOrqestra } from "../run-orqestra.mjs";
import { readRound, suiteMarkdown, summarize } from "../suite-report.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const BENCH = path.join(here, "..");
const fixture = (n) => path.join(here, "fixtures", n);
const fake = (n) => ({ cmd: process.execPath, args: [path.join(here, "fakes", n)] });
const tmp = (p = "orq-suite-test-") => fs.mkdtempSync(path.join(os.tmpdir(), p));
const config = loadConfig();
const RACING = "Bygg ett riktigt snyggt och avancerat 3D-racingspel med realistisk bilfysik, kuperad natur, flera racingbanor, datorstyrda motståndare och en professionell huvudmeny.";
const FAST_PROBE = { loadWaitMs: 100, screenshotsAtMs: [300, 900], frames: { count: 3, everyMs: 100 }, holdKeyMs: 300 };
const playwright = loadPlaywright();

describe("suite data", () => {
  it("freezes the racing prompt, the baseline ref and the small programme", () => {
    expect(loadTask("racing-3d").prompt).toBe(RACING);
    expect(config.baselineRef).toBe("669733b4");
    expect(config.programmes.small).toEqual({ tasks: ["racing-3d"], arms: ["orq-team", "orq-lead", "claude", "codex"], runs: 3 });
    expect(config.timeCapMin).toBe(60);
    expect(config.arms["orq-team"]).toMatchObject({ kind: "orqestra", entry: "manager" });
    expect(config.arms["orq-lead"].settings).toMatchObject({ mode: "solo", run: { agentTools: true } });
  });
  it("has eight tasks of every kind, each with its prompt's clauses; only racing is in the small programme", () => {
    const ids = taskIds();
    expect(ids).toHaveLength(8);
    const tasks = ids.map((id) => loadTask(id));
    expect(new Set(tasks.map((t) => t.kind))).toEqual(new Set(["game", "web-app", "site", "api-cli", "data-viz", "change", "document"]));
    for (const t of tasks) expect(t.requirements.length).toBeGreaterThan(2);
    expect(tasks.filter((t) => t.programmes.includes("small")).map((t) => t.id)).toEqual(["racing-3d"]);
    expect(loadTask("change-medium").starter).toMatch(/starter$/);
    expect(config.programmes.full.tasks.sort()).toEqual(ids);
  });
  it("gives every arm the raw prompt, and keeps task words out of the graders' code", () => {
    expect(armPrompt(loadTask("racing-3d"), config)).toBe(RACING);
    for (const f of ["grader/product/detect.mjs", "grader/product/serve.mjs", "grader/product/probe.mjs", "grader/product/grade-product.mjs", "lib/judging.mjs", "judges/real.mjs", "judges/index.mjs"]) {
      expect(fs.readFileSync(path.join(BENCH, f), "utf8"), f).not.toMatch(/racing|\bcar\b|bilfysik|track|opponent/i);
    }
  });
});

describe("statistics", () => {
  it("computes Wilson intervals and medians with quartiles", () => {
    const w = wilson(8, 10);
    expect(w.p).toBe(0.8);
    expect(w.low).toBeCloseTo(0.49, 2);
    expect(w.high).toBeCloseTo(0.943, 2);
    expect(wilson(0, 0).p).toBeNull();
    expect(medianIqr([1, 2, 3, 4, null])).toEqual({ median: 2.5, q1: 1.75, q3: 3.25, n: 4 });
  });
  it("bootstraps over tasks with a seed, and ranks arms by Bradley–Terry", () => {
    const a = bootstrapMean([0.2, 0.6, 0.9], { seed: 3 }), b = bootstrapMean([0.2, 0.6, 0.9], { seed: 3 });
    expect(a).toEqual(b);
    expect(a.low).toBeLessThan(a.mean);
    expect(bootstrapMean([0.7])).toMatchObject({ mean: 0.7, low: 0.7, tasks: 1 });
    const v = [...Array(6)].map(() => ({ a: "x", b: "y", winner: "x" })).concat([{ a: "y", b: "z", winner: "y" }, { a: "x", b: "z", share: 0.75 }]);
    const s = bradleyTerry(v);
    expect(s.x).toBeGreaterThan(s.y);
    expect(s.y).toBeGreaterThan(s.z);
    expect(s.x + s.y + s.z).toBeCloseTo(1, 6);
  });
  it("finds the Pareto front and decides the success criterion as pass, fail or insufficient data", () => {
    const f = paretoFront([{ arm: "a", cost: 1, quality: 0.5 }, { arm: "b", cost: 2, quality: 0.4 }, { arm: "c", cost: 3, quality: 0.9 }]);
    expect(f.map((p) => p.pareto)).toEqual([true, false, true]);
    const wins = (n, k) => [...Array(n)].map((_, i) => ({ a: "orq", b: "claude", winner: i < k ? "orq" : "claude" }));
    const base = { orqArms: ["orq"], singleArms: ["claude"] };
    expect(successCriterion({ ...base, verdicts: wins(20, 19), costs: { orq: 1.1, claude: 1 } }).verdict).toBe("pass");
    expect(successCriterion({ ...base, verdicts: wins(20, 19), costs: { orq: 2, claude: 1 } }).verdict).toBe("fail");
    expect(successCriterion({ ...base, verdicts: wins(20, 11), costs: { orq: 1, claude: 1 } }).verdict).toBe("fail");
    expect(successCriterion({ ...base, verdicts: wins(3, 3), costs: { orq: 1, claude: 1 } }).verdict).toBe("insufficient data");
    expect(successCriterion({ ...base, verdicts: wins(20, 19), costs: { orq: null, claude: 1 } }).verdict).toBe("insufficient data");
  });
});

describe("arms", () => {
  it("builds the standalone commands with model, level and caps", () => {
    expect(claudeArmArgs({ model: "claude-opus-5-5", effort: "high", costCapUsd: 40 })).toEqual(expect.arrayContaining(["-p", "--model", "claude-opus-5-5", "--effort", "high", "--max-budget-usd", "40", "--permission-prompts", "none", "--output-format", "stream-json"]));
    expect(codexArmArgs({ model: "gpt-6.3-astra", effort: "high", dir: "/w" })).toEqual(["exec", "--json", "-m", "gpt-6.3-astra", "-c", "model_reasoning_effort=high", "-c", "approval_policy=never", "-c", "sandbox_workspace_write.network_access=true", "--sandbox", "workspace-write", "--skip-git-repo-check", "-C", "/w", "-"]);
    expect(codexArmArgs({ model: "m", dir: "/w", network: false })).not.toContain("sandbox_workspace_write.network_access=true");
  });
  it("reads Codex's JSON events: usage, file changes, errors and limits", () => {
    const s = parseCodexEvents([
      { ms: 5, line: JSON.stringify({ type: "thread.started", thread_id: "t" }) },
      { ms: 40, line: JSON.stringify({ type: "item.completed", item: { type: "file_change" } }) },
      { ms: 50, line: JSON.stringify({ type: "item.completed", item: { type: "command_execution" } }) },
      { ms: 60, line: JSON.stringify({ type: "turn.completed", usage: { input_tokens: 100, cached_input_tokens: 60, output_tokens: 7 } }) },
      { ms: 70, line: JSON.stringify({ type: "error", message: "You've hit your usage limit" }) },
    ]);
    expect(s).toMatchObject({ threadId: "t", turns: 1, commands: 1, fileChanges: 1, firstWriteMs: 40, usage: { inputTokens: 100, cachedInputTokens: 60, outputTokens: 7 }, limit: { tool: "codex" } });
  });
  it("refuses a real CLI without --real", async () => {
    await expect(runStandalone({ arm: "claude", spec: config.arms.claude, appDir: tmp(), logDir: tmp(), prompt: "x", timeCapMs: 1000 })).rejects.toThrow(REAL_ARMS_REFUSAL);
    const cfg = parseSuiteArgs(["node", "run-suite.mjs", "--round", "t"], config);
    expect(() => refuseReal(cfg, config)).toThrow(REAL_ARMS_REFUSAL);
  });
  it("runs Claude Code and Codex alone through fake CLIs, with the prompt on stdin in the run folder", async () => {
    for (const [arm, bin] of [["claude", fake("fake-claude.mjs")], ["codex", fake("fake-codex.mjs")]]) {
      const appDir = tmp();
      fs.writeFileSync(path.join(appDir, "PROMPT.md"), RACING);
      const r = await runStandalone({ arm, spec: config.arms[arm], appDir, logDir: tmp(), prompt: RACING, timeCapMs: 30_000, bin });
      expect(r.status, JSON.stringify(r)).toBe("completed");
      const seen = JSON.parse(fs.readFileSync(path.join(appDir, "args.json"), "utf8"));
      expect(seen.prompt).toBe(RACING);
      expect(seen.args).toContain(config.arms[arm].model);
      expect(fs.existsSync(path.join(appDir, "index.html"))).toBe(true);
      expect(runCost(r)).toBeGreaterThan(0);
      if (arm === "claude") expect(r.costReportedUsd).toBe(0.5);
      else expect(r.usage).toEqual({ inputTokens: 5000, cachedInputTokens: 15000, cacheWriteTokens: 0, outputTokens: 3000 });
    }
  });
  it("runs an Orqestra arm from the Manager with the arm's settings (fake engine)", async () => {
    const appDir = tmp();
    const promptFile = path.join(appDir, "PROMPT.md");
    fs.writeFileSync(promptFile, RACING);
    const r = await runOrqestra({ arm: "orq-lead", appDir, logDir: tmp(), tools: ["claude", "codex"], timeCapMs: 30_000, entry: "manager", settings: config.arms["orq-lead"].settings, promptFile, repo: "/elsewhere", bin: fake("fake-orqestra.mjs") });
    expect(r.status).toBe("completed");
    expect(r.entry).toBe("manager");
    expect(r.managerTurns.map((t) => t.purpose)).toEqual(["triage", "plan"]);
    expect(r.mode).toBe("solo");
    expect(r.settings).toEqual(config.arms["orq-lead"].settings);
    expect(runCost(r)).toBeGreaterThan(0);
  });
});

describe("--app-ref", () => {
  it("builds an old commit once in its own worktree, with the current bench driver copied over", () => {
    const cacheDir = tmp();
    const calls = [];
    const exec = (cmd, args, opts) => {
      calls.push([cmd, ...args].join(" "));
      if (args[0] === "rev-parse") return { ok: true, stdout: "669733b4aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", tail: "" };
      if (args[0] === "worktree") fs.mkdirSync(path.join(args[3], "apps", "desktop", "src", "main", "team"), { recursive: true });
      void opts;
      return { ok: true, stdout: "", tail: "" };
    };
    const a = prepareAppRef("669733b4", { cacheDir, exec });
    expect(a).toMatchObject({ sha: "669733b4aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", reused: false });
    expect(calls.some((c) => c.startsWith("git worktree add --detach"))).toBe(true);
    expect(calls).toEqual(expect.arrayContaining(["npm ci --no-audit --no-fund", "npm run build -w @0rqestra/desktop"]));
    for (const f of DRIVER_FILES) expect(fs.existsSync(path.join(a.dir, "apps", "desktop", "src", "main", "team", f))).toBe(true);
    expect(prepareAppRef("669733b4", { cacheDir, exec }).reused).toBe(true);
    expect(() => prepareAppRef("main; rm -rf /", { cacheDir, exec })).toThrow(/SHA/);
  });
});

describe("run detection", () => {
  it("finds the start the way the app does: orqestra.json, package.json, a static page, a document", () => {
    expect(detectRun(fixture("game-ok"))).toMatchObject({ how: "static", source: "./index.html" });
    expect(detectRun(fixture("site-ok"))).toMatchObject({ how: "command", start: "npm start" });
    expect(detectRun(fixture("no-start"))).toMatchObject({ how: "none" });
    const d = tmp();
    fs.writeFileSync(path.join(d, "orqestra.json"), JSON.stringify({ run: { install: "npm ci", build: "npm run build", static: "dist" } }));
    expect(detectRun(d)).toMatchObject({ how: "static", source: "orqestra.json", build: "npm run build", staticDir: path.join(d, "dist") });
    const v = tmp();
    fs.writeFileSync(path.join(v, "package.json"), JSON.stringify({ scripts: { build: "vite build" }, devDependencies: { vite: "1" } }));
    expect(detectRun(v)).toMatchObject({ how: "static", build: "npm run build", install: "npm install --no-audit --no-fund" });
    expect(findDocument(fixture("doc-ok"))).toMatchObject({ rel: "rapport.md", headings: 4 });
  });
  it("reads PNGs and tells a blank picture from a busy one", () => {
    const blank = decodePng(encodePng(64, 48, () => [255, 255, 255]));
    const busy = decodePng(encodePng(64, 48, (x, y) => [(x * 37) % 256, (y * 53) % 256, ((x + y) * 11) % 256]));
    expect(isBlank(imageStats(blank, 2))).toBe(true);
    expect(isBlank(imageStats(busy, 2))).toBe(false);
    expect(imageDiff(blank, busy, 2)).toBeGreaterThan(20);
    expect(imageDiff(busy, busy, 2)).toBe(0);
  });
  it("fails a product with no start command without opening a browser", async () => {
    const g = await gradeProduct({ appDir: fixture("no-start"), task: loadTask("racing-3d"), outDir: tmp(), playwright: null });
    expect(g.ok).toBe(false);
    expect(g.checks.find((c) => c.id === "start-command").pass).toBe(false);
    expect(productChecks("document", { document: null })[0].pass).toBe(false);
  });
});

describe.skipIf(!playwright)("functional probe (Playwright)", () => {
  const grade = (name, task = "racing-3d") => gradeProduct({ appDir: fixture(name), task: loadTask(task), outDir: tmp(), probe: FAST_PROBE });
  it("passes the reference game: starts, no errors, not blank, input changes the picture", async () => {
    const g = await grade("game-ok");
    expect(g.checks.map((c) => [c.id, c.pass])).toEqual([["start-command", true], ["starts", true], ["no-errors", true], ["not-blank", true], ["input", true]]);
    expect(g.ok).toBe(true);
    expect(g.probe.fps).toBeGreaterThan(10);
    expect(g.probe.screenshots.length).toBeGreaterThanOrEqual(2);
    expect(g.probe.frames).toHaveLength(3);
  }, 60_000);
  it("fails a blank canvas and a page that throws", async () => {
    const blank = await grade("game-blank");
    expect(blank.ok).toBe(false);
    expect(blank.checks.find((c) => c.id === "not-blank").pass).toBe(false);
    expect(blank.checks.find((c) => c.id === "input").pass).toBe(false);
    const broken = await grade("game-error");
    expect(broken.ok).toBe(false);
    expect(broken.checks.find((c) => c.id === "no-errors").pass).toBe(false);
    expect(broken.probe.pageErrors.join(" ")).toContain("startEngine");
  }, 90_000);
  it("starts a site with its own start command and PORT", async () => {
    const g = await grade("site-ok", "marketing-site");
    expect(g.start.ok).toBe(true);
    expect(g.ok).toBe(true);
    expect(g.checks.find((c) => c.id === "input").informational).toBe(true);
  }, 60_000);
});

// Two graded runs with canned screenshots: a detailed picture and a blank one.
function cannedRun(arm, n, busy) {
  const dir = tmp(`orq-canned-${arm}-`);
  fs.mkdirSync(path.join(dir, "screenshots"));
  const png = encodePng(80, 60, busy ? (x, y) => [(x * 29) % 256, (y * 41) % 256, 90] : () => [250, 250, 250]);
  fs.writeFileSync(path.join(dir, "screenshots", "t01000ms.png"), png);
  fs.writeFileSync(path.join(dir, "product-text.txt"), `Files:\nindex.html\n`);
  return { arm, n, dir, grade: { probe: { available: true, screenshots: ["screenshots/t01000ms.png"], frames: [] }, facts: { visual: true, started: true, blank: !busy, respondsToInput: busy } } };
}

describe("judging", () => {
  it("refuses real judges without --real-judges, and judges nothing without a flag", () => {
    expect(() => assertRealJudges(false)).toThrow(REAL_JUDGES_REFUSAL);
    expect(createJudges(config)).toEqual([]);
    expect(createJudges(config, { fake: true }).every((j) => j.mock)).toBe(true);
    expect(() => createJudges(config, { real: true, fake: true })).toThrow();
  });
  it("compares anonymised pictures in both orders with two judges and maps the votes back to the arms", async () => {
    const task = loadTask("racing-3d");
    const good = cannedRun("orq-team", 1, true), bad = cannedRun("codex", 1, false);
    const pairs = buildPairs({ "orq-team": [good], codex: [bad, { ...bad, n: 2 }] });
    expect(pairs.map((p) => p.id)).toEqual(["codex-1_vs_orq-team-1", "codex-2_vs_orq-team-1"]);
    expect(buildPairs({ a: [good, { ...good, n: 2 }], b: [bad, { ...bad, n: 2 }] }, { pairing: "matched" })).toHaveLength(2);
    const workDir = tmp();
    const v = await judgePair({ task, pair: pairs[0], judges: createJudges(config, { fake: true }), workDir });
    expect(v).toMatchObject({ a: "codex", b: "orq-team", winner: "orq-team", share: 0, flips: 0, mock: true });
    expect(v.votes).toHaveLength(4);
    expect(new Set(v.votes.map((x) => x.order))).toEqual(new Set(["LR", "RL"]));
    // Blind: no arm name and no run folder reaches a judge's folder.
    const names = fs.readdirSync(workDir, { recursive: true }).map(String);
    expect(names.some((n) => /orq|codex|claude|gpt/.test(n))).toBe(false);
    expect(names.some((n) => /A1\.png$/.test(n))).toBe(true);
  });
  it("scores the prompt's clauses and lists scope creep", async () => {
    const task = loadTask("racing-3d");
    const scripted = { name: "scripted", mock: true, compare: async () => ({ winner: "tie" }), requirements: async ({ requirements }) => ({ scores: requirements.map((r, i) => ({ id: r.id, score: i % 3, evidence: "x" })), extras: ["a login page"] }) };
    const j = await judgeRequirements({ task, run: cannedRun("claude", 1, true), judges: [fakeJudge(), scripted], workDir: tmp() });
    expect(j.clauses).toHaveLength(task.requirements.length);
    expect(j.clauses[0]).toMatchObject({ id: "looks", score: 1, votes: 2 });
    expect(j.coverage).toBeGreaterThan(0);
    expect(j.coverage).toBeLessThan(1);
    expect(j.extras).toEqual(["a login page"]);
  });
  it("reads real judges' answers through their CLIs (faked), never sending arm names", async () => {
    expect(parseJudgeJson('Here:\n```json\n{"winner": "B", "reason": "r"}\n```')).toEqual({ winner: "B", reason: "r" });
    expect(checkRequirements({ scores: [{ id: "a", score: 5 }] }, [{ id: "a", text: "A" }]).scores[0].score).toBeNull();
    const sent = [];
    const exec = async (cmd, args, { input }) => {
      sent.push({ cmd, args, input });
      return cmd === "claude" ? { code: 0, lines: [JSON.stringify({ result: '{"winner":"A","reason":"sharper"}', total_cost_usd: 0.01 })] } : { code: 0, lines: [JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: '{"winner":"tie"}' } })] };
    };
    const a = { images: ["/blind/A1.png"], text: "" }, b = { images: ["/blind/B1.png"], text: "" };
    expect(await claudeJudge({ model: "claude-opus-5-5" }, exec).compare({ prompt: RACING, kind: "game", a, b, workDir: "/blind" })).toMatchObject({ winner: "A", costUsd: 0.01 });
    expect((await gptJudge({ model: "gpt-6.3-astra" }, exec).compare({ prompt: RACING, kind: "game", a, b, workDir: "/blind" })).winner).toBe("tie");
    expect(sent[0].args).toEqual(expect.arrayContaining(["--allowedTools", "Read", "--permission-prompts", "none"]));
    expect(sent[1].args).toEqual(expect.arrayContaining(["--sandbox", "read-only", "-i", "/blind/A1.png", "-i", "/blind/B1.png"]));
    for (const s of sent) expect(s.input).not.toMatch(/orq-|codex-\d|claude-\d/);
  });
});

describe("suite runner and report (fake CLIs, fake judge)", () => {
  it("plans interleaved rounds with the arms rotated", () => {
    const cfg = parseSuiteArgs(["node", "run-suite.mjs", "--runs", "2", "--round", "t"], config);
    expect(suitePlan(cfg).map((r) => `${r.arm}-${r.n}`)).toEqual(["orq-team-1", "orq-lead-1", "claude-1", "codex-1", "orq-lead-2", "claude-2", "codex-2", "orq-team-2"]);
    expect(() => parseSuiteArgs(["node", "x", "--arms", "nope"], config)).toThrow();
    expect(() => parseSuiteArgs(["node", "x", "--app-ref", "HEAD~1"], config)).toThrow();
  });
  it("runs the small programme end to end: runs, storage, history, judging, report, resume", async () => {
    const out = tmp("orq-suite-out-");
    // The same bins file KORNING.md's dry run uses.
    const bins = path.join(here, "fakes", "bins.json");
    const args = ["node", "run-suite.mjs", "--round", "dry", "--runs", "1", "--out", out, "--bins", bins, "--fake-judges", "--skip-build"];
    const quiet = { log: () => {} };
    const cfgFast = { ...config, probe: FAST_PROBE };
    const { report } = await runSuite(parseSuiteArgs(args, config), cfgFast, quiet);
    const runFolder = path.join(out, "dry", "racing-3d", "claude-1");
    for (const f of ["prompt.md", "run.json", "usage.json", "grade.json", "judge.json", "product-text.txt", "logs/events.jsonl"]) expect(fs.existsSync(path.join(runFolder, f)), f).toBe(true);
    expect(fs.existsSync(path.join(runFolder, "workspace.tar.gz")) || fs.existsSync(path.join(runFolder, "workspace"))).toBe(true);
    expect(fs.readFileSync(path.join(runFolder, "prompt.md"), "utf8").trim()).toBe(RACING);
    const history = fs.readFileSync(path.join(out, "history.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(history).toHaveLength(4);
    expect(history[0]).toMatchObject({ round: "dry", task: "racing-3d", mock: true, caps: { timeMin: 60 } });
    expect(history.find((h) => h.arm === "orq-team").models).toContain("gpt-6.3-astra");
    const pairwise = JSON.parse(fs.readFileSync(path.join(out, "dry", "racing-3d", "pairwise.json"), "utf8"));
    expect(pairwise.pairs).toHaveLength(6);
    const md = fs.readFileSync(report, "utf8");
    expect(md).toContain("MOCK");
    expect(md).toMatch(/Verdict: (pass|fail|insufficient data)/);
    expect(fs.readFileSync(path.join(out, "dry", "chart.html"), "utf8")).toContain("<svg");
    const s = summarize(readRound(path.join(out, "dry")), config);
    expect(s.arms).toEqual(["orq-team", "orq-lead", "claude", "codex"]);
    if (playwright) {
      // The fake Codex built a blank game: it fails the probe, and the fake judge prefers the others.
      expect(s.perTask["racing-3d"].arms.codex.gradeOk).toBe(0);
      expect(s.perTask["racing-3d"].arms.claude.gradeOk).toBe(1);
      expect(s.strengths.codex).toBeLessThan(s.strengths.claude);
    }
    // One repetition, four arms: too few comparisons to decide the goal.
    expect(s.criterion.verdict).toBe("insufficient data");
    // A second start without --resume refuses; with it, nothing is run again.
    await expect(runSuite(parseSuiteArgs(args, config), cfgFast, quiet)).rejects.toThrow(/--resume/);
    await runSuite(parseSuiteArgs([...args, "--resume"], config), cfgFast, quiet);
    expect(fs.readFileSync(path.join(out, "history.jsonl"), "utf8").trim().split("\n")).toHaveLength(4);
  }, 180_000);
  it("renders a report with no data as not measured", () => {
    const s = summarize({ setup: { arms: ["claude"] }, tasks: {} }, config);
    const md = suiteMarkdown({ setup: {} }, s, config);
    expect(md).toContain("insufficient data");
    expect(md).toContain("not measured");
    expect(VISUAL_KINDS.has("game")).toBe(true);
  });
});
