import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { directPlan, parsePlan } from "./plan.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";
import type { RunState } from "./checkpoint.js";
import { accessFingerprint, clashWith, ContextMemo, exportsOf, FileClaims, importedNames, importSpecifiers, integrationCheck, ProviderGate, readSet, resolveImport, sectionSizes, writeSet } from "./execution.js";
import { buildResult, isVerified } from "./mission.js";
import { optionsFromText, ProjectDecisions } from "./communication.js";
import type { ComputerGate } from "../access/access-service.js";
// @ts-expect-error The window's code is plain JavaScript.
import { applyTeamEvent, newTeamRun } from "../../ui/live-chat.mjs";

// Specialist execution and verification (Lightweight Manager, phase 7): several specialists with the same role at once,
// files held by the task that writes them, functional dependencies between files, changes made in parallel integrated
// and checked together in code, provider concurrency limits, context reused safely by a task that starts again, and the
// verification states (passed, failed, blocked, not run). Every request is counted; the Manager is never asked here.

let dir: string;
let ws: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-exec-")); ws = path.join(dir, "ws"); fs.mkdirSync(ws); });
afterEach(() => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* temp */ } });

// thinkFor: an AI that thinks (signs of life, no text) for that long before it answers.
type Answer = string | { fail: "provider_error" | "usage_limit"; message?: string } | { silent: true } | { thinkFor: number; then: string } | { quietAfter: number };
const APPROVE = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
const reject = (...problems: string[]) => `<orqestra-review>${JSON.stringify({ approved: false, problems })}</orqestra-review>`;
const isReview = (p: string) => p.includes("Review another agent's work");
const who = (p: string) => /^Your name in the team: (.+?)\.\r?$/m.exec(p)?.[1] ?? "?";
const taskOf = (p: string) => /HANDOFF for task ([\w-]+)/.exec(p)?.[1] ?? "?";
const fileOf = (p: string) => /Deliver exactly these files: ([^\s,]+)/.exec(p)?.[1] ?? "x.js";
const file = (name: string, content: string) => `Done.\n<orqestra-file path="${name}">\n${content}\n</orqestra-file>`;
const deliver = (p: string) => file(fileOf(p), `// ${fileOf(p)}\nmodule.exports = {};`);
// A fix changes the file, as an author's fix does: an answer that resends the rejected version is caught before review.
const fixed = (p: string) => (p.includes("Fix these problems") ? file(fileOf(p), `// ${fileOf(p)}, fixed\nmodule.exports = {};`) : deliver(p));

// Worker requests going on at once, across every tool (reviews not counted).
const work = { active: 0, max: 0 };
beforeEach(() => { work.active = 0; work.max = 0; });

