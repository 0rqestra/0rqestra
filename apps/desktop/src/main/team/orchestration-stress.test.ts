// Many tasks at once with agents that fail, hang, hit limits or are stopped: a run always ends, no task is left in a
// state nobody can act on, and what a review found is never lost on the way to the author. Scripted fakes only.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type RunOptions, type TeamAgent, type TeamEvent } from "./runner.js";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-stress-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

type Answer = string | { fail: "provider_error" | "usage_limit" | "not_signed_in"; resetsAt?: number | null } | "hang";
interface Call { tool: string; who: string; task: string; review: boolean; prompt: string; n: number }

const APPROVE = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
const reject = (problem: string) => `<orqestra-review>${JSON.stringify({ approved: false, problems: [problem] })}</orqestra-review>`;
const need = (kind: string, ref: string, more: object = {}) => `<orqestra-need>${JSON.stringify([{ kind, ref, why: "to go on", ...more }])}</orqestra-need>`;
let version = 0;
const file = (name: string, content = `// version ${++version}\nmodule.exports = {};`) => `Done.\n<orqestra-file path="${name}">\n${content}\n</orqestra-file>`;
const fileOf = (p: string) => /Deliver exactly these files: ([^\s,]+)/.exec(p)?.[1] ?? "x.js";

const roles = ["Developer", "Reviewer", "Security Reviewer", "Researcher"];
const task = (id: string, dependsOn: string[] = [], more: object = {}) => ({ id, title: `Task ${id}`, role: "Developer", goal: `Build ${id}.`, dependsOn, deliverables: [`${id}.js`], ...more });
const agent = (id: string, role: string, tool: ProviderId, priority = 1, more: Partial<TeamAgent> = {}): TeamAgent => ({ id, name: id, role, priority, tool, model: null, effort: null, ...more });
const rev = agent("rev", "Reviewer", "gemini");

// answer: what the agent says; null for the usual (deliver the file, approve the review).
function team(tasks: object[], agents: TeamAgent[], answer: (c: Call) => Answer | null, { charge = 0, ...options }: Partial<RunOptions> & { charge?: number } = {}) {
  const events: TeamEvent[] = [];
  const calls: Call[] = [];
  const adapter = (id: ProviderId): ProviderAdapter => ({
    id,
    async status(): Promise<ProviderStatus> { throw new Error("not used"); },
    chat(request: ChatRequest) {
      const p = request.text;
      const review = p.includes("Review another agent's work") || p.includes("<orqestra-review>");
      const c: Call = { tool: id, who: /^Your name in the team: (.+?)\.\r?$/m.exec(p)?.[1] ?? "?", task: /HANDOFF for task ([\w-]+)/.exec(p)?.[1] ?? "?", review, prompt: p, n: 0 };
      c.n = calls.filter((x) => x.task === c.task && x.review === review).length + 1;
      calls.push(c);
      const a = answer(c) ?? (review ? APPROVE : file(fileOf(p)));
      const q = new EventQueue<ChatEvent>();
      if (a !== "hang") setTimeout(() => {
        if (typeof a === "string") q.push({ type: "completed", text: a, usage: charge ? { inputTokens: 1, outputTokens: 1, chargedMicros: charge } as never : null, limits: [] });
        else q.push({ type: "failed", reason: a.fail, message: "It failed.", text: "", ...(a.resetsAt === undefined ? {} : { resetsAt: a.resetsAt }) });
        q.end();
      }, 4);
      return { events: q, stop: () => { q.push({ type: "cancelled", text: "" }); q.end(); } };
    },
  });
  const adapters = { claude: adapter("claude"), codex: adapter("codex"), gemini: adapter("gemini") };
  const run = new TeamRun({ plan: parsePlan({ goal: "G", tasks }, roles), agents, adapters, workspace: dir, cwd: dir, emit: (e) => void events.push(e), ...options });
  type Task = Extract<TeamEvent, { type: "task" }>;
  return {
    run, events, calls,
    tasks: (id: string) => events.filter((e): e is Task => e.type === "task" && e.taskId === id),
    finished: () => events.filter((e) => e.type === "run-finished").at(-1) as Extract<TeamEvent, { type: "run-finished" }> | undefined,
    // Waits until the condition holds; a run that hangs fails here instead of at the test's own time limit.
    until: async (ok: () => boolean) => { for (let i = 0; i < 400 && !ok(); i += 1) await new Promise((r) => setTimeout(r, 5)); expect(ok()).toBe(true); },
  };
}

