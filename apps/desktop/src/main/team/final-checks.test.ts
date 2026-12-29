// The app is closed after the last task was approved and before the checks of the whole result ran (the files together,
// the project's tests): they run when the run goes on, and the run is not finished before that. Scripted fakes only.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { CheckpointStore, type RunState } from "./checkpoint.js";
import { isVerified } from "./mission.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type RunOptions, type TeamAgent, type TeamEvent } from "./runner.js";
import { TeamService } from "./team-service.js";

// The workspace is a folder inside the test's own: the undo history is kept beside it (history.ts historyRoot).
let root: string;
let dir: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "orq-final-")); dir = path.join(root, "ws"); fs.mkdirSync(dir); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const agents: TeamAgent[] = [
  { id: "dev", name: "Dev", role: "Developer", priority: 1, tool: "codex", model: null, effort: null },
  { id: "rev", name: "Rev", role: "Reviewer", priority: 1, tool: "claude", model: null, effort: null },
];
const plan = () => parsePlan({ goal: "G", tasks: [
  { id: "t1", title: "Sums", role: "Developer", goal: "Build a.js", dependsOn: [], deliverables: ["a.js"] },
  { id: "t2", title: "Page", role: "Developer", goal: "Build b.js", dependsOn: ["t1"], deliverables: ["b.js"] },
] }, ["Developer", "Reviewer"]);
const file = (p: string, c: string) => `Done.\n<orqestra-file path="${p}">\n${c}\n</orqestra-file>`;
const GOOD = 'import { total } from "./a.js";\nexport const x = total;';
const BAD = 'import { sum } from "./a.js";\nexport const x = sum;';

function make(first: string, more: Partial<RunOptions> = {}) {
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
  const calls: { review: boolean; prompt: string }[] = [];
  const events: TeamEvent[] = [];
  const moments: RunState[] = [];
  const tests: string[] = [];
  const adapter = (id: ProviderId): ProviderAdapter => ({
    id, async status() { return { provider: id, name: id, installed: true, version: "1", signedIn: true, plan: "pro", subscription: true, models: [], limits: [], problem: null } as ProviderStatus; },
    chat(r: ChatRequest) {
      const p = r.text;
      const review = p.includes("<orqestra-review>");
      calls.push({ review, prompt: p });
      const q = new EventQueue<ChatEvent>();
      const text = review ? '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>'
        : p.includes("Deliver exactly these files: a.js") ? file("a.js", "export const total = 1;") : file("b.js", p.includes("does not export it") ? GOOD : first);
      setTimeout(() => { q.push({ type: "completed", text, usage: null, limits: [] }); q.end(); }, 1);
      return { events: q, stop: () => { q.push({ type: "cancelled", text: "" }); q.end(); } };
    },
  });
  const adapters = { claude: adapter("claude"), codex: adapter("codex"), gemini: adapter("gemini") };
  const checks: RunOptions["checks"] = { mode: "local", async run(id) { tests.push(id); return { ok: true, code: 0, output: "3 passed", note: "npm test: passed" } as never; } };
  const run = new TeamRun({ plan: plan(), agents, adapters, workspace: dir, cwd: dir, mode: "team", emit: (e) => void events.push(e), checkpoints: { save: (s) => void moments.push(JSON.parse(JSON.stringify(s)) as RunState) }, checks, ...more });
  const finished = () => events.filter((e): e is Extract<TeamEvent, { type: "run-finished" }> => e.type === "run-finished").at(-1);
  return { run, calls, events, moments, tests, finished, adapters, checks };
}
const allDone = (s: RunState) => Object.values(s.status).every((x) => x === "done");

