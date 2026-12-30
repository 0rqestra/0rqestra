import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderStatus, type ToolId } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { CostReservations, FIRST_REQUEST_SHARE } from "./request-budget.js";
import { TeamRun, type RunOptions, type TeamAgent, type TeamEvent } from "./runner.js";

// PR 712 review, finding 5: the run's shared budget is reserved before each request. Agents working at once never pass
// a limit together, for the requests the run may make and for what they cost; every request of a run counts (work,
// reviews, the whole job's review); a place that is never used is given back; and the budget is never raised by itself.
// Only fake providers: nothing here reaches a real AI.

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-reserve-")); });
afterEach(() => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* temp */ } });

const APPROVE = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
const isReview = (p: string) => p.includes("Review another agent's work");
const taskOf = (p: string) => /HANDOFF for task ([\w-]+)/.exec(p)?.[1] ?? "?";
const fileOf = (p: string) => /Deliver exactly these files: ([^\s,]+)/.exec(p)?.[1] ?? "x.js";
let version = 0;
const good = (p: string) => (isReview(p) ? APPROVE : `Done.\n<orqestra-file path="${fileOf(p)}">\n// ${fileOf(p)} ${(version += 1)}\nmodule.exports = {};\n</orqestra-file>`);
type Answer = string | { fail: "provider_error" };