describe("two agents that take over from each other", () => {
  it("does not wait in a circle when both tools fail at the same time", async () => {
    // t1 (dev1, Claude) and t2 (dev2, Codex) fail together: each task goes on with the other's agent.
    const h = team([task("t1"), task("t2")], [agent("dev1", "Developer", "claude", 1), agent("dev2", "Developer", "codex", 2), rev],
      (c) => (!c.review && c.n === 1 ? { fail: "provider_error" } : null));
    void h.run.start();
    await h.until(() => Boolean(h.finished()));
    expect(h.finished()!.status).toBe("done");
  });
});

describe("a task that waits for another task's file", () => {
  it("does not keep the agent the file's owner needs for its fix", async () => {
    // Approved research names shared.js, so t1 and t2 may both change it. One developer: t2 takes over the agent while t1
    // is reviewed, answers, and waits for t1, which holds shared.js. The review rejects t1, which needs the agent again.
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "src", "shared.js"), "module.exports = 0;");
    const both = (id: string) => `${file(`${id}.js`)}\n${file("src/shared.js")}`;
    const h = team([task("r", [], { role: "Researcher", goal: "Find the code that holds the total.", deliverables: ["notes/r.md"] }), task("t1", ["r"]), task("t2", ["r"])], [agent("res", "Researcher", "codex"), agent("dev1", "Developer", "claude"), rev],
      (c) => {
        if (c.task === "r") return c.review ? null : file("notes/r.md", "Change src/shared.js.");
        if (c.review) return c.task === "t1" && c.n === 1 ? "hang" : null;
        return both(c.task);
      }, { mode: "team" });
    void h.run.start();
    const waits = () => (h.run as unknown as { stats: { claimWaits: number } }).stats.claimWaits;
    await h.until(() => waits() === 1);
    for (const handle of (h.run as unknown as { active: Set<{ events: EventQueue<ChatEvent> }> }).active) { handle.events.push({ type: "completed", text: reject("Wrong total."), usage: null, limits: [] }); handle.events.end(); }
    await h.until(() => Boolean(h.finished()));
    expect(h.finished()!.status).toBe("done");
    // One request for each version: t2's answer rested on the old shared.js, so it is made again on the new one.
    expect(h.calls.filter((c) => !c.review && c.task === "t1")).toHaveLength(2);
    expect(h.calls.filter((c) => !c.review && c.task === "t2")).toHaveLength(2);
  });
});

describe("a run stopped while the whole job is reviewed", () => {
  it("ends as stopped, and its tasks can be retried", async () => {
    let hang = true;
    const h = team([task("t1"), task("t2", ["t1"])], [agent("dev1", "Developer", "claude"), rev], (c) => (c.review && hang ? "hang" : null), { mode: "solo" });
    const started = h.run.start();
    await h.until(() => h.calls.some((c) => c.review));
    h.run.stop();
    await started;
    expect(h.finished()!.status).toBe("stopped");
    for (const id of ["t1", "t2"]) expect(h.run.statusOf(id)).toBe("stopped");
    hang = false;
    await h.run.retry("t1", [agent("dev1", "Developer", "claude"), rev]);
    expect(h.finished()!.status).toBe("done");
  });

  it("leaves no task under review when the request limit ends the run before that review", async () => {
    const h = team([task("t1"), task("t2", ["t1"])], [agent("dev1", "Developer", "claude"), rev], () => null, { mode: "solo", limits: { maxCalls: 1 } });
    await h.run.start();
    expect(h.finished()!.status).toBe("failed");
    expect(["stopped", "blocked", "failed", "unverified"]).toContain(h.run.statusOf("t1"));
  });
});

