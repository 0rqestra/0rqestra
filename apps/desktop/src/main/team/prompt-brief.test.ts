import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { resolveHandoff } from "./handoff";
import type { Plan, PlanBrief } from "./plan";
import { briefText, reviewPromptParts, workerPromptParts } from "./prompts";

// One vision and one quality bar for every agent of a run: each worker and reviewer sees the plan's brief in the fixed
// part of its prompt (the same for every task, so it stays in the prompt cache), and what the user did not ask for is
// named as not to be built.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-brief-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const brief: PlanBrief = {
  vision: "A calm booking page that feels like a premium club app.",
  quality: ["One consistent colour palette and type scale across every page", "Booking works on a phone at 375 px wide"],
  notAsked: ["User accounts", "A payment flow"],
};
const tasks: Plan["tasks"] = [
  { id: "t1", title: "Booking page", role: "Developer", goal: "The booking page", dependsOn: [], deliverables: ["index.html"] },
  { id: "t2", title: "Booking rules", role: "Developer", goal: "The rules", dependsOn: [], deliverables: ["rules.js"] },
];
const worker = { id: "w", name: "Builder", role: "Developer" };
const reviewer = { id: "r", name: "Fresh eyes", role: "Reviewer" };

function parts(plan: Plan, id: string) {
  const task = plan.tasks.find((t) => t.id === id)!;
  const resolved = resolveHandoff(plan, task, tmp, new Map(), 10_000);
  return {
    work: workerPromptParts(plan, task, worker, resolved, []),
    review: reviewPromptParts(plan, task, reviewer, worker, [{ path: task.deliverables[0]!, content: "x", diff: null, isNew: true }], resolved, []),
  };
}

describe("the plan's brief in worker and review prompts", () => {
  it("gives every worker the vision, the quality bar and what not to build, in the fixed part after the goal", () => {
    const plan: Plan = { goal: "A padel booking site", tasks, brief };
    const a = parts(plan, "t1").work;
    const b = parts(plan, "t2").work;
    expect(a.stable).toBe(b.stable);
    expect(a.stable).toContain(`Project goal: A padel booking site\n\nProduct vision: ${brief.vision}`);
    expect(a.stable).toContain("Quality bar for the whole product (your part must meet it and fit the rest):\n- One consistent colour palette");
    expect(a.stable).toContain("Not asked for (do not build these):\n- User accounts\n- A payment flow");
    expect(a.text).not.toContain(brief.vision);
  });

  it("has the reviewer judge against the same brief and flag what was not asked for", () => {
    const plan: Plan = { goal: "A padel booking site", tasks, brief };
    const a = parts(plan, "t1").review;
    expect(a.stable).toBe(parts(plan, "t2").review.stable);
    expect(a.stable).toContain(`Product vision: ${brief.vision}`);
    expect(a.stable).toMatch(/Quality bar for the whole product \(a delivery that misses it or does not fit the rest of the product is a problem\)/);
    expect(a.stable).toMatch(/Not asked for \(do not build these; anything from this list that was built anyway is a problem: have it removed\):\n- User accounts/);
    expect(a.text).not.toContain(brief.vision);
  });

  it("leaves the prompts exactly as before when the plan has no brief", () => {
    const without: Plan = { goal: "A padel booking site", tasks };
    const withBrief: Plan = { ...without, brief };
    const plain = parts(without, "t1");
    const briefed = parts(withBrief, "t1");
    for (const p of [plain.work, plain.review]) expect(p.stable).not.toMatch(/Product vision|Quality bar|Not asked for/);
    expect(briefed.work.stable.replace(`\n\n${briefText(brief)!}`, "")).toBe(plain.work.stable);
    expect(briefed.review.stable.replace(`\n\n${briefText(brief, true)!}`, "")).toBe(plain.review.stable);
    expect(briefed.work.text).toBe(plain.work.text);
    expect(briefed.review.text).toBe(plain.review.text);
  });

  it("writes only the parts of a brief that are there", () => {
    expect(briefText(undefined)).toBeNull();
    expect(briefText({ vision: "", quality: ["Loads in under a second"], notAsked: [] })).toBe("Quality bar for the whole product (your part must meet it and fit the rest):\n- Loads in under a second");
    expect(briefText({ vision: "A tidy CLI.", quality: [], notAsked: [] })).toBe("Product vision: A tidy CLI.");
  });
});
