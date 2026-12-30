import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import type { RunState } from "./checkpoint.js";
import { directPlan, parsePlan } from "./plan.js";
import { TeamRun, type TeamAgent, type TeamEvent, type RunOptions } from "./runner.js";

// Failure injection for adaptive orchestration: request budgets, usage limits, recovery, resume and stop, with fake
// providers only. The numbers in the test names are the scenarios of docs/adaptiv-orkestrering.md; the scenarios
// that other files already cover are listed there.

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-adaptive-")); });
afterEach(() => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* temp */ } });

type Answer = string | { limit: true; resetsAt?: number };
const APPROVE = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
const reject = (...problems: string[]) => `<orqestra-review>${JSON.stringify({ approved: false, problems })}</orqestra-review>`;
const isReview = (p: string) => p.includes("Review another agent's work");
const taskOf = (p: string) => /HANDOFF for task ([\w-]+)/.exec(p)?.[1] ?? "?";
const fileOf = (p: string) => /Deliver exactly these files: ([^\s,]+)/.exec(p)?.[1] ?? "x.js";
const file = (name: string, content: string) => `Done.\n<orqestra-file path="${name}">\n${content}\n</orqestra-file>`;
let version = 0;
// The order requests were made in, across both providers.
let sequence = 0;
// Every answer differs: an author that resends a rejected version is caught before any review.
const good = (p: string) => (isReview(p) ? APPROVE : file(fileOf(p), `// ${fileOf(p)} ${(version += 1)}\nmodule.exports = {};`));

