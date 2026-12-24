import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { changedLines, countLoc, estimateCost, estimateCostRange, holdsProject, median, parseGraderOutput, parsePlanner, plannerLabel, plannerProblem, plannerSpec, redact, runCapped, spread, taskPrompt, usageLimitIn, watchFirstFile } from "../lib/common.mjs";
import { aggregate, chartHtml, reportMarkdown, succeeded, summaryLines } from "../report.mjs";
import { parseClaudeStream, claudeArgs } from "../run-claude-code.mjs";
import { summarizeOrqestra, toolCost } from "../run-orqestra.mjs";
import { STARTERS, SPECS, armOptions, armOrder, armTools, parseArgs, prepareStarter } from "../run-all.mjs";

const graderLine = (tests) => `npm noise\nGRADER_RESULT ${JSON.stringify({ spec: "hello", started: true, install: { ok: true }, tests, passed: 0, total: tests.length })}\n`;

describe("grader output", () => {
  it("reads the result line and counts passes itself", () => {
    const g = parseGraderOutput(graderLine([{ id: "a", title: "A", pass: true, ms: 3 }, { id: "b", title: "B", pass: false, ms: 1, error: "boom" }, { id: "c", pass: "yes" }]));
    expect(g).toMatchObject({ ok: true, spec: "hello", started: true, passed: 1, total: 3 });
    expect(g.tests[1]).toEqual({ id: "b", title: "B", pass: false, ms: 1, error: "boom" });
    expect(g.tests[2].pass).toBe(false);
  });
  it("reports a missing or broken result as no tests passed", () => {
    expect(parseGraderOutput("crashed")).toMatchObject({ ok: false, passed: 0, total: 0 });
    expect(parseGraderOutput("GRADER_RESULT {nope")).toMatchObject({ ok: false, passed: 0 });
  });
});

describe("statistics", () => {
  it("median and spread ignore missing values", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([null, undefined, NaN])).toBeNull();
    expect(spread([5, null, 2, 9])).toEqual({ min: 2, max: 9, n: 3 });
    expect(spread([])).toBeNull();
  });

  const run = (arm, n, over = {}) => ({ arm, n, status: "completed", wallMs: n * 60_000, firstFileMs: 1000 * n, grader: { started: true, passed: n, total: 4, tests: [{ id: "t1", title: "T1", pass: true }, { id: "t2", title: "T2", pass: n > 1 }] }, checks: { typecheck: { ok: true }, lint: { defined: false }, ownTests: { ok: n !== 2 }, loc: { lines: 100 * n } }, ...over });
  it("aggregates each arm: medians, spreads, pass counts per test and failures", () => {
    const runs = [run("A", 1), run("A", 2), run("A", 3, { costReportedUsd: 1.5, byProvider: { claude: { calls: 3, inputTokens: 10, outputTokens: 5, costReportedUsd: 1.5 } } }), run("B", 1, { status: "capped", cappedBy: "time" }), run("B", 3, { timeline: { savedMs: 120_000, parallelMs: 60_000, idleMs: 0, peak: 2 }, reviews: { total: 4, rejected: 1, problems: ["no validation"] } })];
    const arms = aggregate(runs);
    expect(arms.A.wallMs).toEqual({ median: 120_000, spread: { min: 60_000, max: 180_000, n: 3 } });
    expect(arms.A.passRate.median).toBe(50);
    expect(arms.A.tests.t2).toEqual({ title: "T2", passed: 2, runs: 3 });
    expect(arms.A.ownTestsPass).toBe(2);
    expect(arms.A.failed).toBe(0);
    expect(arms.B.failed).toBe(1);
    expect(arms.B.capped).toBe(1);
    expect(arms.B.reviews).toMatchObject({ total: 4, rejected: 1 });
    const text = summaryLines(arms).join("\n");
    expect(text).toContain("Fastest:** Claude Code (one agent)");
    expect(text).toContain("0rqestra, several LLMs 1 of 2");
    const md = reportMarkdown({ spec: "hello", runs: 3, date: "2026-12-10T00:00:00Z", machine: { platform: "x", cpu: "y", cores: 1, memoryGb: 1 }, node: "v24", model: "claude-opus-5-5", bTools: ["claude", "codex"], caps: { timeMin: 45, tokens: 1, costUsd: 1 } }, arms, runs);
    expect(md).toContain("| Wall time | 2.0 min (1.0 min–3.0 min) |");
    expect(md).toContain("Limits and known differences");
    expect(chartHtml(arms)).toContain("<svg");
  });
});

