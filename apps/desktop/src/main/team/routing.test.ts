import { describe, expect, it } from "vitest";
import { effortFloor, isHardTask, isTrivialTask, modelTier, projectNeed, routeModel, routingNeed, type RoutingMode } from "./routing.js";
import type { Plan, PlanTask } from "./plan.js";

const claude = [{ id: "default", efforts: [] }, { id: "opus", efforts: [] }, { id: "sonnet", efforts: [] }, { id: "haiku", efforts: [] }];
const codex = [{ id: "gpt-5.5", efforts: ["low", "medium", "high", "xhigh"] }, { id: "gpt-5.5-mini", efforts: ["low", "medium"] }];

describe("routing", () => {
  it("knows light and strong models by name", () => {
    expect(["haiku", "gpt-5.5-mini", "gemini-3-flash", "opus", "gemini-3-pro", "sonnet"].map(modelTier)).toEqual(["light", "light", "light", "strong", "strong", "standard"]);
  });
  it("calls code, debugging, security and repository reading hard, text simple", () => {
    expect(isHardTask({ role: "Builder" })).toBe(true);
    expect(isHardTask({ role: "Writer", discovery: true })).toBe(true);
    expect(isHardTask({ role: "Writer" })).toBe(false);
  });
  it("automatic mode assesses the task itself instead of treating Builder as a complexity tier", () => {
    expect(routingNeed("automatic", { role: "Builder", title: "Change button color", goal: "Adjust one button color", deliverables: ["Button.jsx"] }, "worker")).toBe("light");
    expect(routingNeed("automatic", { role: "Writer", title: "Migrate auth data", goal: "Migrate the database schema with encryption and auth checks", deliverables: ["schema.sql", "migration.py", "tests.py"], dependsOn: ["a", "b"], review: ["security-review"] }, "worker")).toBe("strong");
  });
  it("automatic mode routes a review by the difficulty of the work it checks, never a step above it", () => {
    // Philip: fast, cheap models for simple changes and verification; heavy models for architecture and hard bugs.
    const small = { role: "Builder", title: "Change button color", goal: "Adjust one button color", deliverables: ["Button.jsx"] };
    const build = { role: "Builder", title: "Build the game engine", goal: "Write the canvas game loop and the physics", deliverables: ["engine.js", "physics.js"] };
    const risky = { role: "Builder", title: "Migrate auth data", goal: "Migrate the database schema with encryption and auth checks", deliverables: ["schema.sql", "migration.py", "test_migration.py"] };
    for (const t of [small, build, risky]) expect(routingNeed("automatic", t, "review")).toBe(routingNeed("automatic", t, "worker"));
    expect(routingNeed("automatic", small, "review")).toBe("light");
    expect(routingNeed("automatic", risky, "review")).toBe("strong");
    // A review after failed attempts is still raised, as the work's retry is.
    expect(routingNeed("automatic", small, "review", 2)).toBe("strong");
  });
  it("needs a model per mode, task and kind of request", () => {
    const code = { role: "Builder" }, text = { role: "Writer" };
    expect(routingNeed("performance", text, "worker")).toBe("strong");
    expect(routingNeed("economy", code, "worker")).toBe("standard");
    expect(routingNeed("economy", text, "worker")).toBe("light");
    expect(routingNeed("economy", code, "review")).toBe("light");
    expect(routingNeed("balanced", code, "worker")).toBe("strong");
    expect(routingNeed("balanced", code, "review")).toBe("strong");
    expect(routingNeed("balanced", text, "worker")).toBe("light");
    expect(routingNeed("balanced", text, "review")).toBe("standard");
  });
  it("picks a matching model and thinking level, or keeps the default", () => {
    expect(routeModel("strong", claude)).toEqual({ model: "opus", effort: null });
    expect(routeModel("light", claude)).toEqual({ model: "haiku", effort: null });
    expect(routeModel("strong", codex)).toEqual({ model: null, effort: null });
    expect(routeModel("light", codex)).toEqual({ model: "gpt-5.5-mini", effort: "low" });
    expect(routeModel("standard", claude)).toEqual({ model: null, effort: null });
    expect(routeModel("strong", [])).toEqual({ model: null, effort: null });
  });
});

