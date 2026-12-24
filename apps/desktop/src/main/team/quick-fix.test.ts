import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { directPlan, parsePlan } from "./plan.js";
import { quickFixAgent, quickFixTriage } from "./quick-fix.js";
import { TeamRun, type TeamEvent } from "./runner.js";
import { parseAgents, TeamService } from "./team-service.js";

// Step 5 of the three-layer plan: a small, clear change goes straight to one Builder, without the Manager's plan and
// without an AI review. The app's checks decide instead.

const isReview = (p: string) => /<orqestra-review>/.test(p);
const approve = `<orqestra-review>${JSON.stringify({ approved: true, problems: [] })}</orqestra-review>`;

// Writes src/title.ts, a new version on every call (an unchanged answer would be stopped for a reason of its own).
class Tool implements ProviderAdapter {
  readonly prompts: string[] = [];
  constructor(readonly id: ProviderId) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    this.prompts.push(request.text);
    const text = isReview(request.text) ? approve : `Done.\n<orqestra-file path="src/title.ts">\nexport const title = "Welcome, version ${this.prompts.length}";\n</orqestra-file>`;
    const q = new EventQueue<ChatEvent>();
    setTimeout(() => { q.push({ type: "completed", text, usage: null, limits: [] }); q.end(); }, 5);
    return { events: q, stop: () => { q.push({ type: "cancelled", text: "" }); q.end(); } };
  }
}

const agents = parseAgents([
  { id: "r", name: "Granskare", role: "Code Reviewer", priority: 0, tool: "claude", model: null, effort: null },
  { id: "p", name: "Planner", role: "Planner", priority: 0, tool: "claude", model: null, effort: null },
  { id: "b0", name: "Offline", role: "Builder", priority: 0, tool: "codex", model: null, effort: null, ready: false },
  { id: "b1", name: "Sidbyggare", role: "Builder", priority: 1, tool: "codex", model: null, effort: null },
]);

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-quick-"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "site" }));
  fs.writeFileSync(path.join(dir, "tsconfig.json"), "{}");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("which messages are quick fixes", () => {
  it("decides with the traffic police's rules alone, and only when they are sure", () => {
    for (const text of ["Gör rubriken större", "Ändra bakgrundsfärgen till blå", "Change the title to Welcome"]) expect(quickFixTriage(text), text).toMatchObject({ route: "quick_fix", source: "rules" });
    for (const text of ["Bygg en bokningsapp med inloggning och betalning", "Hur funkar det?", "fixa det", "Appen kraschar när jag klickar på knappen", "", 3, null]) {
      expect(quickFixTriage(text), String(text)).toBeNull();
    }
  });

  it("goes to the first ready Builder, never a reviewer, the Planner or an agent whose AI is not ready", () => {
    expect(quickFixAgent(agents)?.id).toBe("b1");
    expect(quickFixAgent(agents.filter((a) => a.role !== "Builder"))).toBeNull();
  });
});

