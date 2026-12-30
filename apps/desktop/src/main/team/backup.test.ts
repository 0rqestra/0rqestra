import { recordLimits, sharedLimits } from "../providers/limits-store.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { CheckpointStore, checkpointPrompt, makeCheckpoint } from "./checkpoint.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";
import { TeamService } from "./team-service.js";

// Backup agents: when the primary agent's provider reports its usage limit, a configured backup
// continues the task from the last checkpoint. Completed work is not done again, partial output is
// not used, and the result still goes through review.

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-backup-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

type Answer = string | { limit: true; partial?: string; resetsAt?: number } | { broken: true };
class Tool implements ProviderAdapter {
  prompts: string[] = [];
  constructor(readonly id: ProviderId, public script: (prompt: string, n: number) => Answer) {}
  async status(): Promise<ProviderStatus> {
    return { provider: this.id, name: this.id, installed: true, version: "1", signedIn: true, plan: "pro", subscription: true, models: [], limits: [], problem: null } as ProviderStatus;
  }
  chat(request: ChatRequest) {
    this.prompts.push(request.text);
    const queue = new EventQueue<ChatEvent>();
    const answer = this.script(request.text, this.prompts.length);
    setTimeout(() => {
      if (typeof answer === "string") queue.push({ type: "completed", text: answer, usage: { inputTokens: 10, outputTokens: 5 } as never, limits: [] });
      else if ("broken" in answer) queue.push({ type: "failed", reason: "provider_error", message: "The tool crashed.", text: "" });
      else {
        // The agent wrote part of an answer before the limit stopped it.
        if (answer.partial) queue.push({ type: "delta", text: answer.partial });
        queue.push({ type: "failed", reason: "usage_limit", message: "You've hit your usage limit.", text: answer.partial ?? "", ...(answer.resetsAt ? { resetsAt: answer.resetsAt } : {}) });
      }
      queue.end();
    }, 1);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

const roles = ["Builder", "Code Reviewer"];
const plan = parsePlan({
  goal: "A page",
  tasks: [
    { id: "t1", title: "Notes", role: "Builder", goal: "Write notes", dependsOn: [], deliverables: ["notes.md"] },
    { id: "t2", title: "Page", role: "Builder", goal: "Write the page", dependsOn: ["t1"], deliverables: ["index.html"] },
  ],
}, roles);
const file = (p: string, c: string) => `Done.\n<orqestra-file path="${p}">\n${c}\n</orqestra-file>`;
const approve = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
const isPage = (p: string) => p.includes("Deliver exactly these files: index.html");
const isNotes = (p: string) => p.includes("Deliver exactly these files: notes.md");
const tasks = (events: TeamEvent[], id: string) => events.filter((e): e is Extract<TeamEvent, { type: "task" }> => e.type === "task" && e.taskId === id);
const last = (events: TeamEvent[], id: string) => tasks(events, id).at(-1)!;

const bea: TeamAgent = { id: "b1", name: "Bea", role: "Builder", priority: 1, tool: "codex", model: "gpt-x", effort: null };
const cleo: TeamAgent = { id: "b2", name: "Codex Cleo", role: "Builder", priority: 2, tool: "claude", model: "opus", effort: null };
const bo: TeamAgent = { id: "b3", name: "Bo", role: "Builder", priority: 3, tool: "codex", model: "gpt-y", effort: null };
const vera: TeamAgent = { id: "r1", name: "Vera", role: "Code Reviewer", priority: 1, tool: "gemini", model: null, effort: null };

function run(agents: TeamAgent[], tools: Record<string, Tool>, events: TeamEvent[], extra: Partial<ConstructorParameters<typeof TeamRun>[0]> = {}) {
  return new TeamRun({ plan, agents, adapters: tools as never, workspace: dir, cwd: dir, emit: (e) => void events.push(e), limits: { maxParallel: 1 }, ...extra });
}

describe("backup agents after a usage limit", () => {
  it("continues from the checkpoint with the configured backup, runs finished work once, and still reviews", async () => {
    const primary = { ...bea, backups: ["b2"], backupMode: "auto" as const };
    // Bea finishes the notes task, then hits the limit part way through writing the page.
    const codex = new Tool("codex", (p) => (isNotes(p) ? file("notes.md", "notes") : { limit: true, partial: '<orqestra-file path="index.html">\n<h1>half' }));
    const claude = new Tool("claude", (p) => file("index.html", p.includes("Checkpoint: continue from here") ? "<title>x</title><h1>resumed</h1>" : "<h1>no checkpoint</h1>"));
    let reviews = 0;
    const gemini = new Tool("gemini", (p) => { if (p.includes("index.html")) reviews += 1; return approve; });
    const events: TeamEvent[] = [];
    const team = run([primary, cleo, vera], { codex, claude, gemini }, events);
    await team.start();

    const sw = events.find((e): e is Extract<TeamEvent, { type: "switch" }> => e.type === "switch");
    expect(sw).toMatchObject({ taskId: "t2", fromName: "Bea", fromTool: "codex", toName: "Codex Cleo", toTool: "claude" });
    expect(tasks(events, "t2").some((e) => e.note === "Codex reached its usage limit. Codex Cleo resumed from the last checkpoint.")).toBe(true);
    // The backup got the existing handoff plus the checkpoint (goal, acceptance, what is still to do),
    // and nothing of the half-written answer.
    const handoff = claude.prompts[0]!;
    expect(handoff).toContain("Checkpoint: continue from here");
    expect(handoff).toContain("Bea stopped (Codex reached its usage limit)");
    expect(handoff).toContain("Goal: Write the page");
    expect(handoff).toContain("Deliver index.html");
    expect(handoff).toContain("Deliver exactly these files: index.html");
    expect(handoff).not.toContain("<h1>half");
    // Finished work ran once: the notes task was asked once, and never again after the switch.
    expect(codex.prompts.filter(isNotes)).toHaveLength(1);
    expect(claude.prompts.filter(isNotes)).toHaveLength(0);
    // The backup's result went through review; the partial answer never reached the file.
    expect(reviews).toBe(1);
    expect(last(events, "t2")).toMatchObject({ status: "done", agentId: "b2" });
    expect(fs.readFileSync(path.join(dir, "index.html"), "utf8")).toContain("resumed");
    // Every attempt is in the usage ledger, the failed one too.
    const usage = events.filter((e): e is Extract<TeamEvent, { type: "usage" }> => e.type === "usage").map((e) => e.entry);
    expect(usage.filter((u) => u.agentId === "b1" && u.outcome === "failed")).toHaveLength(1);
    expect(usage.filter((u) => u.agentId === "b2" && u.outcome === "completed")).toHaveLength(1);
    expect(team.checkpointOf("t2")).toMatchObject({ step: "reviewed", switches: [expect.objectContaining({ fromName: "Bea", toName: "Codex Cleo" })] });
  });

  it("skips a backup on the same exhausted account, and never goes back to it", async () => {
    const primary = { ...bea, backups: ["b3", "b2"] };
    const codex = new Tool("codex", (p) => (isNotes(p) ? { limit: true } : file("index.html", "<h1>x</h1>")));
    const claude = new Tool("claude", (p) => (isNotes(p) ? file("notes.md", "notes") : file("index.html", "<h1>page</h1>")));
    const gemini = new Tool("gemini", () => approve);
    const events: TeamEvent[] = [];
    await run([primary, cleo, bo, vera], { codex, claude, gemini }, events).start();
    // Bo is on Codex too (one account per tool): skipped. Cleo continued.
    expect(codex.prompts.filter(isNotes)).toHaveLength(1);
    expect(last(events, "t1")).toMatchObject({ status: "done", agentId: "b2" });
    // The next task's primary is Bea on the exhausted Codex: it switches without spending a request.
    expect(codex.prompts.filter(isPage)).toHaveLength(0);
    expect(last(events, "t2")).toMatchObject({ status: "done", agentId: "b2" });
  });

  it("pauses with the reason when every backup is unavailable or on the same account, and shows a reset time only when reported", async () => {
    const primary = { ...bea, backups: ["b3", "b2"] };
    const codex = new Tool("codex", () => ({ limit: true, resetsAt: 1_900_000_000 }));
    const claude = new Tool("claude", () => file("notes.md", "notes"));
    const gemini = new Tool("gemini", () => approve);
    const events: TeamEvent[] = [];
    await run([primary, { ...cleo, ready: false }, bo, vera], { codex, claude, gemini }, events).start();
    const t1 = last(events, "t1");
    expect(t1).toMatchObject({ status: "blocked", reason: { kind: "usage_limit", resetsAt: 1_900_000_000 } });
    expect(t1.reason!.title).toBe("Codex reached its usage limit, and none of Bea's backup agents can continue.");
    expect(t1.reason!.detail).toMatch(/Bo uses Codex, which reached its limit too \(same account\)/);
    expect(t1.reason!.detail).toMatch(/Codex Cleo is not ready/);
    expect(claude.prompts).toHaveLength(0);
    expect(codex.prompts).toHaveLength(1);
    expect(last(events, "t2")).toMatchObject({ status: "blocked", reason: { kind: "dependency" } });

    // No backups configured, and no reset time reported: the reason says so, without a reset time.
    const events2: TeamEvent[] = [];
    const codex2 = new Tool("codex", () => ({ limit: true }));
    await run([bea, cleo, vera], { codex: codex2, claude: new Tool("claude", () => file("notes.md", "x")), gemini }, events2).start();
    const r = last(events2, "t1").reason!;
    expect(r).toMatchObject({ kind: "usage_limit" });
    expect(r.resetsAt).toBeUndefined();
    expect(r.title).toBe("Codex reached its usage limit, and Bea has no backup agents.");
    // The tool's own words stay apart from the run's notes about backups (the chat shows Orqestra AI's refusal as it is).
    expect(r.detail).toMatch(/No backup agents are set for this agent\.$/);
    expect(r.said).not.toMatch(/^Bea: |backup/);
  });

  it("asks first when set to ask, then continues with the backup the user chose", async () => {
    const primary = { ...bea, backups: ["b2"], backupMode: "ask" as const };
    const codex = new Tool("codex", () => ({ limit: true }));
    const claude = new Tool("claude", (p) => (isNotes(p) ? file("notes.md", p.includes("Checkpoint") ? "from checkpoint" : "fresh") : file("index.html", "<h1>x</h1>")));
    const gemini = new Tool("gemini", () => approve);
    const events: TeamEvent[] = [];
    const agents = [primary, cleo, vera];
    const team = run(agents, { codex, claude, gemini }, events);
    await team.start();
    expect(last(events, "t1")).toMatchObject({ status: "blocked", reason: { kind: "usage_limit", backup: { id: "b2", name: "Codex Cleo", tool: "claude" } } });
    expect(claude.prompts).toHaveLength(0);
    expect(events.some((e) => e.type === "switch")).toBe(false);
    await team.retry("t1", agents, undefined, { switchTo: "b2" });
    expect(last(events, "t1")).toMatchObject({ status: "done", agentId: "b2" });
    expect(fs.readFileSync(path.join(dir, "notes.md"), "utf8")).toContain("from checkpoint");
    // The next task's primary is Bea again; the retry asked Codex afresh, it is still at its limit,
    // so 0rqestra asks again instead of switching on its own.
    expect(last(events, "t2")).toMatchObject({ status: "blocked", reason: { kind: "usage_limit", backup: { id: "b2" } } });
  });
});

describe("checkpoints", () => {
  it("are compact, name files instead of including them, and survive on disk", () => {
    const cp = makeCheckpoint(plan.tasks[1]!, { step: "delivered", files: ["index.html"], completed: ["Delivered index.html"], findings: ["Missing title"], pending: ["Fix the review findings"] });
    const text = checkpointPrompt(cp);
    expect(text).toContain("Goal: Write the page");
    expect(text).toContain("- index.html");
    expect(text).toContain("Missing title");
    const store = new CheckpointStore(path.join(dir, "cps"));
    store.save({ version: 1, runId: "run1", projectId: "p1", plan, savedAt: "now", status: { t1: "done" }, outputs: {}, tasks: { t2: cp }, written: [] });
    expect(store.load("run1")?.tasks.t2?.findings).toEqual(["Missing title"]);
    expect(store.load("missing")).toBeNull();
    expect(() => store.load("../x")).not.toThrow();
  });

  it("resume a run after a restart: finished tasks stay done, the stopped task continues from its checkpoint", async () => {
    const store = new CheckpointStore(path.join(dir, "cps"));
    const projectDir = path.join(dir, "ws");
    fs.mkdirSync(projectDir);
    let limited = true;
    const codex = new Tool("codex", (p) => (isNotes(p) ? file("notes.md", "notes") : limited ? { limit: true, partial: "<h1>half" } : file("index.html", p.includes("Checkpoint") ? "<h1>resumed</h1>" : "<h1>fresh</h1>")));
    const gemini = new Tool("gemini", () => approve);
    const agents = [{ id: "b1", name: "Bea", role: "Builder", priority: 1, tool: "codex", model: null, effort: null }, { id: "r1", name: "Vera", role: "Code Reviewer", priority: 1, tool: "gemini", model: null, effort: null }];
    const first = new TeamService({ codex, gemini } as never, () => projectDir, () => projectDir, undefined, () => null, store);
    const events: TeamEvent[] = [];
    const finished = new Promise<void>((resolve) => {
      first.start({ runId: "run-a", projectId: "proj-1", plan, agents }, (_id, e) => { events.push(e); if (e.type === "run-finished") resolve(); });
    });
    await finished;
    expect(last(events, "t1").status).toBe("done");
    expect(last(events, "t2")).toMatchObject({ status: "blocked", reason: { kind: "usage_limit" } });
    const notesAsked = codex.prompts.filter(isNotes).length;

    // The app restarts: a new service with the same checkpoint store, and the limit has reset.
    limited = false;
    const second = new TeamService({ codex, gemini } as never, () => projectDir, () => projectDir, undefined, () => null, store);
    const prepared = second.prepareRetry({ runId: "run-a", projectId: "proj-1", taskId: "t2", agents });
    const events2: TeamEvent[] = [];
    await new Promise<void>((resolve) => {
      second.launchRetry(prepared, (_id, e) => { events2.push(e); if (e.type === "run-finished") resolve(); });
    });
    expect(last(events2, "t2").status).toBe("done");
    expect(tasks(events2, "t1")).toHaveLength(0);
    expect(codex.prompts.filter(isNotes)).toHaveLength(notesAsked);
    expect(codex.prompts.at(-1)).toContain("Checkpoint: continue from here");
    expect(fs.readFileSync(path.join(projectDir, "index.html"), "utf8")).toContain("resumed");
  });
});

describe("run route policy", () => {
  const single = { ...plan, tasks: [plan.tasks[0]!] };
  it("previews the connected pool and keeps implementation and review on Codex after restart", async () => {
    const store = new CheckpointStore(path.join(dir, "checkpoints"));
    const claude = new Tool("claude", () => approve);
    const codex = new Tool("codex", (p, n) => n === 1 ? {limit:true} : p.includes("<orqestra-review>") ? approve : file("notes.js","const notes = 1;"));
    const service = () => new TeamService({codex, claude}, () => dir, () => dir, undefined, () => null, store);
    const first = service();
    const agents = [bea, {...vera, tool:"codex"}];
    const payload = {runId:"restricted", projectId:"project", agents, mode:"team", plan:{...single,tasks:[{...single.tasks[0]!,deliverables:["notes.js"]}]}, panelTools:["codex","claude"]};
    const preview = first.preview(first.prepare(payload))[0]!;
    const dispatches=preview.routes.filter(row=>row.includes("Can run on"));
    expect(dispatches).toHaveLength(2);
    expect(dispatches.every(row => row.includes("Claude Code"))).toBe(true);
    const restricted = first.prepare({...payload, codexOnly:true});
    expect(first.preview(restricted)[0]!.routes.join(" ")).not.toContain("Claude Code");
    await new Promise<void>(resolve => first.launch(restricted, (_,e) => {if (e.type === "run-finished") resolve();}));
    const second = service();
    const retry = {...payload, taskId:"t1", agents:[...agents,cleo]};
    expect(() => second.prepareRetry({...retry, switchTo:cleo.id})).toThrow();
    await new Promise<void>(resolve => second.launchRetry(second.prepareRetry(retry), (_,e) => {if(e.type === "run-finished") resolve();}));
    expect(claude.prompts).toHaveLength(0);
    expect(codex.prompts).toHaveLength(3);
  });

  // Two small text tasks: two requests in all (the service reviews by risk, and notes and a page need none).
  const writer = () => new Tool("codex", (p) => (isPage(p) ? file("index.html", "<h1>x</h1>") : file("notes.md", "notes")));
  const limited = (hardLimit: number) => ({ requestBudget: { mode: "fixed", planned: 100, hardLimit } });
  const payload = { runId: "limited", projectId: "project", agents: [bea, { ...vera, tool: "claude" }], mode: "team", plan, ...limited(1) };
  const finish = (start: (emit: (runId: string, e: TeamEvent) => void) => void) => new Promise<Extract<TeamEvent, { type: "run-finished" }>>((resolve) => start((_, e) => { if (e.type === "run-finished") resolve(e); }));

  it("applies a raised request limit when a paused run is resumed in the same session", async () => {
    const codex = writer();
    const claude = new Tool("claude", () => approve);
    const service = new TeamService({ codex, claude }, () => dir, () => dir, undefined, () => null, new CheckpointStore(path.join(dir, "cps")));
    const first = await finish((emit) => service.launch(service.prepare(payload), emit));
    expect(first).toMatchObject({ status: "paused", calls: 1 });
    await new Promise((r) => setTimeout(r, 20)); // the service clears the finished run right after its last event
    const second = await finish((emit) => service.launchRetry(service.prepareRetry({ ...payload, ...limited(10), resume: true }), emit));
    expect(second).toMatchObject({ status: "done", calls: 2 });
  });

  it("counts the requests from before a restart when the resumed run finishes", async () => {
    const tools = { codex: writer(), claude: new Tool("claude", () => approve) };
    const store = new CheckpointStore(path.join(dir, "cps"));
    const service = () => new TeamService(tools, () => dir, () => dir, undefined, () => null, store);
    const before = service();
    await finish((emit) => before.launch(before.prepare(payload), emit));
    const after = service();
    const done = await finish((emit) => after.launchRetry(after.prepareRetry({ ...payload, ...limited(10), resume: true }), emit));
    expect(done).toMatchObject({ status: "done", calls: 2 });
  });

  it("resumes a run that closed during its checks by running just those", async () => {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "p", scripts: { test: "node --test" } }));
    fs.writeFileSync(path.join(dir, "a.test.js"), "// the project's tests\n");
    const saved = path.join(dir, "cps", "limited.json");
    let atTests = "";
    let tests = 0;
    const checks = { mode: "local" as const, async run(id: "install" | "typecheck" | "test") {
      if (id === "test") { tests += 1; atTests = fs.readFileSync(saved, "utf8"); }
      return { id, ok: true, code: 0, output: "", ms: 1, note: `${id} passed` };
    } };
    const tools = { codex: writer(), claude: new Tool("claude", () => approve) };
    const store = new CheckpointStore(path.join(dir, "cps"));
    const service = () => { const s = new TeamService(tools, () => dir, () => dir, undefined, () => null, store); s.useChecks(() => checks); return s; };
    const open = { ...payload, ...limited(10) };
    const before = service();
    await finish((emit) => before.launch(before.prepare(open), emit));
    // The app closed while the tests ran: the checkpoint on disk is as it was then.
    fs.writeFileSync(saved, atTests);
    const requests = tools.codex.prompts.length + tools.claude.prompts.length;
    const ran = tests;
    const after = service();
    const prepared = after.prepareRetry({ ...open, resume: true });
    expect(await after.retryReadiness(prepared)).toBeNull();
    const done = await finish((emit) => after.launchRetry(prepared, emit));
    expect(done).toMatchObject({ status: "done", verification: { tests: "passed" } });
    expect(tests).toBe(ran + 1);
    expect(tools.codex.prompts.length + tools.claude.prompts.length).toBe(requests);
  });