class Tool implements ProviderAdapter {
  calls: { review: boolean; task: string; at: number; prompt: string }[] = [];
  active = 0;
  maxActive = 0;
  constructor(readonly id: ProviderId, public script: (prompt: string) => Answer = good, public delay = 1) {}
  async status(): Promise<ProviderStatus> { return { provider: this.id, name: this.id, installed: true, version: "1", signedIn: true, plan: "pro", subscription: true, models: [], limits: [], problem: null } as ProviderStatus; }
  chat(request: ChatRequest) {
    this.calls.push({ review: isReview(request.text), task: taskOf(request.text), at: (sequence += 1), prompt: request.text });
    this.active += 1;
    this.maxActive = Math.max(this.maxActive, this.active);
    const queue = new EventQueue<ChatEvent>();
    const answer = this.script(request.text);
    setTimeout(() => {
      this.active -= 1;
      if (typeof answer === "string") queue.push({ type: "completed", text: answer, usage: { inputTokens: 100, outputTokens: 10 } as never, limits: [] });
      else queue.push({ type: "failed", reason: "usage_limit", message: "You've hit your usage limit.", text: "", ...(answer.resetsAt ? { resetsAt: answer.resetsAt } : {}) });
      queue.end();
    }, this.delay);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
  work(id?: string) { return this.calls.filter((c) => !c.review && (!id || c.task === id)); }
}

const agent = (id: string, role: string, tool: ProviderId): TeamAgent => ({ id, name: id, role, priority: 1, tool, model: null, effort: null });
const dev = agent("dev", "Developer", "codex");
const dev2 = agent("dev2", "Developer", "claude");
const rev = agent("rev", "Reviewer", "claude");
const TEAM = [dev, dev2, rev];
const task = (id: string, more: Record<string, unknown> = {}) => ({ id, title: `Task ${id}`, role: "Developer", goal: `Deliver ${id}.js.`, dependsOn: [] as string[], deliverables: [`${id}.js`], ...more });
const planOf = (tasks: Record<string, unknown>[]) => parsePlan({ goal: "G", tasks }, ["Developer", "Reviewer", "Manager"]);
const eight = () => planOf(["a", "b", "c", "d", "e", "f", "g", "h"].map((id) => task(id)));

function start(plan: ReturnType<typeof planOf>, more: Partial<RunOptions> = {}, tools = { codex: new Tool("codex"), claude: new Tool("claude") }, agents = TEAM) {
  const events: TeamEvent[] = [];
  const run = new TeamRun({ plan, agents, adapters: tools, workspace: dir, cwd: dir, emit: (e) => void events.push(e), ...more });
  const finished = () => events.filter((e): e is Extract<TeamEvent, { type: "run-finished" }> => e.type === "run-finished").at(-1)!;
  const statuses = () => plan.tasks.map((t) => run.statusOf(t.id));
  const calls = () => tools.codex.calls.length + tools.claude.calls.length;
  return { run, events, tools, finished, statuses, calls };
}
const everFailed = (events: TeamEvent[]) => events.some((e) => e.type === "task" && e.status === "failed");

describe("the request budget never ends a run as a failure", () => {
  it("1: goes past 25 requests on its own, and reports the checkpoints on the way", async () => {
    const h = start(eight(), { requestBudget: { mode: "adaptive", planned: 10, hardLimit: null } });
    await h.run.start();
    expect(h.finished().status).toBe("done");
    expect(h.calls()).toBeGreaterThanOrEqual(16);
    const budget = h.events.filter((e): e is Extract<TeamEvent, { type: "budget" }> => e.type === "budget");
    expect(budget.some((e) => e.extended)).toBe(true);
    expect(budget.some((e) => e.checkpoint === 75)).toBe(true);
    // The window gets the count with every request, not only at the checkpoints.
    expect(Math.max(...budget.map((e) => e.used))).toBe(h.calls());
    expect(budget.length).toBeGreaterThanOrEqual(h.calls());
  });

  it("2: goes past 100 requests while every segment moves the work forward", async () => {
    // Every task is sent back six times: 14 requests each, 112 in all.
    const rounds = new Map<string, number>();
    const script = (p: string) => {
      if (!isReview(p)) return good(p);
      const n = (rounds.get(taskOf(p)) ?? 0) + 1;
      rounds.set(taskOf(p), n);
      return n <= 6 ? reject(`Round ${n}: not yet.`) : APPROVE;
    };
    const h = start(eight(), { requestBudget: { mode: "adaptive", planned: 25, hardLimit: 200 }, limits: { maxAttempts: 7, maxParallel: 1 } }, { codex: new Tool("codex", script), claude: new Tool("claude", script) });
    await h.run.start();
    expect(h.calls()).toBeGreaterThan(100);
    expect(h.finished().status).toBe("done");
    expect(everFailed(h.events)).toBe(false);
  });

  it("says before the first request how many it expects to need, and warns when the limit is below that", async () => {
    const h = start(eight(), { requestBudget: { mode: "fixed", planned: 5, hardLimit: null } });
    await h.run.start();
    const first = h.events.find((e): e is Extract<TeamEvent, { type: "budget" }> => e.type === "budget")!;
    expect(first).toMatchObject({ used: 0, allowed: 5 });
    // Eight tasks: at least one request and one review each.
    expect(first.estimate).toBeGreaterThanOrEqual(16);
    expect(h.finished().summary).toContain("expected to need about");
  });

  it("3: pauses when a fixed budget runs out during the work, and resumes without doing anything twice", async () => {
    const h = start(planOf(["a", "b", "c", "d"].map((id) => task(id))), { requestBudget: { mode: "fixed", planned: 4, hardLimit: null }, limits: { maxParallel: 2 } });
    await h.run.start();
    expect(h.finished().status).toBe("paused");
    expect(h.finished().pause).toMatchObject({ reason: "budget" });
    expect(everFailed(h.events)).toBe(false);
    for (let i = 0; i < 4 && h.finished().status === "paused"; i += 1) await h.run.retry(h.run.resumable(), TEAM);
    expect(h.finished().status).toBe("done");
    // Each task was written once: a resume goes on from what was delivered.
    for (const id of ["a", "b", "c", "d"]) expect(h.tools.codex.work(id).length + h.tools.claude.work(id).length).toBe(1);
  });

  it("4: pauses when the budget runs out before the review, and only reviews after the resume", async () => {
    const h = start(planOf([task("a")]), { requestBudget: { mode: "fixed", planned: 1, hardLimit: null } });
    await h.run.start();
    expect(h.finished().status).toBe("paused");
    expect(h.calls()).toBe(1);
    await h.run.retry(h.run.resumable(), TEAM);
    expect(h.finished().status).toBe("done");
    expect(h.tools.codex.work().length + h.tools.claude.work().length).toBe(1);
  });

  it("5: never passes the person's hard limit, not even when the app resumes on its own", async () => {
    const h = start(planOf(["a", "b", "c", "d"].map((id) => task(id))), { requestBudget: { mode: "adaptive", planned: 2, hardLimit: 5 } });
    await h.run.start();
    expect(h.finished().status).toBe("paused");
    expect(h.calls()).toBeLessThanOrEqual(5);
    expect(everFailed(h.events)).toBe(false);
    const before = h.calls();
    await h.run.retry(h.run.resumable(), TEAM, undefined, { keepBudget: true });
    expect(h.calls()).toBeLessThanOrEqual(5);
    expect(h.calls()).toBeGreaterThanOrEqual(before);
    expect(h.finished().status).toBe("paused");
  });
});

describe("waiting, usage and slots", () => {
  it("8: a task waiting for another takes no slot, so independent work runs beside the first", async () => {
    const h = start(planOf([task("a"), task("b", { dependsOn: ["a"] }), task("c")]), { limits: { maxParallel: 2 } });
    await h.run.start();
    expect(h.finished().status).toBe("done");
    const order = [...h.tools.codex.calls, ...h.tools.claude.calls].filter((c) => !c.review).sort((x, y) => x.at - y.at).map((c) => c.task);
    expect(order.slice(0, 2).sort()).toEqual(["a", "c"]);
  });

  it("13 and 14: with every AI out of usage it pauses with the reset time, and resumes when usage is back", async () => {
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    const codex = new Tool("codex", () => ({ limit: true, resetsAt }));
    const claude = new Tool("claude", () => ({ limit: true, resetsAt }));
    const h = start(planOf([task("a"), task("b", { dependsOn: ["a"] })]), {}, { codex, claude });
    await h.run.start();
    expect(h.finished().status).toBe("paused");
    expect(h.finished().pause).toMatchObject({ reason: "usage", resetsAt });
    expect(everFailed(h.events)).toBe(false);
    codex.script = good;
    claude.script = good;
    await h.run.retry(h.run.resumable(), TEAM, undefined, { keepBudget: true });
    expect(h.finished().status).toBe("done");
  });
});

describe("recovery, resume and stop", () => {
  const needed = () => planOf([task("a"), task("b", { dependsOn: ["a"] })]);
  const alwaysRejected = (p: string) => (isReview(p) ? reject("Still wrong.") : good(p));

  it("25: a failed task gets one more round, not more, and then fails with its dependents blocked", async () => {
    const codex = new Tool("codex", alwaysRejected), claude = new Tool("claude", alwaysRejected);
    const h = start(needed(), { recovery: true, limits: { maxAttempts: 1 } }, { codex, claude });
    await h.run.start();
    expect(h.statuses()).toEqual(["failed", "blocked"]);
    expect(h.finished().status).toBe("failed");
    // One attempt and its review, then the same once more, and no third round. The dependent may have started once on
    // the delivered files (before the first review), and never again after the rejection.
    expect(codex.work("a").length + claude.work("a").length).toBe(2);
    expect(codex.work("b").length + claude.work("b").length).toBeLessThanOrEqual(1);
  });

  it("26: resumes once; a second resume finds nothing, and a resume during a resume is refused", async () => {
    const h = start(planOf([task("a"), task("b")]), { requestBudget: { mode: "fixed", planned: 2, hardLimit: null }, limits: { maxParallel: 1 } });
    await h.run.start();
    expect(h.finished().status).toBe("paused");
    const first = h.run.retry(h.run.resumable(), TEAM);
    await expect(h.run.retry(["b"], TEAM)).rejects.toThrow(/still working/);
    await first;
    expect(h.finished().status).toBe("done");
    expect(h.run.resumable()).toEqual([]);
  });

  it("27: Stop during a recovery ends the run, with no further request", async () => {
    const script = (p: string): string => {
      if (p.includes("Do not repeat the same approach")) h.run.stop();
      return alwaysRejected(p) as string;
    };
    const codex = new Tool("codex", script), claude = new Tool("claude", script);
    const h = start(needed(), { recovery: true, limits: { maxAttempts: 1 } }, { codex, claude });
    await h.run.start();
    expect(h.finished().status).toBe("stopped");
    const after = h.calls();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.calls()).toBe(after);
    expect(h.statuses()[1]).not.toBe("done");
  });

  it("29: finishing tasks never changes or removes the person's agents, and one agent takes several tasks", async () => {
    const team = [dev, rev];
    const snapshot = structuredClone(team);
    const h = start(planOf([task("a"), task("b"), task("c")]), {}, undefined, team);
    await h.run.start();
    expect(h.finished().status).toBe("done");
    expect(team).toEqual(snapshot);
    expect(h.tools.codex.work()).toHaveLength(3);
  });
});