describe("the team service", () => {
  const service = (workspace = dir) => new TeamService({ codex: new Tool("codex"), claude: new Tool("claude") }, () => workspace, () => os.tmpdir());
  const raw = (text: string) => ({ projectId: "p1", text, agents: [...agents] });

  it("names the Builder for a quick fix, and leaves everything else to the Manager", () => {
    expect(service().quickFix(raw("Gör rubriken större"))).toEqual({ agentId: "b1", name: "Sidbyggare", reason: "one small change" });
    expect(service().quickFix(raw("Bygg en bokningsapp med inloggning och betalning"))).toBeNull();
    // Nothing built yet to change, no Builder, or agents the service cannot read.
    expect(service(fs.mkdtempSync(path.join(os.tmpdir(), "orq-empty-"))).quickFix(raw("Gör rubriken större"))).toBeNull();
    expect(service().quickFix({ ...raw("Gör rubriken större"), agents: agents.filter((a) => a.role !== "Builder") })).toBeNull();
    expect(service().quickFix({ ...raw("Gör rubriken större"), agents: "x" })).toBeNull();
    expect(() => service().quickFix({ ...raw("Gör rubriken större"), projectId: "../x" })).toThrow(/project id/);
  });

  it("never while the team is already working in the project", () => {
    const s = service();
    s.start({ runId: "run-1", projectId: "p1", agents: [...agents], plan: { goal: "g", tasks: [{ id: "t1", title: "x", role: "Builder", goal: "y", dependsOn: [], deliverables: ["a.txt"] }] } }, () => {});
    expect(s.quickFix(raw("Gör rubriken större"))).toBeNull();
    s.stop("run-1");
  });

  it("marks a direct request as a quick fix only when the rules agree and the agent may write code", () => {
    const direct = (request: string, agentId = "b1", quick: unknown = true) => service().prepareDirect({ runId: "r1", projectId: "p1", agentId, request, agents: [...agents], quick }).plan.tasks[0]!;
    expect(direct("Gör rubriken större").quick).toBe(true);
    expect(direct("Gör rubriken större", "b1", "yes").quick).toBeUndefined();
    expect(direct("Bygg en bokningsapp med inloggning och betalning").quick).toBeUndefined();
    expect(direct("Gör rubriken större", "r").quick).toBeUndefined();
    // A plan a model wrote cannot turn its review off.
    const plan = parsePlan({ goal: "g", tasks: [{ id: "t1", title: "x", role: "Builder", goal: "y", dependsOn: [], deliverables: ["a.txt"], quick: true }] }, ["Builder"]);
    expect("quick" in plan.tasks[0]!).toBe(false);
  });
});

describe("a quick-fix run", () => {
  // The project's type check, as the app runs it (project-checks.ts); `fails` says when it reports an error.
  const checks = (fails: () => boolean) => {
    const ran: string[] = [];
    return { ran, runner: { mode: "local" as const, async run(id: "install" | "typecheck" | "test") {
      ran.push(id);
      const bad = id === "typecheck" && fails();
      return { id, ok: !bad, code: bad ? 2 : 0, output: bad ? "src/title.ts(1,14): error TS2322: Type 'number' is not assignable to type 'string'." : "", ms: 1, note: bad ? "typecheck: 1 error" : `${id} clean` };
    } } };
  };
  async function run(quick: boolean, fails = () => false) {
    const tools = { codex: new Tool("codex"), claude: new Tool("claude") };
    const { ran, runner } = checks(fails);
    const events: TeamEvent[] = [];
    const builder = agents.find((a) => a.id === "b1")!;
    await new TeamRun({ plan: directPlan("Gör rubriken större", builder, quick), agents, adapters: tools, workspace: dir, cwd: dir, checks: runner, reviewByRisk: true, emit: (e) => void events.push(e) }).start();
    const prompts = [...tools.codex.prompts, ...tools.claude.prompts];
    const task = events.filter((e): e is Extract<TeamEvent, { type: "task" }> => e.type === "task").at(-1)!;
    return { ran, prompts, task, finished: events.at(-1) as Extract<TeamEvent, { type: "run-finished" }> };
  }

  it("is done on the app's checks, with no AI review", async () => {
    const { ran, prompts, task, finished } = await run(true);
    expect(prompts.filter(isReview)).toEqual([]);
    expect(ran).toContain("typecheck");
    expect(task).toMatchObject({ status: "done", note: expect.stringContaining("No review needed: a quick fix, checked by the app instead of an AI reviewer") });
    expect(finished.status).toBe("done");
  });

  it("fails on checks that still fail after the fixes allowed, and is never done on them", async () => {
    const { ran, prompts, task, finished } = await run(true, () => true);
    expect(prompts.filter(isReview)).toEqual([]);
    // Two fixes with the error in the Builder's prompt, then the task ends with what the check found.
    expect(prompts.filter((p) => p.includes("TS2322"))).toHaveLength(2);
    expect(ran.filter((id) => id === "typecheck")).toHaveLength(3);
    expect(task).toMatchObject({ status: "failed", reason: { kind: "review_rejected", title: "The quick fix does not pass the project's checks.", reviewer: "The app's checks" } });
    expect(finished.status).not.toBe("done");
  });

  it("leaves a direct request that is not a quick fix with its review", async () => {
    const { prompts } = await run(false);
    expect(prompts.some(isReview)).toBe(true);
  });
});
