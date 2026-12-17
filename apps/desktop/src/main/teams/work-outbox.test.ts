import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isCritical, WorkLogPublisher, WorkNotStored, type WorkKind } from "./work-log";

// The outbox for the shared work log: critical entries (finished tasks, agent status, review results) are never lost,
// not when the server's traffic guard does not store them, not when the outbox is full, and not across a restart.

type Q = (projectId: string, opId: string, kind: WorkKind, info: Record<string, unknown>) => void;
const P = "11111111-1111-4111-8111-111111111111";
const link = { sharedProjectId: P, userId: "u" };
const tick = () => new Promise((r) => setTimeout(r, 0));
// A clock that moves forward to the timers it fires.
const timers = () => {
  const due: { fn: () => void; ms: number; at: number }[] = [];
  let clock = 1_000_000;
  return {
    due,
    now: () => clock,
    setTimer: (fn: () => void, ms: number) => { due.push({ fn, ms, at: clock + ms }); return due.length; },
    fire: () => { const all = due.splice(0); clock = Math.max(clock, ...all.map((t) => t.at)); for (const t of all) t.fn(); },
  };
};
const queueOf = (p: WorkLogPublisher) => (p as unknown as { queue: Q }).queue.bind(p) as Q;
const done = (n: number) => ({ runId: "r", taskId: `t${n}`, status: "done", done: 1, total: 2, title: "T" });
const working = (n: number, step = 0) => ({ runId: "r", taskId: `t${n}`, status: "working", done: step, total: 2, title: "T" });

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-outbox-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("work log outbox", () => {
  it("the same rule as the server decides what is critical", () => {
    expect(isCritical({ kind: "task.progress", info: done(1) })).toBe(true);
    expect(isCritical({ kind: "task.progress", info: working(1) })).toBe(false);
    expect(isCritical({ kind: "workspace.version", info: { version: 3 } })).toBe(false);
    expect(isCritical({ kind: "review.status", info: { status: "approved" } })).toBe(true);
    expect(isCritical({ kind: "agent.activity", info: { action: "task_failed" } })).toBe(true);
  });

  it("an entry the server did not store stays in the outbox and is sent again after the server's wait", async () => {
    const t = timers();
    const sent: string[] = [];
    let refuse = true;
    const p = new WorkLogPublisher({ linkFor: () => link, setTimer: t.setTimer, now: t.now, append: async (_p, opId) => { if (refuse) { refuse = false; throw new WorkNotStored(15_000); } sent.push(opId); } });
    queueOf(p)(P, "review-1", "review.status", { runId: "r", taskId: "t1", status: "approved", title: "T", round: 1 });
    await tick(); await tick();
    expect(sent).toEqual([]);
    expect(p.pending()).toBe(1);
    expect(t.due.map((d) => d.ms)).toEqual([15_000]);
    t.fire(); await tick(); await tick();
    expect(sent).toEqual(["review-1"]);
    expect(p.pending()).toBe(0);
  });

  it("a network failure is retried by itself, with a growing pause, without waiting for a new event", async () => {
    const t = timers();
    let fails = 2;
    const sent: string[] = [];
    const p = new WorkLogPublisher({ linkFor: () => link, setTimer: t.setTimer, now: t.now, append: async (_p, opId) => { if (fails-- > 0) throw new Error("fetch failed"); sent.push(opId); } });
    queueOf(p)(P, "a", "agent.activity", { action: "task_done", runId: "r", taskId: "t1", title: "T" });
    await tick(); await tick();
    expect(t.due.at(-1)!.ms).toBe(2_000);
    t.fire(); await tick(); await tick();
    expect(t.due.at(-1)!.ms).toBe(4_000);
    t.fire(); await tick(); await tick();
    expect(sent).toEqual(["a"]);
  });

  it("under heavy load critical entries are never dropped; running progress is coalesced to the newest per task", async () => {
    const t = timers();
    let open = false;
    const sent: { opId: string; info: Record<string, unknown> }[] = [];
    const p = new WorkLogPublisher({ linkFor: () => link, setTimer: t.setTimer, now: t.now, perMinute: 1_000_000, append: async (_p, opId, _k, info) => { if (!open) throw new Error("offline"); sent.push({ opId, info }); } });
    const q = queueOf(p);
    // Offline while 12 agents work: 300 finished tasks and many progress steps.
    for (let i = 0; i < 300; i++) q(P, `done-${i}`, "task.progress", done(i));
    for (let step = 0; step < 50; step++) for (let a = 0; a < 12; a++) q(P, `w-${a}-${step}`, "task.progress", working(1000 + a, step % 2));
    await tick();
    // All 300 critical entries are waiting. Running progress gave way to them (the outbox holds 200 + critical).
    expect(p.pending()).toBe(300);
    open = true;
    for (let i = 0; i < 20 && p.pending(); i++) { t.fire(); await tick(); await tick(); await new Promise((r) => setTimeout(r, 0)); }
    while (p.pending()) { t.fire(); await p.flush(); }
    const ids = new Set(sent.map((s) => s.opId));
    for (let i = 0; i < 300; i++) expect(ids.has(`done-${i}`)).toBe(true);
  });

  it("running progress is coalesced to the newest per task while it waits", async () => {
    let open = false;
    const sent: string[] = [];
    const t = timers();
    const p = new WorkLogPublisher({ linkFor: () => link, setTimer: t.setTimer, now: t.now, perMinute: 1_000_000, append: async (_p, opId) => { if (!open) throw new Error("offline"); sent.push(opId); } });
    const q = queueOf(p);
    for (let step = 0; step < 50; step++) for (let a = 0; a < 12; a++) q(P, `w-${a}-${step}`, "task.progress", working(a, step % 2));
    await tick();
    // One per task besides the one that was in flight when the first send failed.
    expect(p.pending()).toBe(13);
    open = true;
    t.fire();
    await p.flush();
    expect(sent.filter((id) => id.startsWith("w-0-"))).toEqual(["w-0-0", "w-0-49"]);
  });

  it("over the outbox bound, only progress and versions give way", async () => {
    const p = new WorkLogPublisher({ linkFor: () => link, append: async () => { throw new Error("offline"); }, setTimer: () => 0 });
    const q = queueOf(p);
    for (let i = 0; i < 150; i++) q(P, `w-${i}`, "task.progress", working(i));
    for (let i = 0; i < 150; i++) q(P, `d-${i}`, "agent.activity", { action: "task_done", runId: "r", taskId: `t${i}`, title: "T" });
    await tick();
    const box = (p as unknown as { outbox: { opId: string }[] }).outbox.map((e) => e.opId);
    expect(box.filter((id) => id.startsWith("d-")).length).toBe(150);
    expect(box.length).toBe(200);
  });

  it("entries still waiting survive a restart (kept on disk) and are sent then", async () => {
    const file = path.join(dir, "work-outbox.json");
    const first = new WorkLogPublisher({ linkFor: () => link, file, append: async () => { throw new Error("offline"); }, setTimer: () => 0 });
    queueOf(first)(P, "fin", "agent.activity", { action: "run_done", runId: "r", title: "T" });
    await tick();
    expect(JSON.parse(fs.readFileSync(file, "utf8")).outbox).toHaveLength(1);
    const sent: string[] = [];
    const second = new WorkLogPublisher({ linkFor: () => link, file, append: async (_p, opId) => { sent.push(opId); } });
    await tick(); await second.flush();
    expect(sent).toEqual(["fin"]);
    expect(JSON.parse(fs.readFileSync(file, "utf8")).outbox).toHaveLength(0);
  });

  it("entries are sent only under the account they were made under, never after a sign-out or under another account", async () => {
    const t = timers();
    let who: string | null = "host|ann";
    const sent: { opId: string; as: string | null }[] = [];
    const file = path.join(dir, "work-outbox.json");
    let online = false;
    const p = new WorkLogPublisher({ linkFor: () => link, file, owner: () => who, setTimer: t.setTimer, now: t.now, append: async (_p, opId) => { if (!online) throw new Error("offline"); sent.push({ opId, as: who }); } });
    queueOf(p)(P, "ann-done", "agent.activity", { action: "task_done", runId: "r", taskId: "t1", title: "T" });
    await tick(); await tick();
    // Ann signs out and Bob signs in on the same computer (same shared project): Ann's entry is not sent as Bob.
    who = null;
    queueOf(p)(P, "nobody", "agent.activity", { action: "task_done", runId: "r", taskId: "t2", title: "T" });
    who = "host|bob";
    online = true;
    queueOf(p)(P, "bob-done", "agent.activity", { action: "task_done", runId: "r2", taskId: "t1", title: "T" });
    for (let i = 0; i < 5; i++) { t.fire(); await p.flush(); }
    expect(sent).toEqual([{ opId: "bob-done", as: "host|bob" }]);
    expect(p.pending()).toBe(1);
    // The same user on another backend (Dev and Commercial) is another owner.
    who = "other-host|ann";
    for (let i = 0; i < 3; i++) { t.fire(); await p.flush(); }
    expect(sent.map((s) => s.opId)).toEqual(["bob-done"]);
    // A restart keeps the owner; Ann signs in again and her entry is sent as her.
    const again = new WorkLogPublisher({ linkFor: () => link, file, owner: () => "host|ann", setTimer: t.setTimer, now: t.now, append: async (_p, opId) => { sent.push({ opId, as: "host|ann" }); } });
    await tick(); await again.flush();
    expect(sent.at(-1)).toEqual({ opId: "ann-done", as: "host|ann" });
    expect(again.pending()).toBe(0);
  });

  it("an entry left without an owner on disk is never sent", async () => {
    const file = path.join(dir, "work-outbox.json");
    fs.writeFileSync(file, JSON.stringify({ outbox: [{ projectId: P, opId: "x", kind: "agent.activity", info: { action: "run_done" } }] }));
    const sent: string[] = [];
    const p = new WorkLogPublisher({ linkFor: () => link, file, append: async (_p, opId) => { sent.push(opId); } });
    await tick(); await p.flush();
    expect(sent).toEqual([]);
    expect(p.pending()).toBe(0);
  });

  it("a project that must wait does not hold up other projects", async () => {
    const t = timers();
    const Q = "22222222-2222-4222-8222-222222222222";
    const sent: string[] = [];
    const p = new WorkLogPublisher({ linkFor: () => link, setTimer: t.setTimer, now: t.now, perMinute: 1_000_000, append: async (projectId, opId) => { if (projectId === P) throw new WorkNotStored(60_000); sent.push(opId); } });
    const q = queueOf(p);
    q(P, "p-1", "agent.activity", { action: "task_done", runId: "r", taskId: "t1", title: "T" });
    q(Q, "q-1", "agent.activity", { action: "task_done", runId: "r", taskId: "t1", title: "T" });
    q(Q, "q-2", "review.status", { runId: "r", taskId: "t1", status: "approved", title: "T", round: 1 });
    await tick(); await p.flush();
    expect(sent).toEqual(["q-1", "q-2"]);
    expect(p.pending()).toBe(1);
    expect(t.due.at(-1)!.ms).toBe(60_000);
  });

  it("at the memory guard the oldest critical entries of that project are given up, counted and reported, never silently, and other projects are untouched", async () => {
    const lost: [string, number][] = [];
    const file = path.join(dir, "work-outbox.json");
    const Q = "22222222-2222-4222-8222-222222222222";
    const p = new WorkLogPublisher({ linkFor: () => link, file, onLost: (projectId, n) => lost.push([projectId, n]), append: async () => { throw new Error("offline"); }, setTimer: () => 0 });
    const q = queueOf(p);
    q(Q, "q-keep", "agent.activity", { action: "task_done", runId: "r", taskId: "t", title: "T" });
    for (let i = 0; i < 20_005; i++) q(P, `d-${i}`, "agent.activity", { action: "task_done", runId: "r", taskId: `t${i}`, title: "T" });
    await tick();
    const box = (p as unknown as { outbox: { opId: string; projectId: string }[] }).outbox;
    expect(box.filter((e) => e.projectId === P).length).toBe(20_000);
    expect(box.some((e) => e.opId === "q-keep")).toBe(true);
    expect(lost.reduce((a, [, n]) => a + n, 0)).toBe(5);
    expect(lost.every(([id]) => id === P)).toBe(true);
    expect(p.lostView()).toEqual({ [P]: 5 });
    // The count survives a restart, so the notice does not disappear with the app.
    const again = new WorkLogPublisher({ linkFor: () => link, file, append: async () => { throw new Error("offline"); }, setTimer: () => 0 });
    expect(again.lostView()).toEqual({ [P]: 5 });
  }, 60_000);
});
