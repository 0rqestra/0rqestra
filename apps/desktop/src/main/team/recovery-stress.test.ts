// The app is closed (or crashes) at any moment of a run and is started again: the run goes on from its last saved record
// with Retry, as the person does it. No task is lost, none that was finished is made again, none rests on work that was
// never approved, and every run can be finished. Scripted fakes only; the same seed gives the same answers.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import type { RunState } from "./checkpoint.js";
import { parsePlan, type Plan } from "./plan.js";
import { TeamRun, type RunOptions, type TeamAgent, type TeamEvent } from "./runner.js";

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "orq-restart-")); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const agent = (id: string, role: string, tool: ProviderId, priority = 1): TeamAgent => ({ id, name: id, role, priority, tool, model: null, effort: null });
const AGENTS = [agent("dev1", "Developer", "claude"), agent("dev2", "Developer", "codex", 2), agent("rev1", "Reviewer", "gemini"), agent("rev2", "Reviewer", "codex", 2)];

interface Call { task: string; review: boolean; prompt: string; version: string | null }
// What was on disk at one moment: the run's record, its plan and the project's files.
interface Moment { record: string; plan: string; files: Record<string, string>; calls: number }

// The same number for the same words, so an answer does not depend on which request came first.
const chance = (...words: (string | number)[]) => createHash("sha256").update(words.join("|")).digest().readUInt32BE(0) / 2 ** 32;

let versions = 0;
const task = (id: string, dependsOn: string[]) => ({
  id, title: `Task ${id}`, role: "Developer", goal: `Build ${id}.`, dependsOn, deliverables: [`${id}.js`],
  handoff: { acceptance: ["It works."], references: dependsOn.map((d) => ({ file: `${d}.js`, why: "builds on it", full: true })) },
});
const planFor = (seed: number): Plan => parsePlan({ goal: "G", tasks: Array.from({ length: 5 }, (_, i) => task(`t${i}`, Array.from({ length: i }, (_, j) => `t${j}`).filter((d) => chance(seed, "dep", i, d) < 0.4))) }, ["Developer", "Reviewer"]);
const versionIn = (text: string, id: string) => new RegExp(`// ${id} (v\\d+)`).exec(text)?.[1] ?? null;

// One start of the app in its own project folder. trouble: how often a review rejects or a request fails.
function start(dir: string, plan: Plan, seed: number, trouble: number, options: Partial<RunOptions>, from?: Moment) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(from?.files ?? {})) fs.writeFileSync(path.join(dir, name), content);
  const calls: Call[] = [];
  const moments: Moment[] = [];
  const events: TeamEvent[] = [];
  const approved = new Set<string>();
  // A rejected version, and the number of the request that rejected it.
  const rejected = new Map<string, number>();
  // One builder: a second review of the whole job reads only what changed, and its approval covers all of it.
  const readBefore = new Set<string>();
  // The version of a task's file as it is in the project now, when the prompt holds that version (it may name older ones too).
  const shown = (p: string, id: string) => {
    let v: string | null;
    try { v = versionIn(fs.readFileSync(path.join(dir, `${id}.js`), "utf8"), id); } catch { return null; }
    return v && new RegExp(`// ${id} ${v}\\b`).test(p) ? v : null;
  };
  const adapter = (id: ProviderId): ProviderAdapter => ({
    id,
    async status(): Promise<ProviderStatus> { throw new Error("not used"); },
    chat(request: ChatRequest) {
      const p = request.text;
      const review = p.includes("<orqestra-review>");
      const whole = p.includes("HANDOFF for task whole-job");
      const of = /HANDOFF for task ([\w-]+)/.exec(p)?.[1] ?? "?";
      const n = calls.filter((c) => c.task === of && c.review === review).length;
      const luck = chance(seed, of, String(review), n, from ? "again" : "first");
      let text: string | null;
      let version: string | null;
      if (review) {
        const seen = plan.tasks.map((t) => [t.id, shown(p, t.id)] as const).filter(([t, v]) => v && (whole || t === of));
        const ok = luck >= trouble;
        version = seen[0]?.[1] ?? null;
        for (const [t, v] of seen) if (whole) readBefore.add(`${t} ${v}`); else if (ok) approved.add(`${t} ${v}`); else rejected.set(`${t} ${v}`, calls.length + 1);
        if (whole && ok) for (const x of readBefore) approved.add(x);
        text = `<orqestra-review>${JSON.stringify({ approved: ok, problems: ok ? [] : [`${seen[0]?.[0]}.js: wrong in ${version}`] })}</orqestra-review>`;
      } else {
        version = `v${(versions += 1)}`;
        const t = plan.tasks.find((x) => x.id === of)!;
        // The file says which version of each file it builds on its author read.
        const on = t.dependsOn.map((d) => `// on ${d} ${shown(p, d)}`);
        text = luck < trouble / 3 ? null : `Done.\n<orqestra-file path="${of}.js">\n// ${of} ${version}\n${on.join("\n")}\nmodule.exports = {};\n</orqestra-file>`;
      }
      calls.push({ task: of, review, prompt: p, version });
      const q = new EventQueue<ChatEvent>();
      setTimeout(() => {
        if (text === null) q.push({ type: "failed", reason: "provider_error", message: "It failed.", text: "" });
        else q.push({ type: "completed", text, usage: null, limits: [] });
        q.end();
      }, 1 + Math.floor(chance(seed, of, n, "ms") * 6));
      return { events: q, stop: () => { q.push({ type: "cancelled", text: "" }); q.end(); } };
    },
  });
  const read = () => Object.fromEntries(fs.readdirSync(dir).filter((f) => f.endsWith(".js")).map((f) => [f, fs.readFileSync(path.join(dir, f), "utf8")]));
  const save = (state: RunState) => void moments.push({ record: JSON.stringify(state), plan: JSON.stringify(plan), files: read(), calls: calls.length });
  const run = new TeamRun({ plan, agents: AGENTS, adapters: { claude: adapter("claude"), codex: adapter("codex"), gemini: adapter("gemini") }, workspace: dir, cwd: dir, emit: (e) => void events.push(e),
    checkpoints: { save }, limits: { maxCalls: 200, maxParallel: 4 }, ...options, ...(from ? { restore: JSON.parse(from.record) as RunState } : {}) });
  return { run, calls, moments, events, approved, rejected, read };
}

