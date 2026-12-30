import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { baselineRoute, percent, ROUTES, scoreRoutes, type LabelledPrompt, type RouteScore } from "./route-bench";
import { TRIAGE_THRESHOLD, triageRules } from "./triage";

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
// Layer 1 without its model (no Orqestra AI, or the quick check failed): the rules decide what they are sure of, and every
// unsure message is orchestrated (fail-safe).
const layerOne = (text: string) => {
  const r = triageRules(text);
  return r.confidence >= TRIAGE_THRESHOLD ? { route: r.route } : { route: "orchestrate" as const, failSafe: true };
};

describe("layer 1 on the same set", () => {
  it("routes small changes to one specialist, asks back on vague messages, and orchestrates what it is unsure of", () => {
    const dev = scoreRoutes(prompts.filter((p) => p.set === "dev"), layerOne);
    const holdout = scoreRoutes(prompts.filter((p) => p.set === "holdout"), layerOne);
    print("layer 1, dev", dev);
    print("layer 1, holdout", holdout);
    expect({ correct: dev.correct, failSafe: dev.failSafe, overRouted: dev.overRouted, underRouted: dev.underRouted }).toEqual(LAYER_ONE.dev);
    expect({ correct: holdout.correct, failSafe: holdout.failSafe, overRouted: holdout.overRouted, underRouted: holdout.underRouted }).toEqual(LAYER_ONE.holdout);
  });
});

// Measured 24 Dec 2026. The one miss is in the holdout half ("Add dark mode with a toggle in the header that remembers
// the choice": a quick fix, though it needs a setting saved and read back); holdout misses are never tuned away.
// 30 Dec 2026: six project messages whose words look like a request to see something (visual-words, Philip's
// "… Förbättra samtidigt grafiken" among them); layer 1 plans all six, two of them through its fail-safe.
const LAYER_ONE = {
  dev: { correct: 41, failSafe: 3, overRouted: 0, underRouted: 0 },
  holdout: { correct: 40, failSafe: 3, overRouted: 0, underRouted: 1 },
};

// 30 Dec 2026, visual-words: the gate plans four of the six; "Gör ytan på sjön blankare …" and "Visualisera vädret i
// appen …" take the light way, where the Manager answers that it needs to plan (no longer turned into a picture).
const BASELINE = {
  byCategory: { question: { total: 18, correct: 18 }, trivial: { total: 18, correct: 0 }, medium: { total: 16, correct: 14 }, complex: { total: 14, correct: 14 }, unclear: { total: 10, correct: 0 }, "visual-words": { total: 6, correct: 4 } },
  totals: { correct: 50, overRouted: 14, underRouted: 12, failSafe: 0 },
};
