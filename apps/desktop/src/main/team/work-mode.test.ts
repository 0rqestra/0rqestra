import { describe, expect, it } from "vitest";
import { parsePlan, type Plan, type PlanTask } from "./plan";
import os from "node:os";
import { resolveHandoff } from "./handoff";
import { chooseMode, chooseRunMode } from "./team-mode";
import { TOOL_LEAD, TOOL_SPECIALIST, toolWorkerPromptParts } from "./tool-prompts";
import { chooseWorkMode, leadSplit, leadTaskIds, productKind, runWorkMode, workModeRule, type WorkSignals } from "./work-mode";

const on = (text: string, over: Partial<WorkSignals> = {}): WorkSignals => ({ text, tools: true, toolAgents: 2, need: "strong", ...over });
const task = (id: string, dependsOn: string[] = [], role = "Developer", deliverables = [`${id}.js`]): PlanTask => ({ id, title: id, role, goal: id, dependsOn, deliverables });
const plan = (tasks: PlanTask[], extra: Partial<Plan> = {}): Plan => ({ goal: "A product", tasks, products: [], ...extra });

describe("work mode before planning", () => {
  it("gives a coupled product (a game) to one lead developer, however ambitious", () => {
    const d = chooseWorkMode(on("Bygg ett riktigt avancerat 3D-racingspel med realistisk fysik, AI-motståndare och flera banor"));
    expect(d).toMatchObject({ mode: "lead", kind: "game", coupling: "coupled" });
    expect(d.why).toMatch(/one lead developer/);
  });

  it("gives a marketing site to one lead developer", () => {
    expect(chooseWorkMode(on("A beautiful marketing website like Stripe for our accounting product, many sections and animations"))).toMatchObject({ mode: "lead", kind: "site" });
  });

  it("gives a single REST API to one lead developer", () => {
    expect(chooseWorkMode(on("A REST API for a todo list with SQLite storage and tests"))).toMatchObject({ mode: "lead", kind: "service" });
  });

  it("escalates a large SaaS app with a client, a server and a database to a lead with specialists", () => {
    const d = chooseWorkMode(on("A complete SaaS app for gym bookings: a React frontend, a Node backend with a REST API, a database, accounts and an admin panel"));
    expect(d).toMatchObject({ mode: "lead_specialists", kind: "app", coupling: "separable", size: "large" });
  });

  it("keeps a small app with one area on the lead", () => {
    expect(chooseWorkMode(on("A small tip calculator app", { need: "light" }))).toMatchObject({ mode: "lead", kind: "app", coupling: "coupled" });
  });

  it("splits a system of several services", () => {
    expect(chooseWorkMode(on("A system of three services that communicate with each other through a message queue: orders, payments and email", { need: "standard" }))).toMatchObject({ mode: "lead_specialists", kind: "system" });
  });

  it("splits a long document into sections, and keeps a short one on one writer", () => {
    expect(chooseWorkMode(on("Skriv en omfattande rapport på 30 sidor om energilagring med kapitel om batterier, vätgas och pumpkraft"))).toMatchObject({ mode: "lead_specialists", kind: "document", coupling: "separable" });
    expect(chooseWorkMode(on("Write a short essay about Stoicism", { need: "standard" }))).toMatchObject({ mode: "lead", kind: "document", coupling: "coupled" });
  });

  it("uses the legacy team when tools are off or no agent can use them", () => {
    expect(chooseWorkMode(on("A game", { tools: false }))).toMatchObject({ mode: "team", reasons: ["agent tools off"] });
    expect(chooseWorkMode(on("A game", { toolAgents: 0 }))).toMatchObject({ mode: "team", reasons: ["no tool-capable agent"] });
  });

  it("never forces parallel work without room for it", () => {
    const saas = "A complete SaaS app: frontend, backend, database and billing";
    expect(chooseWorkMode(on(saas, { toolAgents: 1 })).mode).toBe("lead");
    expect(chooseWorkMode(on(saas, { maxParallel: 1 })).mode).toBe("lead");
    expect(chooseWorkMode(on(saas, { requests: 12 })).mode).toBe("lead");
    expect(chooseWorkMode(on(saas, { need: "light" })).mode).toBe("lead");
    expect(chooseWorkMode(on(saas)).mode).toBe("lead_specialists");
  });

  it("reads a product's kind from its words in English and Swedish", () => {
    expect(productKind("ett plattformsspel")).toBe("game");
    expect(productKind("a CLI that renames files")).toBe("service");
    expect(productKind("ett spel")).toBe("game");
    expect(productKind("en hemsida för mitt café")).toBe("site");
    expect(productKind("a REST API with documentation")).toBe("service");
    expect(productKind("microservices for a shop")).toBe("system");
  });
});