describe("caps", () => {
  it("stops a run at the time cap and says so", async () => {
    const r = await runCapped(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { cwd: os.tmpdir(), env: process.env, timeCapMs: 300 });
    expect(r.timedOut).toBe(true);
    expect(r.cappedBy).toBe("time");
    expect(r.ms).toBeLessThan(20_000);
  });
  it("stops a run when a line trips a cap", async () => {
    const r = await runCapped(process.execPath, ["-e", "let i=0; setInterval(() => console.log(JSON.stringify({ tokens: ++i * 1000 })), 20)"], { cwd: os.tmpdir(), env: process.env, timeCapMs: 20_000, onLine: (l) => (JSON.parse(l).tokens > 3000 ? "tokens" : null) });
    expect(r.cappedBy).toBe("tokens");
  });
  it("counts a capped run as failed in the report, with what it built", () => {
    const capped = summarizeOrqestra("B", { status: "stopped", why: "time", byTool: {}, calls: [], tasks: [] }, { code: 0, ms: 2_700_000, cappedBy: null });
    expect(capped).toMatchObject({ status: "capped", cappedBy: "time" });
    expect(succeeded(capped)).toBe(false);
    const killed = summarizeOrqestra("C", { status: "error", why: "Killed at the hard time limit." }, { code: null, ms: 2_760_000, cappedBy: "time" });
    expect(killed.status).toBe("capped");
    const arms = aggregate([{ ...capped, n: 1, grader: { passed: 3, total: 15, tests: [] } }]);
    expect(arms.B).toMatchObject({ failed: 1, capped: 1 });
    expect(arms.B.passRate.median).toBe(20);
  });
});

describe("arm A stream", () => {
  it("reads model, turns, tokens, cost, writes, questions and denials", () => {
    const lines = [
      { ms: 10, line: JSON.stringify({ type: "system", subtype: "init", model: "claude-opus-5-5", claude_code_version: "2.1.327" }) },
      { ms: 900, line: JSON.stringify({ type: "assistant", message: { id: "m1", usage: { input_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 50 }, content: [{ type: "tool_use", name: "Write" }] } }) },
      { ms: 950, line: JSON.stringify({ type: "assistant", message: { id: "m1", usage: { input_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 50 }, content: [{ type: "tool_use", name: "AskUserQuestion" }] } }) },
      { ms: 990, line: "not json" },
      { ms: 1000, line: JSON.stringify({ type: "result", subtype: "success", num_turns: 7, total_cost_usd: 0.42, is_error: false, usage: { input_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 50 }, permission_denials: [{ tool_name: "Bash", tool_input: { command: "rm -rf /" } }] }) },
    ];
    const s = parseClaudeStream(lines);
    expect(s).toMatchObject({ model: "claude-opus-5-5", version: "2.1.327", turns: 7, costUsd: 0.42, isError: false, firstWriteMs: 900, questions: 1, tokens: 155, sawResult: true });
    expect(s.permissionDenials).toHaveLength(1);
  });
  it("uses the flags that keep the run headless and inside its folder", () => {
    const a = claudeArgs({ model: "claude-opus-5-5", costCapUsd: 10 });
    expect(a).toEqual(expect.arrayContaining(["-p", "--output-format", "stream-json", "--verbose", "--permission-mode", "acceptEdits", "--permission-prompts", "none", "--safe-mode", "--max-budget-usd"]));
    expect(a).not.toContain("--dangerously-skip-permissions");
  });
});

