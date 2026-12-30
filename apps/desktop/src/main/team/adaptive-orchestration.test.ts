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
  constructor(readonly id: ProviderId, public script: (prompt: string) => Answer = good) {}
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
    }, 1);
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