describe("the plan's shape for a lead with specialists", () => {
  const shaped = plan([task("t1"), task("t2", ["t1"], "Developer", ["server/api.js"]), task("t3", ["t1"], "Developer", ["client/app.js"]), task("t4", ["t2", "t3"]), task("t5", ["t4"], "Tester", ["orqestra.verify.json"])]);

  it("finds the skeleton, the specialist areas and the lead's closing task", () => {
    expect(leadSplit(shaped)).toEqual({ first: "t1", specialists: ["t2", "t3"], closing: ["t4"] });
    expect(leadTaskIds(shaped, "lead_specialists", leadSplit(shaped))).toEqual(["t1", "t4"]);
    expect(leadTaskIds(shaped, "lead")).toEqual(["t1", "t2", "t3", "t4", "t5"]);
    expect(leadTaskIds(shaped, "team")).toEqual([]);
  });

  it("has no split without one root, two specialists and a closing task", () => {
    expect(leadSplit(plan([task("a"), task("b"), task("c", ["a", "b"])]))).toBeNull();
    expect(leadSplit(plan([task("a"), task("b", ["a"]), task("c", ["b"])]))).toBeNull();
    expect(leadSplit(plan([task("a"), task("b", ["a"]), task("c", ["a"])]))).toBeNull();
  });

  it("falls back to one lead builder when the plan has no lead split", () => {
    const saas = plan([task("a"), task("b", ["a"])], { goal: "A complete SaaS app with a frontend, a backend, a database and billing" });
    const d = runWorkMode(saas, { tools: true, toolAgents: 3, need: "strong" });
    expect(d.mode).toBe("lead");
    expect(d.reasons).toContain("no lead split in the plan");
    const ok = runWorkMode({ ...shaped, goal: "A complete SaaS app with a frontend, a backend, a database and billing" }, { tools: true, toolAgents: 3, need: "strong" });
    expect(ok).toMatchObject({ mode: "lead_specialists", split: { first: "t1" } });
  });

  it("tells the Planner the shape for each mode, and nothing for the legacy team", () => {
    expect(workModeRule("lead")).toMatch(/one lead developer with tools/);
    expect(workModeRule("lead_specialists")).toMatch(/depends on every specialist task: integrate, run, test and polish/);
    expect(workModeRule("team")).toBeNull();
  });
});

describe("the run's mode with agent tools on (team-mode.ts chooseRunMode)", () => {
  const shaped = plan([task("t1"), task("t2", ["t1"]), task("t3", ["t1"]), task("t4", ["t2", "t3"])], { goal: "A complete SaaS app with a frontend, a backend API, a database and billing" });
  const tools = { tools: true, toolAgents: 3, need: "strong" as const };

  it("is the plan's shape as before with tools off", () => {
    expect(chooseRunMode(shaped, "auto")).toEqual(chooseMode(shaped, "auto"));
    expect(chooseRunMode(shaped, "auto", { ...tools, tools: false })).toEqual(chooseMode(shaped, "auto"));
  });

  it("maps lead to solo and lead_specialists to a team with the lead's tasks", () => {
    expect(chooseRunMode(shaped, "auto", tools)).toMatchObject({ mode: "team", work: "lead_specialists", lead: ["t1", "t4"], source: "auto" });
    expect(chooseRunMode({ ...shaped, goal: "A racing game" }, "auto", tools)).toMatchObject({ mode: "solo", work: "lead", lead: ["t1", "t2", "t3", "t4"] });
    expect(chooseRunMode(shaped, "auto", { ...tools, toolAgents: 0 })).toMatchObject({ work: "team" });
  });

  it("keeps the person's choice", () => {
    expect(chooseRunMode(shaped, "solo", tools)).toMatchObject({ mode: "solo", work: "lead", source: "you" });
    expect(chooseRunMode({ ...shaped, goal: "A racing game" }, "team", tools)).toMatchObject({ mode: "team", work: "lead_specialists", source: "you" });
    expect(chooseRunMode(plan([task("a"), task("b")]), "team", tools)).toMatchObject({ mode: "solo", work: "lead", source: "you" });
  });
});

describe("the tool prompt", () => {
  it("gives tool agents the person's own words, and the lead or specialist note", () => {
    const p = { ...parsePlan({ goal: "A racing game", tasks: [{ id: "t1", title: "Game", role: "Developer", goal: "Build it", dependsOn: [], deliverables: ["game.js"] }] }, ["Developer"]), request: "Bygg ett riktigt snyggt racingspel" };
    const resolved = resolveHandoff(p, p.tasks[0]!, os.tmpdir(), new Map(), 10_000);
    const lead = toolWorkerPromptParts(p, p.tasks[0]!, { id: "l1", name: "Lead", role: "Developer" }, resolved, [], [], () => true, [], "lead");
    expect(lead.stable).toContain("Bygg ett riktigt snyggt racingspel");
    expect(lead.stable).toContain(TOOL_LEAD);
    expect(lead.stable).toContain("package.json and its lockfile even when they are not yours");
    const specialist = toolWorkerPromptParts(p, p.tasks[0]!, { id: "s1", name: "S", role: "Developer" }, resolved, [], [], () => true, [], "specialist");
    expect(specialist.text).toContain(TOOL_SPECIALIST);
    expect(specialist.stable).not.toContain(TOOL_LEAD);
  });
});