describe("runner", () => {
  it("alternates the arm order per round", () => {
    expect([0, 1, 2, 3].map((r) => armOrder(["A", "B", "C"], r).join(""))).toEqual(["ABC", "BCA", "CAB", "ABC"]);
  });
  it("reads options with safe defaults", () => {
    const c = parseArgs(["node", "run-all.mjs", "--spec", "hello", "--runs", "1", "--arms", "a,c"]);
    expect(c).toMatchObject({ spec: "hello", runs: 1, arms: ["A", "C"], timeCapMs: 45 * 60_000, bTools: ["claude", "codex"] });
    expect(() => parseArgs(["node", "x", "--spec", "nope"])).toThrow();
  });
  it("gives every arm the same task text", () => {
    expect(taskPrompt("# Spec\nX")).toMatch(/SPEC\.md[\s\S]*# Spec\nX$/);
  });
  it("prices tokens and counts code lines", () => {
    expect(estimateCost("claude-opus-5-5", { inputTokens: 1e6, outputTokens: 1e6 })).toBe(24);
    expect(estimateCostRange("claude-opus-5-5", { inputTokens: 2e6, cachedInputTokens: 1e6, outputTokens: 0 })).toEqual({ low: 4.2, high: 8.2 });
    expect(estimateCost("gpt-x", { inputTokens: 1 })).toBeNull();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-loc-"));
    fs.mkdirSync(path.join(dir, "node_modules"));
    fs.writeFileSync(path.join(dir, "node_modules", "x.js"), "a\nb\n");
    fs.writeFileSync(path.join(dir, "a.ts"), "const a = 1;\n\nconst b = 2;\n");
    expect(countLoc(dir)).toMatchObject({ files: 1, lines: 2 });
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it("masks secrets in logs", () => {
    expect(redact('token: "abcdefghijklmnop1234" sk-ant-abcdefghijklmnopqrstu')).not.toMatch(/abcdefghijklmnop1234|sk-ant-abc/);
  });
});

describe("subscriptions only", async () => {
  const { subscriptionEnv, subscriptionProblems } = await import("../lib/common.mjs");
  it("never passes API keys or base URLs to a tool", () => {
    const env = subscriptionEnv({ PATH: "x", ANTHROPIC_API_KEY: "k", ANTHROPIC_BASE_URL: "u", OPENAI_API_KEY: "k", CODEX_API_KEY: "k", CLAUDE_CODE_USE_BEDROCK: "1", HOME: "h" });
    expect(env).toEqual({ PATH: "x", HOME: "h" });
  });
  it("refuses to start unless both tools are on their subscription login", () => {
    const ok = JSON.stringify({ loggedIn: true, authMethod: "claude.ai", subscriptionType: "pro" });
    expect(subscriptionProblems({ tools: ["claude", "codex"], claudeStatus: ok, codexStatus: "Logged in using ChatGPT" })).toEqual([]);
    expect(subscriptionProblems({ tools: ["claude"], claudeStatus: JSON.stringify({ loggedIn: true, authMethod: "api_key" }) })[0]).toMatch(/not a claude.ai subscription/);
    expect(subscriptionProblems({ tools: ["claude"], claudeStatus: "garbage" })[0]).toMatch(/not signed in/);
    expect(subscriptionProblems({ tools: ["claude", "codex"], claudeStatus: ok, codexStatus: "Logged in using an API key" })[0]).toMatch(/Codex/);
  });
});

describe("usage limits", async () => {
  const { pendingRuns } = await import("../run-all.mjs");
  it("sees a used-up Claude window, with when it resets", () => {
    const ev = { type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: 1796917200, unifiedWindows: { five_hour: { status: "rejected", resetsAt: 1796917200 }, seven_day: { status: "allowed" } } } };
    expect(parseClaudeStream([{ ms: 1, line: JSON.stringify(ev) }]).limit).toEqual({ tool: "claude", window: "five_hour", resetsAt: 1796917200 });
    const allowed = { ...ev, rate_limit_info: { status: "allowed", unifiedWindows: { five_hour: { status: "allowed" } } } };
    expect(parseClaudeStream([{ ms: 1, line: JSON.stringify(allowed) }]).limit).toBeNull();
    expect(parseClaudeStream([{ ms: 1, line: JSON.stringify({ type: "result", is_error: true, result: "You've hit your limit · resets 5pm" }) }]).limit).toMatchObject({ tool: "claude" });
  });
  it("marks a 0rqestra run stopped by a limit as not counted", () => {
    const r = summarizeOrqestra("B", { status: "stopped", why: "usage_limit", limit: { tool: "codex", resetsAt: null }, byTool: {}, calls: [], tasks: [] }, { code: 0, ms: 1000, cappedBy: null });
    expect(r).toMatchObject({ status: "limit", cappedBy: null, limit: { tool: "codex" } });
  });
  it("resumes with the runs that have no counted result, in the same order", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-resume-"));
    for (const done of ["A-1", "B-1"]) { fs.mkdirSync(path.join(dir, done)); fs.writeFileSync(path.join(dir, done, "run.json"), "{}"); }
    fs.mkdirSync(path.join(dir, "_limited", "C-1-x"), { recursive: true });
    expect(pendingRuns({ runs: 2, arms: ["A", "B", "C"] }, dir).map((r) => `${r.arm}-${r.n}`)).toEqual(["C-1", "B-2", "C-2", "A-2"]);
    expect(parseArgs(["node", "x", "--resume", dir])).toMatchObject({ resume: true, out: dir });
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("before vs after", async () => {
  const { armSummary, comparedMarkdown, runTotals } = await import("../compare.mjs");
  it("totals a run across providers the ledger's way and compares medians per arm", () => {
    const a = { arm: "A", wallMs: 200_000, firstFileMs: 20_000, grader: { passed: 15, total: 15 }, costReportedUsd: 0.74, byProvider: { claude: { inputTokens: 10, cacheWriteTokens: 90, cachedInputTokens: 900, outputTokens: 50 } } };
    expect(runTotals(a)).toMatchObject({ input: 1000, cached: 900, cachedShare: 90, output: 50, cost: 0.74 });
    const before = { C: armSummary([{ arm: "C", wallMs: 300_000, grader: { passed: 15, total: 15 }, costEstimatedUsd: { low: 1.5, high: 1.7 }, reviews: { total: 9, rejected: 0 }, byProvider: { claude: { inputTokens: 1000, cachedInputTokens: 100, outputTokens: 400 } } }]) };
    const after = { C: armSummary([{ arm: "C", wallMs: 150_000, grader: { passed: 15, total: 15 }, costEstimatedUsd: { low: 0.7, high: 0.9 }, reviews: { total: 5, rejected: 1 }, byProvider: { claude: { inputTokens: 1000, cachedInputTokens: 700, outputTokens: 200 } } }]) };
    const md = comparedMarkdown(before, after);
    expect(md).toContain("| Wall time | 5.0 min | 2.5 min (-50%, better) |");
    expect(md).toContain("| Share of input from cache | 10% | 70% (+600%, better) |");
    expect(md).toContain("| Cost per run | $1.60 | $0.80 (-50%, better) |");
  });
});

describe("usage limit vs the engine's request cap", () => {
  const task = (reason) => ({ kind: "team", event: { type: "task", taskId: "t1", status: "failed", tool: "claude", reason } });
  it("treats the provider's usage limit as a limit to wait out", () => {
    expect(usageLimitIn(task({ kind: "usage_limit", provider: "codex", resetsAt: "2026-12-10T23:00:00Z" })))
      .toEqual({ tool: "codex", window: null, resetsAt: "2026-12-10T23:00:00Z" });
    expect(usageLimitIn({ kind: "error", message: "Claude Code: You've hit your limit" })).not.toBeNull();
  });
  it("does not treat the run's cap of agent requests as a usage limit", () => {
    expect(usageLimitIn(task({ kind: "limit", title: "The run reached its limit of agent requests before this task passed.", detail: "The limit of 25 agent requests for this run is reached." }))).toBeNull();
    expect(usageLimitIn({ kind: "error", message: "The limit of 25 agent requests for this run is reached." })).toBeNull();
    expect(usageLimitIn({ kind: "error", message: "The work reached its cost budget (usage limit of the run)." })).toBeNull();
  });
});

describe("both tasks side by side (step 5)", () => {
  it("reads one spec, several, or both", async () => {
    const { parseArgs } = await import("../run-all.mjs");
    expect(parseArgs(["node", "x", "--spec", "library"]).specs).toEqual(["library"]);
    expect(parseArgs(["node", "x", "--spec", "both"]).specs).toEqual(["padel", "library"]);
    expect(() => parseArgs(["node", "x", "--spec", "padel,nope"])).toThrow(/Unknown spec nope/);
  });
  it("puts every arm on each task in one table", async () => {
    const { sideBySideMarkdown } = await import("../report.mjs");
    const arm = (name, ms, pass, cost) => ({ name, wallMs: { median: ms }, passRate: { median: pass }, cost: { median: cost } });
    const md = sideBySideMarkdown([{ spec: "padel", arms: { A: arm("Claude Code (one agent)", 150_000, 100, 0.6) } }, { spec: "library", arms: { A: arm("Claude Code (one agent)", 300_000, 94, 1.2), C: arm("0rqestra, Claude only", 240_000, 100, 1.5) } }]);
    expect(md).toContain("| Claude Code (one agent) | 2.5 min | 100% | $0.60 | 5.0 min | 94% | $1.20 |");
    expect(md).toContain("| 0rqestra, Claude only | – | – | – | 4.0 min | 100% | $1.50 |");
  });
});

// Benchmark part 2 (docs/plan-tre-lager-orkestrering.md): the head orchestrator per arm, and the app's own model choice.
describe("head orchestrator arms (part 2)", () => {
  const argv = (...more) => ["node", "run-all.mjs", ...more];

  it("reads a planner as tool:model:level and refuses anything else", () => {
    expect(parsePlanner("codex:gpt-6.3-astra:high")).toEqual({ tool: "codex", model: "gpt-6.3-astra", effort: "high" });
    expect(parsePlanner(" claude:claude-opus-5-5 ")).toEqual({ tool: "claude", model: "claude-opus-5-5", effort: null });
    for (const bad of ["gemini:x:high", "codex:", "codex:gpt-6.3-astra:HIGH", "codex:gpt 6:high", "codex:-x", ""]) expect(() => parsePlanner(bad), bad).toThrow(/Not a planner/);
    expect(plannerSpec({ tool: "claude", model: "claude-fable-5-2", effort: "xhigh" })).toBe("claude:claude-fable-5-2:xhigh");
    expect(plannerLabel({ tool: "codex", model: "gpt-6.3-astra", effort: "medium" })).toBe("gpt-6.3-astra medium in Codex");
  });

  it("stops before any request when the locked model or level cannot be used as asked", async () => {
    const codex = (efforts) => [{ provider: "codex", models: [{ id: "gpt-6.3-astra", efforts }, { id: "gpt-6.1-terra", efforts: [] }] }];
    const astra = (effort) => ({ tool: "codex", model: "gpt-6.3-astra", effort });
    expect(await plannerProblem(astra("high"), codex(["low", "medium", "high", "xhigh"]))).toBeNull();
    expect(await plannerProblem(astra("max"), codex(["low", "medium", "high"]))).toBe("gpt-6.3-astra in Codex has no level max (low, medium, high).");
    expect(await plannerProblem({ ...astra("high"), model: "gpt-7" }, codex([]))).toBe("Codex does not offer gpt-7 (it offers gpt-6.3-astra, gpt-6.1-terra).");
    // Claude Code lists no models with levels: a level needs this build to pass --effort, and the installed CLI to take it.
    const opus = (effort) => ({ tool: "claude", model: "claude-opus-5-5", effort });
    const claude = (over = {}) => ({ efforts: ["low", "medium", "high", "xhigh", "max"], args: (m, e) => ["--model", m, ...(e ? ["--effort", e] : [])], takesEffort: async () => true, ...over });
    expect(await plannerProblem(opus("high"), [], claude())).toBeNull();
    expect(await plannerProblem(opus(null), [], {})).toBeNull();
    expect(await plannerProblem(opus("minimal"), [], claude())).toBe("Claude Code has no level minimal (low, medium, high, xhigh, max).");
    expect(await plannerProblem(opus("high"), [], claude({ efforts: undefined, args: (m) => ["--model", m] }))).toBe("This 0rqestra build does not pass a level to Claude Code.");
    expect(await plannerProblem(opus("high"), [], claude({ takesEffort: async () => false }))).toBe("The installed Claude Code does not take --effort. Update it.");
  });

  it("adds arm D and one P arm per planner, runs those by default, and keeps A, B and C as they were", () => {
    expect(parseArgs(argv()).arms).toEqual(["A", "B", "C"]);
    const cfg = parseArgs(argv("--planner", "codex:gpt-6.3-astra:medium,claude:claude-opus-5-5:high"));
    expect(cfg.arms).toEqual(["D", "P1", "P2"]);
    expect(cfg.appRouting).toBe("balanced");
    expect(parseArgs(argv("--planner", "codex:gpt-6.3-astra:medium", "--arms", "B,D,P1,P2")).arms).toEqual(["B", "D", "P1"]);
    expect(() => parseArgs(argv("--app-routing", "cheapest"))).toThrow(/Unknown --app-routing/);
    // Arm D and the P arms use the chosen tools; each P arm locks its own planner.
    expect(armTools(cfg, "P2")).toEqual(cfg.bTools);
    expect(armTools(cfg, "C")).toEqual(["claude"]);
    expect(armOptions(cfg, "B")).toEqual({});
    expect(armOptions(cfg, "D")).toEqual({ appRouting: "balanced" });
    expect(armOptions(cfg, "P2")).toEqual({ appRouting: "balanced", planner: { tool: "claude", model: "claude-opus-5-5", effort: "high" } });
    expect(() => armOptions(cfg, "P3")).toThrow(/no --planner/);
  });

  it("prices each call at its own model, and says when some calls could not be priced", () => {
    expect(estimateCost("gpt-6.3-astra", { inputTokens: 1e6, outputTokens: 1e6 })).toBe(48);
    const call = (tool, model, inputTokens, outputTokens, kind = "worker") => ({ tool, model, kind, inputTokens, cachedInputTokens: 0, outputTokens });
    // Arms B and C: a Claude call without a model ran on the chosen Claude model; Codex's default model is not priced.
    const b = { claudeModel: "claude-opus-5-5", calls: [call("claude", null, 1e6, 0), call("codex", null, 1e6, 0)] };
    expect(toolCost(b, "claude")).toEqual({ low: 4, high: 8, partial: false });
    expect(toolCost(b, "codex")).toBeNull();
    // Arm D/P: the app chose the models; a Claude call on its tool's default model (or on Sonnet) is not priced.
    const d = { appRouting: "balanced", planner: { tool: "codex", model: "gpt-6.3-astra", effort: "high" }, planners: [{ round: 1, tool: "codex", model: "gpt-6.3-astra", effort: "high", escalated: false }],
      claudeModel: "claude-opus-5-5", byTool: { claude: { calls: 3 }, codex: { calls: 1 } },
      calls: [call("codex", "gpt-6.3-astra", 0, 1e6, "planner"), call("claude", "claude-opus-5-5", 0, 1e6), call("claude", "claude-sonnet-5-5", 1e6, 0), call("claude", null, 1e6, 0)], tasks: [], status: "done", why: "" };
    expect(toolCost(d, "claude")).toEqual({ low: 20, high: 20, partial: true });
    const run = summarizeOrqestra("P1", d, { code: 0, ms: 1000, cappedBy: null });
    expect(run).toMatchObject({ armName: "0rqestra, planner gpt-6.3-astra high in Codex", appRouting: "balanced", planners: d.planners, costEstimatedUsd: { low: 60, high: 60, partial: true } });
    expect(summarizeOrqestra("D", { ...d, planner: null }, { code: 0, ms: 1000, cappedBy: null }).armName).toBe("0rqestra, Auto as in the app");
    expect(summarizeOrqestra("B", { ...b, byTool: { claude: {} }, tasks: [] }, { code: 0, ms: 1, cappedBy: null }).armName).toBeUndefined();
    // The report names the arm by its planner and says the estimate is partial.
    const arms = aggregate([{ arm: "P1", ...run, grader: { passed: 1, total: 1 } }]);
    expect(arms.P1).toMatchObject({ name: "0rqestra, planner gpt-6.3-astra high in Codex", plannedBy: ["gpt-6.3-astra high"], costPartial: true });
    expect(summaryLines(arms).join("\n")).toContain("(estimate, some calls not priced)");
  });
});

// Benchmark part 2: a change task starts from starter/ instead of an empty folder.
describe("change tasks (part 2)", () => {
  const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "orq-change-")));
  const write = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
  const fix = (dir) => {
    const file = path.join(dir, "public", "app.js");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("`${left} items left`", '`${left} ${left === 1 ? "item" : "items"} left`'));
  };

  it("asks for a change only when the folder starts with a project", () => {
    const dir = temp();
    write(dir, "SPEC.md", "# Change");
    expect(holdsProject(dir)).toBe(false);
    expect(taskPrompt("# Spec", holdsProject(dir))).toBe(taskPrompt("# Spec"));
    prepareStarter(STARTERS.trivial, dir, false);
    expect(holdsProject(dir)).toBe(true);
    expect(taskPrompt("# Spec", true)).toMatch(/^Make the change specified below in the project in this folder\. The same text is in SPEC\.md\.\n[\s\S]*# Spec$/);
    expect(["package.json", "README.md", "public", "src", "test"].every((f) => fs.existsSync(path.join(dir, f)))).toBe(true);
    expect(fs.existsSync(path.join(dir, "node_modules"))).toBe(false);
    // The trivial and the medium task start from the same project, and each has its spec and its hidden tests.
    for (const spec of ["trivial", "medium"]) {
      expect(parseArgs(["node", "run-all.mjs", "--spec", spec]).spec).toBe(spec);
      expect(STARTERS[spec]).toBe(STARTERS.trivial);
      expect(fs.existsSync(SPECS[spec]) && fs.existsSync(path.join(path.dirname(SPECS[spec]), "..", "grader", "tests", `${spec}.mjs`))).toBe(true);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("times the first change to the project's code, not the packages or the tools' own files", () => {
    const empty = temp();
    write(empty, "SPEC.md", "# Build");
    const build = watchFirstFile(empty, ["SPEC.md"], 60_000);
    write(empty, "package.json", "{}");
    expect(build.stop()).toEqual(expect.any(Number));
    const dir = temp();
    prepareStarter(STARTERS.trivial, dir, false);
    write(dir, "SPEC.md", "# Change");
    const idle = watchFirstFile(dir, ["SPEC.md"], 60_000);
    write(dir, "node_modules/x/index.js", "x");
    write(dir, "package-lock.json", "{}");
    write(dir, ".claude/settings.json", "{}");
    write(dir, "data/list.json", "{}");
    expect(idle.stop()).toBeNull();
    const change = watchFirstFile(dir, ["SPEC.md"], 60_000);
    fix(dir);
    expect(change.stop()).toEqual(expect.any(Number));
    fs.rmSync(empty, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("counts the lines a change task changed, the same with Windows line endings", () => {
    const dir = temp();
    prepareStarter(STARTERS.trivial, dir, false);
    expect(changedLines(STARTERS.trivial, dir)).toEqual({ filesAdded: 0, filesChanged: 0, filesRemoved: 0, added: 0, removed: 0 });
    fix(dir);
    write(dir, "test/count.test.ts", "import { test } from \"node:test\";\n\ntest(\"counts\", () => {});\n");
    write(dir, ".claude/notes.md", "tool notes");
    const readme = path.join(dir, "README.md");
    fs.writeFileSync(readme, fs.readFileSync(readme, "utf8").replace(/\r?\n/g, "\r\n"));
    expect(changedLines(STARTERS.trivial, dir)).toEqual({ filesAdded: 1, filesChanged: 1, filesRemoved: 0, added: 3, removed: 1 });
    const server = fs.readFileSync(path.join(dir, "src", "server.ts"), "utf8").split("\n").filter((l) => l.trim()).length;
    fs.rmSync(path.join(dir, "src", "server.ts"));
    expect(changedLines(STARTERS.trivial, dir)).toMatchObject({ filesRemoved: 1, removed: 1 + server });
    // The report shows the count when the runs have one, and says where the runs started.
    const runs = [1, 2].map((n) => ({ arm: "A", n, wallMs: 60_000, grader: { passed: 7, total: 7 }, checks: { diff: { filesAdded: 0, filesChanged: 1, filesRemoved: 0, added: n, removed: 1 } } }));
    const md = reportMarkdown({ spec: "trivial", runs: 2, date: "2026-12-24T00:00:00Z", machine: { platform: "x", cpu: "y", cores: 1, memoryGb: 1 }, node: "v24", model: "claude-opus-5-5", bTools: ["claude"], caps: { timeMin: 45, tokens: 1, costUsd: 1 }, starter: true }, aggregate(runs), runs);
    expect(md).toContain("| Lines changed in the starter (added + removed) | 3 (2–3) |");
    expect(md).toContain("every run started from `starter/`");
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
