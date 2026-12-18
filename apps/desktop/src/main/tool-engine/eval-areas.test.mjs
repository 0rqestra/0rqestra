import { describe, expect, it } from "vitest";
import { WorkAreas } from "./areas";
import { score, TASKS } from "../../../../../tools/orchestrator-eval/eval.mjs";

const task = (id) => TASKS.find((t) => t.id === id);
const plan = (...areas) => ({
  tool_calls: areas.map((area) => ({
    function: { name: "delegate", arguments: JSON.stringify({ title: "Work", instructions: "Shared API contract", role: "Builder", areas: [area] }) },
  })),
});

describe("evaluator and runtime agree on overlapping areas", () => {
  for (const [a, b] of [["web", "./web/pages"], ["web", "web\\pages"], ["web", "web/*"], ["web", "server"]]) {
    it(`${a} vs ${b}`, () => {
      const areas = new WorkAreas();
      expect(areas.claim("lead", "Lead", null, [""])).toBeNull();
      expect(areas.claim("one", "One", "lead", [a])).toBeNull();
      const accepted = areas.claim("two", "Two", "lead", [b]) === null;
      expect(score(task("website"), plan(a, b)).checks.disjoint).toBe(Number(accepted));
    });
  }
  it("does not award points for unsafe or empty normalized paths", () => {
    expect(score(task("website"), plan("web/../server", "server")).score).toBe(0);
    expect(score(task("website"), plan("/", "server")).score).toBe(0);
    expect(score(task("replan"), plan("./web/pages")).checks.keepsDone).toBe(0);
  });
});