// A restart forgets nothing about what the run wrote: its own checks at the end still run, also when only reviews were
// left to do.
describe("a resumed run is checked like one that never stopped", () => {
  // The project's tests as the app runs them, failing once when asked to, with a.js named in the output.
  const checksOf = () => {
    const state = { ran: [] as string[], failNext: false };
    const checks = { mode: "local" as const, async run(id: "install" | "typecheck" | "test") {
      state.ran.push(id);
      const bad = id === "test" && state.failNext;
      if (bad) state.failNext = false;
      return { id, ok: !bad, code: bad ? 1 : 0, output: bad ? "not ok 1 - a\n  at /work/app/a.js:1:1" : "", ms: 1, note: bad ? "test: 1 test failed" : `${id} passed` };
    } };
    return { state, checks };
  };
  // Paused after the delivery and before its review (a budget of one request), then restored as after a restart.
  const pausedBeforeReview = async (checks: ReturnType<typeof checksOf>["checks"]) => {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "p", scripts: { test: "node --test" } }));
    fs.writeFileSync(path.join(dir, "a.test.js"), "// the project's tests\n");
    const saved: RunState[] = [];
    const plan = planOf([task("a")]);
    const h = start(plan, { checks, checkpoints: { save: (s) => void saved.push(JSON.parse(JSON.stringify(s))) }, requestBudget: { mode: "fixed", planned: 1, hardLimit: null } });
    await h.run.start();
    expect(h.finished().status).toBe("paused");
    const resume = async () => {
      const events: TeamEvent[] = [];
      const restored = new TeamRun({ plan, agents: TEAM, adapters: h.tools, workspace: dir, cwd: dir, checks, emit: (e) => void events.push(e), restore: saved.at(-1)!, requestBudget: { mode: "adaptive", planned: 20, hardLimit: null } });
      await restored.retry(restored.resumable(), TEAM);
      return { events, finished: events.at(-1) as Extract<TeamEvent, { type: "run-finished" }> };
    };
    return { resume, tools: h.tools };
  };

  it("18: runs the tests, the integration check and the connect check after a restart", async () => {
    fs.writeFileSync(path.join(dir, "index.html"), "<h1>Hi</h1>\n");
    const c = checksOf();
    const { resume } = await pausedBeforeReview(c.checks);
    c.state.ran.length = 0;
    const r = await resume();
    expect(r.finished.status).toBe("done");
    expect(c.state.ran).toContain("test");
    expect(r.finished.verification?.tests).toBe("passed");
    expect(r.finished.integration).toBeDefined();
    // Nothing loads the new file yet: the run says so, as it would have without the restart.
    expect(r.finished.connection?.unconnected).toContain("a.js");
  });

  it("18: runs just the checks when the app closed while they ran", async () => {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "p", scripts: { test: "node --test" } }));
    fs.writeFileSync(path.join(dir, "a.test.js"), "// the project's tests\n");
    const saved: RunState[] = [];
    // The state on disk each time the project's tests run; the last one is the run's own check at its end.
    const atTests: RunState[] = [];
    let tests = 0;
    const checks = { mode: "local" as const, async run(id: "install" | "typecheck" | "test") {
      if (id === "test") { tests += 1; atTests.push(saved.at(-1)!); }
      return { id, ok: true, code: 0, output: "", ms: 1, note: `${id} passed` };
    } };
    const plan = planOf([task("a")]);
    const h = start(plan, { checks, checkpoints: { save: (s) => void saved.push(JSON.parse(JSON.stringify(s))) } });
    await h.run.start();
    expect(h.finished().status).toBe("done");
    const events: TeamEvent[] = [];
    const restore = (state: RunState) => new TeamRun({ plan, agents: TEAM, adapters: h.tools, workspace: dir, cwd: dir, checks, emit: (e) => void events.push(e), restore: state });
    // The run ended: nothing is left of it.
    expect(restore(saved.at(-1)!).checksPending()).toBe(false);
    // Closed while the tests ran: every part is done and only the run's checks are left.
    const restored = restore(atTests.at(-1)!);
    expect(restored.resumable()).toEqual([]);
    expect(restored.checksPending()).toBe(true);
    const requests = h.calls();
    const ran = tests;
    await restored.retry([], TEAM);
    expect(tests).toBe(ran + 1);
    expect(h.calls()).toBe(requests);
    const finished = events.at(-1) as Extract<TeamEvent, { type: "run-finished" }>;
    expect(finished.status).toBe("done");
    expect(finished.verification?.tests).toBe("passed");
    expect(restored.checksPending()).toBe(false);
  });

  it("18: sends a failing test back to the part that wrote the file, also after a restart", async () => {
    const c = checksOf();
    const { resume, tools } = await pausedBeforeReview(c.checks);
    c.state.failNext = true;
    const r = await resume();
    expect(r.events.some((e) => e.type === "task" && e.taskId === "a" && e.status === "working")).toBe(true);
    expect(tools.codex.work("a").length + tools.claude.work("a").length).toBe(2);
    expect(r.finished.status).toBe("done");
    expect(r.finished.verification?.tests).toBe("passed");
  });

  // A whole run whose states on disk are kept as they were each time the project's tests ran: what is left when the
  // app closes right then. "failing" makes every test run fail.
  const closedDuringChecks = async (plan: ReturnType<typeof planOf>, more: Partial<RunOptions> = {}, failing = false, tools?: { codex: Tool; claude: Tool }) => {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "p", scripts: { test: "node --test" } }));
    fs.writeFileSync(path.join(dir, "a.test.js"), "// the project's tests\n");
    const saved: RunState[] = [];
    const atTests: RunState[] = [];
    const checks = { mode: "local" as const, async run(id: "install" | "typecheck" | "test") {
      if (id === "test") atTests.push(saved.at(-1)!);
      const bad = failing && id === "test";
      return { id, ok: !bad, code: bad ? 1 : 0, output: bad ? "not ok 1 - a\n  at /work/app/a.js:1:1" : "", ms: 1, note: bad ? "test: 1 test failed" : `${id} passed` };
    } };
    const checkpoints = { save: (s: RunState) => void saved.push(JSON.parse(JSON.stringify(s))) };
    const h = start(plan, { checks, checkpoints, ...more }, tools);
    await h.run.start();
    const events: TeamEvent[] = [];
    const restore = (state: RunState) => new TeamRun({ plan, agents: TEAM, adapters: h.tools, workspace: dir, cwd: dir, checks, checkpoints, emit: (e) => void events.push(e), restore: state, ...more });
    const authors = () => h.tools.codex.work().length + h.tools.claude.work().length;
    const reviews = () => h.calls() - authors();
    const finished = () => events.at(-1) as Extract<TeamEvent, { type: "run-finished" }>;
    return { h, events, restore, saved, atTests, authors, reviews, finished };
  };

  it("18: an undone run has nothing left to check or write again", async () => {
    const c = await closedDuringChecks(planOf([task("a")]));
    const restored = c.restore(c.atTests.at(-1)!);
    expect(restored.checksPending()).toBe(true);
    restored.undone();
    expect(restored.checksPending()).toBe(false);
    await expect(restored.retry([], TEAM)).rejects.toThrow("Nothing in this run is waiting to continue.");
    // Also after another restart.
    expect(c.restore(c.saved.at(-1)!).checksPending()).toBe(false);
  });

  it("18: solo: delivered parts wait for the one review after a restart, they are not written again", async () => {
    const c = await closedDuringChecks(planOf([task("a"), task("b", { dependsOn: ["a"] })]), { mode: "solo" });
    expect(c.h.finished().status).toBe("done");
    const [authors, reviews] = [c.authors(), c.reviews()];
    const restored = c.restore(c.atTests.at(-1)!);
    expect(restored.resumable()).toEqual([]);
    expect(restored.checksPending()).toBe(true);
    await restored.retry([], TEAM);
    expect([c.authors(), c.reviews()]).toEqual([authors, reviews + 1]);
    expect(c.finished().status).toBe("done");
    expect(["a", "b"].map((id) => restored.statusOf(id))).toEqual(["done", "done"]);
    // The card hears that the delivered parts wait for the review, not that they stopped.
    const waiting = c.events.filter((e) => e.type === "task" && e.status === "reviewing").map((e) => (e as Extract<TeamEvent, { type: "task" }>).taskId);
    expect(new Set(waiting)).toEqual(new Set(["a", "b"]));
  });

  it("18: a resume keeps who approved what and what was checked", async () => {
    const c = await closedDuringChecks(planOf([task("a")]));
    await c.restore(c.atTests.at(-1)!).retry([], TEAM);
    const results = c.events.filter((e): e is Extract<TeamEvent, { type: "result" }> => e.type === "result");
    const checks = results.at(-1)!.result.verification.map((v) => v.check);
    expect(checks).toContain("Review approved by rev");
    expect(checks.some((x) => x.startsWith("Delivery check"))).toBe(true);
    expect(checks).not.toContain("Review");
  });

  it("18: a restart does not give a failing check another round of fixes", async () => {
    const c = await closedDuringChecks(planOf([task("a")]), {}, true);
    // The tests failed, the writer had its round, and the app closed during the tests after it.
    expect(c.atTests).toHaveLength(2);
    const authors = c.authors();
    await c.restore(c.atTests.at(-1)!).retry([], TEAM);
    expect(c.authors()).toBe(authors);
    expect(c.finished().status).toBe(c.h.finished().status);
    expect(c.finished().verification?.tests).toBe("failed");
  });

  // Quitting the app stops its runs (before-quit), and a run can finish stopping before the app is gone.
  it("18: closing the app while the checks run leaves them to be run", async () => {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "p", scripts: { test: "node --test" } }));
    fs.writeFileSync(path.join(dir, "a.test.js"), "// the project's tests\n");
    const saved: RunState[] = [];
    let quit: (() => void) | null = null;
    const checks = { mode: "local" as const, async run(id: "install" | "typecheck" | "test") {
      if (id === "test") quit?.();
      return { id, ok: true, code: 0, output: "", ms: 1, note: `${id} passed` };
    } };
    const plan = planOf([task("a")]);
    const h = start(plan, { checks, checkpoints: { save: (s) => void saved.push(JSON.parse(JSON.stringify(s))) } });
    quit = () => h.run.stop();
    await h.run.start();
    expect(h.finished().status).toBe("stopped");
    const restored = new TeamRun({ plan, agents: TEAM, adapters: h.tools, workspace: dir, cwd: dir, checks, emit: () => {}, restore: saved.at(-1)! });
    expect(restored.checksPending()).toBe(true);
  });

  // A small fix after a failing check at the end needs no new review; the first version's approval is not its own.
  it("18: does not report a fixed version as approved when no one reviewed it", async () => {
    const c = checksOf();
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "p", scripts: { test: "node --test" } }));
    fs.writeFileSync(path.join(dir, "a.test.js"), "// the project's tests\n");
    c.state.failNext = true;
    const h = start(planOf([task("a")]), { checks: c.checks, reviewByRisk: true });
    await h.run.start();
    expect(h.tools.codex.work("a").length + h.tools.claude.work("a").length).toBe(2);
    const reviews = h.calls() - 2;
    const last = h.events.filter((e): e is Extract<TeamEvent, { type: "result" }> => e.type === "result").at(-1)!;
    const approved = last.result.verification.some((v) => v.check.startsWith("Review approved by"));
    expect(approved).toBe(reviews === 2);
  });

  // A run whose state and files are kept as they were on disk the moment a request matched: what is left when the app
  // closes right then.
  const closedAt = async (plan: ReturnType<typeof planOf>, at: (prompt: string) => boolean, answer: (prompt: string) => Answer, more: Partial<RunOptions> = {}, atCheck: () => boolean = () => false) => {
    const saved: RunState[] = [];
    let cut: RunState | null = null;
    let files: [string, string][] = [];
    const checkpoints = { save: (s: RunState) => void saved.push(JSON.parse(JSON.stringify(s))) };
    const close = () => {
      if (cut) return;
      cut = JSON.parse(JSON.stringify(saved.at(-1))) as RunState;
      files = fs.readdirSync(dir).map((f) => [f, fs.readFileSync(path.join(dir, f), "utf8")]);
    };
    const script = (p: string) => {
      if (at(p)) close();
      return answer(p);
    };
    const inner = more.checks;
    if (inner) more = { ...more, checks: { ...inner, run: (...a: Parameters<typeof inner.run>) => { if (atCheck()) close(); return inner.run(...a); } } };
    const h = start(plan, { checkpoints, ...more }, { codex: new Tool("codex", script), claude: new Tool("claude", script) });
    await h.run.start();
    const events: TeamEvent[] = [];
    const resume = async () => {
      for (const [f, content] of files) fs.writeFileSync(path.join(dir, f), content);
      const before = h.calls();
      const restored = new TeamRun({ plan, agents: TEAM, adapters: h.tools, workspace: dir, cwd: dir, checkpoints, emit: (e) => void events.push(e), restore: cut!, ...more });
      await restored.retry(restored.resumable(), TEAM);
      const after = [...h.tools.codex.calls, ...h.tools.claude.calls].sort((x, y) => x.at - y.at).slice(before);
      return { restored, events, after, finished: events.at(-1) as Extract<TeamEvent, { type: "run-finished" }> };
    };
    return { h, resume };
  };

  it("18: a solo part whose review was cut off gets that review again, and its findings reach the author", async () => {
    let phase = "first";
    let rejected = false;
    const c = await closedAt(planOf([task("a"), task("b", { dependsOn: ["a"] })]),
      (p) => phase === "resume" && isReview(p),
      (p) => {
        if (!isReview(p)) return good(p);
        if (phase === "first") return { limit: true };
        // Whichever review is asked first after the restart finds a problem.
        if (phase === "after" && !rejected) { rejected = true; return reject("a.js: returns the wrong value"); }
        return APPROVE;
      }, { mode: "solo" });
    phase = "resume";
    await c.h.run.retry(c.h.run.resumable(), TEAM);
    phase = "after";
    const r = await c.resume();
    expect(r.finished.status).toBe("done");
    // Nothing the reviewer found may be dropped on the way.
    expect(rejected).toBe(true);
    expect(r.after.filter((x) => !x.review && x.prompt.includes("wrong value")).length).toBeGreaterThan(0);
  });

  it("18: tries to connect the new files again when the app closed during the attempt", async () => {
    fs.writeFileSync(path.join(dir, "index.html"), "<h1>Hi</h1>\n");
    const asked = (p: string) => !isReview(p) && p.includes("nothing in the product uses");
    let link = false;
    const c = await closedAt(planOf([task("a")]), asked,
      (p) => (isReview(p) ? APPROVE : asked(p) && link ? `${file("a.js", "// connected")}\n${file("index.html", '<script src="a.js"></script>')}` : good(p)));
    link = true;
    const r = await c.resume();
    expect(r.after.some((x) => asked(x.prompt))).toBe(true);
    expect(r.finished.status).toBe("done");
    expect(r.finished.connection?.unconnected).toEqual([]);
  });

  it("finishes the part that waits for the one review to approve the part it builds on", async () => {
    let phase = "first";
    let rejected = false;
    const script = (p: string): Answer => {
      if (!isReview(p)) return good(p);
      if (phase === "first") return { limit: true };
      if (!rejected) { rejected = true; return reject("a.js: returns the wrong value"); }
      return APPROVE;
    };
    const h = start(planOf([task("a"), task("b", { dependsOn: ["a"] })]), { mode: "solo" }, { codex: new Tool("codex", script), claude: new Tool("claude", script) });
    await h.run.start();
    phase = "resume";
    await h.run.retry(h.run.resumable(), TEAM);
    expect(rejected).toBe(true);
    expect(h.statuses()).toEqual(["done", "done"]);
    expect(h.finished().status).toBe("done");
  });

  it.each([["connects the files", true], ["goes wrong: the approved version is kept", false]])("18: goes on with a connect attempt stopped by quitting the app, and it %s", async (_name, works) => {
    fs.writeFileSync(path.join(dir, "index.html"), "<h1>Hi</h1>\n");
    const asked = (p: string) => !isReview(p) && p.includes("nothing in the product uses");
    const saved: RunState[] = [];
    let quit: (() => void) | null = null;
    let resumed = false;
    let broken = false;
    const script = (p: string): Answer => {
      // The app quits while the author is connecting.
      if (asked(p) && !resumed) { quit!(); return good(p); }
      if (isReview(p)) return APPROVE;
      if (!works) { broken ||= asked(p); return broken ? "I could not." : good(p); }
      return asked(p) ? `${file("a.js", "// connected")}\n${file("index.html", '<script src="a.js"></script>')}` : good(p);
    };
    const plan = planOf([task("a")]);
    const h = start(plan, { checkpoints: { save: (s) => void saved.push(JSON.parse(JSON.stringify(s))) } }, { codex: new Tool("codex", script), claude: new Tool("claude", script) });
    quit = () => h.run.stop();
    await h.run.start();
    expect(h.finished().status).toBe("stopped");
    const approved = fs.readFileSync(path.join(dir, "a.js"), "utf8");
    resumed = true;
    const events: TeamEvent[] = [];
    const restored = new TeamRun({ plan, agents: TEAM, adapters: h.tools, workspace: dir, cwd: dir, emit: (e) => void events.push(e), restore: saved.at(-1)! });
    await restored.retry(restored.resumable(), TEAM);
    expect([...h.tools.codex.calls, ...h.tools.claude.calls].filter((c) => asked(c.prompt)).length).toBeGreaterThan(1);
    const finished = events.at(-1) as Extract<TeamEvent, { type: "run-finished" }>;
    expect([finished.status, restored.statusOf("a")]).toEqual(["done", "done"]);
    if (works) expect(finished.connection?.unconnected).toEqual([]);
    else expect(fs.readFileSync(path.join(dir, "a.js"), "utf8")).toBe(approved);
  });

  it("18: a part sent back by a failing test is still told why after a restart", async () => {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "p", scripts: { test: "node --test" } }));
    fs.writeFileSync(path.join(dir, "a.test.js"), "// the project's tests\n");
    const checks = { mode: "local" as const, async run(id: "install" | "typecheck" | "test") {
      const bad = id === "test" && !fs.readFileSync(path.join(dir, "a.js"), "utf8").includes("fixed");
      return { id, ok: !bad, code: bad ? 1 : 0, output: bad ? `${"ok - another one that passes\n".repeat(40)}not ok 1 - a\n  at /work/app/a.js:1:1` : "", ms: 1, note: bad ? "test: 1 test failed" : `${id} passed` };
    } };
    const told = (p: string) => !isReview(p) && p.includes("not ok 1");
    const c = await closedAt(planOf([task("a")]), told, (p) => (isReview(p) ? APPROVE : told(p) ? file("a.js", "// fixed") : good(p)), { checks });
    const r = await c.resume();
    // Told once: the note about the interruption does not carry the whole output a second time.
    expect(r.after.find((x) => !x.review)!.prompt.split("not ok 1")).toHaveLength(2);
    expect(r.finished.status).toBe("done");
    expect(r.finished.verification?.tests).toBe("passed");
  });

  // The builders are also the only reviewers, and the plan gives the work to the second of them.
  it("18: the one review after a restart is still not done by the builder itself", async () => {
    const both = [{ ...dev, capabilities: ["code", "review"] }, { ...dev2, capabilities: ["code", "review"] }] as TeamAgent[];
    const c = await closedDuringChecks(planOf([task("a", { agent: "dev2" }), task("b", { dependsOn: ["a"], agent: "dev2" })]), { mode: "solo", agents: both });
    const reviewers = (events: TeamEvent[]) => [...new Set(events.flatMap((e) => (e.type === "review" ? [e.reviewerId] : [])))];
    expect(reviewers(c.h.events)).toEqual(["dev"]);
    await c.restore(c.atTests.at(-1)!).retry([], both);
    expect(reviewers(c.events)).toEqual(["dev"]);
  });

  // The author's own check sent its first version back, so no reviewer has read any of it yet.
  it("18: still tells the author what failed, and shows the reviewer everything, when closed during that fix", async () => {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "p", scripts: { test: "node --test" } }));
    // Long enough that only the changed lines of it would be shown.
    const long = (last: string) => ["// DELIVERED-FIRST", ...Array.from({ length: 120 }, (_, i) => `export const v${i} = ${i};`), last].join("\n");
    let tests = 0;
    const checks = { mode: "local" as const, async run(id: "install" | "typecheck" | "test") {
      const bad = id === "test" && (tests += 1) === 1;
      return { id, ok: !bad, code: bad ? 1 : 0, output: bad ? "not ok 1 - a\n  at /work/app/a.test.js:1:1" : "", ms: 1, note: bad ? "test: 1 test failed" : `${id} passed` };
    } };
    const told = (p: string) => !isReview(p) && p.includes("checks fail on your files");
    const c = await closedAt(planOf([task("a", { deliverables: ["a.js", "a.test.js"] })]), told,
      (p) => (isReview(p) ? APPROVE : `${file("a.js", long(told(p) ? "// fixed" : "// broken"))}\n${file("a.test.js", told(p) ? "// fixed" : "// broken")}`), { checks });
    const r = await c.resume();
    expect(r.after.some((x) => told(x.prompt))).toBe(true);
    expect(r.after.find((x) => x.review)!.prompt).toContain("DELIVERED-FIRST");
    expect(r.finished.status).toBe("done");
  });

  it("27: stopping during the one review of the whole job ends the run as stopped, and a resume asks it again", async () => {
    let stop: (() => void) | null = null;
    let asked = 0;
    const script = (p: string) => { if (isReview(p) && taskOf(p) === "whole-job" && (asked += 1) === 1) stop!(); return good(p); };
    const h = start(planOf([task("a")]), { mode: "solo" }, { codex: new Tool("codex", script), claude: new Tool("claude", script) });
    stop = () => h.run.stop();
    await h.run.start();
    expect(h.finished().status).toBe("stopped");
    expect(h.run.checksPending()).toBe(true);
    await h.run.retry([], TEAM);
    expect(asked).toBe(2);
    expect([h.finished().status, ...h.statuses()]).toEqual(["done", "done"]);
  });

  it("27: a resume after stopping during the run's checks runs them again", async () => {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "p", scripts: { test: "node --test" } }));
    fs.writeFileSync(path.join(dir, "a.test.js"), "// the project's tests\n");
    let stop: (() => void) | null = null;
    let tests = 0;
    const checks = { mode: "local" as const, async run(id: "install" | "typecheck" | "test") {
      if (id === "test" && (tests += 1) === 1) stop!();
      return { id, ok: true, code: 0, output: "", ms: 1, note: `${id} passed` };
    } };
    const h = start(planOf([task("a")]), { checks });
    stop = () => h.run.stop();
    await h.run.start();
    expect(h.finished().status).toBe("stopped");
    await h.run.retry([], TEAM);
    expect(tests).toBe(2);
    expect(h.finished().status).toBe("done");
  });

  it("27: undoing a run stopped during a connect attempt leaves nothing of the attempt to put back", async () => {
    fs.writeFileSync(path.join(dir, "index.html"), "<h1>Hi</h1>\n");
    const asked = (p: string) => !isReview(p) && p.includes("nothing in the product uses");
    let stop: (() => void) | null = null;
    let undone = false;
    const script = (p: string): Answer => {
      if (asked(p) && !undone) { stop!(); return good(p); }
      return isReview(p) ? APPROVE : undone ? "I could not." : good(p);
    };
    const h = start(planOf([task("a")]), {}, { codex: new Tool("codex", script), claude: new Tool("claude", script) });
    stop = () => h.run.stop();
    await h.run.start();
    // What Undo does to the folder and then to the run.
    fs.rmSync(path.join(dir, "a.js"));
    h.run.undone();
    undone = true;
    await h.run.retry(h.run.resumable().length ? h.run.resumable() : ["a"], TEAM);
    expect(fs.existsSync(path.join(dir, "a.js"))).toBe(false);
  });

  // The author may let the files stand; that attempt is as much made as any other.
  it("18: does not ask to connect again after an attempt that passed, when closed during the checks", async () => {
    fs.writeFileSync(path.join(dir, "index.html"), "<h1>Hi</h1>\n");
    const same = (p: string) => (isReview(p) ? APPROVE : file("a.js", "// the same"));
    const c = await closedDuringChecks(planOf([task("a")]), {}, false, { codex: new Tool("codex", same), claude: new Tool("claude", same) });
    const asks = () => [...c.h.tools.codex.calls, ...c.h.tools.claude.calls].filter((x) => !x.review && x.prompt.includes("nothing in the product uses")).length;
    expect(asks()).toBe(1);
    await c.restore(c.atTests.at(-1)!).retry([], TEAM);
    expect(asks()).toBe(1);
  });

  it("18: keeps the approved version when the app closed while a connect attempt was reviewed, and it then fails", async () => {
    fs.writeFileSync(path.join(dir, "index.html"), "<h1>Hi</h1>\n");
    const asked = (p: string) => !isReview(p) && p.includes("nothing in the product uses");
    let attempted = false;
    let restarted = false;
    const c = await closedAt(planOf([task("a")]), (p) => attempted && isReview(p), (p) => {
      if (isReview(p)) return restarted ? reject("Broken page") : APPROVE;
      if (asked(p)) { attempted = true; return `${file("a.js", "// connected")}\n${file("index.html", '<script src="a.js"></script>')}`; }
      return restarted ? "I could not." : good(p);
    });
    restarted = true;
    const r = await c.resume();
    expect([r.finished.status, r.restored.statusOf("a")]).toEqual(["done", "done"]);
    expect(fs.readFileSync(path.join(dir, "index.html"), "utf8")).toBe("<h1>Hi</h1>\n");
    expect(fs.readFileSync(path.join(dir, "a.js"), "utf8")).not.toContain("connected");
  });

  it("18: keeps the approved version when the app closed during the connect attempt's own check, and it then fails", async () => {
    fs.writeFileSync(path.join(dir, "index.html"), "<h1>Hi</h1>\n");
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "p", scripts: { typecheck: "tsc --noEmit" } }));
    const checks = { mode: "local" as const, async run(id: "install" | "typecheck" | "test") {
      return { id, ok: true, code: 0, output: "", ms: 1, note: `${id} passed` };
    } };
    const asked = (p: string) => !isReview(p) && p.includes("nothing in the product uses");
    let attempted = false;
    let restarted = false;
    const c = await closedAt(planOf([task("a")]), () => false, (p) => {
      if (isReview(p)) return restarted ? reject("Broken page") : APPROVE;
      if (asked(p)) { attempted = true; return `${file("a.js", "// connected")}\n${file("index.html", '<script src="a.js"></script>')}`; }
      return restarted ? "I could not." : good(p);
    }, { checks }, () => attempted);
    restarted = true;
    const r = await c.resume();
    expect([r.finished.status, r.restored.statusOf("a")]).toEqual(["done", "done"]);
    expect(fs.readFileSync(path.join(dir, "index.html"), "utf8")).toBe("<h1>Hi</h1>\n");
    expect(fs.readFileSync(path.join(dir, "a.js"), "utf8")).not.toContain("connected");
  });

  it("18: gives a restarted fix the version that was written, not an earlier partial answer", async () => {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "p", scripts: { typecheck: "tsc --noEmit" } }));
    const checks = { mode: "local" as const, async run(id: "install" | "typecheck" | "test") {
      const bad = id === "typecheck" && !fs.readFileSync(path.join(dir, "b.ts"), "utf8").includes("= 3");
      return { id, ok: !bad, code: bad ? 1 : 0, output: bad ? "b.ts(1,14): error TS2322: wrong" : "", ms: 1, note: bad ? "typecheck: 1 error" : `${id} passed` };
    } };
    let asked = 0;
    const c = await closedAt(planOf([task("a", { deliverables: ["a.ts", "b.ts"] })]), (p) => !isReview(p) && p.includes("checks fail on your files"), (p) => {
      if (isReview(p)) return APPROVE;
      asked += 1;
      // Only one of the two files, then both, then the fix of the one with the type error.
      if (asked === 1) return file("a.ts", "export const a = 'FIRST';");
      if (asked === 2) return `${file("a.ts", "export const a = 'SECOND';")}\n${file("b.ts", "export const b = 2;")}`;
      // Asked for the file it left out, it sends that one.
      return p.includes("a.ts is missing") ? file("a.ts", "export const a = 'SECOND';") : file("b.ts", "export const b = 3;");
    }, { checks });
    const r = await c.resume();
    expect(r.after.find((x) => !x.review)!.prompt).not.toContain("'FIRST'");
    expect(r.events.some((e) => e.type === "task" && /changed after/.test(e.note ?? ""))).toBe(false);
    expect(r.finished.status).toBe("done");
  });

  it("18: a run saved before its end was recorded is taken as finished", async () => {
    const c = await closedDuringChecks(planOf([task("a")]));
    const old = { ...c.saved.at(-1)! };
    delete old.ended;
    expect(c.restore(old).checksPending()).toBe(false);
  });
});