describe("what a review found, on the way to the author", () => {
  const dev = agent("dev1", "Developer", "claude");
  const FOUND = "The total is wrong for an empty cart.";

  it("is still there after the author asks for a file first", async () => {
    fs.writeFileSync(path.join(dir, "tax.js"), "module.exports = 1;");
    const h = team([task("t1")], [dev, rev], (c) => (c.review ? (c.n === 1 ? reject(FOUND) : null) : c.n === 2 ? need("file", "tax.js") : null));
    await h.run.start();
    const last = h.calls.filter((c) => !c.review).at(-1)!;
    expect(last.n).toBe(3);
    expect(last.prompt).toContain("tax.js");
    expect(last.prompt).toContain(FOUND);
    expect(h.finished()!.status).toBe("done");
  });

  it("is still there after a request that failed", async () => {
    // One agent on one AI: the attempt after the review fails, and the next one must still know what the review found.
    const h = team([task("t1")], [dev, rev], (c) => (c.review ? (c.n === 1 ? reject(FOUND) : null) : c.n === 2 ? { fail: "provider_error" } : null));
    await h.run.start();
    const last = h.calls.filter((c) => !c.review).at(-1)!;
    expect(last.n).toBe(3);
    expect(last.prompt).toContain(FOUND);
    expect(h.finished()!.status).toBe("done");
  });

  it("is still there after the task waited for another task's file", async () => {
    const h = team([task("t1"), task("t2")], [dev, agent("dev2", "Developer", "codex", 2), rev],
      (c) => (c.task === "t2" ? (!c.review && c.n === 1 ? { fail: "provider_error" } : null) : c.review ? (c.n === 1 ? reject(FOUND) : null) : c.n === 2 ? need("file", "t2.js") : null),
      { limits: { maxParallel: 1 } });
    await h.run.start();
    const last = h.calls.filter((c) => !c.review && c.task === "t1").at(-1)!;
    expect(last.n).toBe(3);
    expect(last.prompt).toContain(FOUND);
    expect(h.finished()!.status).toBe("done");
  });
});

describe("an agent out of usage", () => {
  it("does not end a task whose author can still work", async () => {
    // A fix goes to the next agent with the role; that one's tool is out of usage, the author's is not.
    const h = team([task("t1")], [agent("dev1", "Developer", "claude", 1), agent("dev2", "Developer", "codex", 2), rev],
      (c) => (c.tool === "codex" ? { fail: "usage_limit" } : c.review && c.n === 1 ? reject("Wrong total.") : null));
    await h.run.start();
    expect(h.finished()!.status).toBe("done");
    expect(h.calls.filter((c) => c.tool === "codex")).toHaveLength(1);
  });
});

describe("a usage limit whose reset time passes during the run", () => {
  // Three tasks after one another; the first request to Claude is refused with the given reset time.
  const limited = (resetsAt: number | null, between: () => void) => {
    const h = team([task("t1"), task("t2", ["t1"]), task("t3", ["t2"])], [agent("dev1", "Developer", "claude", 1, { backups: ["dev2"] }), agent("dev2", "Developer", "codex", 2), rev],
      (c) => {
        if (c.task === "t2" && c.review) between();
        return c.tool === "claude" && h.calls.filter((x) => x.tool === "claude").length === 1 ? { fail: "usage_limit", resetsAt } : null;
      }, { mode: "team" });
    return h;
  };
  const authors = (h: ReturnType<typeof team>) => h.calls.filter((c) => !c.review).map((c) => `${c.task}:${c.tool}`);
  afterEach(() => { vi.useRealTimers(); });

  it("uses the tool again after the reset, never before", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const reset = Math.ceil(Date.now() / 1000) + 3600;
    const h = limited(reset, () => vi.setSystemTime(reset * 1000 + 1000));
    await h.run.start();
    expect(authors(h)).toEqual(["t1:claude", "t1:codex", "t2:codex", "t3:claude"]);
    expect(h.finished()!.status).toBe("done");
  });

  it("keeps the tool out one second before the reset, and for the whole run when the reset is unknown", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const reset = Math.ceil(Date.now() / 1000) + 3600;
    const early = limited(reset, () => vi.setSystemTime(reset * 1000 - 1000));
    await early.run.start();
    expect(authors(early)).toEqual(["t1:claude", "t1:codex", "t2:codex", "t3:codex"]);
    const unknown = limited(null, () => vi.setSystemTime(Date.now() + 86_400_000));
    await unknown.run.start();
    expect(authors(unknown)).toEqual(["t1:claude", "t1:codex", "t2:codex", "t3:codex"]);
  });

  it("does not ask again and again when the reset time given has already passed", async () => {
    const h = team([task("t1")], [agent("dev1", "Developer", "claude"), rev], (c) => (c.tool === "claude" ? { fail: "usage_limit", resetsAt: Math.floor(Date.now() / 1000) - 60 } : null),
      { mode: "team", pool: ["claude", "codex"], limits: { maxCalls: 20 } });
    await h.run.start();
    expect(h.calls.filter((c) => c.tool === "claude")).toHaveLength(1);
    expect(h.finished()!.status).toBe("done");
  });
});

