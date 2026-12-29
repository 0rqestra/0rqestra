import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProviderAdapter } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { TeamRun } from "./runner.js";
import { parseAgents } from "./team-service.js";

// The plan card before Start. Orqestra Dev shows the whole route as text; the customer app builds a shorter card from
// the same route as data (who does the task, on which model, and who checks it).

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-preview-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const unused = { status: () => { throw new Error("not used"); }, chat: () => { throw new Error("not used"); } } as unknown as ProviderAdapter;

describe("the plan preview", () => {
  it("staffs a planned review task that itself asks for a review when the team has one code reviewer", () => {
    const plan = parsePlan({ goal: "Uptime", tasks: [
      { id: "t1", title: "Add the endpoint", role: "Builder", goal: "Add GET /uptime.", dependsOn: [], deliverables: ["server.js"] },
      { id: "t2", title: "Review the change", role: "Reviewer", goal: "Check the endpoint.", dependsOn: ["t1"], deliverables: ["notes/t2.md"], review: ["review"] },
    ] }, ["Builder", "Reviewer"]);
    const agents = parseAgents([
      { id: "b", name: "Page builder", role: "Builder", priority: 1, tool: "codex", model: null, effort: null },
      { id: "r", name: "Fresh eyes", role: "Reviewer", priority: 1, tool: "codex", model: null, effort: null },
    ]);
    const team = new TeamRun({ plan, agents, adapters: { claude: unused, codex: unused }, workspace: dir, cwd: dir, emit: () => {}, reviewByRisk: true, mode: "auto" });
    expect(team.preview().map((row) => [row.assigned, row.problem])).toEqual([["Page builder", ""], ["Fresh eyes", ""]]);
  });

  it("gives the route as data next to the text: the worker's tool and model, the reviewers and the notes", () => {
    const plan = parsePlan({ goal: "Padel club", tasks: [{ id: "t1", title: "Build the page", role: "Builder", goal: "Write index.html.", dependsOn: [], deliverables: ["index.html"] }] }, ["Builder", "Code Reviewer"]);
    const agents = parseAgents([
      { id: "b", name: "Page builder", role: "Builder", priority: 1, tool: "codex", model: "gpt-6.2-sol", effort: null },
      { id: "b2", name: "Backup builder", role: "Builder", priority: 2, tool: "claude", model: null, effort: null },
      { id: "r", name: "Fresh eyes", role: "Code Reviewer", priority: 1, tool: "claude", model: "claude-opus-5-5", effort: null },
    ]);
    const team = new TeamRun({ plan, agents, adapters: { claude: unused, codex: unused }, workspace: dir, cwd: dir, emit: () => {}, reviewByRisk: true, mode: "auto" });
    const [row] = team.preview();
    expect(row).toMatchObject({ id: "t1", assigned: "Page builder", worker: { tool: "codex", model: "gpt-6.2-sol" }, problem: "" });
    expect(row?.reviewers).toEqual([{ name: "Fresh eyes", label: "Code review", tool: "claude", model: "claude-opus-5-5" }]);
    expect(row?.notes.length).toBe(1);
    // Orqestra Dev's text is unchanged: the route with the retry, the note and the reviewer, in that order.
    expect(row?.routes[0]).toMatch(/^Builder · Page builder · Prefers .+ \/ gpt-6\.2-sol/);
    expect(row?.routes[1]).toMatch(/^Retry Builder · Backup builder/);
    expect(row?.routes[2]).toBe(row?.notes[0]);
    expect(row?.routes[3]).toMatch(/^Code review · Fresh eyes/);
  });

  it("says in the notes when no one else checks the work, and gives no worker when no agent can do the task", () => {
    const plan = parsePlan({ goal: "Page", tasks: [
      { id: "t1", title: "Page", role: "Builder", goal: "Write a.html.", dependsOn: [], deliverables: ["a.html"] },
      { id: "t2", title: "Data", role: "Database", goal: "Write db.sql.", dependsOn: [], deliverables: ["db.sql"] },
    ] }, ["Builder", "Database"]);
    const agents = parseAgents([{ id: "b", name: "Solo", role: "Builder", priority: 1, tool: "codex", model: null, effort: null }]);
    const team = new TeamRun({ plan, agents, adapters: { claude: unused, codex: unused }, workspace: dir, cwd: dir, emit: () => {} });
    const [page, data] = team.preview();
    expect(page).toMatchObject({ assigned: "Solo", worker: { tool: "codex", model: null }, reviewers: [], notes: ["No independent reviewer · work will be unverified"] });
    expect(data?.worker).toBeUndefined();
    expect(data?.problem).toMatch(/needs an available Database/);
  });
});
