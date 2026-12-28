import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ProviderAdapter, type ProviderId } from "../providers/types";
import { resolveNeed } from "./context-request";
import { parsePlan } from "./plan";
import { plannerPrompt } from "./planner";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner";
import { TeamService } from "./team-service";
import { existingFiles, fileListText, listFiles } from "./workspace";

// A project with more files than a file list holds (200): what is in it must not depend on where in the alphabet it is.

let ws: string;
const put = (file: string, content = "x\n") => {
  fs.mkdirSync(path.dirname(path.join(ws, file)), { recursive: true });
  fs.writeFileSync(path.join(ws, file), content);
};
beforeEach(() => {
  ws = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-large-")));
  for (let i = 0; i < 260; i++) put(`docs/note${String(i).padStart(3, "0")}.md`);
  put("src/server/report.ts", "export const totals = 'the late file';\n");
});
afterEach(() => fs.rmSync(ws, { recursive: true, force: true }));

const agents = [
  { id: "b", agentKey: "b", name: "Bob", role: "Builder", tool: "codex", priority: 1, model: null, effort: null },
  { id: "r", agentKey: "r", name: "Vera", role: "Code Reviewer", tool: "claude", priority: 1, model: null, effort: null },
] as TeamAgent[];
const planOf = (references: object[], goal = "Fix the totals.") => ({ goal: "Fix the report", tasks: [{
  id: "t1", title: "Fix totals", role: "Builder", goal, dependsOn: [], deliverables: ["src/client/view.ts"],
  handoff: { deliverable: "The view", decisions: [], rules: [], findings: [], references, acceptance: ["Totals load."], verify: "Read it." },
}] });
const parsed = (references: object[]) => parsePlan(planOf(references), ["Builder", "Code Reviewer"]);
const late = { file: "src/server/report.ts", why: "Totals", full: true };

describe("a project with more files than a list holds", () => {
  it("finds a file wherever it is, spelled as on the disk", () => {
    expect(listFiles(ws)).not.toContain("src/server/report.ts");
    expect(existingFiles(ws, ["SRC/server/Report.ts", "src/server/gone.ts", "docs/note259.md"])).toEqual(["src/server/report.ts", "docs/note259.md"]);
  });

  it("lists files for a prompt with each folder once, every path still there, and says when the list stops", () => {
    const files = Array.from({ length: 40 }, (_, i) => `apps/desktop/src/part${i % 4}/file${i}.ts`).concat("README.md");
    const text = fileListText(files);
    expect(text.length).toBeLessThan(files.join(", ").length / 2);
    const read = text.split("\n").slice(1).flatMap((line) => {
      const [folder, names] = line.split(": ") as [string, string];
      return names.split(", ").map((name) => (folder === "top folder" ? "" : folder) + name);
    });
    expect(read.sort()).toEqual([...files].sort());
    expect(fileListText(["index.html", "js/app.js"])).toBe("index.html, js/app.js");
    expect(plannerPrompt("Fix it", { id: "p", name: "Pia", role: "Planner" }, [], listFiles(ws, 201))).toContain("[More files exist than this list shows.]");
  });

  it("finds no more than a list would: no links, packages, hidden files, folders or paths out of the project", () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "orq-outside-"));
    try {
      fs.writeFileSync(path.join(outside, "secret.txt"), "s");
      fs.symlinkSync(outside, path.join(ws, "linked"), "junction");
      for (const f of [".env", "node_modules/a/index.js", "graphify-out/graph.json", "half.orqestra-tmp"]) put(f);
      expect(existingFiles(ws, ["linked/secret.txt", ".env", "node_modules/a/index.js", "graphify-out/graph.json", "half.orqestra-tmp", "src", "../x", `../${path.basename(outside)}/secret.txt`, path.join(outside, "secret.txt")])).toEqual([]);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("accepts a plan that refers to a late file, still refuses one that is not there, and attaches a late file the task names", () => {
    const service = new TeamService({} as Record<ProviderId, ProviderAdapter>, () => ws, () => ws);
    const prepare = (plan: object) => service.prepare({ runId: "run1", projectId: "p1", plan, agents });
    expect(() => prepare(planOf([late]))).not.toThrow();
    expect(() => prepare(planOf([{ ...late, file: "src/server/gone.ts" }]))).toThrow(/not in the project folder: src\/server\/gone\.ts/);
    expect(prepare(planOf([], "Fix the totals from src/server/report.ts.")).plan.tasks[0]!.handoff!.references).toMatchObject([{ file: "src/server/report.ts" }]);
  });

  it("gives an agent that asks a late file on the first request", () => {
    const plan = parsed([]);
    expect(resolveNeed(plan, plan.tasks[0]!, { kind: "file", ref: "src/server/report.ts", task: null, why: "" }, ws, new Map(), 5000)).toMatchObject({ kind: "provided", content: expect.stringContaining("the late file") });
  });

  it("runs a task that builds on a late file, with the file in its first prompt", async () => {
    const prompts: string[] = [];
    const tool = (id: ProviderId, answer: string): ProviderAdapter => ({
      id, status: async () => { throw new Error("Status is not used"); },
      chat(request) {
        prompts.push(request.text);
        const queue = new EventQueue<ChatEvent>();
        queue.push({ type: "completed", text: answer, usage: null, limits: [] });
        queue.end();
        return { events: queue, stop() {} };
      },
    } as ProviderAdapter);
    const events: TeamEvent[] = [];
    await new TeamRun({ plan: parsed([late]), agents, workspace: ws, cwd: ws, emit: (e) => events.push(e), adapters: {
      codex: tool("codex", '<orqestra-file path="src/client/view.ts">\nexport const view = 1;\n</orqestra-file>'),
      claude: tool("claude", '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>'),
    } as unknown as Record<ProviderId, ProviderAdapter> }).start();
    expect(prompts[0]).toContain("the late file");
    expect(events).not.toContainEqual(expect.objectContaining({ type: "task", status: "blocked" }));
    expect(fs.existsSync(path.join(ws, "src/client/view.ts"))).toBe(true);
  });
});