  it("resumes nothing of a run that was undone", async () => {
    // Undo's history is kept beside the workspace, so this one has its own parent folder.
    const ws = path.join(dir, "workspace");
    fs.mkdirSync(ws);
    fs.writeFileSync(path.join(ws, "package.json"), JSON.stringify({ name: "p", scripts: { test: "node --test" } }));
    fs.writeFileSync(path.join(ws, "a.test.js"), "// the project's tests\n");
    const saved = path.join(dir, "cps", "limited.json");
    let atTests = "";
    const checks = { mode: "local" as const, async run(id: "install" | "typecheck" | "test") {
      if (id === "test") atTests = fs.readFileSync(saved, "utf8");
      return { id, ok: true, code: 0, output: "", ms: 1, note: `${id} passed` };
    } };
    const tools = { codex: writer(), claude: new Tool("claude", () => approve) };
    const store = new CheckpointStore(path.join(dir, "cps"));
    const service = () => { const s = new TeamService(tools, () => ws, () => ws, undefined, () => null, store); s.useChecks(() => checks); return s; };
    const open = { ...payload, ...limited(10) };
    const before = service();
    await finish((emit) => before.launch(before.prepare(open), emit));
    fs.writeFileSync(saved, atTests);
    const after = service();
    expect(after.undo({ projectId: "project", runId: "limited" }).removed).toContain("index.html");
    expect(() => after.prepareRetry({ ...open, resume: true })).toThrow("Nothing in this run is waiting to continue.");
    expect(fs.existsSync(path.join(ws, "index.html"))).toBe(false);
  });

