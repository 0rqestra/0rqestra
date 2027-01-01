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