// G5 (docs/ai-arkitektur-rotorsaker.md): a build's tasks are terse ("AI opponents", one file, one check). Judged alone they
// score as trivial; the project's own assessment is their floor, in every mode, for every kind of product.
const part = (id: string, title: string, file: string, role = "Developer"): PlanTask => ({ id, title, role, goal: title, dependsOn: [], deliverables: [file], handoff: { deliverable: file, decisions: [], rules: [], findings: [], references: [], acceptance: [`${title} works`], verify: "" } });
const game: Plan = { goal: "A racing game in the browser", tasks: [part("engine", "Game engine", "src/engine.js"), part("physics", "Car physics", "src/physics.js"), part("track", "Track geometry", "src/track.js"), part("ai", "AI opponents", "src/ai.js"), part("menu", "Main menu", "src/menu.js"), part("docs", "Readme", "README.md", "Writer")] };
const saas: Plan = { goal: "An invoicing dashboard for small teams", brief: { vision: "Teams sign in and see their invoices at a glance.", quality: ["Sign-in works", "Invoices load fast", "Clear layout"], notAsked: [] }, tasks: [part("auth", "Sign-in", "src/auth.ts"), part("model", "Data model", "src/model.ts"), part("ui", "Dashboard UI", "src/Dashboard.tsx"), part("docs", "Readme", "README.md", "Writer")] };
const MODES: RoutingMode[] = ["balanced", "economy", "automatic"];

describe("the project's floor (projectNeed)", () => {
  it("rates a build in several parts strong, whatever its words, and a one-file fix not", () => {
    expect(projectNeed(game)).toMatchObject({ need: "strong" });
    expect(projectNeed(saas)).toMatchObject({ need: "strong" });
    expect(projectNeed(saas).reasons.length).toBeGreaterThan(0);
    expect(projectNeed({ goal: "Fix the typo in the heading", tasks: [part("t", "Fix the typo", "index.html")] }).need).not.toBe("strong");
    // The person's ambition, when the plan carries it, counts with the goal.
    expect(projectNeed({ goal: "Pages", brief: { vision: "", quality: ["x"], notAsked: [], ambition: { words: ["Build a world-class portfolio website"], level: "comparable to a polished commercial product of its kind" } } as NonNullable<Plan["brief"]>, tasks: [part("t", "Page", "index.html")] }).need).toBe("strong");
  });

  it("puts every core task of a game and of a SaaS dashboard on a strong model at least high, in balanced, economy and automatic", () => {
    for (const plan of [game, saas]) {
      const floor = projectNeed(plan).need;
      for (const task of plan.tasks.filter((t) => t.id !== "docs")) {
        // Judged alone, a terse part of the game is not strong (the data model is, by its own words): the floor raises it.
        if (plan === game) expect(routingNeed("balanced", task, "worker"), task.title).not.toBe("strong");
        for (const mode of MODES) {
          expect(routingNeed(mode, task, "worker", 0, floor), `${mode} ${task.title}`).toBe("strong");
          expect(effortFloor(task, "worker", 0, floor), `${mode} ${task.title}`).toBe("high");
          // A review of strong work is never light.
          expect(routingNeed(mode, task, "review", 0, floor), `${mode} review ${task.title}`).not.toBe("light");
        }
      }
    }
  });

  it("lets a trivial docs task stay light, by its files rather than its role", () => {
    const docs = game.tasks.find((t) => t.id === "docs")!;
    const floor = projectNeed(game).need;
    expect(isTrivialTask(docs)).toBe(true);
    expect(isTrivialTask({ ...docs, role: "Builder" })).toBe(true);
    expect(isTrivialTask({ ...docs, deliverables: ["README.md", "package.json"] })).toBe(false);
    expect(isTrivialTask({ ...docs, deliverables: ["a.md", "b.md", "c.md"] })).toBe(false);
    expect(routingNeed("balanced", docs, "worker", 0, floor)).toBe("light");
    expect(routingNeed("economy", docs, "worker", 0, floor)).toBe("light");
    expect(routingNeed("automatic", docs, "worker", 0, floor)).not.toBe("strong");
    expect(effortFloor(docs, "worker", 0, floor)).toBeNull();
  });

  it("escalates each retry in every mode, the need a tier and the level a step, never to max", () => {
    const docs = game.tasks.find((t) => t.id === "docs")!;
    for (const mode of MODES) {
      expect(routingNeed(mode, docs, "worker", 1), mode).not.toBe(routingNeed(mode, docs, "worker", 0));
      expect(routingNeed(mode, docs, "worker", 2), mode).toBe("strong");
    }
    const engine = game.tasks[0]!;
    expect([0, 1, 2, 5].map((retry) => effortFloor(engine, "worker", retry, "strong"))).toEqual(["high", "xhigh", "xhigh", "xhigh"]);
  });

  it("leaves a run without a floor as it was, and a project rated light adds nothing", () => {
    const engine = game.tasks[0]!;
    for (const mode of MODES) expect(routingNeed(mode, engine, "worker", 0, "light")).toBe(routingNeed(mode, engine, "worker"));
    expect(effortFloor(engine, "worker", 0, null)).toBeNull();
  });
});

