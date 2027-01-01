import { describe, expect, it } from "vitest";
import { plannerPromptParts, TOOL_PLANNER_NOTE } from "../team/planner";
import { workModeRule } from "../team/work-mode";
import { workModeFor } from "../chat-service";
import { buildPromptParts, COMPACT_PLAN_RULES, PLAN_RULES, TASK_SIZE_RULE, TOOL_TASK_SIZE_RULE, TOOL_WEB_PLAN_RULE, toolPlanRules, WEB_PLAN_RULE, WEB_RULES } from "./history";
import type { TeamMember } from "./types";

// Fas 1 (team/work-mode.ts): with agent tools on, the plan rules follow the work mode; with tools off they stay as they are.
const TEXT_ONLY = ["is never one task", "so several AIs work at", "at most 3 files", "and no build step", "Prefer plain web pages", "they cannot run scripts, install packages", "Agents only write text files and nothing is run", "plain index.html without internet or build"];

describe("plan rules for agents with tools", () => {
  it("drop the text-mode limits and the forced split from the Manager's rules, in the work mode's shape", () => {
    for (const mode of ["lead", "lead_specialists"] as const) {
      const rules = toolPlanRules(PLAN_RULES, mode);
      for (const gone of TEXT_ONLY) expect(rules, `${mode}: ${gone}`).not.toContain(gone);
      expect(rules).toContain(TOOL_TASK_SIZE_RULE);
      expect(rules).toContain(TOOL_WEB_PLAN_RULE);
      expect(rules).toContain("install packages, build, start and test");
      expect(rules.endsWith(workModeRule(mode)!)).toBe(true);
      // The runnable product's rules (APP_RULES) stay: a Node app with a run command and orqestra.json.
      expect(rules).toContain("orqestra.json");
    }
    // Lead mode does not ask for parallel tasks; with specialists the parallel rule stays.
    expect(toolPlanRules(PLAN_RULES, "lead")).not.toContain("Work in parallel:");
    expect(toolPlanRules(PLAN_RULES, "lead_specialists")).toContain("Work in parallel:");
  });

  it("do the same for the compact rules the strict Manager and the Planner use", () => {
    const rules = toolPlanRules(COMPACT_PLAN_RULES, "lead");
    for (const gone of TEXT_ONLY) expect(rules, gone).not.toContain(gone);
    expect(rules).not.toContain("one Developer per part that can be done side by side");
    expect(rules).toContain("Agents work with tools");
  });

  it("leave the rules exactly as they were with tools off", () => {
    expect(PLAN_RULES).toContain(WEB_PLAN_RULE);
    expect(PLAN_RULES).toContain(TASK_SIZE_RULE);
    expect(PLAN_RULES).toContain(WEB_RULES);
    const team: TeamMember[] = [{ name: "Builder", role: "Developer", ready: true, tool: "claude" }, { name: "Eyes", role: "Reviewer", ready: true, tool: "codex" }];
    const off = buildPromptParts([], "Bygg ett racingspel", team, null, "plan", [], undefined, false);
    expect(off.stable).toContain("is never one task");
    const on = buildPromptParts([], "Bygg ett racingspel", team, null, "plan", [], undefined, false, { workMode: "lead" });
    expect(on.stable).not.toContain("is never one task");
    expect(on.stable).toContain(workModeRule("lead")!);
    const strictOn = buildPromptParts([], "Bygg ett racingspel", team, null, "plan", [], undefined, true, { workMode: "lead" });
    expect(strictOn.stable).toContain(workModeRule("lead")!);
    expect(strictOn.stable).not.toContain("at most 3 files");
  });

  it("reach the Planner only in tool mode", () => {
    const planner = { id: "p1", name: "Planner", role: "Planner" };
    const off = plannerPromptParts("A racing game", planner, [], []);
    expect(off.stable).toContain("at most 3 files");
    expect(off.stable).toContain("You cannot run tools or commands. Plan only work the agents can do by writing files.");
    expect(plannerPromptParts("A racing game", planner, [], [], null, null, null, "team").stable).toBe(off.stable);
    const on = plannerPromptParts("A SaaS app", planner, [], [], null, null, null, "lead_specialists");
    expect(on.stable).not.toContain("at most 3 files");
    expect(on.stable).toContain(TOOL_PLANNER_NOTE);
    expect(on.stable).toContain(workModeRule("lead_specialists")!);
  });

  it("are chosen for the Manager from the team's agents with tools", () => {
    const runsTools = (tool: string) => tool === "claude" || tool === "codex";
    const tools: TeamMember[] = [{ name: "Lead", role: "Developer", ready: true, tool: "claude" }, { name: "B", role: "Developer", ready: true, tool: "codex" }];
    expect(workModeFor(tools, "Bygg ett avancerat racingspel", runsTools)).toEqual({ workMode: "lead" });
    expect(workModeFor(tools, "A complete SaaS app with a React frontend, a Node backend API, a database and billing", runsTools)).toEqual({ workMode: "lead_specialists" });
    expect(workModeFor([{ name: "G", role: "Developer", ready: true, tool: "gemini" }], "Bygg ett racingspel", runsTools)).toEqual({});
  });
});