// What an answer delivered but could not write yet (a conflict beside it, an answer cut off) is kept through a pause.
describe("files kept while a run waits", () => {
  const later = () => ({ limit: true as const, resetsAt: Math.floor(Date.now() / 1000) + 3600 });
  const read = (name: string) => fs.readFileSync(path.join(dir, name), "utf8");
  // The first answer changes a.txt, which the person edits meanwhile, and adds b.txt; then the AI runs out of usage.
  const conflicting = () => {
    fs.writeFileSync(path.join(dir, "a.txt"), "old\n");
    let n = 0;
    return { codex: new Tool("codex", (p) => {
      if (isReview(p)) return APPROVE;
      n += 1;
      if (n === 1) { fs.writeFileSync(path.join(dir, "a.txt"), "edited by the person\n"); return `${file("a.txt", "agent line")}\n${file("b.txt", "the second file")}`; }
      if (n === 2) return later();
      return file("a.txt", "edited by the person\nagent line");
    }), claude: new Tool("claude") };
  };
  const solo = directPlan("Add a line and a second file", dev);

  it("writes the files a conflict did not touch when the run resumes", async () => {
    const h = start(solo, {}, conflicting(), [dev, rev]);
    await h.run.start();
    await h.run.retry(h.run.resumable(), [dev, rev]);
    expect(h.finished().status).toBe("done");
    expect(read("a.txt")).toContain("edited by the person");
    expect(read("b.txt")).toContain("the second file");
  });

  it("keeps them over a restart", async () => {
    const saved: RunState[] = [];
    const tools = conflicting();
    const h = start(solo, { checkpoints: { save: (s) => void saved.push(JSON.parse(JSON.stringify(s))) } }, tools, [dev, rev]);
    await h.run.start();
    const events: TeamEvent[] = [];
    const restored = new TeamRun({ plan: solo, agents: [dev, rev], adapters: tools, workspace: dir, cwd: dir, emit: (e) => void events.push(e), restore: saved.at(-1)! });
    await restored.retry(restored.resumable(), [dev, rev]);
    expect(restored.statusOf("t1")).toBe("done");
    expect(read("b.txt")).toContain("the second file");
  });

  it("never writes a kept file over one the person created while the run waited", async () => {
    const saved: RunState[] = [];
    const tools = conflicting();
    const h = start(solo, { checkpoints: { save: (s) => void saved.push(JSON.parse(JSON.stringify(s))) } }, tools, [dev, rev]);
    await h.run.start();
    fs.writeFileSync(path.join(dir, "b.txt"), "created meanwhile\n");
    const restored = new TeamRun({ plan: solo, agents: [dev, rev], adapters: tools, workspace: dir, cwd: dir, emit: () => {}, restore: saved.at(-1)! });
    await restored.retry(restored.resumable(), [dev, rev]);
    expect(read("b.txt")).toBe("created meanwhile\n");
  });

  it("keeps the files of a cut-off answer through a usage pause", async () => {
    let n = 0;
    const tools = { codex: new Tool("codex", (p) => {
      if (isReview(p)) return APPROVE;
      n += 1;
      if (n === 1) return file("x.js", "module.exports = 1;");
      return n === 2 ? later() : file("y.js", "module.exports = 2;");
    }), claude: new Tool("claude") };
    const h = start(planOf([task("a", { deliverables: ["x.js", "y.js"] })]), {}, tools, [dev, rev]);
    await h.run.start();
    await h.run.retry(h.run.resumable(), [dev, rev]);
    expect(h.finished().status).toBe("done");
    expect(read("x.js")).toContain("module.exports = 1;");
    expect(read("y.js")).toContain("module.exports = 2;");
  });
});