class Tool implements ProviderAdapter {
  calls: { prompt: string; who: string; review: boolean; task: string; model: string | null; at: number }[] = [];
  active = 0;
  maxActive = 0;
  constructor(readonly id: ProviderId, public script: (prompt: string, n: number) => Answer = (p) => (isReview(p) ? APPROVE : deliver(p)), public delay = 30) {}
  async status(): Promise<ProviderStatus> { return { provider: this.id, name: this.id, installed: true, version: "1", signedIn: true, plan: "pro", subscription: true, models: [], limits: [], problem: null } as ProviderStatus; }
  chat(request: ChatRequest) {
    this.calls.push({ prompt: request.text, who: who(request.text), review: isReview(request.text), task: taskOf(request.text), model: request.model, at: Date.now() });
    this.active += 1;
    this.maxActive = Math.max(this.maxActive, this.active);
    const isWork = !isReview(request.text);
    if (isWork) { work.active += 1; work.max = Math.max(work.max, work.active); }
    const queue = new EventQueue<ChatEvent>();
    const answer = this.script(request.text, this.calls.length);
    // A silent request never answers: only stopping it ends it.
    if (typeof answer !== "string" && "silent" in answer) return { events: queue, stop: () => { this.active -= 1; if (isWork) work.active -= 1; queue.push({ type: "cancelled", text: "" }); queue.end(); } };
    // Thinking: started, then a sign of life every 15 ms (providers/liveness.ts), then the answer. quietAfter: alive
    // for a while, then silent for good (stuck after it began).
    if (typeof answer !== "string" && ("thinkFor" in answer || "quietAfter" in answer)) {
      queue.push({ type: "started", model: request.model });
      const until = Date.now() + ("thinkFor" in answer ? answer.thinkFor : answer.quietAfter);
      let over = false;
      const end = () => { if (over) return; over = true; clearInterval(beat); this.active -= 1; if (isWork) work.active -= 1; };
      const beat = setInterval(() => {
        if (Date.now() < until) return void queue.push({ type: "alive", activity: "thinking" });
        if ("thinkFor" in answer) { end(); queue.push({ type: "completed", text: answer.then, usage: { inputTokens: 1000, cachedInputTokens: 800, outputTokens: 50 } as never, limits: [] }); queue.end(); }
      }, 15);
      return { events: queue, stop: () => { end(); queue.push({ type: "cancelled", text: "" }); queue.end(); } };
    }
    setTimeout(() => {
      this.active -= 1;
      if (isWork) work.active -= 1;
      if (typeof answer === "string") queue.push({ type: "completed", text: answer, usage: { inputTokens: 1000, cachedInputTokens: 800, outputTokens: 50 } as never, limits: [] });
      else queue.push({ type: "failed", reason: answer.fail, message: answer.message ?? "It failed.", text: "" });
      queue.end();
    }, this.delay);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
  work(name?: string) { return this.calls.filter((c) => !c.review && (!name || c.who === name)); }
  reviews() { return this.calls.filter((c) => c.review); }
}

const ROLES = ["Developer", "Reviewer", "Security Reviewer", "Manager"];
const agent = (id: string, role: string, priority: number, tool: ProviderId, more: Partial<TeamAgent> = {}): TeamAgent => ({ id, name: id, role, priority, tool, model: null, effort: null, ...more });
const MANAGER = agent("mgr", "Manager", 0, "claude", { model: "haiku" });
const rev = agent("rev", "Reviewer", 1, "claude", { model: "haiku" });
const task = (id: string, file: string, more: Record<string, unknown> = {}) => ({ id, title: `Task ${id}`, role: "Developer", goal: `Deliver ${file}.`, dependsOn: [], deliverables: [file], ...more });
const planOf = (tasks: Record<string, unknown>[]) => parsePlan({ goal: "G", tasks }, ROLES);
const devs = (n: number) => [
  agent("Developer 1", "Developer", 1, "codex", { model: "gpt-front" }),
  agent("Developer 2", "Developer", 1, "claude", { model: "sonnet" }),
  agent("Developer 3", "Developer", 1, "codex", { model: "gpt-auth" }),
  agent("Developer 4", "Developer", 1, "claude", { model: "opus" }),
].slice(0, n);

function harness(plan: ReturnType<typeof planOf>, agents: TeamAgent[], tools: { claude: Tool; codex: Tool }, more: Record<string, unknown> = {}) {
  const events: TeamEvent[] = [];
  const run = new TeamRun({ plan, agents, adapters: tools, workspace: ws, cwd: dir, emit: (e) => void events.push(e), ...more });
  const finished = () => events.filter((e): e is Extract<TeamEvent, { type: "run-finished" }> => e.type === "run-finished").at(-1)!;
  const statusOf = (id: string) => run.statusOf(id);
  const results = (id: string) => events.filter((e): e is Extract<TeamEvent, { type: "result" }> => e.type === "result" && e.result.taskId === id).map((e) => e.result);
  return { run, events, finished, statusOf, results };
}
const write = (rel: string, content: string) => { fs.mkdirSync(path.dirname(path.join(ws, rel)), { recursive: true }); fs.writeFileSync(path.join(ws, rel), content); };
const readWs = (rel: string) => fs.readFileSync(path.join(ws, rel), "utf8");

describe("phase 7: what tasks hold and build on (execution.ts)", () => {
  it("reads imports, resolves them against the project and reads exports", () => {
    expect(importSpecifiers(`import a, { b } from "./api.js";\nconst c = require('./db');\nexport { d } from "../shared/types";\n// import x from "./commented";\nimport("./lazy.mjs");`)).toEqual(["./api.js", "../shared/types", "./db", "./lazy.mjs"]);
    const files = new Set(["src/api.ts", "src/db.js", "shared/types.ts", "src/index.ts"]);
    expect(resolveImport("src/index.ts", "./api.js", files)).toBe("src/api.ts");
    expect(resolveImport("src/index.ts", "./db", files)).toBe("src/db.js");
    expect(resolveImport("src/index.ts", "../shared/types", files)).toBe("shared/types.ts");
    expect(resolveImport("src/index.ts", "react", files)).toBeNull();
    expect(resolveImport("src/index.ts", "./missing", files)).toBeNull();
    const esm = exportsOf("export function login() {}\nexport const TOKEN = 1;\nexport { helper as help };\nexport default class X {}");
    expect([...esm.names].sort()).toEqual(["TOKEN", "help", "login"]);
    expect(esm.hasDefault).toBe(true);
    const cjs = exportsOf("function a() {}\nmodule.exports = { a, b: 2, c() {} };\nexports.d = 1;");
    expect([...cjs.names].sort()).toEqual(["a", "b", "c", "d"]);
    expect(exportsOf("module.exports = function () {}").open).toBe(true);
    expect(exportsOf('export * from "./x";').open).toBe(true);
    expect(importedNames('import def, { a, b as c } from "./m";\nconst { d, e: f } = require("./n");')).toEqual([{ spec: "./m", names: ["a", "b"], wantsDefault: true }, { spec: "./n", names: ["d", "e"], wantsDefault: false }]);
  });

  it("finds the same file and a file one task changes that another builds on (functional dependency)", () => {
    const files = new Set(["api.js", "client.js", "ui.js"]);
    const read = (p: string) => (p === "client.js" ? 'const api = require("./api.js");' : null);
    const p = planOf([task("t1", "api.js"), task("t2", "client.js"), task("t3", "ui.js", { handoff: { acceptance: ["ok"], references: [{ file: "api.js", why: "the contract" }] } })]);
    const [t1, t2, t3] = p.tasks;
    const shape = (t: typeof t1) => ({ id: t!.id, writes: writeSet(t!), reads: readSet(t!, read, files) });
    expect(shape(t2).reads).toEqual(["api.js"]);
    expect(shape(t3).reads).toEqual(["api.js"]);
    expect(clashWith(shape(t2), [shape(t1)])).toEqual({ taskId: "t1", file: "api.js", kind: "dependency" });
    expect(clashWith(shape(t1), [shape(t3)])).toEqual({ taskId: "t3", file: "api.js", kind: "dependency" });
    expect(clashWith({ id: "x", writes: ["api.js"], reads: [] }, [shape(t1)])).toEqual({ taskId: "t1", file: "api.js", kind: "file" });
    expect(clashWith(shape(t2), [shape(t3)])).toBeNull();
  });

  it("holds files per task, waits for a held file, and never waits in a circle", async () => {
    const c = new FileClaims();
    expect(c.claim("t1", ["a.js"])).toEqual([]);
    expect(c.claim("t2", ["A.js", "b.js"])).toEqual(["a.js"]);
    expect(c.holder("b.js")).toBe("t2");
    let got = false;
    const waiting = c.whenFree("t2", ["a.js"]).then((ok) => { got = ok; });
    await Promise.resolve();
    expect(got).toBe(false);
    // t1 waiting for b.js (held by t2, which waits for t1): refused at once instead of a deadlock.
    expect(await c.whenFree("t1", ["b.js"])).toBe(false);
    c.release("t1");
    await waiting;
    expect(got).toBe(true);
    expect(c.holder("a.js")).toBe("t2");
  });

  it("keeps each provider below its limit of requests at once, and lowers it after a refusal", async () => {
    const g = new ProviderGate({ claude: 2 });
    expect(g.tryAcquire("claude")).toBe(true);
    expect(g.tryAcquire("claude")).toBe(true);
    expect(g.tryAcquire("claude")).toBe(false);
    const third = g.acquire("claude");
    g.release("claude");
    await third;
    expect(g.inUse("claude")).toBe(2);
    expect(g.lower("claude")).toBe(1);
    expect(g.limit("claude")).toBe(1);
    expect(g.limit("codex")).toBe(4);
  });

  it("reuses context only for the same access and unchanged files", () => {
    const m = new ContextMemo();
    const a1 = accessFingerprint({ role: "Developer" }, "folders: f1");
    m.add("t1", { label: "file:a.js", text: "A", files: { "a.js": "v1" }, access: a1 });
    m.add("t1", { label: "file:b.js", text: "B", files: { "b.js": "v1" }, access: a1 });
    const versions = (now: Record<string, string | null>) => (paths: string[]) => new Map(paths.map((p) => [p, now[p] ?? null]));
    expect(m.take("t2", a1, versions({ "a.js": "v1" })).reused).toEqual([]);
    const r = m.take("t1", a1, versions({ "a.js": "v1", "b.js": "v2" }));
    expect(r.reused.map((e) => e.text)).toEqual(["A"]);
    expect(r.dropped).toBe(1);
    // A permission taken away or a folder no longer granted: the access differs and nothing is reused.
    expect(accessFingerprint({ role: "Developer", permissions: ["read"] }, "folders: f1")).not.toBe(a1);
    expect(accessFingerprint({ role: "Developer" }, null)).not.toBe(a1);
    expect(m.take("t1", accessFingerprint({ role: "Developer" }, null), versions({ "a.js": "v1" })).reused).toEqual([]);
  });

  it("checks how written files fit together and names who should fix it", () => {
    const fsx: Record<string, string> = { "api.js": "export function login() {}", "client.js": 'import { logout } from "./api.js";', "old.js": 'import { session } from "./api.js";', "other.js": 'import x from "./gone.js";' };
    const r = integrationCheck({ files: Object.keys(fsx), read: (p) => fsx[p] ?? null, written: new Map([["api.js", "t1"], ["client.js", "t2"]]) });
    expect(r.state).toBe("failed");
    expect(r.problems.map((p) => [p.file, p.owner])).toEqual([["client.js", "t2"], ["old.js", "t1"]]);
    // other.js was not written and imports nothing the run wrote: not this run's problem.
    expect(r.problems.some((p) => p.file === "other.js")).toBe(false);
    const ok = integrationCheck({ files: ["api.js", "client.js"], read: (p) => (p === "api.js" ? "export function login() {}" : 'import { login } from "./api.js";'), written: new Map([["api.js", "t1"], ["client.js", "t2"]]) });
    expect(ok.state).toBe("passed");
    expect(integrationCheck({ files: ["a.md"], read: () => "", written: new Map([["a.md", "t1"]]) }).state).toBe("not_run");
  });

  it("measures where a prompt's characters go", () => {
    expect(sectionSizes(1000, { mission: 200, codebase: 500, skills: 0 })).toEqual({ mission: 200, codebase: 500, instructions: 300 });
  });
});

describe("phase 7: verification states", () => {
  const base = { missionId: "r:t1", taskId: "t1", version: 1, summary: "s", changed: ["a.js"], appChecks: ["Delivery check"], failedChecks: [], approvedBy: ["rev"], rejected: [], missingReviews: [], checksRun: [], blockers: [], followUps: [] };
  it("verified only when every mandatory check passed", () => {
    expect(isVerified(buildResult({ ...base, status: "done" }))).toBe(true);
    expect(isVerified(buildResult({ ...base, status: "done", failedChecks: ["The app's integration check: x"] }))).toBe(false);
    const blocked = buildResult({ ...base, status: "unverified", blockedChecks: ["Security review could not run (sec: limit)"] });
    expect(blocked.verification.find((v) => v.state === "blocked")?.check).toMatch(/Security review/);
    expect(isVerified({ ...blocked, status: "done" })).toBe(false);
    expect(isVerified(buildResult({ ...base, status: "unverified", approvedBy: [], missingReviews: ["Security review"] }))).toBe(false);
    expect(isVerified(buildResult({ ...base, status: "done", approvedBy: [] }))).toBe(false);
  });
});

describe("phase 7: parallel specialists (TeamRun)", () => {
  it("runs four independent Developer missions at once, each on its own agent, provider and model; the Manager never works", async () => {
    const claude = new Tool("claude"), codex = new Tool("codex");
    const plan = planOf([task("front", "front.js"), task("back", "back.js"), task("auth", "auth.js"), task("db", "db.js")]);
    const h = harness(plan, [MANAGER, ...devs(4), rev], { claude, codex });
    await h.run.start();
    const f = h.finished();
    expect(f.status).toBe("done");
    expect(f.parallel!.peakTasks).toBe(4);
    expect(f.starts!.duplicates).toBe(0);
    const work = [...claude.work(), ...codex.work()];
    expect(work.map((c) => c.who).sort()).toEqual(["Developer 1", "Developer 2", "Developer 3", "Developer 4"]);
    // All four started together, each with its own configured model.
    expect(Math.max(...work.map((c) => c.at)) - Math.min(...work.map((c) => c.at))).toBeLessThan(25);
    expect(Object.fromEntries(work.map((c) => [c.who, c.model]))).toEqual({ "Developer 1": "gpt-front", "Developer 2": "sonnet", "Developer 3": "gpt-auth", "Developer 4": "opus" });
    // Separate models: the reviewer kept its own; the Manager was never asked.
    expect(claude.reviews().every((c) => c.model === "haiku" && c.who === "rev")).toBe(true);
    expect([...claude.calls, ...codex.calls].some((c) => c.who === "mgr")).toBe(false);
  });

  it("scales with 1, 2 and 4 Developers, and a busy Developer's backup does not take its work", async () => {
    for (const n of [1, 2, 4]) {
      fs.rmSync(ws, { recursive: true, force: true }); fs.mkdirSync(ws);
      const claude = new Tool("claude"), codex = new Tool("codex");
      const plan = planOf([task("a", "a.js"), task("b", "b.js"), task("c", "c.js"), task("d", "d.js")]);
      const h = harness(plan, [...devs(n), rev], { claude, codex });
      await h.run.start();
      expect(h.finished().status).toBe("done");
      // Developers working at once: one per Developer (a task in review frees its author for the next task).
      expect(work.max).toBe(n);
      expect([...claude.work(), ...codex.work()]).toHaveLength(4);
    }
    // Backup only after a usage limit (phase 5): with the primary busy, its backup waits idle.
    const claude = new Tool("claude"), codex = new Tool("codex");
    const primary = agent("Primary", "Developer", 1, "codex", { backups: ["Backup"] });
    const backup = agent("Backup", "Developer", 2, "claude");
    const h = harness(planOf([task("a", "a.js"), task("b", "b.js")]), [primary, backup, rev], { claude, codex });
    await h.run.start();
    expect(codex.work("Primary")).toHaveLength(2);
    expect(claude.work("Backup")).toHaveLength(0);
  });

  it("never runs two tasks that write the same file, or where one changes what the other builds on, at the same time", async () => {
    write("client.js", 'const api = require("./api.js");\nmodule.exports = {};');
    write("api.js", "module.exports = {};");
    const claude = new Tool("claude"), codex = new Tool("codex");
    // t2's client.js imports api.js, which t1 changes: a functional dependency without a planned order.
    const plan = planOf([task("t1", "api.js"), task("t2", "client.js"), task("t3", "free.js")]);
    const h = harness(plan, [...devs(4), rev], { claude, codex });
    await h.run.start();
    expect(h.finished().status).toBe("done");
    const w = Object.fromEntries([...claude.work(), ...codex.work()].map((c) => [c.task, c.at]));
    const reviewEnd = Math.max(...[...claude.reviews(), ...codex.reviews()].filter((c) => c.task === "t1").map((c) => c.at));
    expect(w.t2!).toBeGreaterThanOrEqual(reviewEnd);
    // The independent task ran next to t1.
    expect(Math.abs(w.t3! - w.t1!)).toBeLessThan(25);
    const queued = h.events.find((e) => e.type === "task" && e.taskId === "t2" && e.status === "queued") as Extract<TeamEvent, { type: "task" }>;
    expect(queued.note).toMatch(/waiting for task t1, which changes or uses api\.js/);
    expect(h.finished().parallel!.clashes).toBeGreaterThanOrEqual(1);
  });

  it("redoes a task whose referenced file (an API contract) changed while it worked, instead of writing on the old version", async () => {
    write("api.js", "module.exports = { login() {} };");
    const claude = new Tool("claude"), codex = new Tool("codex", (p, n) => {
      if (isReview(p)) return APPROVE;
      // The contract changes under the first attempt (a teammate's sync or the person's editor).
      if (n === 1) write("api.js", "module.exports = { signIn() {} };");
      return file("client.js", p.includes("signIn") ? "const { signIn } = require('./api.js');" : "const { login } = require('./api.js');");
    });
    const plan = planOf([task("t2", "client.js", { handoff: { acceptance: ["uses the API"], references: [{ file: "api.js", why: "the contract", full: true }] } })]);
    const h = harness(plan, [devs(1)[0]!, rev], { claude, codex });
    await h.run.start();
    expect(h.statusOf("t2")).toBe("done");
    expect(codex.work()).toHaveLength(2);
    expect(readWs("client.js")).toContain("signIn");
    expect(h.events.some((e) => e.type === "task" && e.taskId === "t2" && /changed after/.test(e.note ?? ""))).toBe(true);
  });

  it("integrates compatible edits on a newer version in code, without a new request", async () => {
    write("lib.js", "const a = 1;\nconst b = 2;\nmodule.exports = { a, b };\n");
    const claude = new Tool("claude"), codex = new Tool("codex", (p) => {
      if (isReview(p)) return APPROVE;
      // Someone else adds a line at the end while the agent works on the first line.
      write("lib.js", "const a = 1;\nconst b = 2;\nmodule.exports = { a, b };\n// added by a teammate\n");
      return 'Done.\n<orqestra-edit path="lib.js">\n<<<<<<< SEARCH\nconst a = 1;\n=======\nconst a = 10;\n>>>>>>> REPLACE\n</orqestra-edit>';
    });
    const h = harness(planOf([task("t1", "lib.js")]), [devs(1)[0]!, rev], { claude, codex });
    await h.run.start();
    expect(h.statusOf("t1")).toBe("done");
    expect(codex.work()).toHaveLength(1);
    expect(readWs("lib.js")).toBe("const a = 10;\nconst b = 2;\nmodule.exports = { a, b };\n// added by a teammate\n");
    expect(h.finished().parallel!.rebased).toBe(1);
    expect(h.results("t1").at(-1)!.verification.some((v) => /Integrated on the newer version/.test(v.check))).toBe(true);
  });

  it("keeps the person's local change: a whole-file answer on an old version is never written over it", async () => {
    write("page.js", "// original");
    const claude = new Tool("claude"), codex = new Tool("codex", (p, n) => {
      if (isReview(p)) return APPROVE;
      if (n === 1) write("page.js", "// the person's own change");
      return file("page.js", n === 1 ? "// agent rewrite of the original" : "// agent rewrite of the person's change");
    });
    const h = harness(planOf([task("t1", "page.js")]), [devs(1)[0]!, rev], { claude, codex });
    await h.run.start();
    // The first answer rested on the original: not written. The redo read the person's change.
    expect(codex.work()).toHaveLength(2);
    expect(codex.work()[1]!.prompt).toContain("changed after");
    expect(readWs("page.js")).toBe("// agent rewrite of the person's change");
    // With no attempt left, nothing is written and the person's version stays.
    write("page2.js", "// original");
    const c2 = new Tool("codex", (p) => { if (isReview(p)) return APPROVE; write("page2.js", `// the person's change ${Math.random()}`); return file("page2.js", "// agent rewrite"); });
    const h2 = harness(planOf([task("t2", "page2.js")]), [devs(1)[0]!, rev], { claude, codex: c2 }, { limits: { maxAttempts: 2 } });
    await h2.run.start();
    expect(h2.statusOf("t2")).toBe("blocked");
    expect(readWs("page2.js")).toMatch(/^\/\/ the person's change/);
  });


  it("merges a whole-file answer with a change made meanwhile elsewhere in the file, without a new request", async () => {
    write("page.js", "// one\n// two\n// three\n// four\n// five\n");
    const claude = new Tool("claude"), codex = new Tool("codex", (p) => {
      if (isReview(p)) return APPROVE;
      write("page.js", "// one\n// two\n// three\n// four\n// FIVE, by the person\n");
      return file("page.js", "// ONE, by the agent\n// two\n// three\n// four\n// five\n");
    });
    const h = harness(planOf([task("t1", "page.js")]), [devs(1)[0]!, rev], { claude, codex });
    await h.run.start();
    expect(h.statusOf("t1")).toBe("done");
    expect(codex.work()).toHaveLength(1);
    expect(readWs("page.js")).toContain("// ONE, by the agent");
    expect(readWs("page.js")).toContain("// FIVE, by the person");
    expect(h.finished().parallel!.rebased).toBe(1);
  });

  it("asks only about the places that clash, keeps the other files, and uses no attempt for it", async () => {
    write("a.js", "// a");
    write("b.js", "// b");
    const claude = new Tool("claude"), codex = new Tool("codex", (p, n) => {
      if (isReview(p)) return APPROVE;
      if (n === 1) {
        write("a.js", "// a, changed by the person");
        return `${file("a.js", "// a, by the agent")}\n${file("b.js", "// b, by the agent")}`;
      }
      return file("a.js", "// a, by the agent and the person");
    });
    const plan = planOf([task("t1", "a.js", { deliverables: ["a.js", "b.js"] })]);
    const h = harness(plan, [devs(1)[0]!, rev], { claude, codex }, { limits: { maxAttempts: 1 } });
    await h.run.start();
    expect(h.statusOf("t1")).toBe("done");
    const second = codex.work()[1]!.prompt;
    expect(second).toContain("Conflict 1 in a.js");
    expect(second).toContain("// a, changed by the person");
    expect(second).toContain("Your other files are kept (b.js)");
    expect(readWs("a.js")).toContain("by the agent and the person");
    expect(readWs("b.js")).toContain("// b, by the agent");
  });

  it("keeps an answer that could not be written, for a retry, also after a restart", async () => {
    write("page.js", "// original");
    let busy = true;
    let edits = 0;
    const claude = new Tool("claude"), codex = new Tool("codex", (p) => {
      if (isReview(p)) return APPROVE;
      if (busy) write("page.js", `// the person's change ${(edits += 1)}`);
      return file("page.js", "// the agent's work");
    });
    const saved: RunState[] = [];
    const plan = planOf([task("t1", "page.js")]);
    const team = [devs(1)[0]!, rev];
    const h = harness(plan, team, { claude, codex }, { limits: { maxAttempts: 1 }, checkpoints: { save: (s: RunState) => void saved.push(JSON.parse(JSON.stringify(s))) } });
    await h.run.start();
    expect(h.statusOf("t1")).toBe("blocked");
    expect(readWs("page.js")).toBe(`// the person's change ${edits}`);
    const kept = saved.at(-1)!.tasks.t1!.proposals!;
    // The one file clashed, so it is not one the next answer may leave out (kept: false).
    expect(kept).toEqual([{ path: "page.js", content: expect.stringContaining("// the agent's work"), base: expect.stringContaining("// the person's change"), version: expect.any(String), kept: false }]);

    // A new process: the retry starts from the kept answer and the files as they are now.
    busy = false;
    const events: TeamEvent[] = [];
    const restored = new TeamRun({ plan, agents: team, adapters: { claude, codex }, workspace: ws, cwd: dir, emit: (e) => void events.push(e), restore: saved.at(-1)! });
    await restored.retry("t1", team);
    expect(restored.statusOf("t1")).toBe("done");
    expect(codex.work().at(-1)!.prompt).toContain("// the agent's work");
    expect(readWs("page.js")).toContain("// the agent's work");
  });

  it("finishes a direct request after the person changed the file while the agent worked", async () => {
    write("index.html", "<h1>Log</h1>\n<p>old</p>\n");
    let n = 0;
    const claude = new Tool("claude"), codex = new Tool("codex", (p) => {
      if (isReview(p)) return APPROVE;
      n += 1;
      if (n > 1) return file("index.html", '<h1 class="big">Log, edited by the person</h1>\n<p>old</p>');
      write("index.html", "<h1>Log, edited by the person</h1>\n<p>old</p>\n");
      return file("index.html", '<h1 class="big">Log</h1>\n<p>old</p>');
    });
    const dev = devs(1)[0]!;
    const h = harness(directPlan("Make the heading big", dev), [dev, rev], { claude, codex });
    await h.run.start();
    expect(h.finished().status).toBe("done");
    expect(readWs("index.html")).toContain('<h1 class="big">Log, edited by the person</h1>');
    expect(codex.work()[1]!.prompt).toContain("<h1>Log, edited by the person</h1>");
  });

  it("does not quote a changed file in the conflict it sends an agent that may not read the project", async () => {
    write("a.js", "module.exports = 1;");
    let n = 0;
    const claude = new Tool("claude"), codex = new Tool("codex", (p) => {
      if (isReview(p)) return APPROVE;
      n += 1;
      if (n === 1) write("a.js", "module.exports = 'SECRET-7Q';");
      return file("a.js", `module.exports = ${n + 1};`);
    });
    const writer = agent("Writer", "Developer", 1, "codex", { permissions: ["write"] });
    const h = harness(planOf([task("t1", "a.js")]), [writer, rev], { claude, codex });
    await h.run.start();
    expect(codex.work().length).toBeGreaterThan(1);
    // The task's own file is still attached to its handoff (handoff.ts), as before; the conflict itself quotes nothing.
    const retry = codex.work()[1]!.prompt;
    expect(retry).toContain("a.js changed since your answer was made");
    expect(retry).not.toContain("The version in the project now:");
  });

  it("reads a reference again before asking, when another change reached it first", async () => {
    write("api.js", "module.exports = { login() {} };");
    let reviews = 0;
    const claude = new Tool("claude", (p) => {
      if (!isReview(p)) return deliver(p);
      reviews += 1;
      // The contract changes while the first answer is reviewed, and the reviewer asks for a fix.
      if (reviews === 1) { write("api.js", "module.exports = { signIn() {} };"); return reject("Name the import."); }
      return APPROVE;
    });
    const codex = new Tool("codex", (p) => (isReview(p) ? APPROVE : file("client.js", p.includes("signIn") ? "const { signIn } = require('./api.js');" : "const { login } = require('./api.js');")));
    const plan = planOf([task("t2", "client.js", { handoff: { acceptance: ["uses the API"], references: [{ file: "api.js", why: "the contract", full: true }] } })]);
    const h = harness(plan, [devs(1)[0]!, rev], { claude, codex });
    await h.run.start();
    expect(h.statusOf("t2")).toBe("done");
    expect(codex.work()).toHaveLength(2);
    expect(codex.work()[1]!.prompt).toContain("signIn");
    expect(readWs("client.js")).toContain("signIn");
  });

  it("sends a failed integration back to the task that should fix it, reviewed again, then passes", async () => {
    const claude = new Tool("claude"), codex = new Tool("codex", (p) => {
      if (isReview(p)) return APPROVE;
      if (fileOf(p) === "api.js") return file("api.js", "export function login() {}");
      return file("client.js", p.includes("integration check") ? 'import { login } from "./api.js";\nlogin();' : 'import { signIn } from "./api.js";\nsignIn();');
    });
    const h = harness(planOf([task("t1", "api.js"), task("t2", "client.js")]), [...devs(4).filter((a) => a.tool === "codex"), rev], { claude, codex });
    await h.run.start();
    const f = h.finished();
    expect(f.status).toBe("done");
    expect(f.integration!.state).toBe("passed");
    expect(f.parallel!.integrationRedos).toBe(1);
    expect(codex.work().filter((c) => c.task === "t2")).toHaveLength(2);
    expect(claude.reviews().filter((c) => c.task === "t2")).toHaveLength(2);
    expect(codex.work().filter((c) => c.task === "t1")).toHaveLength(1);
    expect(h.results("t2").at(-1)!.verification.some((v) => v.state === "passed" && /Integration check/.test(v.check))).toBe(true);
  });

  it("the window keeps the integration result and the verification states (the run card's line)", async () => {
    const claude = new Tool("claude"), codex = new Tool("codex", (p) => (isReview(p) ? APPROVE : fileOf(p) === "api.js" ? file("api.js", "export function login() {}") : file("client.js", 'import { signIn } from "./api.js";')));
    const plan = planOf([task("t1", "api.js"), task("t2", "client.js")]);
    const h = harness(plan, [devs(1)[0]!, devs(3)[2]!, rev], { claude, codex });
    await h.run.start();
    let win = newTeamRun("r1", plan) as Record<string, unknown>;
    for (const e of h.events) win = applyTeamEvent(win, e);
    expect((win.integration as { state: string }).state).toBe("failed");
    expect((win.integration as { problems: string[] }).problems[0]).toMatch(/signIn/);
  });

  it("a failed integration that is not fixed fails only that task and never undoes earlier working files", async () => {
    const claude = new Tool("claude"), codex = new Tool("codex", (p) => {
      if (isReview(p)) return APPROVE;
      if (fileOf(p) === "api.js") return file("api.js", "export function login() {}");
      return file("client.js", 'import { signIn } from "./api.js";');
    });
    const h = harness(planOf([task("t1", "api.js"), task("t2", "client.js")]), [devs(1)[0]!, devs(3)[2]!, rev], { claude, codex });
    await h.run.start();
    expect(h.finished().status).toBe("failed");
    expect(h.finished().integration!.state).toBe("failed");
    expect(h.statusOf("t1")).toBe("done");
    expect(h.statusOf("t2")).toBe("failed");
    expect(readWs("api.js")).toBe("export function login() {}");
    expect(isVerified(h.results("t2").at(-1)!)).toBe(false);
  });

  it("keeps to a provider's concurrency limit, and lowers it when the provider refuses for concurrency", async () => {
    let refused = false;
    const claude = new Tool("claude", (p) => {
      if (isReview(p)) return APPROVE;
      if (!refused) { refused = true; return { fail: "provider_error", message: "Too many concurrent requests (429)." }; }
      return deliver(p);
    });
    const codex = new Tool("codex");
    const team = [agent("A", "Developer", 1, "claude"), agent("B", "Developer", 1, "claude"), agent("C", "Developer", 1, "claude"), agent("R", "Reviewer", 1, "codex")];
    const h = harness(planOf([task("a", "a.js"), task("b", "b.js"), task("c", "c.js")]), team, { claude, codex }, { providerLimits: { claude: 2 } });
    await h.run.start();
    expect(h.finished().status).toBe("done");
    expect(claude.maxActive).toBeLessThanOrEqual(2);
    expect(h.finished().parallel!.providerWaits).toBeGreaterThan(0);
    // The refusal was not a failed attempt: every task passed on its first attempt's count.
    expect(h.finished().summary).toMatch(/at most 1 at a time/);
  });

  it("does not mark an approved task verified when a required security review could not run", async () => {
    const claude = new Tool("claude"), codex = new Tool("codex", (p) => (isReview(p) ? { fail: "provider_error", message: "Codex crashed." } : deliver(p)));
    const sec = agent("sec", "Security Reviewer", 1, "codex");
    const plan = planOf([task("t1", "auth.js", { review: ["review", "security-review"] })]);
    const h = harness(plan, [devs(2)[1]!, agent("rev2", "Reviewer", 1, "codex"), sec, rev], { claude, codex });
    // The code review is on Codex too (rev2), so make the code reviewer answer: Claude reviewer for code.
    codex.script = (p) => (isReview(p) && who(p) === "sec" ? { fail: "provider_error", message: "Codex crashed." } : isReview(p) ? APPROVE : deliver(p));
    await h.run.start();
    expect(h.statusOf("t1")).toBe("unverified");
    const r = h.results("t1").at(-1)!;
    expect(r.verification.some((v) => v.state === "blocked" && /Security review could not run/.test(v.check))).toBe(true);
    expect(isVerified(r)).toBe(false);
  });

  it("a correction after a failed review: the author fixes the findings and the reviewer gets the earlier findings", async () => {
    let reviews = 0;
    const claude = new Tool("claude", (p) => (isReview(p) ? (++reviews === 1 ? reject("Sorting is reversed") : APPROVE) : deliver(p)));
    const codex = new Tool("codex", (p) => (isReview(p) ? APPROVE : fixed(p)));
    const h = harness(planOf([task("t1", "sort.js")]), [devs(1)[0]!, rev], { claude, codex });
    await h.run.start();
    expect(h.statusOf("t1")).toBe("done");
    expect(codex.work()[1]!.prompt).toContain("Sorting is reversed");
    expect(claude.reviews()[1]!.prompt).toContain("Earlier review findings on this task");
  });

  it("reuses a file given on request when the task starts again, only while it is unchanged and the access is the same", async () => {
    write("spec.md", "The spec");
    let round = 0;
    const codex = new Tool("codex", (p) => {
      if (isReview(p)) return APPROVE;
      round += 1;
      if (!p.includes("The spec")) return `<orqestra-need>${JSON.stringify([{ kind: "file", ref: "spec.md", why: "the spec" }])}</orqestra-need>`;
      // The first full attempt is blocked by a question for the person; the retry has the spec already.
      if (round === 2) return { fail: "usage_limit" };
      return deliver(p);
    });
    const claude = new Tool("claude");
    const h = harness(planOf([task("t1", "out.js")]), [devs(1)[0]!, rev], { claude, codex });
    await h.run.start();
    expect(h.statusOf("t1")).toBe("blocked");
    const before = codex.work().length;
    await h.run.retry("t1", [devs(1)[0]!, rev]);
    expect(h.statusOf("t1")).toBe("done");
    // The retry did not ask for spec.md again: the earlier answer was reused (the file is unchanged).
    expect(codex.work().length - before).toBe(1);
    expect(codex.work().at(-1)!.prompt).toContain("Given to this task earlier in this run");
    expect(h.finished().parallel!.contextReused).toBe(1);
  });

  it("does not reuse a file given earlier once it changed, nor after the agent's access changed", async () => {
    write("spec.md", "The spec v1");
    let round = 0;
    const codex = new Tool("codex", (p) => {
      if (isReview(p)) return APPROVE;
      round += 1;
      if (!/The spec v\d/.test(p)) return `<orqestra-need>${JSON.stringify([{ kind: "file", ref: "spec.md", why: "the spec" }])}</orqestra-need>`;
      if (round === 2) return { fail: "usage_limit" };
      return deliver(p);
    });
    const h = harness(planOf([task("t1", "out.js")]), [devs(1)[0]!, rev], { claude: new Tool("claude"), codex });
    await h.run.start();
    write("spec.md", "The spec v2");
    await h.run.retry("t1", [devs(1)[0]!, rev]);
    expect(h.statusOf("t1")).toBe("done");
    expect(codex.work().some((c) => c.prompt.includes("Given to this task earlier"))).toBe(false);
    expect(codex.work().at(-1)!.prompt).toContain("The spec v2");
    expect(h.finished().parallel!.contextDropped).toBe(1);
  });

  it("checks a computer read at the moment it is used: access taken away during the run is refused", async () => {
    let granted = true;
    const gate: ComputerGate = {
      describe: () => (granted ? "Folder f1abcdef is granted." : null),
      read: () => (granted ? { ok: true, label: "f1abcdef/a.txt", content: "secret" } : { ok: false, message: "Access to f1abcdef was taken away." }),
      search: () => ({ ok: false, message: "no" }), folders: () => [], check: async () => ({ ok: false, message: "no" }), delivered: () => {},
    };
    const codex = new Tool("codex", (p, n) => {
      if (isReview(p)) return APPROVE;
      if (n === 1) { granted = false; return `<orqestra-need>${JSON.stringify([{ kind: "computer", ref: "f1abcdef/a.txt", why: "x" }])}</orqestra-need>`; }
      return deliver(p);
    });
    const h = harness(planOf([task("t1", "out.js")]), [devs(1)[0]!, rev], { claude: new Tool("claude"), codex }, { computer: gate });
    await h.run.start();
    expect(codex.work()[1]!.prompt).toContain("Access to f1abcdef was taken away");
    expect(codex.work()[1]!.prompt).not.toContain("secret");
  });

  it("keeps projects apart: a second project's run sees none of the first's files or context", async () => {
    write("secret.md", "PROJECT ONE ONLY");
    const one = new Tool("codex", (p) => (isReview(p) ? APPROVE : p.includes("PROJECT ONE ONLY") ? deliver(p) : `<orqestra-need>${JSON.stringify([{ kind: "file", ref: "secret.md", why: "x" }])}</orqestra-need>`));
    await harness(planOf([task("t1", "a.js")]), [devs(1)[0]!, rev], { claude: new Tool("claude"), codex: one }).run.start();
    const ws2 = path.join(dir, "ws2");
    fs.mkdirSync(ws2);
    const two = new Tool("codex", (p) => (isReview(p) ? APPROVE : p.includes("secret.md") ? `<orqestra-need>${JSON.stringify([{ kind: "file", ref: "secret.md", why: "x" }])}</orqestra-need>` : deliver(p)));
    const events: TeamEvent[] = [];
    await new TeamRun({ plan: planOf([task("t1", "a.js")]), agents: [devs(1)[0]!, rev], adapters: { claude: new Tool("claude"), codex: two }, workspace: ws2, cwd: dir, emit: (e) => void events.push(e) }).start();
    expect(two.calls.some((c) => c.prompt.includes("PROJECT ONE ONLY"))).toBe(false);
  });

  it("stops a request that gives no output and lets another agent take the task, without using an attempt", async () => {
    const claude = new Tool("claude"), codex = new Tool("codex", () => ({ silent: true }));
    const plan = planOf([task("t1", "a.js")]);
    const h = harness(plan, [devs(1)[0]!, devs(2)[1]!, rev], { claude, codex }, { stallMs: 80, limits: { maxAttempts: 1 } });
    await h.run.start();
    expect(h.statusOf("t1")).toBe("done");
    expect(codex.work()).toHaveLength(1);
    expect(claude.work("Developer 2")).toHaveLength(1);
    const swap = h.events.find((e) => e.type === "switch") as Extract<TeamEvent, { type: "switch" }>;
    expect(swap).toMatchObject({ fromName: "Developer 1", toName: "Developer 2" });
    expect(swap.reason).toContain("No output");
  });

  // PR 712 review: a slow model is not a stuck one. It thinks (signs of life, no text) for far longer than the silence
  // limit and still finishes, on the same agent, with no switch and without being marked unreliable.
  it("lets an AI that thinks long but shows signs of life finish, without a switch", async () => {
    const claude = new Tool("claude"), codex = new Tool("codex", (p) => (isReview(p) ? APPROVE : { thinkFor: 400, then: deliver(p) }));
    const h = harness(planOf([task("t1", "a.js")]), [devs(1)[0]!, devs(2)[1]!, rev], { claude, codex }, { stallMs: 80, limits: { maxAttempts: 1 } });
    await h.run.start();
    expect(h.statusOf("t1")).toBe("done");
    expect(codex.work()).toHaveLength(1);
    expect(claude.work("Developer 2")).toHaveLength(0);
    expect(h.events.some((e) => e.type === "switch")).toBe(false);
  });

  it("checks a request that goes silent after it began before it stops it, and does not count a slow AI as unreliable", async () => {
    const claude = new Tool("claude"), codex = new Tool("codex", (p, n) => (isReview(p) ? APPROVE : n === 1 ? { quietAfter: 60 } : deliver(p)));
    const h = harness(planOf([task("t1", "a.js")]), [devs(1)[0]!, devs(2)[1]!, rev], { claude, codex }, { stallMs: 80, limits: { maxAttempts: 1 } });
    await h.run.start();
    expect(h.statusOf("t1")).toBe("done");
    // One proportional check first: reported as slow while it is given its grace period.
    const checked = h.events.find((e) => e.type === "slow" && e.checking) as Extract<TeamEvent, { type: "slow" }>;
    expect(checked).toMatchObject({ agentName: "Developer 1", started: true, activity: "thinking" });
    const swap = h.events.find((e) => e.type === "switch") as Extract<TeamEvent, { type: "switch" }>;
    expect(swap.reason).toContain("still none after a check");
    expect(h.events.indexOf(checked)).toBeLessThan(h.events.indexOf(swap));
  });

  it("counts an AI that goes silent from the start as unreliable, and one that worked first as slow", async () => {
    const plan = planOf([task("t1", "a.js"), task("t2", "b.js")]);
    const run = async (quiet: Answer) => {
      fs.rmSync(ws, { recursive: true, force: true }); fs.mkdirSync(ws);
      const codex = new Tool("codex", (p, n) => (isReview(p) ? APPROVE : n <= 2 ? quiet : deliver(p)));
      const h = harness(plan, [devs(1)[0]!, devs(2)[1]!, rev], { claude: new Tool("claude"), codex }, { stallMs: 80, limits: { maxAttempts: 1, maxParallel: 1 } });
      await h.run.start();
      return JSON.stringify(h.events);
    };
    // Stuck twice: tried last from then on. Slow twice: stays in the pool.
    expect(await run({ silent: true })).toMatch(/failed 2 times in this run/);
    // Started and then nothing: the tool ran, the AI did no work. Stuck, not slow.
    expect(await run({ quietAfter: 0 })).toMatch(/failed 2 times in this run/);
    expect(await run({ quietAfter: 60 })).not.toMatch(/failed 2 times in this run/);
  });

  it("gives a failed task that others wait for one more round with another agent and a different approach", async () => {
    const bad = (p: string) => (isReview(p) ? APPROVE : file(fileOf(p), "// still broken"));
    // The first review of each run rejects what it got.
    const reviewer = () => { let reviews = 0; return (p: string) => (isReview(p) ? ((reviews += 1) === 1 ? reject("It does nothing.") : APPROVE) : deliver(p)); };
    const plan = planOf([task("match", "match.js"), task("test", "test.js", { dependsOn: ["match"] })]);
    const team = [devs(1)[0]!, devs(2)[1]!, rev];
    // Without the setting, the task fails and what depends on it waits.
    const off = harness(plan, [devs(1)[0]!, rev], { claude: new Tool("claude", reviewer()), codex: new Tool("codex", bad) }, { limits: { maxAttempts: 1 } });
    await off.run.start();
    expect([off.statusOf("match"), off.statusOf("test")]).toEqual(["failed", "blocked"]);
    fs.rmSync(ws, { recursive: true, force: true }); fs.mkdirSync(ws);
    const claude = new Tool("claude", reviewer()), codex = new Tool("codex", bad);
    const h = harness(plan, team, { claude, codex }, { limits: { maxAttempts: 1 }, recovery: true });
    await h.run.start();
    expect([h.statusOf("match"), h.statusOf("test")]).toEqual(["done", "done"]);
    const recovery = claude.work("Developer 2").find((c) => c.task === "match")!;
    expect(recovery.prompt).toContain("Do not repeat the same approach");
    expect(recovery.prompt).toContain("It does nothing.");
    expect(h.finished().summary).toContain("gets one more round");
  });

  it("starts the tasks others wait for first", async () => {
    const claude = new Tool("claude"), codex = new Tool("codex");
    const plan = planOf([task("side", "side.js"), task("base", "base.js"), task("next", "next.js", { dependsOn: ["base"] }), task("last", "last.js", { dependsOn: ["next"] })]);
    const h = harness(plan, [devs(1)[0]!, rev], { claude, codex }, { limits: { maxParallel: 1 } });
    await h.run.start();
    expect(h.finished().status).toBe("done");
    expect(codex.work().map((c) => c.task)).toEqual(["base", "next", "side", "last"]);
  });

  it("builds the finished project, sends the author back once when it fails and is not done while it fails", async () => {
    const runner = (fails: (content: string) => boolean) => {
      const ran: string[] = [];
      return { ran, mode: "local" as const, async run(id: "install" | "typecheck" | "build" | "test", folder: string) {
        ran.push(id);
        const bad = id === "build" && fails(fs.readFileSync(path.join(folder, "a.js"), "utf8"));
        return { id, ok: !bad, code: bad ? 1 : 0, output: bad ? "a.js:1 SyntaxError: unexpected token" : "", ms: 1, note: id === "build" ? (bad ? "the build failed" : "the project builds") : "packages installed" };
      } };
    };
    const author = (p: string) => (isReview(p) ? APPROVE : file("a.js", p.includes("build fails") ? "// fixed" : "// broken"));
    const team = [devs(1)[0]!, rev];
    write("package.json", JSON.stringify({ scripts: { build: "node build.js" } }));
    const checks = runner((c) => c.includes("broken"));
    const h = harness(planOf([task("t1", "a.js")]), team, { claude: new Tool("claude"), codex: new Tool("codex", author) }, { checks });
    await h.run.start();
    expect([h.statusOf("t1"), h.finished().status]).toEqual(["done", "done"]);
    expect(checks.ran.filter((x) => x === "build")).toHaveLength(2);
    expect(h.finished().verification).toEqual({ build: "passed", tests: "not_run", reviewed: 1, unreviewed: 0 });
    expect(h.finished().summary).toContain("The project builds");

    fs.rmSync(ws, { recursive: true, force: true }); fs.mkdirSync(ws);
    write("package.json", JSON.stringify({ scripts: { build: "node build.js" } }));
    const never = harness(planOf([task("t1", "a.js")]), team, { claude: new Tool("claude"), codex: new Tool("codex", author) }, { checks: runner(() => true) });
    await never.run.start();
    expect([never.statusOf("t1"), never.finished().status]).toEqual(["failed", "failed"]);
    expect(never.finished().verification?.build).toBe("failed");
    expect(never.finished().summary).toContain("The project's build fails");
  });

  it("says that code nothing built or ran is not verified", async () => {
    const h = harness(planOf([task("t1", "a.js")]), [devs(1)[0]!, rev], { claude: new Tool("claude"), codex: new Tool("codex") });
    await h.run.start();
    expect(h.finished().status).toBe("done");
    expect(h.finished().verification).toEqual({ build: "not_run", tests: "not_run", reviewed: 1, unreviewed: 0 });
    expect(h.finished().summary).toContain("not verified to work");
  });

  it("keeps what a run has used across a restart: an automatic resume opens no new allowance, a hard limit is never passed", async () => {
    const tools = () => ({ claude: new Tool("claude"), codex: new Tool("codex") });
    const plan = planOf([task("a", "a.js"), task("b", "b.js"), task("c", "c.js")]);
    const team = [devs(1)[0]!, rev];
    for (const [budget, resumedByPerson] of [[{ mode: "fixed", planned: 2 }, true], [{ mode: "adaptive", planned: 100, hardLimit: 2 }, false]] as const) {
      fs.rmSync(ws, { recursive: true, force: true }); fs.mkdirSync(ws);
      const saved: RunState[] = [];
      const h = harness(plan, team, tools(), { requestBudget: budget, checkpoints: { save: (s: RunState) => void saved.push(JSON.parse(JSON.stringify(s))) } });
      await h.run.start();
      expect(h.finished().status).toBe("paused");
      expect(saved.at(-1)!.spent!.calls).toBe(2);

      const again = tools();
      const restored = new TeamRun({ plan, agents: team, adapters: again, workspace: ws, cwd: dir, emit: () => {}, restore: saved.at(-1)! });
      await restored.retry(restored.resumable(), team, undefined, { keepBudget: true });
      expect([...again.claude.calls, ...again.codex.calls]).toHaveLength(0);
      await restored.retry(restored.resumable(), team);
      // The person's own resume opens a new segment, but never past the hard limit.
      expect([...again.claude.calls, ...again.codex.calls].length > 0).toBe(resumedByPerson);
    }
  });

  it("an app restart during parallel work: finished tasks never run again, the others continue on Retry", async () => {
    const saved: RunState[] = [];
    const slow = new Tool("codex", (p) => (isReview(p) ? APPROVE : deliver(p)), 60);
    const claude = new Tool("claude");
    const plan = planOf([task("a", "a.js"), task("b", "b.js"), task("c", "c.js"), task("d", "d.js")]);
    const h = harness(plan, [devs(1)[0]!, devs(3)[2]!, rev], { claude, codex: slow }, { checkpoints: { save: (s: RunState) => void saved.push(JSON.parse(JSON.stringify(s))) } });
    const started = h.run.start();
    // Close the app once two tasks are done (the other two are working or waiting).
    await new Promise<void>((resolve) => { const t = setInterval(() => { if (["a", "b", "c", "d"].filter((id) => h.statusOf(id) === "done").length >= 2) { clearInterval(t); resolve(); } }, 5); });
    h.run.stop();
    await started;
    const state = saved.at(-1)!;
    const done = Object.entries(state.status).filter(([, s]) => s === "done").map(([id]) => id);
    expect(done.length).toBeGreaterThanOrEqual(2);
    const codex = new Tool("codex");
    const events: TeamEvent[] = [];
    const restored = new TeamRun({ plan, agents: [devs(1)[0]!, devs(3)[2]!, rev], adapters: { claude, codex }, workspace: ws, cwd: dir, emit: (e) => void events.push(e), restore: state });
    const left = ["a", "b", "c", "d"].filter((id) => !done.includes(id));
    await restored.retry(left, [devs(1)[0]!, devs(3)[2]!, rev]);
    expect(["a", "b", "c", "d"].every((id) => restored.statusOf(id) === "done")).toBe(true);
    // A task that had delivered and only waited for its review is reviewed, not built again.
    const delivered = left.filter((id) => state.tasks[id]?.pendingReview);
    expect(codex.work().map((c) => c.task).sort()).toEqual(left.filter((id) => !delivered.includes(id)).sort());
  });

  it("a decision asked again after the plan's text was given goes to the person as one card with its options (found in the real app)", async () => {
    const ask = `<orqestra-need>${JSON.stringify([{ kind: "decision", ref: "Which currency should CURRENCY be? Options: EUR, SEK", why: "the plan says to ask" }])}</orqestra-need>`;
    const codex = new Tool("codex", (p) => (isReview(p) ? APPROVE : ask));
    // The second agent asks the same question without the options (as in the real app).
    const claude = new Tool("claude", (p) => (isReview(p) ? APPROVE : `<orqestra-need>${JSON.stringify([{ kind: "decision", ref: "Which currency should CURRENCY be?", why: "x" }])}</orqestra-need>`));
    const decisions = new ProjectDecisions(null);
    const plan = planOf([
      task("t1", "a.js", { handoff: { acceptance: ["exports CURRENCY"], decisions: ["Ask the user which currency CURRENCY should be (EUR or SEK) before writing"], references: [] } }),
      task("t2", "b.js", { handoff: { acceptance: ["exports CURRENCY"], decisions: ["Ask the user which currency CURRENCY should be (EUR or SEK) before writing"], references: [] } }),
    ]);
    const h = harness(plan, [devs(1)[0]!, devs(2)[1]!, rev], { claude, codex }, { decisions, projectId: "p1", computer: { describe: () => "Folder f1abcdef is granted.", read: () => ({ ok: false, message: "no" }), search: () => ({ ok: false, message: "no" }), folders: () => [], check: async () => ({ ok: false, message: "no" }), delivered: () => {} } });
    await h.run.start();
    expect(h.statusOf("t1")).toBe("blocked");
    expect(h.statusOf("t2")).toBe("blocked");
    // At most two requests per task (the plan's text, then the card), never 8 rounds, and one card for both agents.
    expect(codex.work().length).toBeLessThanOrEqual(2);
    expect(claude.work().length).toBeLessThanOrEqual(2);
    const cards = h.events.filter((e): e is Extract<TeamEvent, { type: "question" }> => e.type === "question");
    expect(new Set(cards.map((c) => c.question.key)).size).toBe(1);
    expect(cards.at(-1)!.question.options).toEqual(["EUR", "SEK"]);
    expect(cards.at(-1)!.question.question).toBe("Which currency should CURRENCY be?");
    // The answer reaches both tasks (by the card's key).
    expect(h.run.answered(cards[0]!.question.key).sort()).toEqual(["t1", "t2"]);
    expect(cards.at(-1)!.question.askers.map((a) => a.taskId).sort()).toEqual(["t1", "t2"]);
    expect(h.finished().decisions ?? []).toEqual([]);
    expect(optionsFromText("Ska momsen vara 12 % eller 25 %? Alternativ: 12 %, 25 %")).toEqual(["12 %", "25 %"]);
    expect(optionsFromText("Which file?")).toEqual([]);
  });

  it("solo mode: a direct request to one agent works as before (no plan, no integration step)", async () => {
    const codex = new Tool("codex", (p) => (isReview(p) ? APPROVE : "Here is the answer, no files needed."));
    const plan = { goal: "Q", tasks: [{ id: "t1", title: "Q", role: "Developer", goal: "What is 2+2?", dependsOn: [], deliverables: [], open: true, agentId: "Developer 1" }] } as never;
    const h = harness(plan, [devs(1)[0]!, rev], { claude: new Tool("claude"), codex });
    await h.run.start();
    expect(h.statusOf("t1")).toBe("done");
    expect(h.finished().integration).toBeUndefined();
    expect(codex.calls).toHaveLength(1);
  });
});
