import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { maxQualityChoice, parseVerdict, splitBudget, seatAgents, type BestOfState } from "./best-of.js";
import { undoRun } from "./history.js";
import { parsePlan } from "./plan.js";
import type { TeamAgent, TeamEvent } from "./runner.js";
import { TeamService } from "./team-service.js";

// Max quality (A5): two builds on different AIs, a blind judge, the better build applied through the run's write path and
// one improvement round. Every AI below is a fake that works like one with tools (it writes files in its work folder); no
// real Claude Code or Codex is started.

let dir: string;
let ws: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-best-of-"));
  ws = path.join(dir, "workspace");
  fs.mkdirSync(ws);
  fs.writeFileSync(path.join(ws, "index.html"), "<h1>old</h1>");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const approve = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
interface Fakes { page: string; fail?: boolean; judge?: "fair" | "none"; seen: ChatRequest[] }

// A judge that reads both builds from its folder (it cannot know who made which) and prefers the page that says "great".
function fairVerdict(request: ChatRequest): string {
  const folders = [...request.text.matchAll(/Build ([AB]) is in the folder (\S+)\./g)].map((m) => ({ label: m[1]!, folder: m[2]! }));
  const score = (label: string) => {
    const f = folders.find((x) => x.label === label)!;
    const page = fs.readFileSync(path.join(request.workFolder!, f.folder, "index.html"), "utf8");
    return page.includes("great") ? 5 : 2;
  };
  const one = (label: string) => ({ runs: true, summary: `Build ${label}.`, scores: [{ item: "Does what the person asked for (their own words)", score: score(label), evidence: "opened index.html" }] });
  const winner = score("A") >= score("B") ? "A" : "B";
  return `Both start.\n<orqestra-verdict>${JSON.stringify({ A: one("A"), B: one("B"), winner, improvements: ["Add a title bar like the other build"] })}</orqestra-verdict>`;
}