describe("an agent out of usage after the author's own tool stopped working", () => {
  it("goes to the configured backup, not back to an author who is signed out", async () => {
    const h = team([task("t1")], [agent("dev1", "Developer", "claude", 1, { backups: ["dev3"] }), agent("dev2", "Developer", "codex", 2), agent("dev3", "Developer", "gemini", 3), agent("rev", "Reviewer", "gemini")],
      (c) => (c.tool === "claude" ? { fail: "not_signed_in" } : c.tool === "codex" ? { fail: "usage_limit" } : null));
    await h.run.start();
    expect(h.calls.filter((c) => !c.review).map((c) => c.who)).toEqual(["dev1", "dev2", "dev3"]);
    expect(h.finished()!.status).toBe("done");
  });
});

describe("one builder and the project's own tests", () => {
  const checks = (ok: () => boolean) => ({ mode: "local" as const, run: async (id: string) => ({ id, ok: ok(), code: ok() ? 0 : 1, note: ok() ? "2 test pass" : "1 test fail", output: ok() ? "ok" : "not ok: t1.js adds wrong" }) });
  beforeEach(() => fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "x", scripts: { test: "node --test" } })));

  it("sends a failing test back to the task before the whole job is reviewed", async () => {
    let fixed = false;
    const h = team([task("t1"), task("t2", ["t1"])], [agent("dev1", "Developer", "claude"), rev],
      (c) => { if (!c.review && c.task === "t1" && c.n === 2) fixed = true; return null; }, { mode: "solo", checks: checks(() => fixed) as never });
    await h.run.start();
    expect(h.calls.filter((c) => !c.review && c.task === "t1")).toHaveLength(2);
    expect(h.calls.filter((c) => !c.review && c.task === "t1")[1]!.prompt).toContain("t1.js adds wrong");
    expect(h.calls.some((c) => c.review)).toBe(true);
    expect(h.finished()!.status).toBe("done");
  });

  it("ends with a task that can be retried when the tests keep failing", async () => {
    const h = team([task("t1"), task("t2", ["t1"])], [agent("dev1", "Developer", "claude"), rev], () => null, { mode: "solo", checks: checks(() => false) as never });
    await h.run.start();
    expect(h.finished()!.status).toBe("failed");
    expect(h.run.statusOf("t1")).toBe("failed");
  });

  it("sends files that do not fit together back too", async () => {
    const h = team([task("t1"), task("t2", ["t1"])], [agent("dev1", "Developer", "claude"), rev],
      (c) => (c.review ? null : c.task === "t1" ? file("t1.js", "export const total = 1;") : file("t2.js", `import { ${c.n === 1 ? "sum" : "total"} } from "./t1.js";\nexport const x = 1;`)), { mode: "solo" });
    await h.run.start();
    expect(h.calls.filter((c) => !c.review && c.task === "t2")).toHaveLength(2);
    expect(h.finished()!.integration?.state).toBe("passed");
    expect(h.finished()!.status).toBe("done");
  });
});

describe("a question to an earlier task's agent that cannot answer", () => {
  it("does not end the task that asked", async () => {
    const h = team([task("t1"), { ...task("t2", ["t1"]), role: "Security Reviewer", deliverables: ["notes/t2.md"] }], [agent("dev1", "Developer", "claude"), agent("sec", "Security Reviewer", "codex"), rev],
      (c) => (c.review ? null : c.tool === "codex" ? (c.n === 1 ? need("question", "Which rounding rule did you use?", { task: "t1" }) : null) : c.prompt.includes("Which rounding rule") ? { fail: "provider_error" } : null));
    await h.run.start();
    expect(h.calls.some((c) => c.tool === "claude" && c.prompt.includes("Which rounding rule"))).toBe(true);
    expect(h.run.statusOf("t2")).toBe("done");
  });
});

describe("the cost budget reached by a review", () => {
  it("is reported as the budget, not as something the reviewer found", async () => {
    const h = team([task("t1")], [agent("dev1", "Developer", "claude"), rev], () => null, { charge: 20, limits: { maxAttempts: 1 }, budget: { maxMicros: 10, spentMicros: 0 } });
    await h.run.start();
    expect(h.tasks("t1").at(-1)!.reason?.kind).toBe("limit");
  });
});