describe("the checks of the whole result after the app was closed", () => {
  it("run when the run goes on, without asking an agent when they pass, and only then is the run done", async () => {
    const first = make(GOOD);
    await first.run.start();
    const closed = first.moments.find(allDone)!;
    const h = make(GOOD, { restore: closed });
    expect(h.finished()).toBeUndefined();
    await h.run.check(agents);
    expect(h.calls).toHaveLength(0);
    expect(h.events[0]).toEqual({ type: "run-resumed", taskIds: [] });
    expect(h.events.find((e) => e.type === "integration")).toMatchObject({ result: { state: "passed" } });
    expect(h.tests.filter((x) => x === "test")).toHaveLength(1);
    expect(h.finished()).toMatchObject({ status: "done", summary: expect.stringContaining("tests pass") });
    // What the reviewer approved before the restart is still in the task's result.
    const result = h.events.filter((e): e is Extract<TeamEvent, { type: "result" }> => e.type === "result" && e.result.taskId === "t2").at(-1)!.result;
    expect(isVerified(result)).toBe(true);
    expect(result.verification.map((v) => v.check).join("\n")).toMatch(/Review approved by Rev/);
  });

  it("never let an approval cover a file that was changed or removed after it, with or without a restart", async () => {
    const edits: Record<string, () => void> = {
      changed: () => fs.appendFileSync(path.join(dir, "b.js"), "\n// by hand"),
      removed: () => fs.rmSync(path.join(dir, "b.js")),
    };
    for (const [how, edit] of Object.entries(edits)) for (const restart of [true, false]) {
      const first = make(GOOD);
      await first.run.start();
      const h = restart ? make(GOOD, { restore: first.moments.find(allDone)! }) : first;
      edit();
      const from = h.events.length;
      await h.run.check(agents);
      const events = h.events.slice(from);
      const what = `${how}, ${restart ? "restarted" : "still open"}`;
      const last = (id: string) => events.filter((e): e is Extract<TeamEvent, { type: "result" }> => e.type === "result" && e.result.taskId === id).at(-1)!.result;
      expect(events.find((e) => e.type === "task" && e.taskId === "t2"), what).toMatchObject({ status: "unverified", note: expect.stringContaining("b.js") });
      expect(isVerified(last("t2")), what).toBe(false);
      expect(JSON.stringify(last("t2").verification), what).not.toMatch(/Review approved|Delivery check/);
      expect(h.finished()!.summary, what).toContain("1 not reviewed");
      // It stays so after one more restart, and the task whose file is as it was approved keeps its approval.
      expect(h.moments.at(-1)!.status, what).toEqual({ t1: "done", t2: "unverified" });
      expect(h.moments.at(-1)!.evidence!.t1!.approvedBy, what).toEqual(["Rev"]);
      expect(h.moments.at(-1)!.evidence!.t2!.approvedBy, what).toEqual([]);
    }
  });

  it("do not keep an approval either when another task is retried after the restart", async () => {
    const first = make(GOOD);
    await first.run.start();
    const h = make(GOOD, { restore: first.moments.find((s) => s.status.t1 === "done" && s.status.t2 === "working")! });
    fs.appendFileSync(path.join(dir, "a.js"), "\n// by hand");
    await h.run.retry("t2", agents);
    const result = h.events.filter((e): e is Extract<TeamEvent, { type: "result" }> => e.type === "result" && e.result.taskId === "t1").at(-1)!.result;
    expect(isVerified(result)).toBe(false);
  });

  it("send a problem back to the task that made it, and the run is done once it is fixed", async () => {
    const first = make(BAD);
    await first.run.start();
    const closed = first.moments.find(allDone)!;
    fs.writeFileSync(path.join(dir, "b.js"), BAD);
    const h = make(BAD, { restore: closed });
    await h.run.check(agents);
    const work = h.calls.filter((c) => !c.review);
    expect(work).toHaveLength(1);
    expect(work[0]!.prompt).toContain("does not export it");
    expect(fs.readFileSync(path.join(dir, "b.js"), "utf8")).toContain("total");
    expect(h.finished()!.status).toBe("done");
  });

  it("run again after a Stop in the middle of them", async () => {
    let stop = () => {};
    let n = 0;
    const h = make(GOOD, { checks: { mode: "local", async run(id) { if (id === "test" && (n += 1) === 1) stop(); return { ok: true, code: 0, output: "3 passed", note: "npm test: passed" } as never; } } });
    stop = () => h.run.stop();
    await h.run.start();
    expect(h.finished()!.status).toBe("stopped");
    await h.run.check(agents);
    expect(n).toBe(2);
    expect(h.finished()!.status).toBe("done");
  });

  it("are refused while a task is unfinished: that task is retried instead, and they follow it", async () => {
    const first = make(GOOD);
    await first.run.start();
    const h = make(GOOD, { restore: first.moments.find((s) => s.status.t1 === "done" && s.status.t2 === "working")! });
    await expect(h.run.check(agents)).rejects.toThrow("Some tasks are not finished");
    await h.run.retry("t2", agents);
    expect(h.tests.filter((x) => x === "test")).toHaveLength(1);
    expect(h.finished()!.status).toBe("done");
  });

  it("start through the service from the saved record, once at a time", async () => {
    const first = make(GOOD);
    await first.run.start();
    const store = new CheckpointStore(path.join(dir, ".cps"));
    store.save({ version: 1, runId: "r1", projectId: "p1", plan: plan(), savedAt: "now", ...first.moments.find(allDone)! });
    const h = make(GOOD);
    const service = new TeamService(h.adapters as never, () => dir, () => dir, undefined, () => null, store);
    service.useChecks(() => h.checks);
    const payload = { runId: "r1", projectId: "p1", agents, checks: true };
    const prepared = service.prepareRetry(payload);
    expect(() => service.prepareRetry(payload)).toThrow("already being retried");
    expect(await service.retryReadiness(prepared)).toBeNull();
    const events: TeamEvent[] = [];
    await new Promise<void>((resolve) => service.launchRetry(prepared, (_id, e) => { events.push(e); if (e.type === "run-finished") resolve(); }));
    expect(events.at(-1)).toMatchObject({ type: "run-finished", status: "done" });
    expect(h.tests).toContain("test");
    expect(h.calls).toHaveLength(0);
  });
});