  // Philip's decision (30 Dec): a review refused for usage goes to another reviewer with usage by itself, with the same
  // delivery. Only the review moves; the work is not asked for again.
  it("switches only the independent review after a usage failure", async () => {
    const codex = new Tool("codex", () => file("notes.md","ok"));
    const claude = new Tool("claude", () => approve);
    const gemini = new Tool("gemini", () => ({limit:true}));
    const events: TeamEvent[] = [];
    const agents: TeamAgent[] = [bea, vera, {...vera, id:"r2", priority:2, tool:"claude"}];
    const team = run(agents,{codex,claude,gemini},events,{plan:single});
    await team.start();
    expect(last(events,"t1").status).toBe("done");
    expect(gemini.prompts).toHaveLength(1);
    expect(codex.prompts).toHaveLength(1);
    expect(claude.prompts).toHaveLength(1);
  });

  it("can finish a review when the exhausted subscription also belongs to the author", async () => {
    const codex = new Tool("codex", (_, n) => n === 1 ? file("notes.md","ok") : {limit:true});
    const claude = new Tool("claude", () => approve);
    const events: TeamEvent[] = [];
    const agents: TeamAgent[] = [bea, {...vera, tool:"codex"}];
    const team = run(agents,{codex,claude},events,{plan:single});
    await team.start();
    expect(last(events,"t1").reason?.kind).toBe("usage_limit");
    const updated: TeamAgent[] = [...agents.map(a => ({...a, ready:false})), {...vera,id:"r2", tool:"claude"}];
    await team.retry("t1",updated,undefined,{switchTo:"r2"});
    expect(last(events,"t1").status).toBe("done");
    expect(codex.prompts).toHaveLength(2);
    expect(claude.prompts).toHaveLength(1);
  });

