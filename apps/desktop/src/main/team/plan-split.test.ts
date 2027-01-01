// A task that names more files than one task may write (MAX_FILES_PER_TASK) is split into parts that run in order; no
// file is dropped (plan.ts parsePlan).
import { describe, expect, it } from "vitest";
import { MAX_FILES_PER_TASK, MAX_PLAN_PARTS, MAX_TASKS, parsePlan } from "./plan.js";
import { admitFollowUp } from "./mission.js";

const roles = ["Developer", "Tester"];
const files = ["server/lobby.js", "server/match.js", "server/predators.js", "server/index.js", "public/game.js", "public/hud.js", "public/index.html", "public/styles.css", "test/two-clients.test.js", "orqestra.verify.json", "notes/t7.md"];
const task = (id: string, deliverables: string[], extra: object = {}) => ({ id, title: "Finish the arena", role: "Developer", goal: `Finish ${files.join(", ")}.`, dependsOn: [], deliverables, ...extra });
const handoff = { deliverable: "The arena", acceptance: ["The survivor wins in server/lobby.js", "two-clients.test.js passes", "The HUD in public/hud.js shows the winner", "Two players see the same winner"], verify: "Run test/two-clients.test.js", references: [] };
const other = { id: "docs", title: "Docs", role: "Developer", goal: "Write the readme.", dependsOn: ["t1"], deliverables: ["README.md"] };
const parse = (tasks: object[]) => parsePlan({ goal: "Arena", tasks }, roles);

describe("a task naming more files than one task writes", () => {
  it("keeps every file, in parts that run in order", () => {
    const plan = parse([task("t1", files, { handoff }), other]);
    const parts = plan.tasks.filter((t) => t.id !== "docs");
    expect(parts.flatMap((t) => t.deliverables)).toEqual(files);
    expect(parts.every((t) => t.deliverables.length <= MAX_FILES_PER_TASK)).toBe(true);
    expect(parts.map((t) => t.id)).toEqual(["t1", "t1-p2"]);
    expect(parts[1]!.dependsOn).toEqual(["t1"]);
    expect(parts[0]!.dependsOn).toEqual([]);
    // What waited for the task waits for all of it.
    expect(plan.tasks.find((t) => t.id === "docs")!.dependsOn).toEqual(["t1-p2"]);
    expect(parts[0]!.goal).toContain("part 1 of 2");
  });

  it("moves only the waiting of other tasks, whatever their ids look like", () => {
    const plan = parse([task("t1", files), { ...other, id: "t1-page" }]);
    expect(plan.tasks.find((t) => t.id === "t1-page")!.dependsOn).toEqual(["t1-p2"]);
  });

  it("gives each part only the criteria it can meet", () => {
    const [first, second] = parse([task("t1", files, { handoff })]).tasks;
    expect(first!.handoff!.acceptance).toEqual(["The survivor wins in server/lobby.js", "The HUD in public/hud.js shows the winner"]);
    expect(first!.handoff!.verify).toBe("");
    expect(second!.handoff!.acceptance).toEqual(["two-clients.test.js passes", "Two players see the same winner"]);
    expect(second!.handoff!.verify).toBe("Run test/two-clients.test.js");
  });

  it("reads the split plan again as it is", () => {
    const plan = parse([task("t1", files, { handoff }), other]);
    const again = parsePlan(JSON.parse(JSON.stringify(plan)), roles);
    expect(again.tasks.map((t) => [t.id, t.dependsOn, t.deliverables])).toEqual(plan.tasks.map((t) => [t.id, t.dependsOn, t.deliverables]));
  });

  it("adds the parts beside a plan that is already full", () => {
    const rest = Array.from({ length: MAX_TASKS - 1 }, (_, i) => ({ id: `o${i}`, title: "Other", role: "Developer", goal: "Write.", dependsOn: [], deliverables: [`o/${i}.js`] }));
    expect(parse([task("t1", files), ...rest]).tasks).toHaveLength(MAX_TASKS + 1);
  });

  it("does not ask for a panel or claim shared work once per part", () => {
    const [first, second] = parse([task("t1", files, { panel: true, shared: "arena" })]).tasks;
    expect([first!.panel, first!.shared]).toEqual([true, "arena"]);
    expect([second!.panel, second!.shared]).toEqual([undefined, undefined]);
  });
});

