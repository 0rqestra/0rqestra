import { describe, expect, it } from "vitest";
import { WorkAreas } from "./areas";
import { evaluate, score, TASKS } from "../../../../../tools/orchestrator-eval/eval.mjs";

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

// The evaluator shares the gateway contract used by the desktop tool engine. A computed charge
// alone is not a settlement receipt: verify that it cannot produce a completed comparison.
it("stops a model comparison on a gateway reply without a settlement balance", async () => {
  let calls = 0;
  const result = await evaluate({
    models: [{ id: "fake", input: 1, output: 2 }],
    cap: 1,
    call: async () => {
      calls += 1;
      return { usage: { prompt_tokens: 100, completion_tokens: 20 }, orqestra: { charged_micros: 321 },
        choices: [{ message: { content: "Plan" } }] };
    },
  });
  expect(calls).toBe(1);
  expect(result.stopped).toBe(true);
  expect(result.summary[0].completed).toBe(0);
});