const OPEN = ["failed", "blocked", "stopped"];
// The person's Retry on the first task that can be retried, until none is left. A run that cannot be finished fails here.
async function finish(h: ReturnType<typeof start>, plan: Plan, label: string) {
  for (let i = 0; i < 12; i += 1) {
    const next = plan.tasks.find((t) => OPEN.includes(h.run.statusOf(t.id) ?? ""));
    if (!next) break;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([h.run.retry(next.id, AGENTS), new Promise((_, no) => { timer = setTimeout(() => no(new Error(`${label}: the run hangs: ${plan.tasks.map((t) => `${t.id} ${h.run.statusOf(t.id)}`).join(", ")}`)), 5000); })]);
    clearTimeout(timer);
  }
  expect(Object.fromEntries(plan.tasks.map((t) => [t.id, h.run.statusOf(t.id)])), `${label}: every task is finished`).toEqual(Object.fromEntries(plan.tasks.map((t) => [t.id, "done"])));
}

// What must hold when everything is done: each file is there, was approved as it is, and builds on the final version of
// the files before it (in a team; with one builder the review of the whole job reads them together).
function sound(files: Record<string, string>, plan: Plan, approved: Set<string>, label: string, solo: boolean) {
  for (const t of plan.tasks) {
    const mine = files[`${t.id}.js`] ?? "";
    const v = versionIn(mine, t.id);
    expect(v, `${label}: ${t.id} is delivered`).not.toBeNull();
    expect(approved.has(`${t.id} ${v}`), `${label}: ${t.id} ${v} was approved`).toBe(true);
    if (!solo) for (const d of t.dependsOn) expect(new RegExp(`// on ${d} (v\\d+|null)`).exec(mine)?.[1], `${label}: ${t.id} builds on the final ${d}`).toBe(versionIn(files[`${d}.js`]!, d));
  }
}

describe("a run whose app was closed at any moment", () => {
  for (const mode of ["team", "solo"] as const) {
    it(`goes on from the saved record and finishes, without making finished work again (${mode})`, async () => {
      let restarts = 0;
      for (let seed = 1; seed <= 10; seed += 1) {
        const plan = planFor(seed);
        const first = start(path.join(root, `${mode}-${seed}`), plan, seed, 0.35, { mode });
        await first.run.start();
        if (plan.tasks.every((t) => first.run.statusOf(t.id) === "done")) sound(first.read(), plan, first.approved, `${mode} seed ${seed}`, mode === "solo");
        // Every tenth moment, starting at another one for each seed.
        for (let at = seed % 4; at < first.moments.length; at += 4) {
          const label = `${mode} seed ${seed} moment ${at}`;
          let moment = first.moments[at]!;
          const approved = new Set(first.approved);
          // Gone on with where most reviews reject: nothing is done on top of a task that is not.
          const hard = JSON.parse(moment.plan) as Plan;
          const h = start(path.join(root, `${mode}-${seed}-${at}-hard`), hard, seed, 0.8, { mode, limits: { maxAttempts: 1, maxCalls: 200, maxParallel: 4 } }, moment);
          const open = hard.tasks.find((t) => OPEN.includes(h.run.statusOf(t.id) ?? ""));
          if (open) await h.run.retry(open.id, AGENTS);
          for (const t of hard.tasks) if (h.run.statusOf(t.id) === "done") for (const d of t.dependsOn) expect(h.run.statusOf(d), `${label}: ${t.id} is done on ${d}`).toBe("done");
          // Closed once more while it goes on, then left to finish.
          for (const again of [true, false]) {
            restarts += 1;
            const now = JSON.parse(moment.plan) as Plan;
            const record = JSON.parse(moment.record) as RunState;
            const h = start(path.join(root, `${mode}-${seed}-${at}-${again}`), now, seed, 0, { mode }, moment);
            await finish(h, now, label);
            for (const a of h.approved) approved.add(a);
            sound(h.read(), now, approved, label, mode === "solo");
            // A finished task whose earlier tasks were finished too is never asked for again (unless it was still to check
            // its work against a fix).
            const settled = (id: string): boolean => record.status[id] === "done" && !record.rechecks?.[id] && now.tasks.find((t) => t.id === id)!.dependsOn.every(settled);
            for (const t of now.tasks) if (settled(t.id)) expect(h.calls.filter((c) => c.task === t.id && !c.review), `${label}: ${t.id} was finished`).toHaveLength(0);
            for (const t of now.tasks) {
              const redone = h.calls.filter((c) => c.task === t.id && !c.review);
              // Delivered to the one builder's review of the whole job: only the review is left.
              if (mode === "solo" && record.status[t.id] === "reviewing") expect(redone, `${label}: ${t.id} was delivered`).toHaveLength(0);
              // What a review found in the version on disk reaches the agent that goes on.
              const v = versionIn(moment.files[`${t.id}.js`] ?? "", t.id);
              if (again && ["working", "failed"].includes(record.status[t.id]!) && (first.rejected.get(`${t.id} ${v}`) ?? Infinity) <= moment.calls) expect(redone[0]?.prompt, `${label}: ${t.id} gets the findings`).toContain(`wrong in ${v}`);
            }
            if (!again) break;
            moment = h.moments[Math.floor(chance(seed, at, "again") * h.moments.length)] ?? moment;
          }
        }
      }
      expect(restarts).toBeGreaterThan(100);
    }, 120_000);
  }
});