  it("recovers a solo final review without repeating the delivery", async () => {
    const codex = new Tool("codex", () => file("notes.js","const notes = 1;"));
    const claude = new Tool("claude", () => approve);
    const gemini = new Tool("gemini", () => ({limit:true}));
    const events: TeamEvent[] = [];
    const agents = [bea,vera];
    const solo = {...single,tasks:[{...single.tasks[0]!,deliverables:["notes.js"]}]};
    const team = run(agents,{codex,claude,gemini},events,{plan:solo,mode:"solo",reviewByRisk:true});
    await team.start();
    expect(last(events,"t1").reason?.kind).toBe("usage_limit");
    await team.retry("t1",[...agents,{...vera,id:"r2", tool:"claude"}],undefined,{switchTo:"r2"});
    expect(last(events,"t1").status).toBe("done");
    expect(codex.prompts).toHaveLength(1);
    expect(claude.prompts).toHaveLength(1);
  });

  it("keeps both concurrent limits out of the replacement list", async () => {
    const codex = new Tool("codex", () => ({limit:true}));
    const claude = new Tool("claude", () => ({limit:true}));
    const agents = [bea, cleo, vera];
    const parallel = {...plan, tasks: plan.tasks.map((t,i) => ({
      ...t, dependsOn: [], agentId: i ? cleo.id : bea.id
    }))};
    const events: TeamEvent[] = [];
    const team = run(agents, {codex,claude}, events, {plan:parallel, limits:{maxParallel:2}});
    await team.start();
    expect(codex.prompts).toHaveLength(1);
    expect(claude.prompts).toHaveLength(1);
    for (const task of parallel.tasks) {
      expect(last(events,task.id).reason?.kind).toBe("usage_limit");
      expect(team.replacements(task,agents)).toEqual([]);
    }
  });