// A tool that charges what Orqestra AI would (micro-dollars per request; 0: a subscription). It records when each request
// started and ended, and the most that were under way at once.
class Tool implements ProviderAdapter {
  calls: { review: boolean; task: string; start: number; end: number | null; charged: number }[] = [];
  active = 0;
  maxActive = 0;
  constructor(readonly id: ToolId, public charge = 0, public script: (prompt: string, n: number) => Answer = good, public delay = 15) {}
  async status(): Promise<ProviderStatus> { return { provider: this.id, name: this.id, installed: true, version: "1", signedIn: true, plan: "pro", subscription: true, models: [], limits: [], problem: null } as ProviderStatus; }
  chat(request: ChatRequest) {
    const call = { review: isReview(request.text), task: taskOf(request.text), start: performance.now(), end: null as number | null, charged: 0 };
    this.calls.push(call);
    this.active += 1;
    this.maxActive = Math.max(this.maxActive, this.active);
    const queue = new EventQueue<ChatEvent>();
    const answer = this.script(request.text, this.calls.length);
    let over = false;
    const end = () => { if (over) return false; over = true; this.active -= 1; call.end = performance.now(); return true; };
    setTimeout(() => {
      if (!end()) return;
      if (typeof answer === "string") {
        call.charged = this.charge;
        queue.push({ type: "completed", text: answer, usage: { inputTokens: 100, outputTokens: 10, ...(this.charge ? { chargedMicros: this.charge } : {}) } as never, limits: [] });
      } else queue.push({ type: "failed", reason: answer.fail, message: "It failed.", text: "" });
      queue.end();
    }, this.delay);
    return { events: queue, stop: () => { if (!end()) return; queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
  work(task?: string) { return this.calls.filter((c) => !c.review && (!task || c.task === task)); }
  reviews() { return this.calls.filter((c) => c.review); }
  spent() { return this.calls.reduce((n, c) => n + c.charged, 0); }
}

const ORQESTRA_AI = "conn_orqestraai" as const;
const agent = (id: string, role: string, tool: ToolId): TeamAgent => ({ id, name: id, role, priority: 1, tool, model: null, effort: null });
const devs = (n: number, tool: ToolId) => Array.from({ length: n }, (_, i) => agent(`dev${i + 1}`, "Developer", tool));
const rev = agent("rev", "Reviewer", "claude");
const task = (id: string, more: Record<string, unknown> = {}) => ({ id, title: `Task ${id}`, role: "Developer", goal: `Deliver ${id}.js.`, dependsOn: [] as string[], deliverables: [`${id}.js`], ...more });
const planOf = (tasks: Record<string, unknown>[]) => parsePlan({ goal: "G", tasks }, ["Developer", "Reviewer", "Manager"]);
const many = (n: number, more: Record<string, unknown> = {}) => planOf(Array.from({ length: n }, (_, i) => task(`t${i}`, more)));

function start(plan: ReturnType<typeof planOf>, agents: TeamAgent[], tools: { codex: Tool; claude: Tool; orqestra?: Tool }, more: Partial<RunOptions> = {}) {
  const events: TeamEvent[] = [];
  const adapters = { codex: tools.codex, claude: tools.claude, ...(tools.orqestra ? { connections: { adapter: () => tools.orqestra!, statuses: async () => [], billing: () => "orqestra" as const } } : {}) };
  const run = new TeamRun({ plan, agents, adapters, workspace: dir, cwd: dir, emit: (e) => void events.push(e), ...more });
  const finished = () => events.filter((e): e is Extract<TeamEvent, { type: "run-finished" }> => e.type === "run-finished").at(-1)!;
  const spent = () => tools.codex.spent() + tools.claude.spent() + (tools.orqestra?.spent() ?? 0);
  return { run, events, finished, spent };
}

describe("cost reservations (plain code)", () => {
  it("lets one request use what is left, but a request beside others only when its estimate fits too", () => {
    const c = new CostReservations();
    const limit = { maxMicros: 1_000_000, usedMicros: 900_000 };
    expect(c.room(limit, 200_000)).toBe("go");
    const first = c.take("conn_orqestraai", 200_000);
    expect(c.reserved).toBe(200_000);
    // 0.90 spent and 0.20 held: another 0.20 does not fit beside it, so it waits (the first may cost less).
    expect(c.room(limit, 200_000)).toBe("wait");
    expect(c.settle(first, 50_000)).toBe(50_000);
    expect(c.reserved).toBe(0);
    expect(c.room({ maxMicros: 1_000_000, usedMicros: 1_000_000 }, 0)).toBe("spent");
  });

  it("gives a place back whole when its request is never sent, fails or is stopped, and learns no price from it", async () => {
    const c = new CostReservations();
    const limit = { maxMicros: 100, usedMicros: 0 };
    const hold = c.take("codex", 60);
    expect(c.room(limit, 60)).toBe("wait");
    const woken = c.ended();
    expect(c.settle(hold, null)).toBe(0);
    await woken;
    expect(c.reserved).toBe(0);
    expect(c.room(limit, 60)).toBe("go");
    // Settled twice (released after its answer): counted once.
    expect(c.settle(hold, 60)).toBe(0);
    expect(c.estimate("codex", false, 100)).toBe(0);
  });

  it("estimates from what requests really cost, and holds a first share of the budget on an AI that charges", () => {
    const c = new CostReservations();
    expect(c.estimate("conn_orqestraai", true, 2_000_000)).toBe(2_000_000 / FIRST_REQUEST_SHARE);
    expect(c.estimate("claude", false, 2_000_000)).toBe(0);
    c.settle(c.take("conn_orqestraai", 0), 30_000);
    c.settle(c.take("conn_orqestraai", 0), 70_000);
    expect(c.estimate("conn_orqestraai", true, 2_000_000)).toBe(70_000);
    // An AI that has not answered yet is taken to cost as much as the dearest request so far, until it has.
    expect(c.estimate("claude", false, 2_000_000)).toBe(70_000);
    c.settle(c.take("claude", 70_000), 0);
    expect(c.estimate("claude", false, 2_000_000)).toBe(0);
  });
});

describe("parallel agents near the cost budget", () => {
  it("never pass it on Orqestra AI before any price is known: each request holds its share before it is sent", async () => {
    const share = 2_000_000 / FIRST_REQUEST_SHARE;
    const orqestra = new Tool(ORQESTRA_AI, share, good, 20);
    const tools = { codex: new Tool("codex"), claude: new Tool("claude"), orqestra };
    // 1.80 of 2.00 spent by earlier rounds: room for 0.20 of requests at once, not for eight of them.
    const room = Math.floor(200_000 / share);
    const h = start(many(8), [...devs(8, ORQESTRA_AI), rev], tools, { budget: { maxMicros: 2_000_000, spentMicros: 1_800_000 }, limits: { maxParallel: 8 } });
    await h.run.start();
    expect(room).toBeLessThan(8);
    expect(1_800_000 + h.spent()).toBeLessThanOrEqual(2_000_000);
    expect(orqestra.maxActive).toBeLessThanOrEqual(room);
    expect(orqestra.work().length).toBe(room);
    expect(h.finished().status).toBe("paused");
    expect(h.finished().pause).toMatchObject({ reason: "budget", why: "cost" });
  });

  it("never pass it once the price is known, also when the requests start together", async () => {
    const codex = new Tool("codex", 100_000), claude = new Tool("claude", 0);
    // t0 first (0.10), then six parts at once: 0.30 is left, room for three at 0.10, not six.
    const plan = planOf([task("t0"), ...Array.from({ length: 6 }, (_, i) => task(`p${i}`, { dependsOn: ["t0"] }))]);
    const h = start(plan, [...devs(6, "codex"), rev], { codex, claude }, { budget: { maxMicros: 400_000, spentMicros: 0 }, limits: { maxParallel: 6 } });
    await h.run.start();
    expect(h.spent()).toBeLessThanOrEqual(400_000);
    expect(codex.work()).toHaveLength(4);
    expect(h.finished().pause).toMatchObject({ reason: "budget", why: "cost" });
    expect(h.events.some((e) => e.type === "task" && /cost budget of \$0\.40 for this piece of work is used up \(\$0\.40 spent/.test(String(e.note ?? "")))).toBe(true);
  });

  it("gives the place of a request that failed without an answer back, so the request waiting beside it goes out", async () => {
    // a's first request fails without a charge. 0.94 of 1.00 is spent: b's request (a first share, 0.05) cannot go beside
    // a's held share, so it waits for a's to end, and goes out once a's place is given back (not refused for the budget).
    expect(1_000_000 / FIRST_REQUEST_SHARE).toBe(50_000);
    const orqestra = new Tool(ORQESTRA_AI, 1_000, (p, n) => (n === 1 && !isReview(p) ? { fail: "provider_error" } : good(p)), 40);
    const h = start(planOf([task("a"), task("b")]), [...devs(2, ORQESTRA_AI), rev], { codex: new Tool("codex"), claude: new Tool("claude"), orqestra }, { budget: { maxMicros: 1_000_000, spentMicros: 940_000 }, limits: { maxParallel: 2 } });
    await h.run.start();
    const [first, second] = orqestra.work();
    expect(first!.task).not.toBe(second!.task);
    // The second part's request started only once the first had ended.
    expect(second!.start).toBeGreaterThanOrEqual(first!.end!);
    expect(h.run.statusOf("a")).toBe("done");
    expect(h.run.statusOf("b")).toBe("done");
    expect(h.finished().status).toBe("done");
  });
});

describe("every request of a run counts against the same budget", () => {
  it("counts the reviews' cost, and holds the whole job's review when the work has used the budget up", async () => {
    const codex = new Tool("codex", 100_000), claude = new Tool("claude", 50_000);
    const h = start(planOf([task("a"), task("b", { dependsOn: ["a"] })]), [devs(1, "codex")[0]!, rev], { codex, claude }, { mode: "solo", budget: { maxMicros: 200_000, spentMicros: 0 } });
    await h.run.start();
    // Both parts are built (0.20): the one review of the whole job is never sent past the budget.
    expect(codex.work()).toHaveLength(2);
    expect(claude.reviews()).toHaveLength(0);
    expect(h.finished().pause).toMatchObject({ reason: "budget", why: "cost" });
    // With room for it, the review is sent and its cost counts too.
    fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir);
    const codex2 = new Tool("codex", 100_000), claude2 = new Tool("claude", 50_000);
    const h2 = start(planOf([task("a"), task("b", { dependsOn: ["a"] })]), [devs(1, "codex")[0]!, rev], { codex: codex2, claude: claude2 }, { mode: "solo", budget: { maxMicros: 260_000, spentMicros: 0 } });
    await h2.run.start();
    expect(claude2.reviews()).toHaveLength(1);
    expect(h2.finished().status).toBe("done");
  });

  it("counts reviews against the request limit as well, with agents at once", async () => {
    const codex = new Tool("codex"), claude = new Tool("claude");
    const h = start(many(6), [...devs(3, "codex"), rev, agent("rev2", "Reviewer", "claude")], { codex, claude }, { requestBudget: { mode: "fixed", planned: 7, hardLimit: null }, limits: { maxParallel: 6 } });
    await h.run.start();
    expect(codex.calls.length + claude.calls.length).toBeLessThanOrEqual(7);
    expect(claude.reviews().length).toBeGreaterThan(0);
    expect(h.finished().status).toBe("paused");
  });
});

describe("at the budget the run pauses, keeps its progress, and only the person gives more", () => {
  it("does not raise the cost budget on an automatic resume; a resume the person asks for continues", async () => {
    const codex = new Tool("codex", 100_000), claude = new Tool("claude", 0);
    const h = start(planOf([task("a"), task("b", { dependsOn: ["a"] })]), [devs(1, "codex")[0]!, rev], { codex, claude }, { budget: { maxMicros: 100_000, spentMicros: 0 } });
    await h.run.start();
    expect(h.finished().status).toBe("paused");
    expect(h.finished().pause).toMatchObject({ reason: "budget", why: "cost" });
    const asked = codex.calls.length + claude.calls.length;
    const resumable = h.run.resumable();
    expect(resumable.length).toBeGreaterThan(0);
    // The automatic resume (keepBudget) sends nothing: the budget is still used up.
    await h.run.retry(resumable, [devs(1, "codex")[0]!, rev], undefined, { keepBudget: true });
    expect(codex.calls.length + claude.calls.length).toBe(asked);
    expect(h.finished().pause).toMatchObject({ reason: "budget", why: "cost" });
    // The person approves more: the work goes on from where it was, without doing a again.
    const aWork = codex.work("a").length;
    await h.run.retry(h.run.resumable(), [devs(1, "codex")[0]!, rev]);
    expect(codex.calls.length + claude.calls.length).toBeGreaterThan(asked);
    expect(codex.work("a").length).toBe(aWork);
    expect(h.run.statusOf("a")).toBe("done");
  });
});
