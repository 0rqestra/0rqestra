import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type FailureReason, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { MAX_TECHNICAL_SWITCHES, TeamRun, type RunOptions, type TeamAgent, type TeamEvent } from "./runner.js";
import { isVerified } from "./mission.js";
import { parseAgents } from "./team-service.js";
// @ts-expect-error The window's code is plain JavaScript.
import { applyTeamEvent, newTeamRun } from "../../ui/live-chat.mjs";
// @ts-expect-error The window's code is plain JavaScript.
import { runEndMessage } from "../../ui/calm-run.mjs";

// Recovery, model and provider switches and concurrency under load (PR 712 brief, sections 4 and 7). Several agents
// work at once (4 to 6) on plans of at least eight parts with a diamond, a chain and independent branches, while the
// simulated providers fail in every way the app knows: a provider error, a crash, a timeout, a usage limit, a request
// that never answers and one that is slow but keeps sending signs of life ({ type: "alive" }). Fakes only: every
// request to them is counted, nothing leaves this computer. No randomness and short fixed delays, so a run is the same
// every time.

let dir: string;
let ws: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-stress-")); ws = path.join(dir, "ws"); fs.mkdirSync(ws); });
afterEach(() => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* temp */ } });

// --- The simulated providers ---------------------------------------------------------------------------------------

// fail: the provider reports that reason. silent: no event at all until stopped. thinkFor: started, then a sign of life
// every 15 ms for that long, then the answer (a slow but working AI). quietAfter: alive for that long, then silent.
type Answer = string | { fail: FailureReason; message?: string } | { silent: true } | { thinkFor: number; then: string } | { quietAfter: number };
type Call = { tool: ProviderId; prompt: string; who: string; review: boolean; task: string; model: string | null; at: number; seq: number; n: number };
type Ask = { prompt: string; review: boolean; task: string; who: string; model: string | null; tool: ProviderId; n: number };

const APPROVE = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
const reject = (...problems: string[]) => `<orqestra-review>${JSON.stringify({ approved: false, problems })}</orqestra-review>`;
const isReview = (p: string) => p.includes("Review another agent's work");
const who = (p: string) => /^Your name in the team: (.+?)\.\r?$/m.exec(p)?.[1] ?? "?";
const taskOf = (p: string) => /HANDOFF for task ([\w-]+)/.exec(p)?.[1] ?? "?";
const fileOf = (p: string) => /Deliver exactly these files: ([^\s,]+)/.exec(p)?.[1] ?? "x.js";
const file = (name: string, content: string) => `Done.\n<orqestra-file path="${name}">\n${content}\n</orqestra-file>`;
// Every answer differs, so no retry counts as "changed nothing" (runner.ts unchanged).
let version = 0;
const deliver = (p: string) => file(fileOf(p), `// ${fileOf(p)} v${(version += 1)}\nmodule.exports = {};`);
const good = (a: Ask): Answer => (a.review ? APPROVE : deliver(a.prompt));

// What every simulated provider saw, together: requests in order, and how many ran at once.
class Ledger {
  calls: Call[] = [];
  active = 0;
  maxActive = 0;
  workActive = 0;
  maxWork = 0;
  open(work: boolean) { this.active += 1; this.maxActive = Math.max(this.maxActive, this.active); if (work) { this.workActive += 1; this.maxWork = Math.max(this.maxWork, this.workActive); } }
  close(work: boolean) { this.active -= 1; if (work) this.workActive -= 1; }
  work(task?: string) { return this.calls.filter((c) => !c.review && (!task || c.task === task)); }
  reviews(task?: string) { return this.calls.filter((c) => c.review && (!task || c.task === task)); }
}

