import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderStatus } from "../providers/types.js";
import { IntelligentRouter } from "../intelligent-routing.js";
import { ProjectDecisions } from "./communication.js";
import { TeamService } from "./team-service.js";
import type { PlanPhase } from "../orchestrator.js";

// Planning through orchestrator to orchestrator (TeamService.plan): an Auto Planner with its tool's models gets a strong
// first orchestrator that judges the brief, then plans or hands over to the top one; the window hears each phase.

const plan = { goal: "g", tasks: [{ id: "t1", title: "x", role: "Builder", goal: "y", dependsOn: [], deliverables: ["a.txt"] }] };
const builder = { id: "b1", name: "Code builder", role: "Builder", priority: 1, tool: "codex", model: "gpt-6.1-sol", effort: "high" };
const planner = { id: "pl", name: "The planner", role: "Planner", priority: 1, tool: "codex", model: "auto", effort: null };
const MODELS = [{ id: "gpt-6.2-astra", efforts: ["medium", "high"] }, { id: "gpt-6.2-sol", efforts: ["low", "medium", "high"] }, { id: "gpt-6-luna", efforts: ["low", "medium"] }];

class Fake implements ProviderAdapter {
  readonly id = "codex" as const;
  calls: ChatRequest[] = [];
  constructor(private readonly level: number) {}
  async status(): Promise<ProviderStatus> { throw new Error("unused"); }
  chat(request: ChatRequest) {
    this.calls.push(request);
    const text = request.text.includes("first orchestrator") ? `LEVEL: ${this.level} — judged` : `Plan.\n<orqestra-plan>\n${JSON.stringify(plan)}\n</orqestra-plan>`;
    const q = new EventQueue<ChatEvent>();
    setTimeout(() => { q.push({ type: "completed", text, usage: null, limits: [] }); q.end(); }, 1);
    return { events: q, stop: () => {} };
  }
}

const service = (codex: Fake) => new TeamService({ codex, claude: codex as unknown as ProviderAdapter }, () => fs.mkdtempSync(path.join(os.tmpdir(), "orq-orch-")), () => os.tmpdir(), undefined, () => null, null, new ProjectDecisions(null), new IntelligentRouter());
const request = (brief: string, more: Record<string, unknown> = {}) => ({ requestId: "plan-1", projectId: "p1", brief, planner, agents: [planner, builder], team: [{ name: "Code builder", role: "Builder", ready: true }], toolModels: { codex: MODELS }, ...more });
const BRIEF = "Bygg en exportfunktion för rapporterna och se till att den passar resten av appen.";

describe("planning through two orchestrators", () => {
  it("a strong first orchestrator judges the brief and plans normal work itself; the window sees routing, planning, dispatching", async () => {
    const codex = new Fake(3);
    const phases: PlanPhase[] = [];
    const r = await service(codex).plan(request(BRIEF), (p) => phases.push(p));
    expect(r.orchestration).toMatchObject({ first: "gpt-6.2-sol", planner: "gpt-6.2-sol", escalated: false, complexity: 3 });
    expect(codex.calls.map((c) => c.model)).toEqual(["gpt-6.2-sol", "gpt-6.2-sol"]);
    expect(phases.map((p) => p.phase)).toEqual(["routing", "planning", "dispatching"]);
    expect(phases[0]).toMatchObject({ from: "user", model: "gpt-6.2-sol" });
    expect(phases[2]!.tasks).toEqual([{ id: "t1", role: "Builder", agentId: null }]);
  });

  it("heavy work is handed to the top orchestrator, which writes the plan", async () => {
    const codex = new Fake(5);
    const phases: PlanPhase[] = [];
    const r = await service(codex).plan(request(BRIEF), (p) => phases.push(p));
    expect(r).toMatchObject({ model: "gpt-6.2-astra", orchestration: { first: "gpt-6.2-sol", planner: "gpt-6.2-astra", escalated: true } });
    expect(codex.calls.map((c) => c.model)).toEqual(["gpt-6.2-sol", "gpt-6.2-astra"]);
    expect(phases.map((p) => [p.phase, p.model, p.handover ?? false])).toEqual([["routing", "gpt-6.2-sol", false], ["routing", "gpt-6.2-astra", true], ["planning", "gpt-6.2-astra", false], ["dispatching", "gpt-6.2-astra", false]]);
  });

  it("a Planner with a model of its own, or no models from the window, plans as before", async () => {
    for (const more of [{ planner: { ...planner, model: "gpt-6-luna" } }, { toolModels: undefined }]) {
      const codex = new Fake(5);
      const phases: PlanPhase[] = [];
      const r = await service(codex).plan(request(BRIEF, more), (p) => phases.push(p));
      expect(r.orchestration).toBeUndefined();
      expect(codex.calls).toHaveLength(1);
      expect(phases.map((p) => p.phase)).toEqual(["planning", "dispatching"]);
    }
  });

  it("the plan of substantial work reasons at the planning floor; a level the person chose for the Planner is kept", async () => {
    const RACE = "Bygg ett riktigt snyggt och avancerat 3D-racingspel med realistisk bilfysik, kuperad natur, flera racingbanor, datorstyrda motståndare och en professionell huvudmeny.";
    const E = ["low", "medium", "high", "xhigh"];
    const toolModels = { codex: [{ id: "gpt-6.2-astra", efforts: E }, { id: "gpt-6.2-sol", efforts: E }, { id: "gpt-6-luna", efforts: E }] };
    const auto = new Fake(4);
    const r = await service(auto).plan(request(RACE, { toolModels }));
    expect(r.effort).toBe("xhigh");
    expect(auto.calls.map((c) => c.effort)).toEqual(["medium", "xhigh"]);
    const open = new Fake(4);
    await service(open).plan(request(RACE, { toolModels, planner: { ...planner, model: "gpt-6.2-sol", effort: null } }));
    expect(open.calls.map((c) => [c.model, c.effort])).toEqual([["gpt-6.2-sol", "xhigh"]]);
    const chosen = new Fake(4);
    await service(chosen).plan(request(RACE, { toolModels, planner: { ...planner, model: "gpt-6.2-sol", effort: "medium" } }));
    expect(chosen.calls.map((c) => [c.model, c.effort])).toEqual([["gpt-6.2-sol", "medium"]]);
  });
});
