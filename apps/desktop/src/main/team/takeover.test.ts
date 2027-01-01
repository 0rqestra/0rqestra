import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sharedLimits } from "../providers/limits-store.js";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { checkpointPrompt, earlierWorkNote, handoverBrief, makeCheckpoint } from "./checkpoint.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";
import { TeamService } from "./team-service.js";

// When another agent or AI takes a task over (a backup after a usage limit, another AI in the pool, a resume on another
// agent, or a new round the Manager plans after a pause), it gets what the earlier one did, decided and found, and why
// it stopped: it does not start cold. A scripted fake adapter stands in for the tools, as in the other team tests.

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-takeover-")); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); sharedLimits.confirm("codex"); });

type Answer = string | { limit: true };
class Tool implements ProviderAdapter {
  prompts: string[] = [];
  constructor(readonly id: ProviderId, public script: (prompt: string, n: number) => Answer) {}
  async status(): Promise<ProviderStatus> {
    return { provider: this.id, name: this.id, installed: true, version: "1", signedIn: true, plan: "pro", subscription: true, models: [], limits: [], problem: null } as ProviderStatus;
  }
  chat(request: ChatRequest) {
    this.prompts.push(request.text);
    const queue = new EventQueue<ChatEvent>();
    const answer = this.script(request.text, this.prompts.length);
    setTimeout(() => {
      if (typeof answer === "string") queue.push({ type: "completed", text: answer, usage: { inputTokens: 10, outputTokens: 5 } as never, limits: [] });
      else queue.push({ type: "failed", reason: "usage_limit", message: "You've hit your usage limit.", text: "" });
      queue.end();
    }, 1);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
  work() { return this.prompts.filter((p) => !isReview(p)); }
}

const roles = ["Builder", "Code Reviewer"];
const racePlan = (deliverables: string[]) => parsePlan({
  goal: "A racing game",
  brief: { vision: "A fast, good-looking arcade racer.", quality: ["Cars feel heavy and grip the road"], notAsked: ["Online multiplayer"] },
  tasks: [{ id: "t1", title: "Race flow", role: "Builder", goal: "Build the race flow", dependsOn: [], deliverables }],
}, roles);
const isReview = (p: string) => p.includes("<orqestra-review>") && /review/i.test(p.slice(0, 400));
const files = (list: [string, string][], brief?: object) => `Done.\n${list.map(([p, c]) => `<orqestra-file path="${p}">\n${c}\n</orqestra-file>`).join("\n")}${brief ? `\n<orqestra-brief>${JSON.stringify(brief)}</orqestra-brief>` : ""}`;
const approve = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
const reject = (problem: string) => `<orqestra-review>${JSON.stringify({ approved: false, problems: [problem] })}</orqestra-review>`;
const BRIEF = { summary: "Race flow with fixed physics", decisions: ["Physics runs at a fixed 60 Hz step"], unresolved: ["The lap counter is not wired to the HUD yet"] };
const last = (events: TeamEvent[], id: string) => events.filter((e): e is Extract<TeamEvent, { type: "task" }> => e.type === "task" && e.taskId === id).at(-1)!;

const bea: TeamAgent = { id: "b1", name: "Bea", role: "Builder", priority: 1, tool: "codex", model: "gpt-x", effort: null };
const cleo: TeamAgent = { id: "b2", name: "Cleo", role: "Builder", priority: 2, tool: "claude", model: "opus", effort: null };
const vera: TeamAgent = { id: "r1", name: "Vera", role: "Code Reviewer", priority: 1, tool: "gemini", model: null, effort: null };

describe("a task taken over in the middle", () => {
  it("(a) a usage limit mid-task: the backup on another tool gets the partial files, the decisions and the reason", async () => {
    // Bea delivers one of the two files whole (the answer was cut off), then her Codex is out of usage.
    const codex = new Tool("codex", (_p, n) => (n === 1 ? files([["race.js", "const STEP = 1 / 60; // fixed physics"]], BRIEF) : { limit: true }));
    const claude = new Tool("claude", () => files([["lap.js", "export const laps = 3;"]]));
    const gemini = new Tool("gemini", () => approve);
    const events: TeamEvent[] = [];
    const team = new TeamRun({ plan: racePlan(["race.js", "lap.js"]), agents: [{ ...bea, backups: ["b2"], backupMode: "auto" }, cleo, vera], adapters: { codex, claude, gemini } as never, workspace: dir, cwd: dir, emit: (e) => void events.push(e), limits: { maxParallel: 1 } });
    await team.start();

    expect(codex.work()).toHaveLength(2);
    const handoff = claude.work()[0]!;
    expect(handoff).toContain("Checkpoint: continue from here");
    expect(handoff).toContain("Bea stopped (Codex reached its usage limit)");
    // What Bea decided and left open in her partial answer, and the file she already delivered whole.
    expect(handoff).toContain("Physics runs at a fixed 60 Hz step");
    expect(handoff).toContain("The lap counter is not wired to the HUD yet");
    expect(handoff).toContain("const STEP = 1 / 60; // fixed physics");
    expect(last(events, "t1")).toMatchObject({ status: "done", agentId: "b2" });
    // Bea's file was kept and written with Cleo's, not asked for again.
    expect(fs.readFileSync(path.join(dir, "race.js"), "utf8")).toContain("const STEP");
    expect(fs.readFileSync(path.join(dir, "lap.js"), "utf8")).toContain("laps = 3");
  });

  it("(a) in the AI pool: another AI that takes the task over is told what the first AI delivered and decided", async () => {
    const agents = [{ ...bea, name: "Builder" }, vera];
    // The first AI delivers one file whole; the pool gives the rest to the AI used least.
    const codex = new Tool("codex", (p) => (isReview(p) ? approve : files([["race.js", "const STEP = 1 / 60;"]], BRIEF)));
    const claude = new Tool("claude", (p) => (isReview(p) ? approve : files([["lap.js", "export const laps = 3;"]])));
    const gemini = new Tool("gemini", () => approve);
    const events: TeamEvent[] = [];
    await new TeamRun({ plan: racePlan(["race.js", "lap.js"]), agents, adapters: { codex, claude, gemini } as never, workspace: dir, cwd: dir, emit: (e) => void events.push(e), limits: { maxParallel: 1 }, pool: ["codex", "claude"] }).start();

    const handoff = claude.work()[0]!;
    expect(handoff).toContain("Builder on Claude Code takes this task over from Builder on Codex (lap.js is missing)");
    expect(handoff).toContain("Physics runs at a fixed 60 Hz step");
    expect(handoff).toContain("const STEP = 1 / 60;");
    expect(last(events, "t1")).toMatchObject({ status: "done" });
  });

  it("(b) a resume after a pause goes to another agent: it gets the rejected version, the findings, the decisions and why", async () => {
    // Bea delivers, Vera asks for changes, then Bea's Codex is out of usage and no backup is set: the task waits.
    const codex = new Tool("codex", (_p, n) => (n === 1 ? files([["race.js", "let speed = 0; // v1"]], BRIEF) : { limit: true }));
    const claude = new Tool("claude", () => files([["race.js", "let speed = 0; // v2 with collisions"]]));
    let reviews = 0;
    const gemini = new Tool("gemini", () => (++reviews === 1 ? reject("Cars drive through each other: collisions are ignored.") : approve));
    const events: TeamEvent[] = [];
    const team = new TeamRun({ plan: racePlan(["race.js"]), agents: [bea, vera], adapters: { codex, claude, gemini } as never, workspace: dir, cwd: dir, emit: (e) => void events.push(e), limits: { maxParallel: 1 } });
    await team.start();
    expect(last(events, "t1")).toMatchObject({ status: "blocked", reason: { kind: "usage_limit" } });
    // What the task had done reaches the window as its brief (the Manager's next turn reads it).
    const brief = events.filter((e): e is Extract<TeamEvent, { type: "brief" }> => e.type === "brief" && e.taskId === "t1").at(-1)!.brief;
    expect(brief.given).toBe(false);
    expect(brief.summary).toMatch(/^Not finished \(Codex reached its usage limit/);
    expect(brief.decisions).toContain("Physics runs at a fixed 60 Hz step");
    expect(brief.findings.map((f) => f.title).join(" ")).toContain("collisions are ignored");
    expect(brief.evidence).toEqual(["race.js"]);

    // Codex stays out of usage; the person adds Cleo (Claude Code) and resumes.
    sharedLimits.exhausted("codex", Math.ceil(Date.now() / 1000) + 3600);
    await team.retry("t1", [bea, cleo, vera]);
    const handoff = claude.work()[0]!;
    expect(handoff).toContain("Cleo takes this task over from Bea (Codex reached its usage limit, and Bea has no backup agents)");
    expect(handoff).toContain("collisions are ignored");
    expect(handoff).toContain("let speed = 0; // v1");
    expect(handoff).toContain("Physics runs at a fixed 60 Hz step");
    expect(handoff).toContain("The lap counter is not wired to the HUD yet");
    expect(last(events, "t1")).toMatchObject({ status: "done", agentId: "b2" });
  });
});

describe("the Manager's next round after a pause", () => {
  it("(c) a new run's task that writes the same files gets the unfinished work, and the plan keeps the product brief", async () => {
    const projectDir = path.join(dir, "ws");
    fs.mkdirSync(projectDir);
    const codex = new Tool("codex", (_p, n) => (n === 1 ? files([["race.js", "let speed = 0; // v1"]], BRIEF) : { limit: true }));
    const claude = new Tool("claude", (p) => (isReview(p) ? approve : files([["race.js", "let speed = 0; // fixed"]])));
    let reviews = 0;
    const gemini = new Tool("gemini", () => (++reviews === 1 ? reject("Cars drive through each other: collisions are ignored.") : approve));
    const service = new TeamService({ codex, claude, gemini } as never, () => projectDir, () => projectDir);
    const once = (payload: object) => new Promise<TeamEvent[]>((resolve) => {
      const events: TeamEvent[] = [];
      // The service lets the project go right after the run's last event.
      service.start(payload, (_id, e) => { events.push(e); if (e.type === "run-finished") setTimeout(() => resolve(events), 20); });
    });
    const first = await once({ runId: "round-1", projectId: "p1", plan: racePlan(["race.js"]), agents: [bea, vera] });
    expect(last(first, "t1")).toMatchObject({ status: "blocked", reason: { kind: "usage_limit" } });

    // "Continue with the other agents": the Manager plans a new round for a Debugger on Claude Code, without a brief.
    const next = parsePlan({ goal: "Fix the race flow", tasks: [{ id: "d1", title: "Connect and fix the race flow", role: "Builder", goal: "Fix race.js", dependsOn: [], deliverables: ["race.js"] }] }, roles);
    const prepared = service.prepare({ runId: "round-2", projectId: "p1", plan: next, agents: [cleo, vera] });
    expect(prepared.plan.brief?.vision).toBe("A fast, good-looking arcade racer.");
    const second = await once({ runId: "round-2", projectId: "p1", plan: next, agents: [cleo, vera] });
    const prompt = claude.work()[0]!;
    expect(prompt).toContain("## Earlier work on these files: build on it");
    expect(prompt).toContain('"Race flow" (Builder), blocked: Codex reached its usage limit');
    expect(prompt).toContain("collisions are ignored");
    expect(prompt).toContain("Physics runs at a fixed 60 Hz step");
    expect(prompt).toContain("The lap counter is not wired to the HUD yet");
    expect(last(second, "d1")).toMatchObject({ status: "done" });

    // A new plan for other files is not given that work, and keeps its own (missing) brief.
    const other = parsePlan({ goal: "Docs", tasks: [{ id: "x1", title: "Docs", role: "Builder", goal: "Write README.md", dependsOn: [], deliverables: ["README.md"] }] }, roles);
    expect(service.prepare({ runId: "round-3", projectId: "p1", plan: other, agents: [cleo, vera] }).plan.brief).toBeUndefined();
  });
});

describe("takeover notes", () => {
  const task = racePlan(["race.js"]).tasks[0]!;
  it("name who takes over from whom and why, and stay bounded with large drafts", () => {
    const big = "x".repeat(40_000);
    const cp = makeCheckpoint(task, { files: ["race.js"], findings: ["No collisions"], proposals: [{ path: "a.js", content: "small draft", base: null, kept: true }, { path: "b.js", content: big, base: null, kept: true }] });
    const text = checkpointPrompt(cp, { from: "Bea", to: "Cleo", reason: "Codex reached its usage limit" });
    expect(text).toContain("Cleo takes this task over from Bea (Codex reached its usage limit)");
    expect(text).toContain("small draft");
    expect(text).toContain("too long to show here): b.js");
    expect(text.length).toBeLessThan(25_000);
  });

  it("tell a new run's task that the earlier drafts were never written, instead of saying they are kept", () => {
    const cp = makeCheckpoint(task, { why: "Codex reached its usage limit.", agentName: "Bea", findings: ["lap.js is missing."], proposals: [{ path: "race.js", content: "const STEP = 1 / 60;", base: null, kept: true }] });
    const text = earlierWorkNote([{ title: "Race flow", role: "Builder", status: "blocked", deliverables: ["race.js", "lap.js"], checkpoint: cp }])!;
    expect(text).toContain('### "Race flow" (Builder), blocked: Codex reached its usage limit.');
    expect(text).toContain("Last worked on by Bea.");
    expect(text).toContain("never written or checked");
    expect(text).toContain("const STEP = 1 / 60;");
    expect(text).not.toContain("they are added to your answer");
    expect(earlierWorkNote([])).toBeNull();
  });

  it("give the Manager what an unfinished task did, marked as not given by an agent", () => {
    const cp = makeCheckpoint(task, { completed: ["Delivered race.js (attempt 1, Bea)"], decisions: ["60 Hz"], findings: ["No collisions"], files: ["race.js"], unresolved: ["HUD"], proposals: [{ path: "lap.js", content: "x", base: null }] });
    const brief = handoverBrief(cp, "Codex reached its usage limit.");
    expect(brief).toMatchObject({ summary: "Not finished (Codex reached its usage limit). Done so far: Delivered race.js (attempt 1, Bea)", decisions: ["60 Hz"], evidence: ["race.js"], given: false });
    expect(brief.unresolved).toEqual(["HUD", "Drafts not written yet: lap.js"]);
    expect(brief.findings[0]).toMatchObject({ id: "t1.open1", title: "No collisions" });
  });
});