class Tool implements ProviderAdapter {
  constructor(readonly id: ProviderId, readonly ledger: Ledger, public script: (a: Ask) => Answer = good, public delay = 10) {}
  async status(): Promise<ProviderStatus> { return { provider: this.id, name: this.id, installed: true, version: "1", signedIn: true, plan: "pro", subscription: true, models: [], limits: [], problem: null } as ProviderStatus; }
  chat(request: ChatRequest) {
    const review = isReview(request.text);
    const task = taskOf(request.text);
    const n = this.ledger.calls.filter((c) => c.task === task && c.review === review).length + 1;
    const call: Call = { tool: this.id, prompt: request.text, who: who(request.text), review, task, model: request.model, at: Date.now(), seq: this.ledger.calls.length + 1, n };
    this.ledger.calls.push(call);
    this.ledger.open(!review);
    const queue = new EventQueue<ChatEvent>();
    let closed = false;
    const close = () => { if (!closed) { closed = true; this.ledger.close(!review); } };
    const answer = this.script({ prompt: request.text, review, task, who: call.who, model: request.model, tool: this.id, n });
    if (typeof answer !== "string" && "silent" in answer) return { events: queue, stop: () => { close(); queue.push({ type: "cancelled", text: "" }); queue.end(); } };
    if (typeof answer !== "string" && ("thinkFor" in answer || "quietAfter" in answer)) {
      queue.push({ type: "started", model: request.model });
      const until = Date.now() + ("thinkFor" in answer ? answer.thinkFor : answer.quietAfter);
      const beat = setInterval(() => {
        if (Date.now() < until) return void queue.push({ type: "alive", activity: "thinking" });
        if ("thinkFor" in answer) { clearInterval(beat); close(); queue.push({ type: "completed", text: answer.then, usage: { inputTokens: 100, outputTokens: 10 } as never, limits: [] }); queue.end(); }
      }, 15);
      return { events: queue, stop: () => { clearInterval(beat); close(); queue.push({ type: "cancelled", text: "" }); queue.end(); } };
    }
    const timer = setTimeout(() => {
      close();
      if (typeof answer === "string") queue.push({ type: "completed", text: answer, usage: { inputTokens: 100, outputTokens: 10 } as never, limits: [] });
      else queue.push({ type: "failed", reason: answer.fail, message: answer.message ?? `It failed (${answer.fail}).`, text: "" });
      queue.end();
    }, this.delay);
    return { events: queue, stop: () => { clearTimeout(timer); close(); queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

// --- Plans and teams -------------------------------------------------------------------------------------------------

const ROLES = ["Developer", "Designer", "Reviewer", "Manager"];
const agent = (id: string, role: string, tool: ProviderId, more: Partial<TeamAgent> = {}): TeamAgent => ({ id, name: id, role, priority: 1, tool, model: null, effort: null, ...more });
const task = (id: string, dependsOn: string[] = [], more: Record<string, unknown> = {}) => ({ id, title: `Part ${id}`, role: "Developer", goal: `Deliver ${id}.js.`, dependsOn, deliverables: [`${id}.js`], ...more });
const planOf = (tasks: Record<string, unknown>[]) => parsePlan({ goal: "G", tasks }, ROLES);
// Eight parts (a plan's most): a diamond (a → b, c → d), a chain (e → f → g) and an independent part (h).
const SHAPE: [string, string[]][] = [["a", []], ["b", ["a"]], ["c", ["a"]], ["d", ["b", "c"]], ["e", []], ["f", ["e"]], ["g", ["f"]], ["h", []]];
const complex = () => planOf(SHAPE.map(([id, deps]) => task(id, deps)));
const IDS = SHAPE.map(([id]) => id);
// Six developers on two providers, and a reviewer on each.
const developers = (n = 6) => Array.from({ length: n }, (_, i) => agent(`Dev ${i + 1}`, "Developer", i % 2 ? "claude" : "codex"));
const reviewers = [agent("Rev codex", "Reviewer", "codex"), agent("Rev claude", "Reviewer", "claude")];
const TEAM = () => [...developers(), ...reviewers];

function harness(plan: ReturnType<typeof planOf>, script: (a: Ask) => Answer = good, more: Partial<RunOptions> = {}, agents: TeamAgent[] = TEAM(), delay = 10) {
  const ledger = new Ledger();
  const tools = { codex: new Tool("codex", ledger, script, delay), claude: new Tool("claude", ledger, script, delay) };
  const events: TeamEvent[] = [];
  const run = new TeamRun({ plan, agents, adapters: tools, workspace: ws, cwd: dir, emit: (e) => void events.push(e), ...more });
  const finished = () => events.filter((e): e is Extract<TeamEvent, { type: "run-finished" }> => e.type === "run-finished").at(-1)!;
  const statuses = () => Object.fromEntries(plan.tasks.map((t) => [t.id, run.statusOf(t.id)]));
  const results = (id: string) => events.filter((e): e is Extract<TeamEvent, { type: "result" }> => e.type === "result" && e.result.taskId === id).map((e) => e.result);
  const switches = (id?: string) => events.filter((e): e is Extract<TeamEvent, { type: "switch" }> => e.type === "switch" && (!id || e.taskId === id));
  const window = () => { let win = newTeamRun("r1", plan) as Record<string, unknown>; for (const e of events) win = applyTeamEvent(win, e); return win; };
  return { run, ledger, tools, events, finished, statuses, results, switches, window };
}
const readWs = (rel: string) => fs.readFileSync(path.join(ws, rel), "utf8");
const exists = (rel: string) => fs.existsSync(path.join(ws, rel));

// --- Tests -----------------------------------------------------------------------------------------------------------

// A run that must finish within deadlineMs, or the test reports where it hangs (instead of a 30 s timeout).
async function within<T>(deadlineMs: number, work: Promise<T>, onLate: () => string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, fail) => { timer = setTimeout(() => fail(new Error(`The run did not end within ${deadlineMs} ms: ${onLate()}`)), deadlineMs); });
  try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
}
const where = (h: ReturnType<typeof harness>) => () => JSON.stringify(h.statuses());

describe("recovery under parallel load: every failure kind in one run", () => {
  it("classifies each failure, keeps valid work, switches the provider where allowed and finishes an 8-part plan with 6 at once", async () => {
    // The first work request of a part fails as planned here; every later one works. The faults are spread over the
    // plan's levels (a, then c, then f, then g), so that two parts never swap agents at the same moment: that case is
    // the deadlock shown below.
    const faults: Record<string, Answer> = {
      a: { fail: "provider_error", message: "Upstream returned 502." },
      c: { fail: "crashed", message: "The CLI crashed." },
      f: { fail: "timeout", message: "The provider's own time limit." },
      g: { silent: true },
    };
    const script = (a: Ask): Answer => {
      if (a.review) return APPROVE;
      // e is slow but alive: it thinks for five times the silence limit and then answers, on its first agent.
      if (a.task === "e") return { thinkFor: 300, then: deliver(a.prompt) };
      if (a.n === 1 && faults[a.task]) return faults[a.task]!;
      return deliver(a.prompt);
    };
    const h = harness(complex(), script, { stallMs: 60, limits: { maxParallel: 6 } });
    await within(10_000, h.run.start(), where(h));
    const end = h.finished();
    expect(end.status).toBe("done");
    expect(Object.values(h.statuses()).every((s) => s === "done")).toBe(true);
    // Every part was written and checked by a review: verified.
    for (const id of IDS) {
      expect(readWs(`${id}.js`)).toContain(`// ${id}.js`);
      expect(isVerified(h.results(id).at(-1)!)).toBe(true);
    }
    expect(end.verification).toMatchObject({ reviewed: IDS.length, unreviewed: 0 });

    // Each technical failure moved the part to another agent on the other provider, without using an attempt.
    for (const id of Object.keys(faults)) {
      const [first, second] = h.ledger.work(id);
      expect(second, `part ${id} was tried again`).toBeDefined();
      expect(second!.tool).not.toBe(first!.tool);
      expect(h.ledger.work(id)).toHaveLength(2);
      expect(h.switches(id)).toHaveLength(1);
    }
    expect(h.switches("g")[0]!.reason).toContain("No output");
    // The slow but working part kept its agent: one request, no switch, never counted against its AI.
    expect(h.ledger.work("e")).toHaveLength(1);
    expect(h.switches("e")).toEqual([]);
    // The real failures are counted against the AI they happened on, the slow request is not: an AI is put last only
    // when two of the faults above hit it.
    for (const [tool, label] of [["codex", "Codex"], ["claude", "Claude Code"]] as const) {
      const failures = Object.keys(faults).filter((id) => h.ledger.work(id)[0]!.tool === tool).length;
      expect(end.summary.includes(`${label} failed 2 times in this run`), label).toBe(failures >= 2);
    }

    // Work that passed is never done again: the parts without a fault were asked once, and each review once.
    for (const id of ["b", "d", "e", "h"]) expect(h.ledger.work(id)).toHaveLength(1);
    for (const id of IDS) expect(h.ledger.reviews(id)).toHaveLength(1);
    // The plan needs 8 work requests and 8 reviews; the four faults add one request each, and nothing else is asked.
    expect(h.ledger.calls).toHaveLength(8 + 8 + 4);
    expect(end.calls).toBe(h.ledger.calls.length);

    // Dependencies held under load: no part started before what it builds on was delivered.
    const firstWork = (id: string) => h.ledger.work(id)[0]!.seq;
    const lastWork = (id: string) => h.ledger.work(id).at(-1)!.seq;
    for (const [id, deps] of SHAPE) for (const dep of deps) expect(firstWork(id), `${id} after ${dep}`).toBeGreaterThan(lastWork(dep));
    // Never more agents at once than allowed.
    expect(h.ledger.maxWork).toBeLessThanOrEqual(6);
    expect(end.parallel!.peakTasks).toBeLessThanOrEqual(6);
  });

  // Found by this suite and fixed in runner.ts: hold() kept the agent a task held while it waited for the stand-in, and
  // standIn() chose a busy agent over a free one. Two parts whose AIs failed at the same moment each waited for the
  // other's agent for ever: the run never ended, every part "queued" and no request running.
  it("two parts whose AIs fail at the same moment swap agents and the run still ends", async () => {
    const script = (a: Ask): Answer => (a.review ? APPROVE : a.n === 1 ? { fail: "provider_error", message: "Upstream returned 502." } : deliver(a.prompt));
    const team = [agent("Dev 1", "Developer", "codex"), agent("Dev 2", "Developer", "claude"), ...reviewers];
    const h = harness(planOf([task("x"), task("y")]), script, { limits: { maxParallel: 2 } }, team);
    try {
      await within(3_000, h.run.start(), where(h));
    } finally { h.run.stop(); }
    expect(h.finished().status).toBe("done");
  });

  // Found by this suite and fixed: a part whose AI failed waited for a busy agent while a free one stood still.
  it("a part whose AI failed continues on a free agent instead of waiting for a busy one", async () => {
    const script = (a: Ask): Answer => {
      if (a.review) return APPROVE;
      if (a.task === "slow") return { thinkFor: 400, then: deliver(a.prompt) };
      return a.n === 1 ? { fail: "provider_error", message: "Upstream returned 502." } : deliver(a.prompt);
    };
    // Dev 1 (Codex) works on a slow part when x fails on Claude (Dev 2); Dev 3, also on Codex, is free.
    const team = [agent("Dev 1", "Developer", "codex"), agent("Dev 2", "Developer", "claude"), agent("Dev 3", "Developer", "codex"), ...reviewers];
    const h = harness(planOf([task("slow"), task("x")]), script, { stallMs: 100, limits: { maxParallel: 3 } }, team);
    await within(5_000, h.run.start(), where(h));
    expect(h.finished().status).toBe("done");
    const [first, retry] = h.ledger.work("x");
    expect(retry!.who).toBe("Dev 3");
    expect(retry!.at - first!.at).toBeLessThan(200);
  });

  it("tells the retry what failed when the same agent tries again (no other agent may take the part)", async () => {
    const script = (a: Ask): Answer => (a.review ? APPROVE : a.task === "b" && a.n === 1 ? { fail: "provider_error", message: "Upstream returned 502 (Bad Gateway)." } : deliver(a.prompt));
    // replaceAgents off: a technical failure is an attempt, and the next attempt is told about it.
    const h = harness(complex(), script, { replaceAgents: false, limits: { maxParallel: 4 } });
    await h.run.start();
    expect(h.finished().status).toBe("done");
    const [first, retry] = h.ledger.work("b");
    expect(retry!.who).toBe(first!.who);
    expect(retry!.prompt).toContain("Upstream returned 502 (Bad Gateway).");
    // The other parts went on beside it, each once.
    for (const id of IDS.filter((x) => x !== "b")) expect(h.ledger.work(id)).toHaveLength(1);
  });
});

describe("no loops without progress", () => {
  // The part that always fails, by kind. The bound: its attempts, the technical switches that use none, and the one
  // extra round of recovery when it is on.
  const kinds: [string, Answer][] = [
    ["provider_error", { fail: "provider_error", message: "Upstream returned 500." }],
    ["crashed", { fail: "crashed", message: "The CLI crashed." }],
    ["timeout", { fail: "timeout", message: "Timed out." }],
    ["silent", { silent: true }],
  ];
  for (const [kind, fault] of kinds) {
    for (const recovery of [false, true]) {
      it(`a part that always fails (${kind}${recovery ? ", with recovery" : ""}) ends the run instead of trying forever`, async () => {
        const script = (a: Ask): Answer => (a.review ? APPROVE : a.task === "b" ? fault : deliver(a.prompt));
        const maxAttempts = 3;
        const h = harness(complex(), script, { stallMs: 40, recovery, limits: { maxParallel: 6, maxAttempts } });
        await h.run.start();
        const end = h.finished();
        const tries = h.ledger.work("b").length;
        expect(tries).toBeGreaterThan(1);
        expect(tries).toBeLessThanOrEqual((maxAttempts + MAX_TECHNICAL_SWITCHES) * (recovery ? 2 : 1));
        // The run ended with the part failed and what builds on it blocked; the rest finished.
        expect(end.status).toBe("failed");
        expect(h.run.statusOf("b")).toBe("failed");
        expect(h.run.statusOf("d")).toBe("blocked");
        for (const id of ["a", "c", "e", "f", "g", "h"]) expect(h.run.statusOf(id), id).toBe("done");
        expect(end.summary).not.toMatch(/Nothing failed/);
        // d never started: nothing was asked for it.
        expect(h.ledger.work("d")).toHaveLength(0);
        expect(exists("d.js")).toBe(false);
        // What finished is kept, and the window says the run is not finished, naming the failed part.
        expect(readWs("a.js")).toContain("// a.js");
        const message = runEndMessage(h.window()) as { tone: string; text: string };
        expect(message.tone).toBe("failed");
        expect(message.text).toContain("Part b");
        expect(message.text).not.toMatch(/Nothing failed/);
      });
    }
  }

  it("a review that always rejects ends after the attempts, with the findings sent each time", async () => {
    const script = (a: Ask): Answer => (a.review ? (a.task === "g" ? reject("It does not export anything.") : APPROVE) : deliver(a.prompt));
    const h = harness(complex(), script, { limits: { maxParallel: 6, maxAttempts: 3 } });
    await h.run.start();
    expect(h.run.statusOf("g")).toBe("failed");
    expect(h.ledger.work("g").length).toBeLessThanOrEqual(3);
    expect(h.ledger.work("g").slice(1).every((c) => c.prompt.includes("It does not export anything."))).toBe(true);
    expect(h.finished().status).toBe("failed");
  });
});

describe("failed, paused, blocked and finished parts at the same time", () => {
  it("shows each part with its own status and never says nothing failed when something did", async () => {
    // Three Developers on Claude and one on Codex ("Zed", started last), and Codex is out of usage: the part Zed gets
    // waits for usage. Part "bad" is rejected by every review, and "after" builds on it. The rest is ordinary work.
    const team = [agent("Dev 1", "Developer", "claude"), agent("Dev 2", "Developer", "claude"), agent("Dev 3", "Developer", "claude"), agent("Zed", "Developer", "codex"), agent("Rev", "Reviewer", "claude")];
    const plan = planOf([task("bad"), task("after", ["bad"]), task("p1"), task("p2"), task("p3", ["p1"]), task("p4", ["p2", "p3"]), task("p5"), task("p6")]);
    const script = (a: Ask): Answer => {
      if (a.tool === "codex") return { fail: "usage_limit", message: "You've hit your usage limit." };
      if (a.review) return a.task === "bad" ? reject("Wrong output.") : APPROVE;
      return deliver(a.prompt);
    };
    const h = harness(plan, script, { limits: { maxParallel: 4, maxAttempts: 2 } }, team);
    await within(10_000, h.run.start(), where(h));
    const end = h.finished();
    const reasons = Object.fromEntries(plan.tasks.map((t) => [t.id, h.events.filter((e): e is Extract<TeamEvent, { type: "task" }> => e.type === "task" && e.taskId === t.id).at(-1)!.reason?.kind ?? null]));
    const held = plan.tasks.filter((t) => reasons[t.id] === "usage_limit").map((t) => t.id);
    // One part waits for usage, one failed, one is blocked by it, and the others are done: all at once.
    expect(held).toHaveLength(1);
    expect(h.run.statusOf(held[0]!)).toBe("blocked");
    expect([h.run.statusOf("bad"), reasons.bad]).toEqual(["failed", expect.not.stringMatching(/limit/)]);
    expect([h.run.statusOf("after"), reasons.after]).toEqual(["blocked", "dependency"]);
    const others = plan.tasks.map((t) => t.id).filter((id) => ![held[0], "bad", "after"].includes(id));
    for (const id of others) expect(h.run.statusOf(id), id).toBe("done");
    // Failed for its own reason, with the usage pause kept beside it.
    expect(end.status).toBe("failed");
    expect(end.pause).toMatchObject({ reason: "usage" });
    expect(end.summary).not.toMatch(/Nothing failed/);
    expect(end.summary).toMatch(/Waiting for usage/);
    expect(end.summary).toMatch(/1 part failed/);
    // Resume continues what usage holds, never the part that failed.
    expect(h.run.resumable()).toContain(held[0]);
    expect(h.run.resumable()).not.toContain("bad");
    // The window shows the same: not finished, the failure named and the waiting part said to continue on Resume.
    const win = h.window() as { status: string; tasks: { id: string; status: string }[] };
    expect(win.status).toBe("failed");
    expect(Object.fromEntries(win.tasks.map((t) => [t.id, t.status]))).toMatchObject({ [held[0]!]: "blocked", bad: "failed", after: "blocked", p4: "done" });
    const message = runEndMessage(win) as { tone: string; text: string };
    expect(message.tone).toBe("failed");
    expect(message.text).toContain("Part bad");
    expect(message.text).not.toMatch(/Nothing failed/);
    expect(message.text).toMatch(/waits for usage to be available again: Resume continues it/);
  });
});

describe("the hard request limit under parallel load", () => {
  for (const hardLimit of [4, 7, 11, 15]) {
    it(`never passes a hard limit of ${hardLimit} with 6 agents at once and failures that need more requests`, async () => {
      const script = (a: Ask): Answer => {
        if (a.review) return a.n === 1 && a.task === "c" ? reject("Not yet.") : APPROVE;
        if (a.n === 1 && ["b", "e"].includes(a.task)) return { fail: "provider_error", message: "Upstream returned 502." };
        if (a.task === "h") return { thinkFor: 60, then: deliver(a.prompt) };
        return deliver(a.prompt);
      };
      const h = harness(complex(), script, { requestBudget: { mode: "adaptive", planned: 2, hardLimit }, limits: { maxParallel: 6 } });
      await h.run.start();
      expect(h.ledger.calls.length).toBeLessThanOrEqual(hardLimit);
      expect(h.finished().calls).toBeLessThanOrEqual(hardLimit);
      expect(h.finished().status).toBe("paused");
      expect(h.finished().pause).toMatchObject({ reason: "budget" });
      // A resume by the app itself opens no new allowance: still no request past the limit.
      await h.run.retry(h.run.resumable(), TEAM(), undefined, { keepBudget: true });
      expect(h.ledger.calls.length).toBeLessThanOrEqual(hardLimit);
    });
  }
});

describe("slow but alive versus really silent, at the same time", () => {
  it("keeps the slow AI on its part and replaces only the silent one; the slow AI is not counted as unreliable", async () => {
    // Every Codex request is slow but alive; the first request of part h never answers.
    const script = (a: Ask): Answer => {
      if (a.review) return APPROVE;
      if (a.task === "h" && a.n === 1) return { silent: true };
      if (a.tool === "codex") return { thinkFor: 200, then: deliver(a.prompt) };
      return deliver(a.prompt);
    };
    const h = harness(complex(), script, { stallMs: 50, limits: { maxParallel: 6 } });
    await h.run.start();
    expect(h.finished().status).toBe("done");
    const slowParts = IDS.filter((id) => id !== "h" && h.ledger.work(id)[0]!.tool === "codex");
    expect(slowParts.length).toBeGreaterThanOrEqual(2);
    // No slow part was switched or asked twice.
    for (const id of slowParts) { expect(h.switches(id), id).toEqual([]); expect(h.ledger.work(id), id).toHaveLength(1); }
    // The silent request was stopped and the part moved on.
    expect(h.switches("h")).toHaveLength(1);
    expect(h.switches("h")[0]!.reason).toContain("No output");
    // Codex was never counted as failing for being slow, and no slow request was even checked: its signs of life count.
    expect(h.finished().summary).not.toMatch(/Codex failed \d+ times/i);
    expect(h.events.some((e) => e.type === "slow" && e.taskId !== "h" && e.checking)).toBe(false);
  });

  it("an AI silent from the start twice is tried last afterwards, an AI slow twice is not", async () => {
    const run = async (quiet: Answer) => {
      fs.rmSync(ws, { recursive: true, force: true }); fs.mkdirSync(ws);
      // The first two Codex work requests misbehave, everything after them works.
      let codexWork = 0;
      const script = (a: Ask): Answer => (a.review ? APPROVE : a.tool === "codex" && (codexWork += 1) <= 2 ? quiet : deliver(a.prompt));
      const h = harness(complex(), script, { stallMs: 40, limits: { maxParallel: 4 } });
      await h.run.start();
      expect(h.finished().status).toBe("done");
      return h.finished().summary;
    };
    expect(await run({ silent: true })).toMatch(/failed 2 times in this run/);
    expect(await run({ quietAfter: 40 })).not.toMatch(/failed 2 times in this run/);
  });
});

describe("a usage limit in the middle of parallel work", () => {
  // Codex runs out of usage at its request for part d, while other parts are in flight, and has usage again after it.
  const outOfUsage = () => {
    const usage = { out: false, hit: false };
    const script = (a: Ask): Answer => {
      if (a.tool === "codex" && !usage.hit && a.task === "d" && !a.review) { usage.hit = true; usage.out = true; }
      if (a.tool === "codex" && usage.out) return { fail: "usage_limit", message: "You've hit your usage limit." };
      return good(a);
    };
    return { usage, script };
  };

  it("pauses without calling anything a failure, keeps what was finished, and resumes without redoing it", async () => {
    const { usage, script } = outOfUsage();
    const h = harness(complex(), script, { limits: { maxParallel: 6 } });
    await within(10_000, h.run.start(), where(h));
    const end = h.finished();
    expect(end.status).toBe("paused");
    expect(end.pause).toMatchObject({ reason: "usage" });
    expect(end.summary).toMatch(/Nothing failed/);
    expect(h.events.some((e) => e.type === "task" && e.status === "failed")).toBe(false);
    // Once Codex's limit came back, nothing more was sent to it: every Codex request after the first refusal is one
    // that was already on its way (at most one per agent at once).
    const refused = h.ledger.calls.filter((c) => c.tool === "codex").findIndex((c) => c.task === "d" && !c.review);
    expect(h.ledger.calls.filter((c) => c.tool === "codex").slice(refused + 1).length).toBeLessThanOrEqual(6);
    const finished = IDS.filter((id) => h.run.statusOf(id) === "done");
    expect(finished.length).toBeGreaterThan(0);
    const asked = Object.fromEntries(finished.map((id) => [id, h.ledger.work(id).length]));
    for (const id of finished) expect(readWs(`${id}.js`)).toContain(`// ${id}.js`);

    usage.out = false;
    await within(10_000, h.run.retry(h.run.resumable(), TEAM()), where(h));
    expect(h.finished().status).toBe("done");
    // What was finished before the pause was not written again.
    for (const id of finished) expect(h.ledger.work(id).length, id).toBe(asked[id]);
  });

  // Found by this suite and fixed: work built on a part whose review was only paused for usage was thrown away
  // ("Built on Part f, which did not pass review") and built again after the resume.
  it("work built on a part whose review was only paused for usage is kept over the resume", async () => {
    const { usage, script } = outOfUsage();
    const h = harness(complex(), script, { limits: { maxParallel: 6 } });
    await within(10_000, h.run.start(), where(h));
    usage.out = false;
    await within(10_000, h.run.retry(h.run.resumable(), TEAM()), where(h));
    expect(h.finished().status).toBe("done");
    // No part's work was asked for twice except d, whose request the limit refused.
    for (const id of IDS.filter((x) => x !== "d")) expect(h.ledger.work(id).length, id).toBe(1);
  });

  // Found by this suite and fixed (Philip's decision 30 Dec): a review refused for usage paused the part at once, even
  // when another reviewer who may do the review was free on an AI with usage.
  it("a review refused for usage goes to another free reviewer with usage", async () => {
    const script = (a: Ask): Answer => (a.review && a.tool === "codex" ? { fail: "usage_limit", message: "You've hit your usage limit." } : good(a));
    // The author is on Claude, so the review goes to the reviewer on Codex first, which is out of usage.
    const team = [agent("Dev 1", "Developer", "claude"), ...reviewers];
    const h = harness(planOf([task("x")]), script, {}, team);
    await within(5_000, h.run.start(), where(h));
    expect(h.run.statusOf("x")).toBe("done");
    // Nothing was built again, and the reviewer who took over saw the same delivery.
    expect(h.ledger.work("x")).toHaveLength(1);
    const reviews = h.ledger.reviews("x");
    expect(reviews.map((r) => r.tool)).toEqual(["codex", "claude"]);
    expect(reviews[1]!.prompt).toContain("// x.js v");
    expect(h.finished().summary).toMatch(/Codex is out of usage; Rev claude reviews Part x instead/);
  });

  it("the reviewer who takes over stays within the request budget", async () => {
    const script = (a: Ask): Answer => (a.review && a.tool === "codex" ? { fail: "usage_limit", message: "You've hit your usage limit." } : good(a));
    // Two requests in all: the work and the refused review. The review on Claude would be a third.
    const h = harness(planOf([task("x")]), script, { requestBudget: { mode: "fixed", planned: 2, hardLimit: null } }, [agent("Dev 1", "Developer", "claude"), ...reviewers]);
    await within(5_000, h.run.start(), where(h));
    expect(h.ledger.calls).toHaveLength(2);
    expect(h.finished().status).not.toBe("done");
    expect(h.ledger.work("x")).toHaveLength(1);
  });

  it("with no other reviewer with usage the review pauses and asks the person to switch", async () => {
    const script = (a: Ask): Answer => (a.review ? { fail: "usage_limit", message: "You've hit your usage limit." } : good(a));
    const h = harness(planOf([task("x")]), script, {}, [agent("Dev 1", "Developer", "claude"), ...reviewers]);
    await within(5_000, h.run.start(), where(h));
    expect(h.run.statusOf("x")).toBe("blocked");
    // Each reviewer's AI was asked once: no loop between the two.
    expect(h.ledger.reviews("x").map((r) => r.tool).sort()).toEqual(["claude", "codex"]);
    expect(h.ledger.work("x")).toHaveLength(1);
  });

  it("a review refused for usage never moves to a metered API by itself", async () => {
    const ledger = new Ledger();
    const script = (a: Ask): Answer => (a.review && a.tool === "codex" ? { fail: "usage_limit", message: "You've hit your usage limit." } : good(a));
    const paid = new Tool("conn_abcdefghijk" as ProviderId, ledger, script);
    const adapters = { codex: new Tool("codex", ledger, script), claude: new Tool("claude", ledger, script), connections: { adapter: () => paid, statuses: async () => [], billing: () => "api" as const } };
    const team = [agent("Dev 1", "Developer", "claude"), agent("Rev codex", "Reviewer", "codex"), agent("Rev paid", "Reviewer", "conn_abcdefghijk" as ProviderId)];
    const events: TeamEvent[] = [];
    const run = new TeamRun({ plan: planOf([task("x")]), agents: team, adapters: adapters as never, workspace: ws, cwd: dir, emit: (e) => void events.push(e) });
    await within(5_000, run.start(), () => JSON.stringify(ledger.calls.map((c) => [c.tool, c.review])));
    expect(ledger.calls.filter((c) => c.tool === ("conn_abcdefghijk" as ProviderId))).toHaveLength(0);
    expect(run.statusOf("x")).toBe("blocked");
    expect(events.some((e) => e.type === "run-finished")).toBe(true);
  });
});

describe("a broken model on a multi-model connection under parallel load", () => {
  const isGatewayReview = (p: string) => /<orqestra-review>/.test(p) && /review/i.test(p.slice(0, 400));
  class Gateway implements ProviderAdapter {
    readonly id = "claude" as const;
    asked: { model: string | null | undefined; review: boolean; at: number }[] = [];
    failedAt: number | null = null;
    active = 0;
    maxActive = 0;
    constructor(private readonly broken: Set<string>) {}
    async status(): Promise<ProviderStatus> { throw new Error("not used"); }
    chat(request: ChatRequest) {
      const review = isGatewayReview(request.text);
      this.asked.push({ model: request.model, review, at: Date.now() });
      this.active += 1;
      this.maxActive = Math.max(this.maxActive, this.active);
      const file = /Deliver exactly these files: ([^\s,]+)/.exec(request.text)?.[1] ?? "x.js";
      const q = new EventQueue<ChatEvent>();
      setTimeout(() => {
        this.active -= 1;
        if (request.model && this.broken.has(request.model)) { this.failedAt ??= Date.now(); q.push({ type: "failed", reason: "provider_error", message: "Upstream returned 502.", text: "" }); }
        else q.push({ type: "completed", text: review ? APPROVE : `Done.\n<orqestra-file path="${file}">\n// ${file} ${(version += 1)}\n</orqestra-file>`, usage: null, limits: [] });
        q.end();
      }, 10);
      return { events: q, stop: () => { q.push({ type: "cancelled", text: "" }); q.end(); } };
    }
  }
  const toolModels = { conn_orqestraai: [{ id: "kimi-k2.6", efforts: [] }, { id: "claude-opus-5-5", efforts: [] }, { id: "claude-sonnet-4-6", efforts: [] }, { id: "gpt-5.5", efforts: [] }] };
  const unused = () => { throw new Error("not used"); };
  const go = async (pinned: boolean) => {
    const gateway = new Gateway(new Set(["kimi-k2.6"]));
    const events: TeamEvent[] = [];
    const agents = parseAgents([
      ...Array.from({ length: 5 }, (_, i) => ({ id: `b${i}`, name: `Builder ${i + 1}`, role: "Developer", priority: 1, tool: "conn_orqestraai", model: "kimi-k2.6", effort: null, ...(pinned ? { modelPinned: true } : {}) })),
      { id: "r", name: "Reviewer", role: "Reviewer", priority: 1, tool: "conn_orqestraai", model: "gpt-5.5", effort: null },
    ]);
    const adapters = { claude: { status: unused, chat: unused } as unknown as ProviderAdapter, codex: { status: unused, chat: unused } as unknown as ProviderAdapter, connections: { adapter: () => gateway, statuses: async () => [] } };
    await new TeamRun({ plan: complex(), agents, adapters, workspace: ws, cwd: dir, emit: (e) => void events.push(e), toolModels, limits: { maxParallel: 5 } }).start();
    return { gateway, end: events.find((e) => e.type === "run-finished") as Extract<TeamEvent, { type: "run-finished" }> };
  };

  it("switches every part off the broken model once it failed, and finishes", async () => {
    const { gateway, end } = await go(false);
    expect(end.status).toBe("done");
    const work = gateway.asked.filter((a) => !a.review);
    // Requests sent before the first failure came back may still go to it; none after.
    expect(work.filter((a) => a.model === "kimi-k2.6" && a.at > gateway.failedAt!)).toEqual([]);
    expect(work.filter((a) => a.model === "kimi-k2.6").length).toBeLessThanOrEqual(5);
    // Eight parts, and at most one extra request for each that was sent to the broken model before it was known.
    expect(work.length).toBeLessThanOrEqual(8 + 5);
  });

  it("keeps a model the person chose, and ends instead of retrying it without end", async () => {
    const { gateway, end } = await go(true);
    expect(end.status).not.toBe("done");
    const work = gateway.asked.filter((a) => !a.review);
    expect(work.every((a) => a.model === "kimi-k2.6")).toBe(true);
    // Each part that started has its attempts, no more.
    expect(work.length).toBeLessThanOrEqual(8 * 3);
    expect(end.summary).toContain("the model you chose");
  });
});

describe("performance: eight parts, six at once", () => {
  it("finishes in reasonable time with exactly the requests the plan needs", async () => {
    const plan = planOf(["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8"].map((id) => task(id)));
    const started = Date.now();
    const h = harness(plan, good, { limits: { maxParallel: 6 }, providerLimits: { codex: 6, claude: 6 } }, TEAM(), 40);
    await h.run.start();
    const ms = Date.now() - started;
    expect(h.finished().status).toBe("done");
    // One request and one review per part, nothing more.
    expect(h.ledger.work()).toHaveLength(8);
    expect(h.ledger.reviews()).toHaveLength(8);
    expect(h.finished().starts!.duplicates).toBe(0);
    // Six worked at once, never more.
    expect(h.ledger.maxWork).toBe(6);
    expect(h.finished().parallel!.peakTasks).toBe(6);
    // One part after another would take 16 requests of 40 ms; in parallel it is two rounds of work and review. The
    // bound is generous so a busy machine does not fail it, and still far below the sequential time plus overhead.
    expect(ms).toBeLessThan(5000);
    const firstRound = h.ledger.work().slice(0, 6);
    expect(Math.max(...firstRound.map((c) => c.at)) - Math.min(...firstRound.map((c) => c.at))).toBeLessThan(200);
  });
});
