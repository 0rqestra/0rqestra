import { describe, expect, it } from "vitest";
import { budgetSettings, estimateRequests, RequestBudget } from "./request-budget.js";

describe("request budget", () => {
  it("defaults to an adaptive budget of 100 requests", () => {
    expect(budgetSettings(undefined)).toEqual({ mode: "adaptive", planned: 100, hardLimit: null });
    expect(budgetSettings({ mode: "nonsense", planned: -1, hardLimit: 1.5 })).toEqual({ mode: "adaptive", planned: 100, hardLimit: null });
  });

  it("opens further segments while the run moves, past 25 and past 100 requests", () => {
    const b = new RequestBudget(budgetSettings(undefined));
    expect(b.allowed).toBe(100);
    expect(b.extend(100, 3)).toEqual({ ok: true, allowed: 200 });
    expect(b.extend(200, 5)).toEqual({ ok: true, allowed: 300 });
    expect(b.extend(300, 6)).toEqual({ ok: false, why: "hard_limit" });
  });

  it("stops when a segment made no progress", () => {
    const b = new RequestBudget({ mode: "until_done", planned: 10, hardLimit: null });
    expect(b.extend(10, 1).ok).toBe(true);
    expect(b.extend(20, 1)).toEqual({ ok: false, why: "no_progress" });
  });

  it("never passes the person's hard limit, and a fixed budget never grows", () => {
    const capped = new RequestBudget({ mode: "until_done", planned: 10, hardLimit: 15 });
    expect(capped.extend(10, 1)).toEqual({ ok: true, allowed: 15 });
    expect(capped.extend(15, 2)).toEqual({ ok: false, why: "hard_limit" });
    expect(new RequestBudget({ mode: "fixed", planned: 10, hardLimit: null }).extend(10, 5)).toEqual({ ok: false, why: "fixed" });
  });

  // PR 712 review: requests that went past a segment at once never lift the next one past the hard limit.
  it("never grants past the hard limit after an overshoot", () => {
    const b = new RequestBudget({ mode: "adaptive", planned: 100, hardLimit: 150 });
    expect(b.extend(103, 1)).toEqual({ ok: true, allowed: 150 });
    expect(b.extend(150, 2)).toEqual({ ok: false, why: "hard_limit" });
    const chain = new RequestBudget({ mode: "until_done", planned: 10, hardLimit: 25 }, 5);
    expect(chain.extend(12, 1)).toEqual({ ok: true, allowed: 20 });
  });

  it("follows a limit the person lowers or raises before continuing, and still counts what was used", () => {
    const b = new RequestBudget(budgetSettings({ mode: "fixed", planned: 100, hardLimit: 50 }));
    b.update(budgetSettings({ mode: "fixed", planned: 100, hardLimit: 20 }));
    expect(b.left(15)).toBe(5);
    b.renew(15);
    expect(b.left(15)).toBe(5);
    b.update(budgetSettings({ mode: "fixed", planned: 100, hardLimit: 200 }));
    b.renew(20);
    expect(b.left(20)).toBe(100);
  });

  it("counts what earlier runs of the chain used", () => {
    expect(new RequestBudget({ mode: "fixed", planned: 25, hardLimit: null }, 20).allowed).toBe(5);
    expect(new RequestBudget({ mode: "fixed", planned: 25, hardLimit: null }, 30).allowed).toBe(0);
    // An adaptive chain past its first segment goes on in the next one, up to the same ceiling.
    expect(new RequestBudget(budgetSettings(undefined), 130).allowed).toBe(70);
    expect(new RequestBudget(budgetSettings(undefined), 300).allowed).toBe(0);
  });

  it("reports each checkpoint once", () => {
    const b = new RequestBudget(budgetSettings({ planned: 100 }));
    expect([10, 50, 51, 76, 80, 95, 99].map((n) => b.checkpoint(n))).toEqual([null, 50, null, 75, null, 90, null]);
  });

  it("estimates more than the tasks alone", () => {
    const e = estimateRequests([{ dependsOn: [] }, { dependsOn: [], review: ["review", "security-review"] }]);
    expect(e.total).toBeGreaterThanOrEqual(2 + 3);
  });
});