  it("revokes metered access between implementation and review while leaving subscriptions available", async () => {
    const api = new Tool("claude", () => approve);
    const codex = new Tool("codex", () => {
      sharedLimits.setMetered(false);
      return file("notes.md","ok");
    });
    const gemini = new Tool("gemini", () => approve);
    const paid: TeamAgent = {...vera, id:"paid", tool:"conn_abcdefghijk",toolName:"Hosted"};
    const agents = [bea, paid, {...vera, priority:2}];
    const events: TeamEvent[] = [];
    const team = run(agents,{},events,{plan:single, adapters:{codex,claude:api,gemini,
      connections:{adapter:()=>api, billing:()=>"api", statuses:async()=>[]}}});
    try {
      sharedLimits.setMetered(true);
      expect(team.preview()[0]?.routes.join(" ")).toContain("Metered API");
      await team.start();
      expect(api.prompts).toHaveLength(0);
      expect(gemini.prompts).toHaveLength(1);
      expect(last(events,"t1").status).toBe("done");
    } finally { sharedLimits.setMetered(false); }
  });

  it("never moves work to a metered API on its own after a technical failure, even with metered use allowed", async () => {
    const single = { ...plan, tasks: [plan.tasks[0]!] };
    const paid: TeamAgent = { ...cleo, id: "paid", tool: "conn_abcdefghijk", toolName: "Hosted" };
    const spend = async (agents: TeamAgent[], claude: Tool) => {
      const api = new Tool("claude", () => file("notes.md", "paid"));
      const codex = new Tool("codex", () => ({ broken: true }));
      const events: TeamEvent[] = [];
      const team = run(agents, {}, events, { plan: single, adapters: { codex, claude, gemini: new Tool("gemini", () => approve), connections: { adapter: () => api, billing: () => "api", statuses: async () => [] } } });
      try {
        sharedLimits.setMetered(true);
        await team.start();
      } finally { sharedLimits.setMetered(false); }
      return { api, events };
    };
    // Only a metered agent could take over: nothing is billed, and the task does not pass.
    const alone = await spend([bea, paid, vera], new Tool("claude", () => approve));
    expect(alone.api.prompts).toHaveLength(0);
    expect(["failed", "blocked"]).toContain(last(alone.events, "t1").status);
    // With a subscription agent in the team, it takes over.
    const other = await spend([bea, cleo, paid, vera], new Tool("claude", () => file("notes.md", "free")));
    expect(other.api.prompts).toHaveLength(0);
    expect(last(other.events, "t1")).toMatchObject({ status: "done", agentId: "b2" });
  });

