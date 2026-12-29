// Work that paused only because a subscription's usage limit was reached goes on by itself when the limit has reset
// (Settings → AI, off by default). The main process decides: never before the reset, never with an unknown one, never on
// something that costs money, never a run the person stopped, and at most a few times. Scripted fakes only.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sharedLimits } from "../providers/limits-store.js";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderId, type ProviderStatus, type ToolId } from "../providers/types.js";
import { autoResume, MAX_AUTO_RESUMES, RESET_MARGIN_MS } from "./auto-resume.js";
import { CheckpointStore, type RunCheckpoint } from "./checkpoint.js";
import { parsePlan } from "./plan.js";
import { DEFAULT_LIMITS, type TeamAgent, type TeamEvent } from "./runner.js";
import { TeamService, type RetryPrepared } from "./team-service.js";

// The workspace is a folder inside the test's own: the undo history is kept beside it (history.ts historyRoot).
let root: string;
let dir: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "orq-auto-")); dir = path.join(root, "ws"); fs.mkdirSync(dir); });
afterEach(() => { sharedLimits.setMetered(false); fs.rmSync(root, { recursive: true, force: true }); });

const bea: TeamAgent = { id: "bea", name: "Bea", role: "Builder", priority: 1, tool: "codex", model: null, effort: null };
const vera: TeamAgent = { id: "vera", name: "Vera", role: "Code Reviewer", priority: 1, tool: "gemini", model: null, effort: null };
const paid: TeamAgent = { id: "paid", name: "Paid", role: "Builder", priority: 0, tool: "conn_abcdefghijk", toolName: "Hosted", model: null, effort: null };
const plan = parsePlan({ goal: "G", tasks: [
  { id: "t1", title: "Notes", role: "Builder", goal: "Write notes", dependsOn: [], deliverables: ["notes.md"] },
  { id: "t2", title: "Page", role: "Builder", goal: "Write page", dependsOn: ["t1"], deliverables: ["page.md"] },
] }, ["Builder", "Code Reviewer"]);
const RESET = Math.ceil(Date.now() / 1000) + 3600;
const DUE = RESET * 1000 + RESET_MARGIN_MS;

type Say = "ok" | "hang" | { resetsAt?: number };
function app(say: () => Say, agents: TeamAgent[] = [bea, vera]) {
  const calls: string[] = [];
  const adapter = (id: string) => ({
    id, async status() { return { provider: id, name: id, installed: true, version: "1", signedIn: true, plan: "pro", subscription: true, models: [], limits: [], problem: null } as unknown as ProviderStatus; },
    chat(r: ChatRequest) {
      const q = new EventQueue<ChatEvent>();
      calls.push(id);
      const s = r.text.includes("<orqestra-review>") ? "review" : say();
      const name = r.text.includes("exactly these files: notes.md") ? "notes.md" : "page.md";
      if (s !== "hang") setTimeout(() => {
        if (typeof s === "object") q.push({ type: "failed", reason: "usage_limit", message: "Limit.", text: "", ...(s.resetsAt ? { resetsAt: s.resetsAt } : {}) });
        else q.push({ type: "completed", text: s === "review" ? '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>' : `Done.\n<orqestra-file path="${name}">\nx\n</orqestra-file>`, usage: null, limits: [] });
        q.end();
      }, 1);
      return { events: q, stop: () => { q.push({ type: "cancelled", text: "" }); q.end(); } };
    },
  });
  const adapters = { ...Object.fromEntries((["codex", "claude", "gemini"] as ProviderId[]).map((t) => [t, adapter(t)])), connections: { adapter: () => adapter("paid"), billing: () => "api", statuses: async () => [] } };
  const store = new CheckpointStore(path.join(dir, ".cps"));
  const open = () => new TeamService(adapters as never, () => dir, () => dir, undefined, () => null, store);
  const payload = { runId: "r1", projectId: "p1", agents };
  const go = (start: (emit: (id: string, e: TeamEvent) => void) => void) => new Promise<TeamEvent[]>((resolve) => { const events: TeamEvent[] = []; start((_id, e) => { events.push(e); if (e.type === "run-finished") setTimeout(() => resolve(events), 5); }); }); // after the service let go of the run
  return { calls, open, payload, go, start: (s: TeamService) => go((emit) => void s.start({ ...payload, plan }, emit)) };
}
const end = (events: TeamEvent[]) => (events.at(-1) as { status: string }).status;