describe("finished work sent back when the app was closed", () => {
  it("still says why, so the task does not deliver the same files again", async () => {
    // t1 and t2 are approved; the check of the files together finds that t2 uses a name t1 does not export, and sends t2
    // back. Then the app closes.
    const plan = parsePlan({ goal: "G", tasks: [task("t1", []), task("t2", ["t1"]), task("t3", ["t2"])] }, ["Developer", "Reviewer"]);
    const dir = path.join(root, "back");
    fs.mkdirSync(dir);
    const prompts: string[] = [];
    const moments: { record: RunState; status: string }[] = [];
    const adapter = (id: ProviderId): ProviderAdapter => ({
      id,
      async status(): Promise<ProviderStatus> { throw new Error("not used"); },
      chat(request: ChatRequest) {
        const p = request.text;
        const of = /HANDOFF for task ([\w-]+)/.exec(p)?.[1];
        if (of === "t2" && !p.includes("<orqestra-review>")) prompts.push(p);
        const code = of === "t1" ? "export const total = 1;" : of === "t3" ? "export const y = 1;" : `import { ${p.includes("does not export it") ? "total" : "sum"} } from "./t1.js";\nexport const x = 1;`;
        const q = new EventQueue<ChatEvent>();
        setTimeout(() => { q.push({ type: "completed", text: p.includes("<orqestra-review>") ? '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>' : `Done.\n<orqestra-file path="${of}.js">\n${code}\n</orqestra-file>`, usage: null, limits: [] }); q.end(); }, 1);
        return { events: q, stop: () => q.end() };
      },
    });
    const make = (more: Partial<RunOptions>) => new TeamRun({ plan, agents: AGENTS, adapters: { claude: adapter("claude"), codex: adapter("codex"), gemini: adapter("gemini") }, workspace: dir, cwd: dir, emit: () => {}, mode: "team", ...more });
    const first = make({ checkpoints: { save: (state) => void moments.push({ record: JSON.parse(JSON.stringify(state)) as RunState, status: state.status.t2! }) } });
    await first.start();
    expect(prompts).toHaveLength(2);
    const sentBack = moments.findIndex((m, i) => m.status === "waiting" && moments[i - 1]?.status === "done");
    const startedAgain = moments.findIndex((m, i) => i > sentBack && m.status === "working");
    // Closed before the agent started on it, and while it worked.
    for (const at of [sentBack, startedAgain]) {
      fs.writeFileSync(path.join(dir, "t2.js"), 'import { sum } from "./t1.js";\nexport const x = 1;');
      prompts.length = 0;
      const restored = make({ restore: moments[at]!.record });
      expect(restored.statusOf("t2")).toBe("stopped");
      await restored.retry("t2", AGENTS);
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain("does not export it");
      expect(restored.statusOf("t2")).toBe("done");
    }
    // Closed before that check, with t2 finished and t3 still to do: the check covers what was made before the restart too.
    const before = moments.findIndex((m) => m.status === "done" && m.record.status.t3 === "working");
    fs.writeFileSync(path.join(dir, "t2.js"), 'import { sum } from "./t1.js";\nexport const x = 1;');
    prompts.length = 0;
    const later = make({ restore: moments[before]!.record });
    await later.retry("t3", AGENTS);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("does not export it");
  });
});
