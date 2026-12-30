// PR 712 review, finding 6: a run survives a reload of the window, a restart of the app, a crash, a usage limit and a
// Stop, without asking an AI twice for finished work, without writing a file twice and without passing its budget.
// The person's own Stop stays a Stop (Continue plans what is left); only what the app stopped is resumed.
// Scripted fakes only (no real Claude Code or Codex).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { CheckpointStore, type RunState } from "./checkpoint.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type RunOptions, type TeamAgent, type TeamEvent } from "./runner.js";
import { TeamService } from "./team-service.js";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-resume-")); });
afterEach(() => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* temp */ } });

// hang: the request never answers; only stopping it ends it (a request in flight when the app stops or crashes).
type Answer = string | { limit: true } | { hang: true };
const APPROVE = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
const reject = (...problems: string[]) => `<orqestra-review>${JSON.stringify({ approved: false, problems })}</orqestra-review>`;
const isReview = (p: string) => p.includes("Review another agent's work");
const taskOf = (p: string) => /HANDOFF for task ([\w-]+)/.exec(p)?.[1] ?? "?";
const fileOf = (p: string) => /Deliver exactly these files: ([^\s,]+)/.exec(p)?.[1] ?? "x.js";
const file = (name: string, content: string) => `Done.\n<orqestra-file path="${name}">\n${content}\n</orqestra-file>`;
let version = 0;
const good = (p: string): Answer => (isReview(p) ? APPROVE : file(fileOf(p), `// ${fileOf(p)} ${(version += 1)}\nmodule.exports = {};`));

