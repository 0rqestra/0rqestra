import { describe, expect, it } from "vitest";
import { parsePlan } from "./plan";

// Text that carries requirements is kept whole, or the plan is refused: never cut without a word.
const roles = ["Developer", "Reviewer", "Manager"];
const numbered = (n: number, text = "Item") => Array.from({ length: n }, (_, i) => `${text} ${i + 1}`);
const plan = (extra: Record<string, unknown> = {}, handoff: Record<string, unknown> = {}) =>
  parsePlan({ goal: "Build it", tasks: [{ id: "t1", title: "A", role: "Developer", goal: "Write a", deliverables: ["src/a.js"], handoff }], ...extra }, roles);
const contracts = (n: number, exports = ["f(): void"]) => Array.from({ length: n }, (_, i) => ({ file: `src/m${i + 1}.js`, exports }));

describe("requirements in a plan are never cut silently", () => {
  it("keeps every plan rule, handoff rule, decision, finding and contract, also when the plan is read again", () => {
    const first = plan({ rules: numbered(25, "Rule"), contracts: contracts(20, numbered(40, "f"))},
      { rules: numbered(25), decisions: numbered(25), findings: numbered(25) });
    for (const p of [first, parsePlan(first, roles)]) {
      expect(p.rules).toHaveLength(25);
      expect(p.contracts).toHaveLength(20);
      expect(p.contracts![19]!.exports).toHaveLength(40);
      const h = p.tasks[0]!.handoff!;
      expect([h.rules, h.decisions, h.findings].map((l) => l.length)).toEqual([25, 25, 25]);
    }
  });

  it("refuses a plan beyond the bounds and says which", () => {
    expect(() => plan({ rules: numbered(41, "Rule") })).toThrow(/rules number more than 40/);
    for (const key of ["rules", "decisions", "findings"]) expect(() => plan({}, { [key]: numbered(41) })).toThrow(new RegExp(`${key} number more than 40`));
    expect(() => plan({}, { findings: Array.from({ length: 13 }, (_, i) => `${i} ${"x".repeat(1990)}`) })).toThrow(/findings are longer than 24000 characters/);
    expect(() => plan({ contracts: contracts(41) })).toThrow(/more than 40 files/);
    expect(() => plan({ contracts: contracts(1, numbered(61, "f")) })).toThrow(/more than 60/);
    expect(() => plan({ contracts: contracts(1, ["x".repeat(601)]) })).toThrow(/600 characters/);
    expect(() => plan({ contracts: contracts(40, numbered(10, "y".repeat(100))) })).toThrow(/24000 characters/);
  });
});