// PR 712 review: what the budget, a pause and a resume must never do, also with several agents at once.
describe("budget, pause and resume under load", () => {
  const many = (n: number) => planOf(Array.from({ length: n }, (_, i) => task(`t${i}`)));

  it("parallel agents near the hard limit never pass it: each request has its place before it starts", async () => {
    for (const hardLimit of [3, 5, 7]) {
      fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir);
      const tools = { codex: new Tool("codex", good, 15), claude: new Tool("claude", good, 15) };
      // A shared project's documents are read again before each request: the requests wait there at the same time.
      const shared = { sharedContext: () => ({ resources: [{ document: { kind: "doc" } }] }) as never, refreshSharedContext: () => new Promise<null>((r) => setTimeout(() => r(null), 10)), playbook: { version: 1, rules: [] } };
      const h = start(many(8), { requestBudget: { mode: "until_done", planned: 2, hardLimit }, limits: { maxParallel: 6 }, ...shared }, tools, [dev, dev2, agent("dev3", "Developer", "codex"), rev]);
      await h.run.start();
      expect(h.calls()).toBeLessThanOrEqual(hardLimit);
      expect(h.finished().status).toBe("paused");
    }
  });

  it("a run with a task that really failed and a task the budget holds is failed, and never says nothing failed", async () => {
    const codex = new Tool("codex", (p) => (isReview(p) ? reject("Wrong.") : good(p))), claude = new Tool("claude", (p) => (isReview(p) && taskOf(p) === "a" ? reject("Wrong.") : good(p)));
    const h = start(planOf([task("a"), task("b"), task("c")]), { requestBudget: { mode: "fixed", planned: 3, hardLimit: null }, limits: { maxAttempts: 1, maxParallel: 1 } }, { codex, claude }, [dev, rev]);
    await h.run.start();
    const end = h.finished();
    expect(end.status).toBe("failed");
    expect(end.summary).not.toMatch(/Nothing failed/);
    expect(end.summary).toMatch(/budget/i);
    // The parts the budget holds can still be continued, beside the one that failed.
    expect(end.pause).toMatchObject({ reason: "budget" });
    expect(h.run.resumable().length).toBeGreaterThan(0);
    expect(h.run.resumable()).not.toContain("a");
    expect(h.run.statusOf("a")).toBe("failed");
  });

  it("only a run held by nothing but the budget says nothing failed", async () => {
    const h = start(many(3), { requestBudget: { mode: "fixed", planned: 2, hardLimit: null }, limits: { maxParallel: 1 } });
    await h.run.start();
    expect(h.finished().status).toBe("paused");
    expect(h.finished().summary).toMatch(/Nothing failed/);
  });

  it("resumes after the window went away while the app kept running, without doing finished work again", async () => {
    const tools = { codex: new Tool("codex", good, 40), claude: new Tool("claude", good, 40) };
    const h = start(planOf([task("a"), task("b", { dependsOn: ["a"] }), task("c", { dependsOn: ["b"] })]), { limits: { maxParallel: 1 } }, tools);
    const running = h.run.start();
    // a is written and reviewed, then the page goes away (team-service stopAll) while b works.
    while (h.run.statusOf("b") !== "working") await new Promise((r) => setTimeout(r, 5));
    h.run.stop({ resumable: true });
    await running;
    expect(h.finished().status).toBe("stopped");
    expect(h.run.resumable()).toEqual(["b", "c"]);
    const aWork = tools.codex.work("a").length + tools.claude.work("a").length;
    await h.run.retry(h.run.resumable(), TEAM, undefined, { keepBudget: true });
    expect(h.finished().status).toBe("done");
    expect(tools.codex.work("a").length + tools.claude.work("a").length).toBe(aWork);
  });

  it("a Stop the person pressed is not resumed: Continue plans what is left instead", async () => {
    const tools = { codex: new Tool("codex", good, 40), claude: new Tool("claude", good, 40) };
    const h = start(planOf([task("a"), task("b", { dependsOn: ["a"] })]), { limits: { maxParallel: 1 } }, tools);
    const running = h.run.start();
    while (h.run.statusOf("b") !== "working") await new Promise((r) => setTimeout(r, 5));
    h.run.stop();
    await running;
    expect(h.run.resumable()).toEqual([]);
  });
});
