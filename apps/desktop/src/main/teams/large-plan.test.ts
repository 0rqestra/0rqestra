// A plan larger than one server call takes (a split job) still starts in a shared project, with every file under overlap
// protection, or is refused with the limit named. The server limits are those of supabase/migrations.
import { describe, expect, it } from "vitest";
import { parsePlan } from "../team/plan";
import { covered, groupPaths, ReservationCoordinator } from "./reservations";
import { SharedTaskCoordinator } from "./shared-tasks";
import { registryTasks, TaskRegistryClient } from "./task-registry";

const linkFor = () => ({ sharedProjectId: "p1", userId: "u1", path: "/x" });
const filesIn = (n: number, dir: (i: number) => string) => Array.from({ length: n }, (_, i) => `${dir(i)}f${i}.js`);
const bigPlan = (files: string[]) => {
  const tasks = Array.from({ length: Math.ceil(files.length / 64) }, (_, i) => ({ id: `t${i + 1}`, title: "Build", role: "Developer", goal: "Build", deliverables: files.slice(i * 64, (i + 1) * 64) }));
  return parsePlan({ goal: "Big", tasks }, ["Developer"]);
};
const files = filesIn(320, (i) => `src/m${i % 5}/`);

describe("a large plan in a shared project", () => {
  it("publishes its tasks in calls the server takes, and withdraws them the same way", async () => {
    const plan = bigPlan(files);
    const calls: { fn: string; n: number }[] = [];
    let claims = 0, fail = false;
    const coordinator = new SharedTaskCoordinator({ linkFor, setTimer: () => 0 as never, clearTimer: () => {}, rpc: async (fn, args) => {
      const list = (args.p_tasks ?? args.p_keys) as unknown[] | undefined;
      calls.push({ fn, n: list?.length ?? 0 });
      if (list && list.length > 20) throw new Error("invalid_tasks");
      if (fn === "claim_shared_task") {
        claims++;
        return fail && claims > 3 ? { status: "taken", owner: "ann" } : { status: "claimed", claim_token: "c", expires_at: "2030-01-01T00:02:00Z", server_now: "2030-01-01T00:00:00Z" };
      }
      return {};
    } });
    expect(plan.tasks.length).toBeGreaterThan(20);
    expect((await coordinator.claimRun({ runId: "r1", localProjectId: "l", plan })).kind).toBe("claimed");
    expect(calls.filter((c) => c.fn === "publish_shared_tasks").reduce((n, c) => n + c.n, 0)).toBe(plan.tasks.length);
    claims = 0; fail = true; calls.length = 0;
    expect((await coordinator.claimRun({ runId: "r2", localProjectId: "l", plan })).kind).toBe("refused");
    expect(calls.filter((c) => c.fn === "withdraw_shared_tasks").reduce((n, c) => n + c.n, 0)).toBe(plan.tasks.length);
  });

  it("reserves folders when there are more files than one reservation holds, covering every file", async () => {
    let scope: string[] = [];
    const coordinator = new ReservationCoordinator({ linkFor, branchOf: async () => null, setTimer: () => 0 as never, clearTimer: () => {}, rpc: async (_fn, args) => {
      scope = args.p_paths as string[];
      if (scope.length > 200) throw new Error("invalid_paths");
      return { status: "granted", reservation_id: "r", lease_token: "l", paths: scope, expires_at: "2030-01-01T00:02:00Z", server_now: "2030-01-01T00:00:00Z" };
    } });
    expect((await coordinator.beforeStart({ runId: "r1", localProjectId: "l", plan: bigPlan(files) })).kind).toBe("granted");
    expect(files.filter((f) => !covered(f, scope))).toEqual([]);
    // Files directly in the project root cannot be grouped: refused before Start, with the limit named.
    const gate = await coordinator.beforeStart({ runId: "r2", localProjectId: "l", plan: bigPlan(filesIn(256, () => "")) });
    expect(gate).toMatchObject({ kind: "no_scope", message: expect.stringMatching(/200/) });
  });

  it("registers every file of a split task, or refuses the plan", async () => {
    const plan = bigPlan(files);
    const entries = registryTasks(plan);
    expect(entries.length).toBe(5);
    expect(entries.every((e) => e.paths.length <= 50)).toBe(true);
    const all = entries.flatMap((e) => e.paths);
    expect(files.filter((f) => !covered(f, all))).toEqual([]);
    const registry = new TaskRegistryClient({ linkFor, rpc: async () => ({}) });
    const check = await registry.checkPlan({ runId: "r1", localProjectId: "l", plan: bigPlan(filesIn(64, () => "")) });
    expect(check).toMatchObject({ kind: "not_allowed", message: expect.stringMatching(/50/) });
  });

  it("leaves short lists of paths as they are", () => {
    expect(groupPaths(["src/a.js", "src/b.js"], 200)).toEqual(["src/a.js", "src/b.js"]);
    expect(groupPaths(["src/x/a.js", "src/x/b.js", "src/c.js", "d.js"], 3)).toEqual(["src/x/", "src/c.js", "d.js"]);
  });
});
