// After a restart (team-service.ts restored): a retried task still chooses its model the way the run did, and the run
// still has its cost budget, from what the Retry sends (App.jsx retryTask). Scripted fakes only.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { CheckpointStore } from "./checkpoint.js";
import type { TeamAgent, TeamEvent } from "./runner.js";
import { TeamService } from "./team-service.js";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-restart-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

class Tool implements ProviderAdapter {
  models: (string | null)[] = [];
  constructor(readonly id: ProviderId, public limited: boolean, private readonly answer: string) {}
  async status(): Promise<ProviderStatus> {
    return { provider: this.id, name: this.id, installed: true, version: "1", signedIn: true, plan: "pro", subscription: true, models: [], limits: [], problem: null } as ProviderStatus;
  }
  chat(request: ChatRequest) {
    this.models.push(request.model);
    const queue = new EventQueue<ChatEvent>();
    const limited = this.limited;
    setTimeout(() => {
      if (limited) queue.push({ type: "failed", reason: "usage_limit", message: "You've hit your usage limit.", text: "" });
      else queue.push({ type: "completed", text: this.answer, usage: { inputTokens: 10, outputTokens: 5 } as never, limits: [] });
      queue.end();
    }, 1);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

const agents: TeamAgent[] = [
  { id: "b1", name: "Bea", role: "Developer", priority: 1, tool: "claude", model: null, effort: null },
  { id: "r1", name: "Vera", role: "Code Reviewer", priority: 1, tool: "codex", model: null, effort: null },
];
const plan = { goal: "Build a notes app", tasks: [{ id: "t1", title: "Notes", role: "Developer", goal: "Write notes.js.", dependsOn: [], deliverables: ["notes.js"] }] };
// What the window sends with a start and with a Retry: balanced routing (the default) puts a developer's core work on
// the strong model, because the project (building an app) is rated strong (routing.ts projectNeed).
const settings = { routing: "balanced", toolModels: { claude: [{ id: "haiku", efforts: [] }, { id: "opus", efforts: [] }] }, budget: { maxMicros: 2_000_000, spentMicros: 0 } };
const finished = (launch: (emit: (id: string, e: TeamEvent) => void) => void) => new Promise<TeamEvent[]>((resolve) => {
  const events: TeamEvent[] = [];
  launch((_id, e) => { events.push(e); if (e.type === "run-finished") resolve(events); });
});

describe("a retry after a restart", () => {
  it("chooses the model as the run did, and keeps the cost budget", async () => {
    const claude = new Tool("claude", true, 'Done.\n<orqestra-file path="notes.js">\nconst notes = 1;\n</orqestra-file>');
    const codex = new Tool("codex", false, '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>');
    const store = new CheckpointStore(path.join(dir, "checkpoints"));
    const service = () => new TeamService({ claude, codex }, () => dir, () => dir, undefined, () => null, store);
    const first = service();
    await finished((emit) => first.launch(first.prepare({ runId: "run-r", projectId: "proj", agents, mode: "team", plan, ...settings }), emit));
    expect(claude.models).toEqual(["opus"]);

    // The app restarts and Claude's limit has reset. The card asks for backups first (that rebuilds the run without
    // the settings); then the Retry sends the settings as they are now.
    claude.limited = false;
    const second = service();
    expect(second.suggestions({ runId: "run-r", projectId: "proj", taskId: "t1", agents }).length).toBeGreaterThan(0);
    const prepared = second.prepareRetry({ runId: "run-r", projectId: "proj", taskId: "t1", agents, ...settings });
    expect(prepared.kept.routing).toBe("balanced");
    expect(prepared.kept.budget).toEqual({ maxMicros: 2_000_000, spentMicros: 0 });
    const events = await finished((emit) => second.launchRetry(prepared, emit));
    expect(claude.models).toEqual(["opus", "opus"]);
    expect(events.filter((e) => e.type === "run-finished").at(-1)).toMatchObject({ status: "done" });
  });
});

describe("what a Retry sends", () => {
  it("sends the routing and the models a start sends, and the cost budget, with a Retry and with an answer", () => {
    const app = fs.readFileSync(path.join(__dirname, "../../ui/App.jsx"), "utf8").replace(/\r\n/g, "\n");
    const line = (name: string, from = 0) => app.slice(app.indexOf(name, from), app.indexOf("\n", app.indexOf(name, from)));
    const settings = line("function retrySettings(){");
    for (const part of ["routing:flavor.commercial?'automatic':aiSettings.mode", "toolModels:Object.fromEntries(readyProviders(chatProviders).map(s=>[s.provider,(s.models||[]).map(m=>({id:m.id,efforts:m.efforts||[]}))]))"]) {
      expect(line("team.start({")).toContain(part);
      expect(settings).toContain(part);
    }
    expect(settings).toContain("budget:{maxMicros:CHAIN_MICROS,spentMicros:0}");
    expect(line("team.retry({")).toContain("...retrySettings()");
    // An answer to a question, and a changed answer, can resume a run after a restart too.
    const answers = [...app.matchAll(/team\?\.answer\?\.\(\{[^\n]*?\}\)/g)].map((m) => m[0]);
    expect(answers).toHaveLength(2);
    for (const call of answers) expect(call).toContain("...retrySettings()");
  });
});
