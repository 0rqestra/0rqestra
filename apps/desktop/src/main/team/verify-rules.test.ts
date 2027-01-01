// What the Manager and the agent that writes orqestra.verify.json are told, and that the example given to it is one the
// server's own reader accepts (apps/cloud/src/hosting/verify-spec.ts).
import os from "node:os";
import { describe, expect, it } from "vitest";
import { parseVerifySpec } from "../../../../cloud/src/hosting/verify-spec";
import { COMPACT_PLAN_RULES, PLAN_RULES, VERIFY_RULES } from "../providers/history";
import { resolveHandoff } from "./handoff";
import type { Plan, PlanTask } from "./plan";
import { deliveryProblems, workerPrompt } from "./prompts";

const taskFor = (deliverables: string[]) => ({ id: "t2", title: "Checks", role: "Tester", goal: "Write the checks", dependsOn: [], deliverables }) as unknown as PlanTask;
const promptFor = (deliverables: string[]) => {
  const task = taskFor(deliverables);
  const plan = { goal: "Lobby game", rules: [], tasks: [task] } as unknown as Plan;
  return workerPrompt(plan, task, { id: "a", name: "Tester", role: "Tester" }, resolveHandoff(plan, task, os.tmpdir(), new Map(), 10_000), []);
};

describe("acceptance checks written by the team", () => {
  it("asks whoever plans for a checks file for an app that does more than show a page", () => {
    for (const rules of [PLAN_RULES, COMPACT_PLAN_RULES]) expect(rules).toMatch(/orqestra\.verify\.json/);
  });

  it("explains the format only to the agent that writes the file", () => {
    expect(promptFor(["game/orqestra.verify.json"])).toContain(VERIFY_RULES);
    expect(promptFor(["game/index.html", "game/package.json"])).not.toContain("orqestra.verify.json is read by");
  });

  it("gives an example that the server's reader accepts, played both in a browser and against the server", () => {
    const example = VERIFY_RULES.split("\n").find((line) => line.startsWith('{"criteria"'))!;
    const read = parseVerifySpec(JSON.parse(example));
    expect(read).toMatchObject({ ok: true });
    expect(read.ok && read.criteria.map((c) => c.by)).toEqual(["browser", "worker"]);
  });

  it("says how to match an item of a list, that the server's state is shared, and that a mixed check is refused", () => {
    const rules = VERIFY_RULES.replace(/\s+/g, " ");
    expect(rules).toContain('{"contains": {"slot": 2}}');
    expect(rules).toContain('{"players": {"contains": {"slot": 2}}}');
    expect(rules).toMatch(/never as the whole "wait"/);
    expect(rules).toMatch(/same running server/);
    expect(rules).toMatch(/never expect an empty server/i);
    expect(rules).toMatch(/whole file is refused/);
  });

  it("sends a file that is not a list of checks back to its writer", () => {
    const task = taskFor(["game/orqestra.verify.json"]);
    const problems = (content: string) => deliveryProblems(task, [{ path: "game/orqestra.verify.json", content }]);
    expect(problems('{"criteria": [ {"id": "a",} ]}')[0]).toMatch(/not valid JSON/);
    expect(problems('{"checks": []}')[0]).toMatch(/"criteria"/);
    expect(problems('{"criteria":[{"id":"a","title":"A"}]}')[0]).toMatch(/"steps"/);
    expect(problems('{"criteria":[{"id":"a","title":"A","manual":true}]}')).toEqual([]);
  });
});