  it("never sends the next task to a metered API when the subscription's limit is recorded as in the app", async () => {
    // The real adapters record the limit, so the tool also leaves the team list (team()) for the tasks after.
    const two = parsePlan({ goal: "Two notes", tasks: [
      { id: "t1", title: "Notes", role: "Builder", goal: "Write notes", dependsOn: [], deliverables: ["notes.md"] },
      { id: "t2", title: "Page", role: "Builder", goal: "Write the page", dependsOn: [], deliverables: ["index.html"] },
    ] }, roles);
    const paid: TeamAgent = { ...cleo, id: "paid", name: "Hosted", tool: "conn_abcdefghijk", toolName: "Hosted" };
    const api = new Tool("claude", (p) => file(isPage(p) ? "index.html" : "notes.md", "paid"));
    const codex = recordLimits(new Tool("codex", () => ({ limit: true, resetsAt: Math.floor(Date.now() / 1000) + 3600 })), sharedLimits);
    const events: TeamEvent[] = [];
    const team = run([bea, paid, vera], {}, events, { plan: two, adapters: { codex, gemini: new Tool("gemini", () => approve), connections: { adapter: () => api, billing: () => "api", statuses: async () => [] } } as never });
    try {
      sharedLimits.setMetered(true);
      await team.start();
    } finally { sharedLimits.setMetered(false); sharedLimits.confirm("codex"); }
    expect(api.prompts).toHaveLength(0);
    expect(last(events, "t2")).toMatchObject({ status: "blocked", reason: { kind: "usage_limit" } });
  });

