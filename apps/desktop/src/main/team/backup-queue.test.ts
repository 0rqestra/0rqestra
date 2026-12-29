// A usage limit whose only usable backup agent is busy with another task: the task waits for that agent in the queue
// instead of failing, and holds nothing while it waits. Scripted fakes only.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type RunOptions, type TeamAgent, type TeamEvent } from "./runner.js";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-queue-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const bea: TeamAgent = { id: "bea", name: "Bea", role: "Builder", priority: 1, tool: "codex", model: null, effort: null, backups: ["cleo"], backupMode: "auto" };
const cleo: TeamAgent = { id: "cleo", name: "Cleo", role: "Builder", priority: 2, tool: "claude", model: null, effort: null };
const vera: TeamAgent = { id: "vera", name: "Vera", role: "Code Reviewer", priority: 1, tool: "gemini", model: null, effort: null };
const deliver = (of: string) => `Done.\n<orqestra-file path="${of}.md">\n${of}\n</orqestra-file>`;
type Answer = string | "limit" | Promise<string | "limit">;

function make(answer: (tool: ProviderId, of: string, n: number) => Answer, agents: TeamAgent[], ids = ["t1", "t2"], more: Partial<RunOptions> = {}) {
  const plan = parsePlan({ goal: "G", tasks: ids.map((id, i) => ({ id, title: id, role: "Builder", goal: `Write ${id}`, dependsOn: [], deliverables: [`${id}.md`], ...(i < 2 ? { agent: i ? "Cleo" : "Bea" } : {}) })) }, ["Builder", "Code Reviewer"]);
  plan.tasks.forEach((t, i) => { if (i < 2) t.agentId = i ? "cleo" : "bea"; });
  const calls: { tool: ProviderId; of: string; review: boolean; prompt: string }[] = [];
  const events: TeamEvent[] = [];
  const now = new Map<string, number>();
  let peak = 0;
  const adapter = (id: ProviderId): ProviderAdapter => ({
    id, async status() { throw new Error("not used"); },
    chat(r: ChatRequest) {
      const review = r.text.includes("<orqestra-review>");
      const of = /HANDOFF for task ([\w-]+)/.exec(r.text)?.[1] ?? /exactly these files: (\w+)\.md/.exec(r.text)?.[1] ?? "?";
      calls.push({ tool: id, of, review, prompt: r.text });
      const q = new EventQueue<ChatEvent>();
      if (id === "claude") { now.set(id, (now.get(id) ?? 0) + 1); peak = Math.max(peak, now.get(id)!); }
      const a = review ? '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>' : answer(id, of, calls.filter((c) => c.tool === id && !c.review).length);
      void Promise.resolve(a).then((text) => setTimeout(() => {
        if (id === "claude") now.set(id, now.get(id)! - 1);
        q.push(text === "limit" ? { type: "failed", reason: "usage_limit", message: "You've hit your usage limit.", text: "" } : { type: "completed", text, usage: null, limits: [] });
        q.end();
      }, 1));
      return { events: q, stop: () => { q.push({ type: "cancelled", text: "" }); q.end(); } };
    },
  });
  const run = new TeamRun({ plan, agents, adapters: { claude: adapter("claude"), codex: adapter("codex"), gemini: adapter("gemini") }, workspace: dir, cwd: dir, emit: (e) => void events.push(e), mode: "team", limits: { maxParallel: 3 }, ...more });
  const work = (tool: ProviderId) => calls.filter((c) => c.tool === tool && !c.review).map((c) => c.of);
  const states = (id: string) => events.filter((e): e is Extract<TeamEvent, { type: "task" }> => e.type === "task" && e.taskId === id);
  return { run, calls, events, work, states, peak: () => peak };
}
const gate = () => { let open!: (v: string) => void; const wait = new Promise<string>((r) => { open = r; }); return { wait, open }; };

