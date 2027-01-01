// The benchmark's Manager entry (bench.ts entry "manager", bench-manager.ts), with scripted fakes only: no network, no
// keys, no paid calls. The raw prompt goes to Chats (triage), then to the new project's Manager through the app's
// ChatService, whose plan the team then runs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TeamService } from "./team-service.js";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { runBench, type WindowHelpers } from "./bench.js";
// @ts-expect-error The window's code is plain JavaScript.
import * as ui from "../../ui/live-chat.mjs";

let dir: string;
let cwd: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-bench-m-")); cwd = fs.mkdtempSync(path.join(os.tmpdir(), "orq-bench-m-cwd-")); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true }); });

class Scripted implements ProviderAdapter {
  requests: ChatRequest[] = [];
  constructor(readonly id: ProviderId, private readonly answer: (r: ChatRequest) => string) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used: the bench reports its own statuses"); }
  chat(request: ChatRequest) {
    this.requests.push(request);
    const queue = new EventQueue<ChatEvent>();
    const text = this.answer(request);
    setTimeout(() => { queue.push({ type: "completed", text, usage: { inputTokens: 100, cachedInputTokens: 40, outputTokens: 20 }, limits: [] }); queue.end(); }, 10);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

// Only Claude is connected (statuses); Codex is there as in the app, never asked.
const only = (claude: Scripted) => ({ claude, codex: new Scripted("codex", () => "unused") });

const status = (provider: "claude" | "codex"): ProviderStatus => ({ provider, name: provider, installed: true, version: "1", signedIn: true, plan: "max", subscription: true, models: [{ id: "default", label: "Default", efforts: [], isDefault: true }], limits: [], problem: null });

const PROMPT = "Bygg ett riktigt snyggt och avancerat 3D-racingspel med realistisk bilfysik.";
const plan = (extra = "") => `Jag planerar det.${extra}\n<orqestra-plan>\n${JSON.stringify({ goal: "A racing game", team: [{ role: "Developer", name: "Builder", why: "Builds it" }], tasks: [{ id: "game", title: "Game", role: "Developer", requires: ["code"], goal: "The game", dependsOn: [], deliverables: ["index.html"] }] })}\n</orqestra-plan>`;
const isPlanner = (p: string) => p.includes("the Planner in a team");
const isReview = (p: string) => p.includes("Review another agent's work");
const approve = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
const built = 'Done.\n<orqestra-file path="index.html">\n<canvas></canvas>\n</orqestra-file>';
// The Manager's messages carry the project's team (the window's payload); the Planner's, the reviewers' and the
// builders' are team prompts.
const script = (manager: (r: ChatRequest) => string) => (r: ChatRequest) => (r.team && !isPlanner(r.text) ? manager(r) : isPlanner(r.text) ? plan() : isReview(r.text) ? approve : built);

describe("bench entry manager (fakes)", () => {
  it("starts in Chats, lets the project's Manager plan (asked again in plan mode), and runs that plan", async () => {
    const claude = new Scripted("claude", script((r) => (r.planMode ? plan("\n<orqestra-remember>Racing</orqestra-remember>") : "<orqestra-plan-needed/>")));
    const seen: string[] = [];
    const result = await runBench({ brief: PROMPT, workspace: dir, cwd, adapters: only(claude), statuses: [status("claude")], ui: ui as WindowHelpers, entry: "manager", onEvent: (e) => { seen.push(e.kind); } });
    expect(result.status, result.why).toBe("done");
    expect(result.entry).toBe("manager");
    // The triage made it a project without a model call (the rules saw a build request); the Manager then planned.
    expect(result.managerTurns.map((t) => [t.purpose, t.outcome])).toEqual([["triage", "project"], ["plan", "plan"]]);
    expect(claude.requests[0]).toMatchObject({ text: PROMPT });
    expect(claude.requests.some((r) => r.planMode)).toBe(true);
    // The Manager's calls are counted with the run's, and the plan's team was built as the window builds it.
    expect(result.calls.filter((c) => c.kind === "manager").length).toBeGreaterThanOrEqual(1);
    expect(result.team.some((a) => a.role === "Developer")).toBe(true);
    expect(fs.existsSync(path.join(dir, "index.html"))).toBe(true);
    expect(seen).toContain("manager");
    expect(result.planners[0]).toMatchObject({ round: 1, tool: "claude" });
  });

  it("passes an arm's settings on (the mode and extra start fields) and the person's words as the plan's request", async () => {
    const prepare = vi.spyOn(TeamService.prototype, "prepare");
    try {
      const claude = new Scripted("claude", script(() => plan()));
      const result = await runBench({ brief: PROMPT, workspace: dir, cwd, adapters: only(claude), statuses: [status("claude")], ui: ui as WindowHelpers, entry: "manager", settings: { mode: "solo", run: { agentTools: true }, chat: {} } });
      expect(result.status, result.why).toBe("done");
      expect(result.modes[0]?.mode).toBe("solo");
      expect(prepare.mock.calls[0]?.[0]).toMatchObject({ request: PROMPT, agentTools: true, mode: "solo" });
    } finally {
      prepare.mockRestore();
    }
  });

  it("ends as stuck when the Manager asks the person, and as failed when it only answers", async () => {
    const asks = new Scripted("claude", script(() => 'Which cars?\n<orqestra-question>{"question": "Which cars?", "options": [{"label": "Sports cars"}, {"label": "Trucks"}]}</orqestra-question>'));
    const stuck = await runBench({ brief: PROMPT, workspace: dir, cwd, adapters: only(asks), statuses: [status("claude")], ui: ui as WindowHelpers, entry: "manager" });
    expect(stuck.status, stuck.why).toBe("stuck");
    const talks = new Scripted("claude", script(() => "Sounds fun!"));
    const failed = await runBench({ brief: PROMPT, workspace: dir, cwd, adapters: only(talks), statuses: [status("claude")], ui: ui as WindowHelpers, entry: "manager" });
    expect(failed.status).toBe("failed");
    expect(failed.why).toContain("did not plan");
  });

  it("sends a brief to the Planner of a starter team, and refuses it in a project with only the Manager", async () => {
    const briefs = script(() => 'Over to the Planner.\n<orqestra-plan-request>{"brief": "A 3D racing game with a menu."}</orqestra-plan-request>');
    const none = await runBench({ brief: PROMPT, workspace: dir, cwd, adapters: only(new Scripted("claude", briefs)), statuses: [status("claude")], ui: ui as WindowHelpers, entry: "manager" });
    expect(none.status).toBe("error");
    expect(none.why).toContain("no Planner");
    const claude = new Scripted("claude", briefs);
    const planned = await runBench({ brief: PROMPT, workspace: dir, cwd, adapters: only(claude), statuses: [status("claude")], ui: ui as WindowHelpers, entry: "manager", settings: { startTeam: "starter-team" } });
    expect(planned.status, planned.why).toBe("done");
    expect(claude.requests.some((r) => isPlanner(r.text) && r.text.includes("A 3D racing game with a menu."))).toBe(true);
    expect(planned.calls.some((c) => c.kind === "planner")).toBe(true);
  });

  it("stops at a cap during the Manager's reply", async () => {
    const claude = new Scripted("claude", script(() => plan()));
    const result = await runBench({ brief: PROMPT, workspace: dir, cwd, adapters: only(claude), statuses: [status("claude")], ui: ui as WindowHelpers, entry: "manager", onEvent: (e) => (e.kind === "manager" && e.turn.purpose === "plan" ? "time" : null) });
    expect(result.status).toBe("stopped");
    expect(result.why).toBe("time");
  });
});
