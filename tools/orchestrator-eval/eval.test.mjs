import { describe, expect, it } from "vitest";
import { CANDIDATES, MAX_CAP, TASKS, evaluate, score, worstCase } from "./eval.mjs";

const call = (name, args) => ({ id: name, type: "function", function: { name, arguments: JSON.stringify(args) } });
const d = (title, areas, role = "Builder", instructions = "") => call("delegate", { title, instructions, role, areas });
const task = (id) => TASKS.find((t) => t.id === id);

describe("lead model evaluation (planning step only)", () => {
  it("scores a website plan with parallel, separate parts and a shared contract", () => {
    const good = score(task("website"), { tool_calls: [d("API", ["server"], "Builder", "Follow the shared API contract in docs/api.md"), d("Design", ["styles"], "Designer"), d("Pages", ["web"])] });
    expect(good.score).toBe(1);
    const alone = score(task("website"), { tool_calls: [call("write_file", { path: "index.html", content: "x" })] });
    expect(alone.checks.parallel).toBe(0);
    const clash = score(task("website"), { tool_calls: [d("A", ["web"]), d("B", ["web/pages"]), d("C", ["server"])] });
    expect(clash.checks.disjoint).toBe(0);
  });

  it("wants no agents for a simple question and a targeted replan", () => {
    expect(score(task("simple"), { content: "Oslo", tool_calls: [call("finish", { status: "done", summary: "Oslo" })] }).score).toBe(1);
    expect(score(task("simple"), { tool_calls: [d("Look up", ["notes"])] }).score).toBe(0);
    expect(score(task("replan"), { tool_calls: [d("Schema", ["server/db"], "Builder", "Add the missing database schema")] }).score).toBe(1);
    expect(score(task("replan"), { tool_calls: [d("Redo", ["web"])] }).checks.keepsDone).toBe(0);
  });

  it("never plans past the cap, refuses a cap above the approved one, and counts cost from usage", async () => {
    await expect(evaluate({ models: [], cap: MAX_CAP + 1, call: async () => ({}) })).rejects.toThrow(/at most/);
    const models = CANDIDATES.map((id) => ({ id, input: 8, output: 40 }));
    let calls = 0;
    const r = await evaluate({ models, cap: 0.5, call: async () => { calls += 1; return { orqestra: { charged_micros: 56000, balance_micros: 1000000 }, usage: { prompt_tokens: 2000, completion_tokens: 1000 }, choices: [{ message: { tool_calls: [] } }] }; } });
    expect(r.spentUsd).toBeLessThanOrEqual(0.5);
    expect(r.rows.filter((x) => x.skipped === "cap").length).toBeGreaterThan(0);
    expect(calls).toBe(r.rows.filter((x) => !x.skipped).length);
    expect(worstCase({ input: 8, output: 40 }, 3000)).toBeGreaterThan(0.18);
  });
});

describe("gateway accounting and paired comparisons", () => {
  const model = { id: "fake", input: 1, output: 2 };
  const reply = { usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 40 } }, orqestra: { charged_micros: 321, balance_micros: 1000000 },
    choices: [{ message: { content: "Plan" } }] };
  it("uses a single server cap and settled micros for all models", async () => {
    const ids = new Set();
    const r = await evaluate({ models: [model, { ...model, id: "other" }], cap: 1, call: async (_, body) => {
      ids.add(body.metadata.run_id);
      expect(body.metadata.run_budget_micros).toBe(1000000);
      return reply;
    } });
    expect(ids.size).toBe(1);
    expect(r.spentUsd).toBe(12 * 321 / 1e6);
    expect(r.summary[0].inputTokens).toBe(600);
    expect(r.summary[0].cachedTokens).toBe(240);
    expect(r.summary[0].outputTokens).toBe(120);
    expect(r.summary[0].totalTokens).toBe(720);
    expect(r.summary[0].totalMs).toBeGreaterThanOrEqual(0);
  });
  it("stops on an ambiguous charge, excluding unmatched tasks from comparisons", async () => {
    let calls = 0;
    const r = await evaluate({ models: [model, { ...model, id: "other" }], cap: 1,
      call: async () => ++calls === 1 ? reply : { ...reply, orqestra: { charged_micros: 321 } } });
    expect(calls).toBe(2);
    expect(r.stopped).toBe(true);
    expect(r.summary[0].tasks).toBe(0);
    expect(r.summary[0].costUsd).toBe(0.000321);
  });
  it("stops if cache token accounting exceeds prompt tokens", async () => {
    const r = await evaluate({ models: [model], cap: 1, call: async () => ({
      ...reply, usage: { ...reply.usage, prompt_tokens_details: { cached_tokens: 101 } },
    }) });
    expect(r.stopped).toBe(true);
    expect(r.summary[0].completed).toBe(0);
  });
  it("does not award points for empty responses or broken delegation", () => {
    expect(score(task("simple"), {}).score).toBe(0);
    expect(score(task("website"), { tool_calls: [d("Backend", []), d("UI", ["web"])] }).score).toBe(0);
  });
});