describe("the checks of the whole result in a large project", () => {
  const fill = (n: number) => { fs.mkdirSync(path.join(dir, "lib")); for (let i = 0; i < n; i++) fs.writeFileSync(path.join(dir, "lib", `f${String(i).padStart(4, "0")}.js`), "export const x = 1;"); };

  it("find a file far down the list that the run broke", async () => {
    fill(2100);
    fs.writeFileSync(path.join(dir, "zZ.js"), 'import { gone } from "./a.js";');
    const h = make(GOOD);
    await h.run.start();
    expect(h.finished()).toMatchObject({ status: "failed", integration: { state: "failed" } });
    expect(JSON.stringify(h.finished()!.integration!.problems)).toContain("zZ.js uses gone");
  });

  it("say what was not checked instead of passing", async () => {
    fill(20);
    const h = make(GOOD, { projectLimits: { files: 10 } });
    await h.run.start();
    const end = h.finished()!;
    expect(end.integration).toMatchObject({ state: "blocked", problems: [], note: expect.stringContaining("Not everything was checked") });
    expect(end.connection).toMatchObject({ checked: false, unconnected: [] });
    expect(end.summary).toContain("Whether the product uses this run's new files was not checked: the files after the first 10");
    expect(end.summary).toContain("Not everywhere was looked for tests");
  });

  it("do not say that the tests pass when there may be more where nobody could look", async () => {
    fs.mkdirSync(path.join(dir, "z"));
    fs.writeFileSync(path.join(dir, "z", "test_z.py"), "");
    const docker = { available: () => true, run: async () => ({ code: 0, out: "3 passed" }) };
    for (const [files, state] of [[3, "partial"], [4, "passed"]] as const) {
      const h = make(GOOD, { tests: { docker } as never, projectLimits: { files } });
      await h.run.start();
      expect(h.events.filter((e) => e.type === "tests").at(-1)).toMatchObject({ result: { state } });
      expect(h.finished()!.summary).toContain(state === "passed" ? "The project's tests pass (" : "The project's tests were run only in part (the project: 3 tests passed; there may be more tests in what was not looked at: the files after the first 3");
    }
  });

  it("say which test suites were not run when there are more than the app runs", async () => {
    for (const n of ["p1", "p2", "p3", "p4"]) { fs.mkdirSync(path.join(dir, n)); fs.writeFileSync(path.join(dir, n, "package.json"), '{"scripts":{"test":"node --test"}}'); }
    const docker = { available: () => true, run: async () => ({ code: 0, out: "3 passed" }) };
    const h = make(GOOD, { tests: { docker } as never });
    await h.run.start();
    expect(h.finished()!.summary).toContain("not run: 2 more (p4, the project)");
    expect(h.finished()!.summary).toContain("tests were run only in part (p1");
    expect(h.events.filter((e) => e.type === "tests").at(-1)).toMatchObject({ result: { state: "partial" } });
    const checks = h.events.filter((e): e is Extract<TeamEvent, { type: "result" }> => e.type === "result").at(-1)!.result.verification.filter((v) => v.check.startsWith("The project's tests"));
    expect(checks.map((v) => v.state)).toEqual(["blocked"]);
  });
});