class Tool implements ProviderAdapter {
  calls: { review: boolean; task: string }[] = [];
  open = 0;
  constructor(readonly id: ProviderId, public script: (prompt: string) => Answer = good, public delay = 1) {}
  async status(): Promise<ProviderStatus> { return { provider: this.id, name: this.id, installed: true, version: "1", signedIn: true, plan: "pro", subscription: true, models: [], limits: [], problem: null } as ProviderStatus; }
  chat(request: ChatRequest) {
    this.calls.push({ review: isReview(request.text), task: taskOf(request.text) });
    const queue = new EventQueue<ChatEvent>();
    const answer = this.script(request.text);
    this.open += 1;
    let over = false;
    const end = () => { if (!over) { over = true; this.open -= 1; } };
    if (typeof answer !== "string" && "hang" in answer) return { events: queue, stop: () => { end(); queue.push({ type: "cancelled", text: "" }); queue.end(); } };
    setTimeout(() => {
      if (over) return;
      end();
      if (typeof answer === "string") queue.push({ type: "completed", text: answer, usage: { inputTokens: 100, outputTokens: 10 } as never, limits: [] });
      else queue.push({ type: "failed", reason: "usage_limit", message: "You've hit your usage limit.", text: "" });
      queue.end();
    }, this.delay);
    return { events: queue, stop: () => { end(); queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
  work(id?: string) { return this.calls.filter((c) => !c.review && (!id || c.task === id)); }
  reviews(id?: string) { return this.calls.filter((c) => c.review && (!id || c.task === id)); }
}

const agent = (id: string, role: string, tool: ProviderId): TeamAgent => ({ id, name: id, role, priority: 1, tool, model: null, effort: null });
const dev = agent("dev", "Developer", "codex");
const rev = agent("rev", "Reviewer", "claude");
const TEAM = [dev, rev];
const task = (id: string, more: Record<string, unknown> = {}) => ({ id, title: `Task ${id}`, role: "Developer", goal: `Deliver ${id}.js.`, dependsOn: [] as string[], deliverables: [`${id}.js`], ...more });
const planOf = (tasks: Record<string, unknown>[]) => parsePlan({ goal: "G", tasks }, ["Developer", "Reviewer", "Manager"]);
const chain = () => planOf([task("a"), task("b", { dependsOn: ["a"] }), task("c", { dependsOn: ["b"] })]);
const until = async (ok: () => boolean) => { for (let i = 0; i < 400 && !ok(); i += 1) await new Promise((r) => setTimeout(r, 5)); expect(ok()).toBe(true); };

// One app session: the run, what it saved (the checkpoint on disk, as each save left it) and every file write.
function session(plan: ReturnType<typeof planOf>, tools: { codex: Tool; claude: Tool }, more: Partial<RunOptions> = {}, shared: { saved: RunState[]; writes: string[] } = { saved: [], writes: [] }) {
  const events: TeamEvent[] = [];
  const run = new TeamRun({
    plan, agents: TEAM, adapters: tools, workspace: dir, cwd: dir, emit: (e) => void events.push(e),
    checkpoints: { save: (s) => void shared.saved.push(JSON.parse(JSON.stringify(s)) as RunState) },
    snapshot: { before: (paths) => void shared.writes.push(...paths.map((p) => p.toLowerCase())) },
    ...more,
  });
  const finished = () => events.filter((e): e is Extract<TeamEvent, { type: "run-finished" }> => e.type === "run-finished").at(-1);
  // The app restarts: a new run rebuilt from what was on disk, with the same providers and the same record of writes.
  const restart = (state: RunState = shared.saved.at(-1)!, extra: Partial<RunOptions> = {}) => session(plan, tools, { ...more, ...extra, restore: JSON.parse(JSON.stringify(state)) as RunState }, shared);
  return { run, events, finished, saved: shared.saved, writes: shared.writes, restart };
}
const calls = (tools: { codex: Tool; claude: Tool }) => tools.codex.calls.length + tools.claude.calls.length;
const writesOf = (writes: string[], name: string) => writes.filter((p) => p === name).length;
const workOn = (tools: { codex: Tool; claude: Tool }, id: string) => tools.codex.work(id).length + tools.claude.work(id).length;

describe("resume after the window reloaded, while the app kept running", () => {
  it("continues the part that was working and what waited for it; finished work is neither asked for nor written again", async () => {
    let hold = true;
    const codex = new Tool("codex", (p) => (hold && taskOf(p) === "b" ? { hang: true } : good(p)));
    const tools = { codex, claude: new Tool("claude") };
    const s = session(chain(), tools, { limits: { maxParallel: 1 } });
    const running = s.run.start();
    await until(() => codex.work("b").length === 1);
    s.run.stop({ resumable: true });
    await running;
    expect(s.finished()?.status).toBe("stopped");
    expect(s.run.resumable()).toEqual(["b", "c"]);
    // The cut-off answer was never written.
    expect(writesOf(s.writes, "b.js")).toBe(0);
    hold = false;
    await s.run.retry(s.run.resumable(), TEAM, undefined, { keepBudget: true });
    expect(s.finished()?.status).toBe("done");
    expect(workOn(tools, "a")).toBe(1);
    expect(["a.js", "b.js", "c.js"].map((f) => writesOf(s.writes, f))).toEqual([1, 1, 1]);
  });

  it("a part stopped during its review is only reviewed on resume: not worked on or written again", async () => {
    let hold = true;
    const claude = new Tool("claude", (p) => (hold && isReview(p) && taskOf(p) === "b" ? { hang: true } : good(p)));
    const tools = { codex: new Tool("codex"), claude };
    const s = session(chain(), tools, { limits: { maxParallel: 1 } });
    const running = s.run.start();
    await until(() => claude.reviews("b").length === 1);
    s.run.stop({ resumable: true });
    await running;
    expect(s.run.resumable()).toEqual(["b", "c"]);
    hold = false;
    await s.run.retry(s.run.resumable(), TEAM, undefined, { keepBudget: true });
    expect(s.finished()?.status).toBe("done");
    expect(workOn(tools, "b")).toBe(1);
    expect(writesOf(s.writes, "b.js")).toBe(1);
    expect(claude.reviews("b")).toHaveLength(2);
  });

  it("a Stop the person presses after such a resume is a Stop: nothing is resumed on its own", async () => {
    let hold = true;
    const codex = new Tool("codex", (p) => (hold && ["b", "c"].includes(taskOf(p)) ? { hang: true } : good(p)));
    const tools = { codex, claude: new Tool("claude") };
    const s = session(chain(), tools, { limits: { maxParallel: 1 } });
    const running = s.run.start();
    await until(() => codex.work("b").length === 1);
    s.run.stop({ resumable: true });
    await running;
    hold = false;
    codex.script = (p) => (taskOf(p) === "c" ? { hang: true } : good(p));
    const again = s.run.retry(s.run.resumable(), TEAM, undefined, { keepBudget: true });
    await until(() => codex.work("c").length === 1);
    s.run.stop();
    await again;
    expect(s.finished()?.status).toBe("stopped");
    expect(s.run.resumable()).toEqual([]);
    // Also after a restart.
    expect(s.restart().run.resumable()).toEqual([]);
  });
});

describe("resume after a full restart", () => {
  it("rebuilds the run from its checkpoint and continues only what was unfinished", async () => {
    let hold = true;
    const codex = new Tool("codex", (p) => (hold && taskOf(p) === "b" ? { hang: true } : good(p)));
    const tools = { codex, claude: new Tool("claude") };
    const s = session(chain(), tools, { limits: { maxParallel: 1 } });
    const running = s.run.start();
    await until(() => codex.work("b").length === 1);
    // The page went away (reload), then the app was closed and opened again.
    s.run.stop({ resumable: true });
    await running;
    hold = false;
    const after = s.restart();
    expect(after.run.statusOf("a")).toBe("done");
    expect(after.run.resumable()).toEqual(["b", "c"]);
    await after.run.retry(after.run.resumable(), TEAM, undefined, { keepBudget: true });
    expect(after.finished()?.status).toBe("done");
    expect(workOn(tools, "a")).toBe(1);
    expect(["a.js", "b.js", "c.js"].map((f) => writesOf(s.writes, f))).toEqual([1, 1, 1]);
  });

  it("a Stop the person pressed is still a Stop after a restart: Continue, not resume", async () => {
    const codex = new Tool("codex", (p) => (taskOf(p) === "b" ? { hang: true } : good(p)));
    const s = session(chain(), { codex, claude: new Tool("claude") }, { limits: { maxParallel: 1 } });
    const running = s.run.start();
    await until(() => codex.work("b").length === 1);
    s.run.stop();
    await running;
    expect(s.run.resumable()).toEqual([]);
    expect(s.restart().run.resumable()).toEqual([]);
  });

  it("a state saved before stops were told apart still resumes what it stopped", async () => {
    const codex = new Tool("codex", (p) => (taskOf(p) === "b" ? { hang: true } : good(p)));
    const s = session(chain(), { codex, claude: new Tool("claude") }, { limits: { maxParallel: 1 } });
    const running = s.run.start();
    await until(() => codex.work("b").length === 1);
    s.run.stop({ resumable: true });
    await running;
    const old = { ...s.saved.at(-1)! } as RunState & { interrupted?: string[] };
    delete old.interrupted;
    expect(s.restart(old).run.resumable()).toEqual(["b", "c"]);
  });

  it("after a crash mid-request the part starts again from its checkpoint, written once, and the request still counts", async () => {
    let hold = true;
    const codex = new Tool("codex", (p) => (hold && taskOf(p) === "b" ? { hang: true } : good(p)));
    const tools = { codex, claude: new Tool("claude") };
    const s = session(chain(), tools, { limits: { maxParallel: 1 } });
    const running = s.run.start();
    await until(() => codex.work("b").length === 1 && s.events.some((e) => e.type === "budget" && e.used === 3));
    // The process died here: what is on disk is the last save; nothing after it happened.
    const onDisk = JSON.parse(JSON.stringify(s.saved.at(-1)!)) as RunState;
    s.run.stop();
    await running;
    expect(onDisk.spent?.calls).toBe(3);
    hold = false;
    const after = s.restart(onDisk);
    expect(after.run.resumable()).toEqual(["b", "c"]);
    await after.run.retry(after.run.resumable(), TEAM, undefined, { keepBudget: true });
    expect(after.finished()?.status).toBe("done");
    expect(workOn(tools, "a")).toBe(1);
    expect(["a.js", "b.js", "c.js"].map((f) => writesOf(s.writes, f))).toEqual([1, 1, 1]);
  });
});

describe("the request budget over a stop and a restart", () => {
  it("a fixed budget is used to the request and never passed, across a reload and a restart", async () => {
    let hold = true;
    const codex = new Tool("codex", (p) => (hold && taskOf(p) === "b" ? { hang: true } : good(p)));
    const tools = { codex, claude: new Tool("claude") };
    const plan = planOf(["a", "b", "c", "d"].map((id) => task(id)));
    const budget = { requestBudget: { mode: "fixed" as const, planned: 6, hardLimit: null }, limits: { maxParallel: 1 } };
    const s = session(plan, tools, budget);
    const running = s.run.start();
    await until(() => codex.work("b").length === 1);
    s.run.stop({ resumable: true });
    await running;
    // The request in flight counts; nothing is held for requests that were never sent.
    expect(s.saved.at(-1)!.spent?.calls).toBe(calls(tools));
    hold = false;
    const after = s.restart();
    await after.run.retry(after.run.resumable(), TEAM, undefined, { keepBudget: true });
    expect(after.finished()?.status).toBe("paused");
    expect(calls(tools)).toBe(6);
    expect(after.saved.at(-1)!.spent?.calls).toBe(6);
  });

  it("places reserved by parallel agents are freed by the stop: the resume can use every request that is left", async () => {
    let hold = true;
    const tools = { codex: new Tool("codex", (p) => (hold && !isReview(p) ? { hang: true } : good(p))), claude: new Tool("claude") };
    const agents = [dev, agent("dev2", "Developer", "codex"), agent("dev3", "Developer", "codex"), rev];
    const plan = planOf(["a", "b", "c", "d", "e"].map((id) => task(id)));
    const s = session(plan, tools, { agents, requestBudget: { mode: "fixed", planned: 8, hardLimit: null }, limits: { maxParallel: 3 } });
    const running = s.run.start();
    await until(() => tools.codex.open === 3);
    s.run.stop({ resumable: true });
    await running;
    expect(s.saved.at(-1)!.spent?.calls).toBe(3);
    hold = false;
    await s.run.retry(s.run.resumable(), agents, undefined, { keepBudget: true });
    expect(calls(tools)).toBe(8);
    expect(s.finished()?.status).toBe("paused");
    // After a restart only what was really asked counts: the eight, and none is left for an automatic resume.
    expect(s.saved.at(-1)!.spent?.calls).toBe(8);
    const after = s.restart();
    await after.run.retry(after.run.resumable(), agents, undefined, { keepBudget: true });
    expect(calls(tools)).toBe(8);
    expect(after.finished()?.status).toBe("paused");
  });

  it("a request in flight at a crash is counted after the restart, so the budget is not passed", async () => {
    let hold = true;
    const codex = new Tool("codex", (p) => (hold && taskOf(p) === "b" ? { hang: true } : good(p)));
    const tools = { codex, claude: new Tool("claude") };
    const plan = planOf([task("a"), task("b")]);
    const s = session(plan, tools, { requestBudget: { mode: "fixed", planned: 4, hardLimit: null }, limits: { maxParallel: 1 } });
    const running = s.run.start();
    await until(() => codex.work("b").length === 1 && s.events.some((e) => e.type === "budget" && e.used === 3));
    const onDisk = JSON.parse(JSON.stringify(s.saved.at(-1)!)) as RunState;
    s.run.stop();
    await running;
    hold = false;
    const after = s.restart(onDisk);
    await after.run.retry(after.run.resumable(), TEAM, undefined, { keepBudget: true });
    // a (work, review), b's lost request, then b's work again: the review would be the fifth.
    expect(calls(tools)).toBe(4);
    expect(after.finished()?.status).toBe("paused");
  });
});

describe("a usage limit, then resume", () => {
  it("pauses at the limit and continues after a restart, without redoing finished parts", async () => {
    let limited = true;
    const codex = new Tool("codex", (p) => (limited && taskOf(p) === "b" && !isReview(p) ? { limit: true } : good(p)));
    const tools = { codex, claude: new Tool("claude") };
    const s = session(chain(), tools, { limits: { maxParallel: 1, maxAttempts: 1 } });
    await s.run.start();
    expect(s.finished()?.status).toBe("paused");
    expect(s.finished()?.pause).toMatchObject({ reason: "usage" });
    expect(s.run.resumable()).toContain("b");
    expect(writesOf(s.writes, "b.js")).toBe(0);
    limited = false;
    const after = s.restart();
    expect(after.run.resumable()).toContain("b");
    await after.run.retry(after.run.resumable(), TEAM, undefined, { keepBudget: true });
    expect(after.finished()?.status).toBe("done");
    expect(workOn(tools, "a")).toBe(1);
    expect(["a.js", "b.js", "c.js"].map((f) => writesOf(s.writes, f))).toEqual([1, 1, 1]);
  });
});

describe("a re-plan keeps finished work", () => {
  it("the next plan builds on what is done: finished files are not asked for or written again, and the chain's requests count", async () => {
    const claude = new Tool("claude", (p) => (isReview(p) && taskOf(p) === "b" ? reject("Wrong.") : good(p)));
    const tools = { codex: new Tool("codex"), claude };
    const first = session(planOf([task("a"), task("b")]), tools, { requestBudget: { mode: "fixed", planned: 8, hardLimit: null }, limits: { maxParallel: 1, maxAttempts: 1 } });
    await first.run.start();
    expect(first.run.statusOf("a")).toBe("done");
    expect(first.run.statusOf("b")).toBe("failed");
    const a = fs.readFileSync(path.join(dir, "a.js"), "utf8");
    const spent = calls(tools);
    // The re-plan: only what is left, with the requests the chain already used.
    claude.script = good;
    const shared = { saved: [] as RunState[], writes: [] as string[] };
    const next = session(planOf([task("b2", { deliverables: ["b.js"], goal: "Fix b.js; a.js is done." })]), tools, { spentCalls: spent, requestBudget: { mode: "fixed", planned: 8, hardLimit: null } }, shared);
    await next.run.start();
    expect(next.finished()?.status).toBe("done");
    expect(fs.readFileSync(path.join(dir, "a.js"), "utf8")).toBe(a);
    expect(workOn(tools, "a")).toBe(1);
    expect(writesOf(shared.writes, "a.js")).toBe(0);
    // Its own requests are reported apart from the chain's, and the chain's still count against the budget.
    expect(next.finished()?.calls).toBe(calls(tools) - spent);
    expect(shared.saved.at(-1)!.spent).toMatchObject({ calls: calls(tools), before: spent });
    // A restart of the re-planned run keeps both.
    const after = next.restart();
    await expect(after.run.retry([], TEAM)).rejects.toThrow();
    expect(after.saved.at(-1)!.spent).toMatchObject({ calls: calls(tools), before: spent });
  });
});

// The same through the service the window talks to (team-service.ts): stopAll is what a reload or quitting calls.
describe("through the team service", () => {
  const agents: TeamAgent[] = [
    { id: "b1", name: "Bea", role: "Developer", priority: 1, tool: "codex", model: null, effort: null },
    { id: "r1", name: "Vera", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null },
  ];
  const plan = { goal: "Notes", tasks: [{ id: "t1", title: "Notes", role: "Developer", goal: "Write notes.js.", dependsOn: [], deliverables: ["notes.js"] }] };
  const ended = (launch: (emit: (id: string, e: TeamEvent) => void) => void) => new Promise<TeamEvent[]>((resolve) => {
    const events: TeamEvent[] = [];
    // The service lets the run go a moment after its last event: the window's next click comes later still.
    launch((_id, e) => { events.push(e); if (e.type === "run-finished") setTimeout(() => resolve(events), 5); });
  });
  const setup = () => {
    let hold = true;
    const codex = new Tool("codex", (p) => (hold && !isReview(p) ? { hang: true } : good(p)));
    const tools = { codex, claude: new Tool("claude") };
    const store = new CheckpointStore(path.join(dir, "checkpoints"));
    const service = () => new TeamService(tools, () => dir, () => dir, undefined, () => null, store);
    return { codex, tools, service, free: () => { hold = false; } };
  };
  const start = (service: TeamService, runId: string) => ended((emit) => service.launch(service.prepare({ runId, projectId: "proj", agents, mode: "team", plan }), emit));

  it("resumes after a reload in the same app session, and after a restart", async () => {
    const t = setup();
    const app = t.service();
    const stopped = start(app, "run-a");
    await until(() => t.codex.open === 1);
    app.stopAll();
    const last = (await stopped).at(-1);
    expect(last).toMatchObject({ type: "run-finished", status: "stopped" });
    // The window learns that the app, not the person, stopped it (ui/live-chat.mjs shows Ready to resume).
    expect(last).toMatchObject({ interrupted: true });
    t.free();
    // A reload: the same app resumes.
    const prepared = app.prepareRetry({ runId: "run-a", projectId: "proj", agents, resume: true });
    expect(prepared.taskIds).toEqual(["t1"]);
    const events = await ended((emit) => app.launchRetry(prepared, emit));
    expect(events.at(-1)).toMatchObject({ type: "run-finished", status: "done" });

    // And a second run stopped by quitting is resumed by the app opened again.
    const t2 = setup();
    const before = t2.service();
    const quit = start(before, "run-b");
    await until(() => t2.codex.open === 1);
    before.stopAll();
    await quit;
    t2.free();
    const reopened = t2.service();
    const again = reopened.prepareRetry({ runId: "run-b", projectId: "proj", agents, resume: true });
    expect(again.taskIds).toEqual(["t1"]);
    expect((await ended((emit) => reopened.launchRetry(again, emit))).at(-1)).toMatchObject({ status: "done" });
    expect(t2.codex.work()).toHaveLength(2);
  });

  it("the person's Stop is not resumed, in the same session or after a restart", async () => {
    const t = setup();
    const app = t.service();
    const stopped = start(app, "run-c");
    await until(() => t.codex.open === 1);
    expect(app.stop("run-c")).toBe(true);
    await stopped;
    expect(() => app.prepareRetry({ runId: "run-c", projectId: "proj", agents, resume: true })).toThrow("Nothing in this run is waiting to continue.");
    expect(() => t.service().prepareRetry({ runId: "run-c", projectId: "proj", agents, resume: true })).toThrow("Nothing in this run is waiting to continue.");
  });
});

// Security review of PR 712: Undo ends what the app does on its own. An automatic resume (keepBudget, auto) of a run the
// person undid would write its files again; only a Retry or Resume the person asks for runs it again.
describe("after Undo nothing resumes on its own", () => {
  it("refuses the automatic resume of an undone run, also after a restart, and the person's own Resume runs it", async () => {
    let limited = true;
    const codex = new Tool("codex", (p) => (limited && taskOf(p) === "b" && !isReview(p) ? { limit: true } : good(p)));
    const tools = { codex, claude: new Tool("claude") };
    const s = session(chain(), tools, { limits: { maxParallel: 1, maxAttempts: 1 } });
    await s.run.start();
    expect(s.finished()?.pause).toMatchObject({ reason: "usage" });
    // The person undoes the run while its automatic resume waits for the usage limit to reset.
    s.run.undone();
    limited = false;
    const before = calls(tools);
    await expect(s.run.retry(s.run.resumable(), TEAM, undefined, { keepBudget: true })).rejects.toThrow("undone");
    expect(s.saved.at(-1)!.undoneAt).toEqual(expect.any(Number));
    const after = s.restart();
    expect(after.run.undoneAt).toEqual(expect.any(Number));
    await expect(after.run.retry(after.run.resumable(), TEAM, undefined, { keepBudget: true })).rejects.toThrow("undone");
    expect(calls(tools)).toBe(before);
    // The person's own Resume is a decision to run it again: it runs, and the run is no longer undone.
    await after.run.retry(after.run.resumable(), TEAM);
    expect(after.finished()?.status).toBe("done");
    expect(after.run.undoneAt).toBeNull();
    expect(after.saved.at(-1)!.undoneAt).toBeUndefined();
  });

  it("the service refuses an automatic resume after Undo, in the same session and after a restart", async () => {
    let limited = true;
    const codex = new Tool("codex", (p) => (limited && !isReview(p) && taskOf(p) === "t2" ? { limit: true } : good(p)));
    const tools = { codex, claude: new Tool("claude") };
    const store = new CheckpointStore(path.join(dir, "checkpoints"));
    const service = () => new TeamService(tools, () => dir, () => dir, undefined, () => null, store);
    const agents: TeamAgent[] = [
      { id: "b1", name: "Bea", role: "Developer", priority: 1, tool: "codex", model: null, effort: null },
      { id: "r1", name: "Vera", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null },
    ];
    const plan = { goal: "Notes", tasks: [
      { id: "t1", title: "Notes", role: "Developer", goal: "Write t1.js.", dependsOn: [], deliverables: ["t1.js"] },
      { id: "t2", title: "More", role: "Developer", goal: "Write t2.js.", dependsOn: ["t1"], deliverables: ["t2.js"] },
    ] };
    const app = service();
    await new Promise<void>((resolve) => app.launch(app.prepare({ runId: "run-u", projectId: "proj", agents, mode: "team", plan }), (_id, e) => { if (e.type === "run-finished") setTimeout(resolve, 5); }));
    expect(fs.existsSync(path.join(dir, "t1.js"))).toBe(true);
    app.undo({ runId: "run-u", projectId: "proj" });
    expect(fs.existsSync(path.join(dir, "t1.js"))).toBe(false);
    limited = false;
    const auto = { runId: "run-u", projectId: "proj", agents, resume: true, auto: true };
    expect(() => app.prepareRetry(auto)).toThrow("undone");
    expect(() => service().prepareRetry(auto)).toThrow("undone");
    // The person's own Resume is still offered.
    expect(service().prepareRetry({ ...auto, auto: false }).taskIds).toContain("t2");
  });

  it("an undo after a restart, of a run only on disk, is kept too", async () => {
    let limited = true;
    const codex = new Tool("codex", (p) => (limited && !isReview(p) && taskOf(p) === "t2" ? { limit: true } : good(p)));
    const tools = { codex, claude: new Tool("claude") };
    const store = new CheckpointStore(path.join(dir, "checkpoints"));
    const service = () => new TeamService(tools, () => dir, () => dir, undefined, () => null, store);
    const agents: TeamAgent[] = [
      { id: "b1", name: "Bea", role: "Developer", priority: 1, tool: "codex", model: null, effort: null },
      { id: "r1", name: "Vera", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null },
    ];
    const plan = { goal: "Notes", tasks: [
      { id: "t1", title: "Notes", role: "Developer", goal: "Write t1.js.", dependsOn: [], deliverables: ["t1.js"] },
      { id: "t2", title: "More", role: "Developer", goal: "Write t2.js.", dependsOn: ["t1"], deliverables: ["t2.js"] },
    ] };
    const app = service();
    await new Promise<void>((resolve) => app.launch(app.prepare({ runId: "run-v", projectId: "proj", agents, mode: "team", plan }), (_id, e) => { if (e.type === "run-finished") setTimeout(resolve, 5); }));
    limited = false;
    // Restarted: the run is only on disk when the person undoes it.
    service().undo({ runId: "run-v", projectId: "proj" });
    expect(() => service().prepareRetry({ runId: "run-v", projectId: "proj", agents, resume: true, auto: true })).toThrow("undone");
  });
});

describe("a stop that is a decision", () => {
  it("stopAll({ resumable: false }), as the benchmark stops, is not resumed", async () => {
    const codex = new Tool("codex", (p) => (isReview(p) ? APPROVE : { hang: true }));
    const service = new TeamService({ codex, claude: new Tool("claude") }, () => dir, () => dir, undefined, () => null, new CheckpointStore(path.join(dir, "checkpoints")));
    const agents: TeamAgent[] = [
      { id: "b1", name: "Bea", role: "Developer", priority: 1, tool: "codex", model: null, effort: null },
      { id: "r1", name: "Vera", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null },
    ];
    const plan = { goal: "Notes", tasks: [{ id: "t1", title: "Notes", role: "Developer", goal: "Write notes.js.", dependsOn: [], deliverables: ["notes.js"] }] };
    const done = new Promise<void>((resolve) => service.launch(service.prepare({ runId: "run-s", projectId: "proj", agents, mode: "team", plan }), (_id, e) => { if (e.type === "run-finished") setTimeout(resolve, 5); }));
    await until(() => codex.open === 1);
    service.stopAll({ resumable: false });
    await done;
    expect(() => service.prepareRetry({ runId: "run-s", projectId: "proj", agents, resume: true })).toThrow("Nothing in this run is waiting to continue.");
    expect(fs.readFileSync(path.join(__dirname, "bench.ts"), "utf8")).toContain("service.stopAll({ resumable: false })");
  });
});