describe("more files than a plan's tasks hold", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => `src/f${i}.js`);

  for (const count of [20, 50, 100]) {
    it(`keeps all ${count} files, also when the plan is read again`, () => {
      const plan = parse([task("t1", many(count)), other]);
      const again = parsePlan(JSON.parse(JSON.stringify(plan)), roles);
      for (const p of [plan, again]) {
        const parts = p.tasks.filter((t) => t.id !== "docs");
        expect(parts.flatMap((t) => t.deliverables)).toEqual(many(count));
        expect(parts).toHaveLength(Math.ceil(count / MAX_FILES_PER_TASK));
        expect(p.tasks.find((t) => t.id === "docs")!.dependsOn).toEqual([parts.at(-1)!.id]);
      }
    });
  }

  it("refuses, naming the limit, a plan too large to hold", () => {
    expect(() => parse([task("t1", many(MAX_PLAN_PARTS * MAX_FILES_PER_TASK + 1))])).toThrow(/at most 512 files/);
  });

  it("still allows no more than MAX_TASKS tasks of the Manager's own", () => {
    const tasks = Array.from({ length: MAX_TASKS + 1 }, (_, i) => ({ id: `o${i}`, title: "Other", role: "Developer", goal: "Write.", dependsOn: [], deliverables: [`o/${i}.js`] }));
    expect(() => parse(tasks)).toThrow(/1 to 8 tasks/);
  });

  it("drops no acceptance criterion", () => {
    const acceptance = Array.from({ length: 30 }, (_, i) => `Criterion ${i}`);
    const plan = parse([task("t1", many(20), { handoff: { ...handoff, acceptance } })]);
    expect(plan.tasks.flatMap((t) => t.handoff!.acceptance)).toEqual(acceptance);
    expect(() => parse([task("t1", ["a.js"], { handoff: { ...handoff, acceptance: Array.from({ length: 101 }, (_, i) => `c${i}`) } })])).toThrow(/acceptance criteria/);
  });

  it("keeps the whole goal of a split task", () => {
    const goal = `${"x".repeat(2980)} END`;
    const plan = parse([{ ...task("t1", many(9)), goal }]);
    expect(plan.tasks.every((t) => t.goal.startsWith(goal))).toBe(true);
    expect(parsePlan(JSON.parse(JSON.stringify(plan)), roles).tasks[0]!.goal).toBe(plan.tasks[0]!.goal);
  });
});

describe("follow-ups of a large job", () => {
  it("are still admitted: the parts of a split task count as that one task", () => {
    const plan = parse([task("t1", Array.from({ length: 100 }, (_, i) => `src/f${i}.js`))]);
    const proposal = { to: "test" as const, title: "One more", goal: "Write it.", deliverables: ["src/extra.test.js"], acceptance: [], why: "" };
    expect(admitFollowUp({ plan, origin: plan.tasks[0]!, originStatus: "done", version: 1, current: 1, proposal, runId: "r", by: "a", seen: new Set(), created: 0 })).toMatchObject({ kind: "created" });
  });
});

describe("a plan cannot pass its own tasks off as parts of a split", () => {
  const forged = Array.from({ length: MAX_TASKS + 4 }, (_, i) => task(i ? `t1-p${i + 1}` : "t1", [`src/a${i}.js`], { part: "t1" }));
  it("counts them as tasks of their own", () => {
    expect(() => parse(forged)).toThrow(/1 to 8 tasks/);
    const small = parse([task("t1", ["src/a.js"], { part: "t1" }), task("t1-p2", ["src/b.js"], { part: "t1" })]);
    expect(small.tasks.some((t) => "part" in t)).toBe(false);
  });
});

describe("some of a split's parts on their own (a shared project starts what is not blocked)", () => {
  it("are still read as parts", () => {
    const many = Array.from({ length: 96 }, (_, i) => `src/a${i}.js`);
    const plan = parse([task("t1", many)]);
    const now = plan.tasks.slice(0, 10);
    const rest = plan.tasks.slice(10).map((t, i) => (i ? t : { ...t, dependsOn: [] }));
    for (const some of [now, rest]) expect(parse(some).tasks.map((t) => t.part)).toEqual(some.map(() => "t1"));
  });
});