class ToolFake implements ProviderAdapter {
  readonly runsTools = true;
  readonly takesSession = true;
  constructor(readonly id: ProviderId, private readonly f: Fakes) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    this.f.seen.push(request);
    const all = `${request.stable ?? ""}\n${request.text}`;
    const queue = new EventQueue<ChatEvent>();
    const answer = (event: ChatEvent) => setTimeout(() => { queue.push(event); queue.end(); }, 2);
    if (all.includes("You are the judge")) {
      answer(this.f.judge === "none" ? { type: "failed", reason: "provider_error", message: "The judge is down" } as ChatEvent : { type: "completed", text: fairVerdict(request), usage: { inputTokens: 500, outputTokens: 80 }, limits: [] });
    } else if (all.includes("Review another agent's work") || all.includes("<orqestra-review>")) {
      answer({ type: "completed", text: approve, usage: { inputTokens: 100, outputTokens: 20 }, limits: [] });
    } else if (this.f.fail) {
      answer({ type: "failed", reason: "usage_limit", message: "Out of usage" } as ChatEvent);
    } else {
      // The improvement round takes the judge's point; a build writes its own page.
      const improving = request.text.includes("an independent judge kept this build");
      const target = path.join(request.workFolder ?? "/nowhere", "index.html");
      if (request.workFolder) fs.writeFileSync(target, improving ? `${fs.readFileSync(target, "utf8")}<header>title bar</header>` : this.f.page);
      answer({ type: "completed", text: "› Ran `node -e ...`\n\nBuilt it.", usage: { inputTokens: 200, outputTokens: 50 }, limits: [] });
    }
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

const roles = ["Builder", "Code Reviewer"];
const agents: TeamAgent[] = [
  { id: "b1", name: "Ada", role: "Builder", priority: 1, tool: "claude", model: null, effort: null },
  { id: "b2", name: "Bo", role: "Builder", priority: 2, tool: "codex", model: null, effort: null },
  { id: "r1", name: "Rey", role: "Code Reviewer", priority: 1, tool: "codex", model: null, effort: null },
];
const plan = parsePlan({ goal: "A page", brief: { vision: "A lovely page", quality: ["Looks finished"] }, tasks: [{ id: "t1", title: "Page", role: "Builder", goal: "Write the page", dependsOn: [], deliverables: ["index.html"] }] }, roles);
const models = { claude: [{ id: "claude-opus-4-5", efforts: ["low", "medium", "high"] }, { id: "claude-sonnet-4-5", efforts: ["high"] }], codex: [{ id: "gpt-5.1-codex-max", efforts: ["medium", "high", "xhigh"] }] };

function service(claude: Fakes, codex: Fakes) {
  const events: TeamEvent[] = [];
  const s = new TeamService({ claude: new ToolFake("claude", claude), codex: new ToolFake("codex", codex) }, () => ws, () => dir);
  return { s, events, emit: (_id: string, e: TeamEvent) => void events.push(e) };
}
const payload = (more: Record<string, unknown> = {}) => ({ runId: "run-mq", projectId: "p1", agents, plan, agentTools: true, maxQuality: true, toolModels: models, request: "Make me a page", ...more });
async function finished(events: TeamEvent[]) {
  for (let i = 0; i < 400 && !events.some((e) => e.type === "run-finished"); i += 1) await new Promise((r) => setTimeout(r, 10));
  return events.find((e) => e.type === "run-finished") as Extract<TeamEvent, { type: "run-finished" }>;
}
const lastBestOf = (events: TeamEvent[]) => (events.filter((e) => e.type === "best-of").at(-1) as { state: BestOfState } | undefined)?.state;

describe("when Max quality is offered", () => {
  const input = { plan, agents, adapters: { claude: new ToolFake("claude", { page: "", seen: [] }), codex: new ToolFake("codex", { page: "", seen: [] }) }, agentTools: true, toolModels: models };
  it("offers two families with tools, each on its strongest model at least at high, judged by the other family", () => {
    const c = maxQualityChoice(input);
    expect(c.available).toBe(true);
    expect(c.reason).toBeNull();
    expect(c.seats.map((s) => [s.tool, s.model, s.effort])).toEqual([["claude", "claude-opus-4-5", "high"], ["codex", "gpt-5.1-codex-max", "high"]]);
    expect(c.judges.map((j) => j.tool)).toEqual(["claude", "codex"]);
    expect(c.estimate.total).toBeGreaterThan(c.estimate.single * 2);
    expect(c.estimate.text).toContain("two builds");
  });
  it("is hidden without tools, with the plain reason", () => {
    const c = maxQualityChoice({ ...input, agentTools: false });
    expect(c.available).toBe(false);
    expect(c.reason).toContain("Agents use tools");
  });
  it("is hidden with one family and one strong model, and offered with two strong models of one family", () => {
    const one = [agents[0]!, { ...agents[2]!, tool: "claude" as const }];
    const off = maxQualityChoice({ ...input, agents: one, toolModels: { claude: [models.claude[0]!] } });
    expect(off.available).toBe(false);
    expect(off.reason).toContain("two AIs that work with tools");
    const two = maxQualityChoice({ ...input, agents: one, toolModels: { claude: [models.claude[0]!, { id: "claude-opus-4-1", efforts: ["high"] }] } });
    expect(two.available).toBe(true);
    expect(two.seats.map((s) => s.model)).toEqual(["claude-opus-4-5", "claude-opus-4-1"]);
    expect(two.judges).toHaveLength(1);
  });
  it("never counts an AI that is out of usage", () => {
    const c = maxQualityChoice({ ...input, usable: (tool) => tool !== "codex" });
    expect(c.available).toBe(false);
  });
  it("splits the request limit so both builds, the judges and the improvement never pass it, or builds once", () => {
    const ok = splitBudget({ requestBudget: { mode: "fixed", planned: 60, hardLimit: 60 }, spentCalls: 0, budget: { maxMicros: 1_000_000, spentMicros: 0 }, reserve: 10, single: 5 });
    expect(ok).toEqual({ ok: true, split: { perBuild: 25, buildMicros: 400_000 } });
    const small = splitBudget({ requestBudget: { mode: "fixed", planned: 20, hardLimit: 20 }, spentCalls: 0, budget: null, reserve: 10, single: 6 });
    expect(small.ok).toBe(false);
    if (!small.ok) expect(small.reason).toContain("builds once");
    const c = maxQualityChoice({ ...input, requestBudget: { mode: "fixed", planned: 12, hardLimit: 12 } });
    expect(c.available).toBe(true);
    expect(c.split).toBeNull();
    expect(c.reason).toContain("builds once");
  });
  it("moves every agent of a build onto its AI and pins the model", () => {
    const team = seatAgents(agents, { tool: "codex", model: "gpt-5.1-codex-max", effort: "high", name: "Codex" });
    expect(team.every((a) => a.tool === "codex" && a.model === "gpt-5.1-codex-max" && a.modelPinned && a.effort === "high")).toBe(true);
    expect(team.map((a) => a.role)).toEqual(["Builder", "Builder", "Code Reviewer"]);
  });
});

describe("the judge's verdict", () => {
  it("is read from its block, with totals computed from the scores", () => {
    const v = parseVerdict('ok <orqestra-verdict>{"A": {"runs": true, "scores": [{"item": "x", "score": 5, "evidence": "ran"}, {"item": "y", "score": 3}]}, "B": {"scores": [{"item": "x", "score": 9}]}, "winner": "B", "improvements": ["a", "b"]}</orqestra-verdict>');
    expect(v?.A.total).toBe(75);
    expect(v?.B.total).toBe(100);
    expect(v?.winner).toBe("B");
    expect(v?.improvements).toEqual(["a", "b"]);
    expect(parseVerdict("no block")).toBeNull();
    expect(parseVerdict("<orqestra-verdict>{oops</orqestra-verdict>")).toBeNull();
  });
});

describe("a Max quality run", () => {
  it("builds twice in separate folders, keeps the build the judge scored higher, applies it with Undo and improves it", async () => {
    const claude: Fakes = { page: "<h1>plain</h1>", seen: [] };
    const codex: Fakes = { page: "<h1>great page</h1>", seen: [] };
    const { s, events, emit } = service(claude, codex);
    s.start(payload(), emit);
    const end = await finished(events);
    expect(end.status).toBe("done");
    // The two builds worked in different folders, never in the project, each on its own AI at its level.
    const builds = [...claude.seen, ...codex.seen].filter((r) => !`${r.stable ?? ""}${r.text}`.includes("You are the judge") && !r.text.includes("independent judge kept") && !`${r.stable ?? ""}${r.text}`.includes("<orqestra-review>"));
    const folders = new Set(builds.map((r) => r.workFolder));
    expect(folders.size).toBe(2);
    expect([...folders].every((f) => f && !f.startsWith(ws))).toBe(true);
    expect(claude.seen.find((r) => r.workFolder && builds.includes(r))?.model).toBe("claude-opus-4-5");
    expect(codex.seen.find((r) => builds.includes(r))?.effort).toBe("high");
    // Judged blind by both families: the prompt names folders, never an AI.
    const judged = [...claude.seen, ...codex.seen].filter((r) => r.text.includes("Build A is in the folder"));
    expect(judged).toHaveLength(2);
    expect(judged.every((r) => !/Claude|Codex/.test(r.text))).toBe(true);
    // The better build (Codex's) is in the project, with the judge's improvement on top.
    expect(fs.readFileSync(path.join(ws, "index.html"), "utf8")).toBe("<h1>great page</h1><header>title bar</header>");
    const state = lastBestOf(events)!;
    const kept = state.candidates.find((c) => c.label === state.winner)!;
    expect(kept.tool).toBe("codex");
    expect(kept.score).toBe(100);
    expect(state.candidates.find((c) => c !== kept)!.score).toBe(25);
    expect(state.improvements).toEqual(["Add a title bar like the other build"]);
    expect(end.summary).toContain(`Built twice:`);
    expect(end.summary).toContain(`kept ${state.winner}`);
    expect(end.summary).toMatch(/scored 100/);
    // Usage of both builds and the judges is the run's usage too; the window got the applied files.
    const names = events.flatMap((e) => (e.type === "usage" ? [e.entry.agentName] : []));
    expect(names.some((n) => n.startsWith("Build A: "))).toBe(true);
    expect(names.some((n) => n.startsWith("Build B: "))).toBe(true);
    expect(names.filter((n) => n.startsWith("Judge ("))).toHaveLength(2);
    expect(end.calls).toBe(names.length);
    expect(events).toContainEqual(expect.objectContaining({ type: "files", taskId: "best-of" }));
    // Undo brings the project back to before the run, the applied build included.
    undoRun(ws, "run-mq");
    expect(fs.readFileSync(path.join(ws, "index.html"), "utf8")).toBe("<h1>old</h1>");
  });

  it("continues with the other build when one runs out of usage, and says so", async () => {
    const claude: Fakes = { page: "<h1>claude page</h1>", seen: [] };
    const codex: Fakes = { page: "", fail: true, seen: [] };
    const { s, events, emit } = service(claude, codex);
    s.start(payload(), emit);
    const end = await finished(events);
    expect(end.status).toBe("done");
    expect(fs.readFileSync(path.join(ws, "index.html"), "utf8")).toBe("<h1>claude page</h1><header>title bar</header>");
    const state = lastBestOf(events)!;
    expect(state.notes.join(" ")).toMatch(/Build [AB] \(Codex.*\) (failed|ran out of usage)/);
    // No comparison was needed.
    expect([...claude.seen, ...codex.seen].some((r) => r.text.includes("Build A is in the folder"))).toBe(false);
  });

  it("fails as a run does when both builds fail, and leaves the project as it was", async () => {
    const { s, events, emit } = service({ page: "", fail: true, seen: [] }, { page: "", fail: true, seen: [] });
    s.start(payload(), emit);
    const end = await finished(events);
    expect(end.status).toBe("failed");
    expect(end.summary).toContain("Both builds failed");
    expect(fs.readFileSync(path.join(ws, "index.html"), "utf8")).toBe("<h1>old</h1>");
  });

  it("keeps a build whose checks passed when no judge can answer", async () => {
    const { s, events, emit } = service({ page: "<h1>a</h1>", judge: "none", seen: [] }, { page: "<h1>b</h1>", judge: "none", seen: [] });
    s.start(payload(), emit);
    const end = await finished(events);
    expect(end.status).toBe("done");
    const state = lastBestOf(events)!;
    expect(state.notes.join(" ")).toContain("could not be compared");
    expect(state.judges.every((j) => j.ok === false)).toBe(true);
  });

  it("builds once, and says why, when the request limit cannot cover two builds", async () => {
    const claude: Fakes = { page: "<h1>once</h1>", seen: [] };
    const { s, events, emit } = service(claude, { page: "<h1>never</h1>", seen: [] });
    s.start(payload({ requestBudget: { mode: "fixed", planned: 10, hardLimit: 10 } }), emit);
    const end = await finished(events);
    expect(end.status).toBe("done");
    expect(lastBestOf(events)?.phase).toBe("single");
    expect(lastBestOf(events)?.line).toContain("builds once");
    expect([...claude.seen].some((r) => r.text.includes("Build A is in the folder"))).toBe(false);
  });

  it("is reported as unavailable to the plan card without tools", () => {
    const { s } = service({ page: "", seen: [] }, { page: "", seen: [] });
    expect(s.maxQuality(payload({ agentTools: false }))).toMatchObject({ available: false, reason: expect.stringContaining("Agents use tools") });
    expect(s.maxQuality(payload())).toMatchObject({ available: true, reason: null, builds: ["Claude Code (claude-opus-4-5)", "Codex (gpt-5.1-codex-max)"] });
  });
});