describe("work built on a version whose review never passes", () => {
  it("is not done either, also two steps away", async () => {
    // One place is taken by the review of t1, so t3 starts when t2 has passed its own review.
    const h = team([task("t1"), task("t2", ["t1"]), task("t3", ["t2"])], [agent("dev1", "Developer", "claude", 1), agent("dev2", "Developer", "codex", 2), rev, agent("rev2", "Reviewer", "gemini", 2)],
      (c) => (c.review && c.task === "t1" ? "hang" : null), { limits: { maxAttempts: 1, maxParallel: 2 } });
    const started = h.run.start();
    await h.until(() => h.run.statusOf("t3") === "done");
    // The review of t1 ends without an approval.
    for (const handle of (h.run as unknown as { active: Set<{ events: EventQueue<ChatEvent> }> }).active) { handle.events.push({ type: "completed", text: reject("Wrong."), usage: null, limits: [] }); handle.events.end(); }
    await started;
    expect(h.run.statusOf("t1")).toBe("failed");
    expect(h.run.statusOf("t2")).toBe("blocked");
    expect(h.run.statusOf("t3")).toBe("blocked");
  });
});

describe("two independent reviews", () => {
  it("are never both done by the same reviewer", async () => {
    // Both tasks need a code and a security review at the same time; sec2 may stand in for either reviewer.
    const review = ["review", "security-review"];
    const h = team([task("t0", [], { review }), task("t1", [], { review })], [agent("dev1", "Developer", "claude", 1), agent("dev2", "Developer", "claude", 2), rev, agent("sec1", "Security Reviewer", "gemini", 1), agent("sec2", "Security Reviewer", "gemini", 2)],
      () => null);
    await h.run.start();
    for (const id of ["t0", "t1"]) {
      const by = h.calls.filter((c) => c.review && c.task === id).map((c) => c.who);
      expect(new Set(by).size).toBe(by.length);
    }
  });
});

describe("many tasks with failing agents", () => {
  it("always ends, with every task in a final state and a bounded number of requests", async () => {
    for (let seed = 1; seed <= 25; seed += 1) {
      fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir);
      let x = seed * 7919;
      const rand = () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; };
      const tasks = Array.from({ length: 8 }, (_, i) => task(`t${i}`, Array.from({ length: i }, (_, j) => `t${j}`).filter(() => rand() < 0.15)));
      const h = team(tasks, [agent("a", "Developer", "claude", 1, { backups: ["b"] }), agent("b", "Developer", "codex", 2), agent("c", "Developer", "gemini", 3), rev, agent("rev2", "Reviewer", "codex", 2)],
        (c) => { const r = rand(); return r < 0.15 ? { fail: "provider_error" } : r < 0.17 ? { fail: "usage_limit" } : c.review ? (r < 0.4 ? reject(`Wrong ${r}`) : null) : r < 0.25 ? need("file", `t${Math.floor(rand() * 8)}.js`) : r < 0.3 ? "Sorry." : null; },
        { mode: "team", reviewByRisk: seed % 2 === 0, limits: { maxCalls: 150, maxParallel: 6 } });
      void h.run.start();
      await h.until(() => Boolean(h.finished()));
      for (const t of tasks) expect(["done", "unverified", "failed", "blocked"], `seed ${seed} ${t.id}`).toContain(h.run.statusOf(t.id));
      expect(h.calls.length).toBeLessThanOrEqual(150);
      const ok = tasks.every((t) => ["done", "unverified"].includes(h.run.statusOf(t.id)!));
      expect(h.finished()!.status, `seed ${seed}`).toBe(ok ? "done" : "failed");
      // Nothing is done on top of something that is not.
      const plan = (h.run as unknown as { o: { plan: { tasks: { id: string; dependsOn: string[] }[] } } }).o.plan;
      for (const t of plan.tasks) if (h.run.statusOf(t.id) === "done") for (const d of t.dependsOn) expect(["done", "unverified"], `seed ${seed}: ${t.id} on ${d}`).toContain(h.run.statusOf(d));
      expect(h.finished()!.starts?.duplicates).toBe(0);
    }
  }, 60_000);
});
