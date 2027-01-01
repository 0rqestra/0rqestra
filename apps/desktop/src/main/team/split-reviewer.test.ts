// A split job needs a reviewer to finish: a team without one is told before anything is spent (team-service prepare).
import { describe, expect, it } from "vitest";
import { NeedsPerson, TeamService } from "./team-service";

const files = Array.from({ length: 12 }, (_, i) => `src/a${i}.js`);
const builder = { id: "b1", name: "Bea", role: "Developer", priority: 1, tool: "codex", model: "gpt-x", effort: null };
const reviewer = { id: "r1", name: "Rex", role: "Code Reviewer", priority: 1, tool: "claude", model: "opus", effort: null };
const raw = (agents: object[], deliverables: string[]) => ({ runId: "run-1", projectId: "p1", agents, plan: { goal: "Build", tasks: [{ id: "t1", title: "Build", role: "Developer", goal: "Build", dependsOn: [], deliverables }] } });
const service = () => new TeamService({} as never, () => "/tmp/orq-never-written", () => "/tmp");

describe("a split job in a team with no reviewer", () => {
  it("is refused before Start, naming why", () => {
    expect(() => service().prepare(raw([builder], files))).toThrow(NeedsPerson);
    expect(() => service().prepare(raw([builder], files))).toThrow(/reviewer/i);
  });
  it("starts with one, and a job that is not split is unchanged", () => {
    expect(() => service().prepare(raw([builder, reviewer], files))).not.toThrow();
    // The order of the team does not decide who is taken to build.
    expect(() => service().prepare(raw([reviewer, builder], files))).not.toThrow();
    expect(() => service().prepare(raw([builder], files.slice(0, 3)))).not.toThrow();
    expect(() => service().prepare(raw([builder], files), { forPreview: true })).not.toThrow();
  });
});
