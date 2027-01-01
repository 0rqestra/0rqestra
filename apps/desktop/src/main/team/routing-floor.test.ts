import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { projectNeed, type RoutingMode } from "./routing.js";
import { TeamRun, type TeamEvent } from "./runner.js";
import { parseAgents } from "./team-service.js";

// G5 (docs/ai-arkitektur-rotorsaker.md): in a run, the project's floor reaches every core task's request. A terse part
// of an ambitious build runs on a strong model at a high level; a lighter model the Manager wrote is raised and the run
// card says why; a model the person locked is kept. Fakes only.

const isReview = (p: string) => /<orqestra-review>/.test(p) && /review/i.test(p.slice(0, 400));
const approve = `<orqestra-review>${JSON.stringify({ approved: true, problems: [] })}</orqestra-review>`;

class Tool implements ProviderAdapter {
  readonly calls: { file: string; review: boolean; model: string | null | undefined; effort: string | null | undefined }[] = [];
  constructor(readonly id: ProviderId) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    const review = isReview(request.text);
    const file = /Deliver exactly these files: ([^\s,]+)/.exec(request.text)?.[1] ?? "index.html";
    this.calls.push({ file, review, model: request.model, effort: request.effort });
    const q = new EventQueue<ChatEvent>();
    setTimeout(() => {
      q.push({ type: "completed", text: review ? approve : `Done.\n<orqestra-file path="${file}">\nexport const part = 1;\n</orqestra-file>`, usage: null, limits: [] });
      q.end();
    }, 3);
    return { events: q, stop: () => { q.push({ type: "cancelled", text: "" }); q.end(); } };
  }
}

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-floor-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const part = (id: string, title: string, file: string, extra: Record<string, unknown> = {}) => ({ id, title, role: "Developer", goal: title, dependsOn: [], deliverables: [file], ...extra });
const gamePlan = () => parsePlan({ goal: "A racing game in the browser", tasks: [
  // The Manager wrote a light model and a low level for the engine.
  part("engine", "Game engine", "src/engine.js", { model: "gpt-5.5-mini", effort: "low" }),
  part("physics", "Car physics", "src/physics.js"),
  part("ai", "AI opponents", "src/ai.js"),
  part("docs", "Readme", "README.md"),
] }, ["Developer", "Code Reviewer"]);
const toolModels = { codex: [{ id: "gpt-5.5-mini", efforts: ["low", "medium"] }, { id: "gpt-5.5-pro", efforts: ["medium", "high", "xhigh"] }], claude: [{ id: "default", efforts: [] }, { id: "opus", efforts: [] }, { id: "haiku", efforts: [] }] };

async function run(mode: RoutingMode, builder: Record<string, unknown> = {}) {
  const plan = gamePlan();
  const agents = parseAgents([
    { id: "d", name: "Dev", role: "Developer", priority: 1, tool: "codex", model: null, effort: null, models: ["gpt-5.5-mini", "gpt-5.5-pro"], ...builder },
    { id: "r", name: "Fresh eyes", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null },
  ]);
  const tools = { codex: new Tool("codex"), claude: new Tool("claude") };
  const events: TeamEvent[] = [];
  await new TeamRun({ plan, agents, adapters: tools, routing: mode, toolModels, projectNeed: projectNeed(plan), workspace: dir, cwd: dir, emit: (e) => void events.push(e) }).start();
  const work = (file: string) => tools.codex.calls.find((c) => !c.review && c.file === file);
  const finished = events.find((e): e is Extract<TeamEvent, { type: "run-finished" }> => e.type === "run-finished");
  return { work, reviews: tools.claude.calls.filter((c) => c.review), finished };
}

describe("the project's floor in a run", () => {
  for (const mode of ["balanced", "economy", "automatic"] as const) {
    it(`${mode}: core parts of a strong project run on the strong model at least high; the readme may stay light`, async () => {
      const { work, finished } = await run(mode);
      expect(finished?.status).toBe("done");
      for (const file of ["src/engine.js", "src/physics.js", "src/ai.js"]) {
        expect(work(file), `${mode} ${file}`).toMatchObject({ model: "gpt-5.5-pro" });
        expect(["high", "xhigh"], `${mode} ${file}`).toContain(work(file)!.effort);
      }
      // The Manager's lighter model for the engine was raised, and the run card says why.
      expect(finished?.summary).toContain("Task engine: gpt-5.5-mini was set for this task, but the project is rated strong");
      if (mode !== "automatic") expect(work("README.md")).toMatchObject({ model: "gpt-5.5-mini" });
    });
  }

  it("keeps a model the person locked for their agent, and its level", async () => {
    const { work, finished } = await run("balanced", { model: "gpt-5.5-mini", effort: "medium", modelPinned: true });
    expect(finished?.status).toBe("done");
    for (const file of ["src/engine.js", "src/physics.js", "src/ai.js"]) expect(work(file)).toMatchObject({ model: "gpt-5.5-mini" });
    expect(work("src/physics.js")).toMatchObject({ effort: "medium" });
    expect(finished?.summary ?? "").not.toContain("the project is rated strong");
  });

  it("raises a lighter model the app gave an agent (not locked by the person)", async () => {
    const { work } = await run("balanced", { model: "gpt-5.5-mini" });
    expect(work("src/physics.js")).toMatchObject({ model: "gpt-5.5-pro" });
  });
});