  it("never gives a failed reviewer's review to a metered API", async () => {
    const rex: TeamAgent = { ...vera, id: "r2", name: "Rex", priority: 2, tool: "conn_abcdefghijk", toolName: "Hosted" };
    const api = new Tool("claude", () => approve);
    const codex = new Tool("codex", () => file("notes.md", "notes"));
    const gemini = new Tool("gemini", () => ({ broken: true }));
    const events: TeamEvent[] = [];
    const team = run([bea, vera, rex], {}, events, { plan: single, adapters: { codex, gemini, connections: { adapter: () => api, billing: () => "api", statuses: async () => [] } } as never });
    try {
      sharedLimits.setMetered(true);
      await team.start();
    } finally { sharedLimits.setMetered(false); }
    expect(api.prompts).toHaveLength(0);
    expect(last(events, "t1").status).not.toBe("done");
  });

  it("requires explicit selection for metered recovery and rechecks consent", async () => {
    const api = new Tool("claude", () => file("notes.md","ok"));
    const codex = new Tool("codex", () => ({limit:true}));
    const gemini = new Tool("gemini", () => approve);
    const paid: TeamAgent = {...cleo, tool:"conn_abcdefghijk",toolName:"Hosted"};
    const agents: TeamAgent[] = [{...bea, backups:[paid.id]}, paid, {...bo,tool:"kimi", permissions:[]}, vera];
    const events: TeamEvent[] = [];
    const team = run(agents,{},events,{plan:single, adapters:{codex,claude:api,gemini,
      connections:{adapter:()=>api, billing:()=>"api", statuses:async()=>[]}}});
    expect(sharedLimits.allowMetered).toBe(false);
    await team.start();
    expect(last(events,"t1").reason?.suggestions).toEqual([]);
    try {
      sharedLimits.setMetered(true);
      expect(team.replacements(single.tasks[0]!,agents)).toEqual([{id:paid.id,label:expect.stringContaining("Metered API")}]);
      expect(api.prompts).toHaveLength(0);
      sharedLimits.setMetered(false);
      await expect(team.retry("t1",agents,undefined,{switchTo:paid.id})).rejects.toThrow();
      expect(api.prompts).toHaveLength(0);
      sharedLimits.setMetered(true);
      await team.retry("t1",agents,undefined,{switchTo:paid.id});
      expect(api.prompts).toHaveLength(1);
      expect(api.prompts[0]).toContain("Checkpoint");
      expect(last(events,"t1").status).toBe("done");
    } finally { sharedLimits.setMetered(false); }
  });
});