describe("a backup agent that is busy when a usage limit is reached", () => {
  it("is waited for: the task holds no agent and no files meanwhile, then continues from its checkpoint", async () => {
    const g = gate();
    const h = make((tool, of) => (tool === "codex" ? "limit" : of === "t2" ? g.wait : deliver(of)), [bea, cleo, vera]);
    const done = h.run.start();
    await expect.poll(() => h.run.statusOf("t1")).toBe("queued");
    expect(h.states("t1").at(-1)!.note).toBe("Codex reached its usage limit. Queued: waiting for Cleo to be free.");
    await expect.poll(() => (h.run as unknown as { claims: { held(id: string): string[] } }).claims.held("t1")).toEqual([]);
    expect((h.run as unknown as { locks: { owner(id: string): string | undefined } }).locks.owner("bea")).toBeUndefined();
    expect(h.work("claude")).toEqual(["t2"]);
    g.open(deliver("t2"));
    await done;
    expect(h.run.statusOf("t1")).toBe("done");
    expect(h.run.statusOf("t2")).toBe("done");
    // One refused request, one by the backup; the backup never had two tasks at once.
    expect(h.work("codex")).toEqual(["t1"]);
    expect(h.work("claude")).toEqual(["t2", "t1"]);
    expect(h.peak()).toBe(1);
    expect(h.calls.find((c) => c.tool === "claude" && c.of === "t1")!.prompt).toContain("Checkpoint: continue from here");
    expect(h.events.filter((e) => e.type === "switch")).toMatchObject([{ taskId: "t1", fromId: "bea", toId: "cleo", reason: "Codex reached its usage limit" }]);
  });

  it("ends the wait with the reason when the backup reaches its own limit (each other's backups, no circle)", async () => {
    const g = gate();
    const h = make((tool) => (tool === "codex" ? "limit" : g.wait), [bea, { ...cleo, backups: ["bea"], backupMode: "auto" }, vera]);
    const done = h.run.start();
    await expect.poll(() => h.run.statusOf("t1")).toBe("queued");
    g.open("limit");
    await done;
    for (const id of ["t1", "t2"]) expect(h.states(id).at(-1)).toMatchObject({ status: "failed", reason: { kind: "usage_limit" } });
    expect(h.work("codex")).toHaveLength(1);
    expect(h.work("claude")).toHaveLength(1);
  });

  it("ends the wait when the backup is taken out of the team", async () => {
    const g = gate();
    let team = [bea, cleo, vera];
    const h = make((tool) => (tool === "codex" ? "limit" : g.wait), team, ["t1", "t2"], { agentsNow: () => team });
    const done = h.run.start();
    await expect.poll(() => h.run.statusOf("t1")).toBe("queued");
    team = [bea, vera];
    g.open(deliver("t2"));
    await done;
    expect(h.states("t1").at(-1)).toMatchObject({ status: "failed", reason: { kind: "usage_limit" } });
    expect(h.work("claude")).toEqual(["t2"]);
  });

  it("ends with the run when it is stopped, without a request", async () => {
    const h = make((tool) => (tool === "codex" ? "limit" : new Promise<string>(() => {})), [bea, cleo, vera]);
    const done = h.run.start();
    await expect.poll(() => h.run.statusOf("t1")).toBe("queued");
    h.run.stop();
    await done;
    expect(h.run.statusOf("t1")).toBe("stopped");
    expect(h.calls).toHaveLength(2);
    // A later retry starts afresh: nothing is left waiting.
    void h.run.retry("t1", [bea, cleo, vera]);
    await expect.poll(() => h.work("codex").length).toBe(2);
    h.run.stop();
  });

  it("only waits for the backups the person chose, and never goes back to an agent already tried", async () => {
    // Dan may do the work too, but he is not Bea's backup: he is not given the task.
    const dan: TeamAgent = { ...cleo, id: "dan", name: "Dan", priority: 9, tool: "gemini" };
    const g = gate();
    const h = make((tool, of) => (tool === "codex" ? "limit" : of === "t2" ? g.wait : deliver(of)), [bea, cleo, dan, vera]);
    const done = h.run.start();
    await expect.poll(() => h.run.statusOf("t1")).toBe("queued");
    g.open(deliver("t2"));
    await done;
    expect(h.work("gemini")).toEqual([]);
    expect(h.states("t1").at(-1)).toMatchObject({ status: "done", agentId: "cleo" });
  });

  it("asks first when the person wants to be asked, also about a busy backup", async () => {
    const g = gate();
    const h = make((tool, of) => (tool === "codex" ? "limit" : of === "t2" ? g.wait : deliver(of)), [{ ...bea, backupMode: "ask" }, cleo, vera]);
    const done = h.run.start();
    await expect.poll(() => h.run.statusOf("t1")).toBe("blocked");
    expect(h.states("t1").at(-1)).toMatchObject({ reason: { kind: "usage_limit", backup: { id: "cleo" } } });
    g.open(deliver("t2"));
    await done;
    expect(h.work("claude")).toEqual(["t2"]);
  });
});
