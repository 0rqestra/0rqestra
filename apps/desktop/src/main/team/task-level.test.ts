import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { planningTeamExtras, TASK_EFFORT_RULE } from "../manager-context.js";
import { teamSection } from "../providers/history.js";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan, taskEffort } from "./plan.js";
import { raisedLevel, TeamRun, taskLevel } from "./runner.js";
import { parseAgents, parseTeamMembers } from "./team-service.js";

// The Manager may give each task a reasoning level (lower for simple work, higher for hard work). It reaches the tool
// only when the model that does the task offers levels, and a level set on the agent wins.

const isReview = (p: string) => /<orqestra-review>/.test(p) && /review/i.test(p.slice(0, 400));
const approve = `<orqestra-review>${JSON.stringify({ approved: true, problems: [] })}</orqestra-review>`;
const reject = `<orqestra-review>${JSON.stringify({ approved: false, problems: ["Add a heading that says what the page is for"] })}</orqestra-review>`;

class Tool implements ProviderAdapter {
  readonly calls: { file: string; review: boolean; model: string | null; effort: string | null }[] = [];
  // The first `rejections` reviews this tool writes ask for changes.
  constructor(readonly id: ProviderId, private rejections = 0) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    const review = isReview(request.text);
    const verdict = review && this.rejections > 0 ? (this.rejections -= 1, reject) : approve;
    const file = /([a-z]+\.html)/i.exec(request.text)?.[1] ?? "index.html";
    this.calls.push({ file, review, model: request.model, effort: request.effort });
    const q = new EventQueue<ChatEvent>();
    setTimeout(() => {
      q.push({ type: "completed", text: review ? verdict : `Done.\n<orqestra-file path="${file}">\n<h1>${file}, version ${this.calls.length}</h1>\n</orqestra-file>`, usage: null, limits: [] });
      q.end();
    }, 5);
    return { events: q, stop: () => { q.push({ type: "cancelled", text: "" }); q.end(); } };
  }
}

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-level-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const task = (id: string, file: string, effort?: string) => ({ id, title: `Page ${file}`, role: "Builder", goal: `Write ${file}.`, dependsOn: [], deliverables: [file], ...(effort ? { effort } : {}) });
const toolModels = { codex: [{ id: "gpt-a", efforts: ["low", "medium", "high", "xhigh"] }], claude: [{ id: "opus", efforts: [] }] };

async function run(tasks: ReturnType<typeof task>[], builder: { tool: string; model: string; effort: string | null }, rejections = 0) {
  const plan = parsePlan({ goal: "Pages", tasks }, ["Builder", "Code Reviewer"]);
  const agents = parseAgents([
    { id: "b", name: "Builder", role: "Builder", priority: 1, ...builder },
    { id: "r", name: "Reviewer", role: "Code Reviewer", priority: 1, tool: builder.tool === "codex" ? "claude" : "codex", model: null, effort: null },
  ]);
  const tools = { claude: new Tool("claude", rejections), codex: new Tool("codex", rejections) };
  // Only the builder's AI takes work, so every task runs on the builder's model (another AI would run on its own).
  await new TeamRun({ plan, agents, adapters: tools, pool: [builder.tool as "claude" | "codex"], routing: "balanced", toolModels, workspace: dir, cwd: dir, emit: () => {} }).start();
  const works = (file: string) => tools[builder.tool as "claude" | "codex"].calls.filter((c) => !c.review && c.file === file);
  const work = (file: string) => works(file)[0];
  return { work, works, reviews: [...tools.claude.calls, ...tools.codex.calls].filter((c) => c.review) };
}

