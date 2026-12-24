import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { baselineRoute, percent, ROUTES, scoreRoutes, type LabelledPrompt, type RouteScore } from "./route-bench";

const set = JSON.parse(readFileSync(path.join(__dirname, "../../../../benchmarks/routing/prompts.json"), "utf8")) as { prompts: LabelledPrompt[] };
const prompts = set.prompts;

// BENCH_PRINT=1 npx vitest run apps/desktop/src/main/route-bench.test.ts prints the table.
function print(name: string, s: RouteScore) {
  if (!process.env.BENCH_PRINT) return;
  const cats = Object.entries(s.byCategory).map(([c, v]) => `${c} ${v.correct}/${v.total}`).join(", ");
  console.log(`${name}: ${s.correct}/${s.total} right (${percent(s.correct, s.total)} %), fail-safe ${s.failSafe}, over-routed ${s.overRouted}, under-routed ${s.underRouted}; ${cats}`);
  console.log(JSON.stringify(s.confusion));
  for (const m of s.misses) console.log(`  ${m.id}: ${m.expected} -> ${m.got}`);
}

describe("the traffic cop's benchmark", () => {
  it("has a clean labelled set: valid routes, unique ids, both halves in every category", () => {
    expect(prompts.length).toBeGreaterThanOrEqual(70);
    expect(new Set(prompts.map((p) => p.id)).size).toBe(prompts.length);
    for (const p of prompts) {
      expect(ROUTES, p.id).toContain(p.route);
      expect(["dev", "holdout"], p.id).toContain(p.set);
      expect(p.text.trim().length, p.id).toBeGreaterThan(0);
    }
    const expected = { question: "answer", trivial: "quick_fix", medium: "orchestrate", complex: "orchestrate", unclear: "clarify" };
    for (const [category, route] of Object.entries(expected)) {
      const of = prompts.filter((p) => p.category === category);
      expect(of.every((p) => p.route === route), category).toBe(true);
      expect(of.filter((p) => p.set === "holdout").length, category).toBe(of.length / 2);
    }
  });

  it("measures today's gate: questions are answered, but every small change is planned like a whole build", () => {
    const s = scoreRoutes(prompts, baselineRoute);
    print("today", s);
    // The measured baseline (docs/plan-tre-lager-orkestrering.md). Update the plan when these change.
    expect(s.byCategory).toEqual(BASELINE.byCategory);
    expect({ correct: s.correct, overRouted: s.overRouted, underRouted: s.underRouted, failSafe: s.failSafe }).toEqual(BASELINE.totals);
  });
});

// Today's gate on the set, measured 24 Dec 2026 (45 of 76 before Swedish words with å, ä or ö counted, 46 after). Ten of
// the small changes go straight to planning; the other eight (and two medium tasks that start with "Gör") take the
// light way, where the Manager is told to answer that it needs to plan, and is then asked again: one extra Manager
// call before the same plan.
const BASELINE = {
  byCategory: { question: { total: 18, correct: 18 }, trivial: { total: 18, correct: 0 }, medium: { total: 16, correct: 14 }, complex: { total: 14, correct: 14 }, unclear: { total: 10, correct: 0 } },
  totals: { correct: 46, overRouted: 14, underRouted: 10, failSafe: 0 },
};
