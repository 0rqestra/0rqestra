import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseCoordination, statusSection } from "../manager-context.js";
import { parsePlan } from "./plan.js";
import { FPS_TASKS, runFpsIncident } from "./fps-incident.scenario.js";
// @ts-expect-error The window's code is plain JavaScript.
import { applyTeamEvent, coordinationFor, newTeamRun } from "../../ui/live-chat.mjs";

// The FPS incident (fps-incident.scenario.ts) against the engine as it is now.

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-fps-")); });
afterEach(() => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* temp */ } });

describe("the FPS incident", () => {
  it("finishes all seven tasks on its own: more requests than planned, a failed task, a silent agent, a reviewer down and a teammate's edit", async () => {
    // Six minutes of silence in the app; a fifth of a second here, well before the provider itself gives up.
    const r = await runFpsIncident(dir, { requestBudget: { mode: "adaptive", planned: 15, hardLimit: null }, recovery: true, stallMs: 200, limits: { maxParallel: 3 } });

    expect(r.tasks).toEqual(Object.fromEntries(FPS_TASKS.map((t) => [t.id, "done"])));
    expect(r.status).toBe("done");
    // The plan allowed 15: the run opened more segments instead of failing a task.
    expect(r.requests).toBeGreaterThan(15);
    expect(r.failedEvents).toEqual([]);
    expect(r.events.some((e) => e.type === "budget" && e.extended)).toBe(true);
    // Match logic got one more round with the other agent and a different approach; the silent client agent was replaced.
    expect(r.summary).toContain("Match logic did not pass; it gets one more round");
    expect(r.switches.length).toBeGreaterThanOrEqual(2);
    // Both the teammate's change and the agent's are in the file.
    expect(r.match).toContain("ROUND_SECONDS = 600");
    expect(r.match).toContain("// match rules");
    // The final checks ran and the summary says what was verified.
    expect(r.summary).toContain("7 of 7 tasks finished");
    expect(r.summary).toContain("The project builds");
    expect(r.summary).toContain("The project's tests pass");
    const finished = r.events.filter((e) => e.type === "run-finished").at(-1) as { verification?: unknown };
    expect(finished.verification).toEqual({ build: "passed", tests: "passed", reviewed: 7, unreviewed: 0 });

    // The window and the Manager read the same numbers, counted by the app.
    let window = newTeamRun("run", parsePlan({ goal: "G", tasks: FPS_TASKS }, ["Developer", "Reviewer", "Manager"]));
    for (const e of r.events) window = applyTeamEvent(window, e);
    const told = statusSection(parseCoordination(coordinationFor([{ id: "m", kind: "team", run: window }])))!;
    expect(told).toContain("[7 tasks: 7 done and reviewed]");
  }, 20_000);
});
