import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProviderAdapter } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { TeamRun } from "./runner.js";
import { parseAgents } from "./team-service.js";

// The person can remove an agent from the tree while a run is open. What the run says about who can do a task must
// come from the tree as it is now, never name the removed agent.

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-removed-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("an agent removed from the tree", () => {
  it("is not named as a candidate for a task", () => {
    const plan = parsePlan({ goal: "Page", tasks: [{ id: "t1", title: "Page", role: "Builder", goal: "Write a.html.", dependsOn: [], deliverables: ["a.html"] }] }, ["Builder", "Code Reviewer"]);
    const atStart = parseAgents([
      { id: "old", name: "Removed Builder", role: "Builder", priority: 1, tool: "codex", model: null, effort: null },
      { id: "r", name: "Reviewer", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null },
    ]);
    const now = atStart.filter((a) => a.id !== "old");
    const unused = { status: () => { throw new Error("not used"); }, chat: () => { throw new Error("not used"); } } as unknown as ProviderAdapter;
    const team = new TeamRun({ plan, agents: atStart, agentsNow: () => now, adapters: { claude: unused, codex: unused }, workspace: dir, cwd: dir, emit: () => {} });
    const [row] = team.preview();
    expect(row?.assigned).toBeUndefined();
    expect(row?.problem).toMatch(/needs an available Builder/);
    expect(row?.problem).not.toMatch(/Removed Builder/);
  });
});
