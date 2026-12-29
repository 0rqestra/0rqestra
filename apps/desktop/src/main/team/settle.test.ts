// A run stopped or closed while finished tasks still wait for a review: with Retry every task settles, none is done on
// work that did not pass, and a review nobody in the team can give is not waited for. Scripted fakes only.
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId } from "../providers/types.js";
import type { RunState } from "./checkpoint.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type RunOptions, type TeamAgent } from "./runner.js";
let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-settle-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const agent = (id: string, role: string, tool: ProviderId, priority = 1): TeamAgent => ({ id, name: id, role, priority, tool, model: null, effort: null });
const DEV = agent("dev1", "Developer", "claude"), DEV2 = agent("dev2", "Developer", "codex", 2), REV = agent("rev1", "Reviewer", "gemini"), REV2 = agent("rev2", "Reviewer", "codex", 2);
const task = (id: string, dependsOn: string[], more: object = {}) => ({ id, title: `Task ${id}`, role: "Developer", goal: `Build ${id}.`, dependsOn, deliverables: [`${id}.js`], handoff: { acceptance: ["Works."], references: dependsOn.map((d) => ({ file: `${d}.js`, why: "x", full: true })) }, ...more });
let v = 0;
const deliver = (of: string) => `Done.\n<orqestra-file path="${of}.js">\n// ${of} v${++v}\nmodule.exports = {};\n</orqestra-file>`;
const ok = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
const no = (p: string) => `<orqestra-review>${JSON.stringify({ approved: false, problems: [p] })}</orqestra-review>`;
interface Call { of: string; review: boolean; tool: string; prompt: string }
function make(tasks: object[], agents: TeamAgent[], answer: (c: Call, n: number) => string | "hang" | "fail" | null, o: Partial<RunOptions> = {}) {
  const plan = parsePlan({ goal: "G", tasks }, ["Developer", "Reviewer", "Security Reviewer", "Researcher"]);
  const calls: Call[] = [], moments: RunState[] = [];
  const ad = (id: ProviderId): ProviderAdapter => ({ id, async status() { throw new Error("x"); }, chat(r: ChatRequest) {
    const c = { of: /HANDOFF for task ([\w-]+)/.exec(r.text)?.[1] ?? "?", review: r.text.includes("<orqestra-review>"), tool: id, prompt: r.text };
    calls.push(c); const n = calls.filter((x) => x.of === c.of && x.review === c.review).length;
    const a = answer(c, n) ?? (c.review ? ok : deliver(c.of)); const q = new EventQueue<ChatEvent>();
    if (a !== "hang") setTimeout(() => { q.push(a === "fail" ? { type: "failed", reason: "provider_error", message: "It failed.", text: "" } : { type: "completed", text: a, usage: null, limits: [] }); q.end(); }, 2);
    return { events: q, stop: () => { q.push({ type: "cancelled", text: "" }); q.end(); } };
  } });
  const run = new TeamRun({ plan, agents, adapters: { claude: ad("claude"), codex: ad("codex"), gemini: ad("gemini") }, workspace: dir, cwd: dir, emit: () => {}, checkpoints: { save: (s) => void moments.push(JSON.parse(JSON.stringify(s)) as RunState) }, limits: { maxCalls: 60 }, ...o });
  return { run, plan, calls, moments, st: () => plan.tasks.map((t) => `${t.id}:${run.statusOf(t.id)}`).join(" ") };
}
describe("a run that goes on after a stop or a restart", () => {
  it("does not leave a task done on a finished one whose own basis then fails", async () => {
    const T = [task("t1", []), task("t2", ["t1"]), task("t3", ["t2"])];
    const A = [DEV, DEV2, REV, REV2];
    const h = make(T, A, (c) => (c.of === "t1" && c.review ? "hang" : c.of === "t3" ? "hang" : null), { mode: "team", limits: { maxCalls: 60, maxParallel: 2 } });
    void h.run.start();
    await expect.poll(() => h.run.statusOf("t2")).toBe("done");
    const rec = h.moments.find((m) => m.status.t2 === "done")!; h.run.stop();
    const g = make(T, A, (c) => (c.of === "t1" && c.review ? no("Wrong.") : c.of === "t1" ? `Done.\n<orqestra-file path="t1.js">\n${fs.readFileSync(path.join(dir, "t1.js"), "utf8").trim()}\n</orqestra-file>` : null), { mode: "team", restore: rec, limits: { maxCalls: 60, maxAttempts: 1 } });
    await g.run.retry("t1", A);
    expect(g.st()).toBe("t1:failed t2:blocked t3:blocked");
  });
  for (const how of ["stop", "restart"]) it(`leaves a one-builder run without a reviewer as not verified, not blocked for good (${how})`, async () => {
    const T = [task("t1", []), task("t2", ["t1"])];
    const h = make(T, [DEV], (c, n) => (c.of === "t2" && n === 1 ? "hang" : null), { mode: "solo" });
    const p = h.run.start();
    await expect.poll(() => h.calls.some((c) => c.of === "t2")).toBe(true);
    const rec = h.moments.at(-1)!; h.run.stop(); await p;
    const g = how === "stop" ? h : make(T, [DEV], () => null, { mode: "solo", restore: rec });
    for (let i = 0; i < 4; i += 1) { const x = g.plan.tasks.find((t) => ["failed", "blocked", "stopped"].includes(g.run.statusOf(t.id)!)); if (!x) break; await g.run.retry(x.id, [DEV]); }
    expect(g.st()).toBe("t1:unverified t2:unverified");
  });
  it("does not wait for a security review nobody in the team can give", async () => {
    const T = [task("t1", [], { review: ["review", "security-review"] }), task("t2", ["t1"])];
    const h = make(T, [DEV, REV], (c) => (c.of === "t2" ? "hang" : null), { mode: "solo" });
    const p = h.run.start();
    await expect.poll(() => h.calls.some((c) => c.of === "t2")).toBe(true);
    const rec = h.moments.at(-1)!; h.run.stop(); await p;
    const g = make(T, [DEV, REV], () => null, { mode: "solo", restore: rec });
    for (let i = 0; i < 4; i += 1) { const x = g.plan.tasks.find((t) => ["failed", "blocked", "stopped"].includes(g.run.statusOf(t.id)!)); if (!x) break; await g.run.retry(x.id, [DEV, REV]); }
    expect(g.st()).toBe("t1:unverified t2:done");
  });
  it("still checks a held task when the review of the whole job could not run", async () => {
    const T = [task("t1", []), task("t2", ["t1"]), task("t3", ["t2"])]; const A = [DEV, REV];
    const h = make(T, A, (c) => (c.of === "t3" ? "hang" : null), { mode: "solo" });
    const p = h.run.start();
    await expect.poll(() => h.calls.some((c) => c.of === "t3")).toBe(true);
    const rec = h.moments.at(-1)!; h.run.stop(); await p;
    const g = make(T, A, (c, n) => (c.of === "whole-job" ? "fail" : c.of === "t1" && c.review && n === 1 ? no("Wrong.") : null), { mode: "solo", restore: rec });
    await g.run.retry("t1", A);
    expect(g.st()).not.toMatch(/blocked|stopped/);
  });
});