describe("going on by itself after a usage limit", () => {
  it("waits for the reset and a margin, then finishes the task and those that waited for it", async () => {
    let limited = true;
    const a = app(() => (limited ? { resetsAt: RESET } : "ok"));
    const s = a.open();
    expect(end(await a.start(s))).toBe("failed");
    expect(s.prepareAutoResume(a.payload, Date.now())).toEqual({ later: DUE });
    expect(s.prepareAutoResume(a.payload, DUE - 1)).toEqual({ later: DUE });
    expect(a.calls).toHaveLength(1);
    limited = false;
    const r = s.prepareAutoResume(a.payload, DUE);
    if (!("prepared" in r)) throw new Error("not due");
    expect(r.prepared.taskIds).toEqual(["t1"]);
    // Once at a time.
    expect(s.prepareAutoResume(a.payload, DUE)).toMatchObject({ later: expect.any(Number) });
    expect(await s.retryReadiness(r.prepared)).toBeNull();
    expect(end(await a.go((emit) => s.launchRetry(r.prepared, emit)))).toBe("done");
    expect(s.prepareAutoResume(a.payload, DUE)).toEqual({ never: expect.any(String) });
  });

  it("goes on after the app was restarted, from the saved record", async () => {
    let limited = true;
    const a = app(() => (limited ? { resetsAt: RESET } : "ok"));
    await a.start(a.open());
    limited = false;
    const s = a.open();
    expect(s.prepareAutoResume(a.payload, Date.now())).toEqual({ later: DUE });
    const r = s.prepareAutoResume(a.payload, DUE);
    if (!("prepared" in r)) throw new Error("not due");
    expect(end(await a.go((emit) => s.launchRetry(r.prepared, emit)))).toBe("done");
  });

  it("never without a known reset, nor with one that had already passed when the limit was reported", async () => {
    for (const say of [{}, { resetsAt: Math.floor(Date.now() / 1000) - 60 }]) {
      const a = app(() => say);
      const s = a.open();
      await a.start(s);
      expect(s.prepareAutoResume(a.payload, DUE + 1e9)).toEqual({ never: expect.any(String) });
      expect(a.open().prepareAutoResume(a.payload, DUE + 1e9)).toEqual({ never: expect.any(String) });
      expect(a.calls).toHaveLength(1);
      fs.rmSync(path.join(dir, ".cps"), { recursive: true });
    }
  });

  it("never a run the person stopped, also after a restart", async () => {
    // Two tasks side by side: one reaches the limit, the other works until the person presses Stop.
    const side = { ...plan, tasks: plan.tasks.map((t) => ({ ...t, dependsOn: [] })) };
    let n = 0;
    const cleo: TeamAgent = { ...bea, id: "cleo", name: "Cleo", tool: "claude", priority: 2 };
    const a = app(() => ((n += 1) === 1 ? { resetsAt: RESET } : "hang"), [bea, cleo, vera]);
    const s = a.open();
    const events = a.go((emit) => void s.start({ ...a.payload, plan: side, mode: "team" }, (id, e) => { emit(id, e); if (e.type === "task" && e.status === "failed") setTimeout(() => s.stop("r1"), 5); }));
    expect(end(await events)).toBe("stopped");
    expect(s.prepareAutoResume(a.payload, DUE)).toEqual({ never: expect.any(String) });
    expect(a.open().prepareAutoResume(a.payload, DUE)).toEqual({ never: expect.any(String) });
  });

  it("stops after a few times in a row, counted across restarts; the person's own Retry starts the count again", async () => {
    let reset = RESET;
    const a = app(() => ({ resetsAt: reset }));
    let s = a.open();
    await a.start(s);
    for (let i = 0; i < MAX_AUTO_RESUMES; i += 1) {
      const now = reset * 1000 + RESET_MARGIN_MS;
      if (i === 1) s = a.open();
      const r = s.prepareAutoResume(a.payload, now);
      if (!("prepared" in r)) throw new Error(`not due (${i})`);
      reset += 3600;
      await a.go((emit) => s.launchRetry(r.prepared, emit));
    }
    expect(a.calls).toHaveLength(1 + MAX_AUTO_RESUMES);
    const later = reset * 1000 + RESET_MARGIN_MS;
    expect(s.prepareAutoResume(a.payload, later)).toEqual({ never: expect.any(String) });
    expect(a.open().prepareAutoResume(a.payload, later)).toEqual({ never: expect.any(String) });
    await a.go((emit) => s.launchRetry(s.prepareRetry({ ...a.payload, taskId: "t1" }), emit));
    expect(s.prepareAutoResume(a.payload, later)).toHaveProperty("prepared");
  });

  it("goes on with the requests and the cost budget that were left, also after a restart", async () => {
    let limited = true;
    let resumed = 0;
    const a = app(() => (limited ? { resetsAt: RESET } : (resumed += 1, "ok")));
    await a.start(a.open());
    const file = path.join(dir, ".cps", "r1.json");
    const saved = JSON.parse(fs.readFileSync(file, "utf8")) as RunCheckpoint;
    expect(saved.callsLeft).toBe(DEFAULT_LIMITS.maxCalls - 1);
    limited = false;
    const attempt = async (left: Partial<RunCheckpoint>, start: (s: TeamService) => RetryPrepared) => {
      fs.writeFileSync(file, JSON.stringify({ ...saved, ...left }));
      resumed = 0;
      const s = a.open();
      const events = await a.go((emit) => s.launchRetry(start(s), emit));
      return { status: end(events), next: s.prepareAutoResume(a.payload, DUE), left: (JSON.parse(fs.readFileSync(file, "utf8")) as RunCheckpoint) };
    };
    const auto = (s: TeamService) => { const r = s.prepareAutoResume({ ...a.payload, budget: { maxMicros: 1000, spentMicros: 0 } }, DUE); if (!("prepared" in r)) throw new Error("not due"); return r.prepared; };
    const byHand = (s: TeamService) => s.prepareRetry({ ...a.payload, taskId: "t1", budget: { maxMicros: 1000, spentMicros: 0 } });
    // One request left: one is made, and the run ends at its own limit, which only the person can lift.
    expect(await attempt({ callsLeft: 1 }, auto)).toMatchObject({ status: "failed", next: { never: expect.any(String) }, left: { callsLeft: 0 } });
    expect(resumed).toBe(1);
    // The cost budget is spent, whatever the window sends: nothing is asked.
    expect(await attempt({ budget: { maxMicros: 1000, spentMicros: 1000 } }, auto)).toMatchObject({ status: "failed" });
    expect(resumed).toBe(0);
    // The person's own Retry gets a fresh budget, as before.
    expect(await attempt({ callsLeft: 0, budget: { maxMicros: 1000, spentMicros: 1000 } }, byHand)).toMatchObject({ status: "done" });
  });

  it("never uses an agent that costs money, also when the person allows metered use", async () => {
    let limited = true;
    const a = app(() => (limited ? { resetsAt: RESET } : "ok"));
    const s = a.open();
    await a.start(s);
    limited = false;
    sharedLimits.setMetered(true);
    // The paid agent has the higher priority: a Retry of the person's could use it.
    const r = s.prepareAutoResume({ ...a.payload, agents: [paid, bea, vera] }, DUE);
    if (!("prepared" in r)) throw new Error("not due");
    expect(await s.retryReadiness(r.prepared)).toBeNull();
    expect(end(await a.go((emit) => s.launchRetry(r.prepared, emit)))).toBe("done");
    expect(a.calls).not.toContain("paid");
  });

  it("leaves it to the person when only a paid agent could do or review the work", async () => {
    const a = app(() => ({ resetsAt: RESET }));
    const s = a.open();
    await a.start(s);
    sharedLimits.setMetered(true);
    expect(s.prepareAutoResume({ ...a.payload, agents: [bea, { ...paid, role: "Code Reviewer" }] }, DUE)).toEqual({ never: expect.stringContaining("paid") });
  });

  it("never a run whose files the person took back, one its own limits ended, or one that waits for a paid connection", async () => {
    // The first task writes its file; the second reaches the limit.
    let n = 0;
    const a = app(() => ((n += 1) === 1 ? "ok" : { resetsAt: RESET }));
    const s = a.open();
    await a.start(s);
    expect(s.prepareAutoResume(a.payload, 0)).toHaveProperty("later");
    expect(s.undo(a.payload).removed).toEqual(["notes.md"]);
    expect(s.prepareAutoResume(a.payload, DUE)).toEqual({ never: expect.any(String) });
    expect(a.open().prepareAutoResume(a.payload, DUE)).toEqual({ never: expect.any(String) });
    const limits = new Map([["t1", { provider: "codex" as ToolId, resetsAt: RESET }]]);
    expect(autoResume({ ended: "failed", resumes: 0, limits }, DUE)).toEqual({ due: ["t1"] });
    for (const ended of ["halted", "done", null] as const) expect(autoResume({ ended, resumes: 0, limits }, DUE)).toHaveProperty("never");
    expect(autoResume({ ended: "failed", resumes: 0, limits: new Map([["t1", { provider: "conn_abcdefghijk" as ToolId, resetsAt: RESET }]]) }, DUE)).toHaveProperty("never");
  });
});
