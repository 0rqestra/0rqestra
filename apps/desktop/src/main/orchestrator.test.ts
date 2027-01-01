import { describe, expect, it } from "vitest";
import { chatTaskFor, modelCandidates } from "./chat-service";
import { IntelligentRouter, type RoutingTask } from "./intelligent-routing";
import { chooseOrchestrator, complexityOf, isTopModel, readLevel } from "./orchestrator";
import type { ProviderStatus } from "./providers/types";

// Orchestrator to orchestrator (orchestrator.ts): a strong, non-top orchestrator takes the request and judges it; it plans
// normal work itself and hands heavy or architecture-critical work to the top orchestrator, or plans itself when none is
// available. No model is called: the ratings are given as the first orchestrator would answer.

const all = ["tools", "vision", "pdf"];
const MODELS = [
  { id: "claude-fable-5-2", efforts: [], abilities: all, inputPrice: 15, outputPrice: 75 },
  { id: "gpt-6.2-astra", efforts: ["medium", "high", "xhigh"], abilities: all, inputPrice: 10, outputPrice: 40 },
  { id: "claude-opus-5-5", efforts: ["low", "medium", "high"], abilities: all, inputPrice: 5, outputPrice: 25 },
  { id: "claude-sonnet-5-5", efforts: [], abilities: all, inputPrice: 2, outputPrice: 10 },
  { id: "claude-haiku-5-5", efforts: [], abilities: all, inputPrice: 0.1, outputPrice: 0.5 },
].map((m) => ({ ...m, label: m.id }));
const ID = "conn_orqestraai";
const status = (models: typeof MODELS) => ({ provider: ID, name: "Orqestra AI", installed: true, version: null, signedIn: true, plan: null, subscription: true, billing: "orqestra", models, limits: [], problem: null }) as unknown as ProviderStatus;
const candidates = (models = MODELS) => modelCandidates(ID, [status(models)]);
const task = (text: string): RoutingTask => ({ ...chatTaskFor(text), surface: "team", discovery: true });
const router = new IntelligentRouter();

const NORMAL = "Lägg till en knapp som exporterar listan som CSV.";
const HEAVY = "Design the architecture for moving our monolith to services: data model, migration plan and security model.";

describe("orchestrator to orchestrator", () => {
  it("the first orchestrator is strong but not a top model, and plans normal work itself", () => {
    const o = chooseOrchestrator(router, task(NORMAL), candidates(), { advice: { level: 3, why: "a few parts" } })!;
    expect(isTopModel(o.first.model)).toBe(false);
    expect(o.first.expectedQuality).toBeGreaterThanOrEqual(3.5);
    expect(o.first.model).not.toBe("claude-haiku-5-5");
    expect(o.escalated).toBe(false);
    expect(o.planner).toEqual(o.first);
    expect(o.why).toMatch(/plans this itself: complexity 3 of 5/);
  });

  it("heavy or architecture-critical work goes to the top orchestrator, in the person's order", () => {
    const o = chooseOrchestrator(router, task(HEAVY), candidates(), { advice: { level: 4, why: "many parts" } })!;
    expect(o.complexity).toBe(5);
    expect(o.escalated).toBe(true);
    expect(isTopModel(o.planner.model)).toBe(true);
    expect(o.why).toMatch(/handed the planning to/);
    const astra = chooseOrchestrator(router, task(HEAVY), candidates(), { advice: { level: 5, why: "" }, top: ["gpt-6.2-astra", "claude-fable-5-2"] })!;
    expect(astra.planner.model).toBe("gpt-6.2-astra");
    expect(astra.first.model).not.toBe("gpt-6.2-astra");
  });

  it("falls back to the first orchestrator when no top model is available", () => {
    const o = chooseOrchestrator(router, task(HEAVY), candidates(MODELS.filter((m) => !isTopModel(m.id))), { advice: { level: 5, why: "" } })!;
    expect(o.escalated).toBe(false);
    expect(o.planner.model).toBe(o.first.model);
    expect(o.why).toMatch(/none is available/);
  });

  it("escalates from a lower level when configured, and uses a top model for both steps when nothing else is there", () => {
    expect(chooseOrchestrator(router, task(NORMAL), candidates(), { advice: { level: 3, why: "" }, escalateAt: 3 })!.escalated).toBe(true);
    const onlyTop = chooseOrchestrator(router, task(NORMAL), candidates(MODELS.filter((m) => m.id === "claude-fable-5-2")), { advice: { level: 2, why: "" } })!;
    expect(onlyTop.first.model).toBe("claude-fable-5-2");
    expect(chooseOrchestrator(router, task(NORMAL), [])).toBeNull();
  });

  it("reads the first orchestrator's rating, and counts architecture one level up", () => {
    expect(readLevel("LEVEL: 4 — many parts")).toEqual({ level: 4, why: "many parts" });
    expect(readLevel("I think it is hard")).toBeNull();
    const a = router.assess(task(HEAVY));
    expect(complexityOf(a, HEAVY, { level: 3, why: "" })).toBe(4);
    expect(complexityOf(a, NORMAL, { level: 3, why: "" })).toBe(3);
  });

  it("the Planner writes a plan for substantial work at high or xhigh on any AI company; the first rating stays on its own level", () => {
    const RACE = "Bygg ett riktigt snyggt och avancerat 3D-racingspel med realistisk bilfysik, kuperad natur, flera racingbanor, datorstyrda motståndare och en professionell huvudmeny.";
    const E = ["low", "medium", "high", "xhigh"];
    const codex = ["gpt-6.2-astra", "gpt-6.2-sol", "gpt-6-luna"].map((model) => ({ provider: "codex", model, efforts: E }));
    // Rated hard (4 of 5): the first orchestrator plans itself, at xhigh, since the rules put the racing game at the frontier.
    const hard = chooseOrchestrator(router, task(RACE), codex, { advice: { level: 4, why: "many parts" } })!;
    expect(hard.escalated).toBe(false);
    expect(hard.first.effort).toBe("medium");
    expect(hard.planner).toMatchObject({ model: hard.first.model, effort: "xhigh" });
    // Rated very hard: the top orchestrator plans, at xhigh.
    const top = chooseOrchestrator(router, task(RACE), codex, { advice: { level: 5, why: "" } })!;
    expect(top.escalated).toBe(true);
    expect(top.planner.effort).toBe("xhigh");
    // A model whose levels end at high plans at high; small work keeps the first orchestrator's own level.
    const capped = chooseOrchestrator(router, task(RACE), codex.map((c) => ({ ...c, efforts: ["low", "medium", "high"] })), { advice: { level: 4, why: "" } })!;
    expect(capped.planner.effort).toBe("high");
    const small = chooseOrchestrator(router, task(NORMAL), codex, { advice: { level: 2, why: "" } })!;
    expect(small.planner).toEqual(small.first);
  });
});
