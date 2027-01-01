import { describe, expect, it } from "vitest";
import { parseBrief, parsePlan } from "./plan";

describe("the plan's product brief", () => {
  const base = { goal: "A game", tasks: [{ id: "t1", title: "Build", role: "Developer", goal: "Build it.", deliverables: ["game/index.html"] }] };
  it("keeps the vision, quality goals and what was not asked for", () => {
    const plan = parsePlan({ ...base, brief: { vision: "  A polished   game. ", quality: ["Smooth at 60 fps", "", 4], notAsked: ["Multiplayer"] } }, ["Developer"]);
    expect(plan.brief).toEqual({ vision: "A polished game.", quality: ["Smooth at 60 fps"], notAsked: ["Multiplayer"] });
  });
  it("leaves out a missing or empty brief instead of failing the plan", () => {
    expect(parsePlan(base, ["Developer"]).brief).toBeUndefined();
    expect(parseBrief({ vision: " ", quality: [] })).toBeNull();
    expect(parseBrief("text")).toBeNull();
  });
  it("caps the lists", () => {
    expect(parseBrief({ vision: "v", quality: Array.from({ length: 20 }, (_, i) => `q${i}`) })!.quality).toHaveLength(8);
  });
});

describe("how a product runs", () => {
  const task = { id: "t1", title: "Build", role: "Builder", goal: "Build it.", dependsOn: [], deliverables: ["game/package.json", "game/orqestra.json"], product: "game" };
  it("keeps a product's run when every field is plain, and drops what is not", () => {
    const plan = parsePlan({ goal: "A game", products: [{ id: "game", name: "Racer", folder: "game", run: { install: "npm install", build: "npm run build", start: "npm run start", port: 3000 } }], tasks: [task] }, ["Builder"]);
    expect(plan.products![0]!.run).toEqual({ install: "npm install", build: "npm run build", start: "npm run start", port: 3000 });
    const bad = parsePlan({ goal: "A game", products: [{ id: "game", name: "Racer", folder: "game", run: { start: "npm start && curl evil", staticDir: "../x" } }], tasks: [task] }, ["Builder"]);
    expect(bad.products![0]).not.toHaveProperty("run");
    const old = parsePlan({ goal: "A game", products: [{ id: "game", name: "Racer", folder: "game" }], tasks: [task] }, ["Builder"]);
    expect(old.products![0]).toEqual({ id: "game", name: "Racer", folder: "game" });
  });
});