describe("a reasoning level per task", () => {
  it("reads the plan's level strictly, and leaves out any other word", () => {
    expect(["low", " Medium ", "high", "Extra High", "x-high", "xhigh", "MAX", "minimal"].map(taskEffort)).toEqual(["low", "medium", "high", "xhigh", "xhigh", "xhigh", "xhigh", "minimal"]);
    for (const word of ["turbo", "none", "", 3, null, "high".repeat(8)]) expect(taskEffort(word), String(word)).toBeNull();
    const plan = parsePlan({ goal: "Pages", tasks: [task("t1", "a.html", "high"), task("t2", "b.html", "turbo")] }, ["Builder"]);
    expect(plan.tasks[0]!.effort).toBe("high");
    expect("effort" in plan.tasks[1]!).toBe(false);
  });

  it("runs on the nearest level the model offers, never max", () => {
    expect(taskLevel("high", ["low", "medium", "high", "xhigh"])).toBe("high");
    expect(taskLevel("minimal", ["low", "medium", "high"])).toBe("low");
    // A tie goes to the higher level: minimal is as near "none" as "low".
    expect(taskLevel("minimal", ["none", "low", "medium"])).toBe("low");
    expect(taskLevel("xhigh", ["low", "medium", "high", "max"])).toBe("high");
    expect(taskLevel("xhigh", ["max"])).toBeNull();
    for (const [asked, offered] of [["medium", []], ["medium", undefined], [undefined, ["low"]], ["turbo", ["low"]]] as const) {
      expect(taskLevel(asked, offered as string[] | undefined)).toBeNull();
    }
  });

  it("sends each task's level to a model that offers levels, and none to a task without one", async () => {
    const { work, reviews } = await run([task("t1", "a.html", "high"), task("t2", "b.html", "low"), task("t3", "c.html")], { tool: "codex", model: "gpt-a", effort: null });
    expect(work("a.html")).toMatchObject({ model: "gpt-a", effort: "high" });
    expect(work("b.html")).toMatchObject({ model: "gpt-a", effort: "low" });
    expect(work("c.html")).toMatchObject({ model: "gpt-a", effort: null });
    // The level is for the work; the review runs as it did before.
    expect(reviews.length).toBeGreaterThan(0);
    expect(reviews.every((c) => c.effort === null)).toBe(true);
  });

  it("keeps a level set on the agent, and sends none to a model without levels", async () => {
    const own = await run([task("t1", "a.html", "high")], { tool: "codex", model: "gpt-a", effort: "medium" });
    expect(own.work("a.html")).toMatchObject({ effort: "medium" });
    const claude = await run([task("t1", "a.html", "high")], { tool: "claude", model: "opus", effort: null });
    expect(claude.work("a.html")).toMatchObject({ model: "opus", effort: null });
  });

  it("tells the Manager and the Planner about levels only when a model in the team takes one", () => {
    const team = (levels: boolean) => parseTeamMembers([{ name: "Builder", role: "Builder", ready: true, tool: "codex", models: ["gpt-a"], levels }]);
    expect(team(true)[0]!.levels).toBe(true);
    expect(planningTeamExtras(team(true))).toContain(TASK_EFFORT_RULE);
    expect(teamSection(team(true))).toContain(TASK_EFFORT_RULE);
    expect(planningTeamExtras(team(false))).not.toContain(TASK_EFFORT_RULE);
    expect(teamSection(team(false))).not.toContain(TASK_EFFORT_RULE);
    // Without models there is nothing to set a level on.
    expect(parseTeamMembers([{ name: "Builder", role: "Builder", ready: true, tool: "codex", levels: true }])[0]!.levels).toBeUndefined();
  });

  it("runs a retry one level higher for each earlier attempt, up to xhigh", async () => {
    expect([raisedLevel("low", 1), raisedLevel("minimal", 2), raisedLevel("high", 3), raisedLevel("medium", 0), raisedLevel("turbo", 1)]).toEqual(["medium", "medium", "xhigh", "medium", "turbo"]);
    // The review asks for changes once: the second attempt runs on medium instead of low.
    const once = await run([task("t1", "a.html", "low")], { tool: "codex", model: "gpt-a", effort: null }, 1);
    expect(once.works("a.html").map((c) => c.effort)).toEqual(["low", "medium"]);
    // Twice, from high: xhigh, and xhigh again, never max.
    const twice = await run([task("t1", "a.html", "high")], { tool: "codex", model: "gpt-a", effort: null }, 2);
    expect(twice.works("a.html").map((c) => c.effort)).toEqual(["high", "xhigh", "xhigh"]);
    // Without a level from the plan, a retry runs as before.
    const none = await run([task("t1", "a.html")], { tool: "codex", model: "gpt-a", effort: null }, 1);
    expect(none.works("a.html").map((c) => c.effort)).toEqual([null, null]);
  });
});
