import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { TeamRun, WEB_SEARCHES_PER_TASK, type TeamAgent, type TeamEvent, type TeamWebSearch } from "./runner.js";
import { parseNeeds } from "./return-brief.js";
import { teamWebSearch, type WebResearch } from "../web-research.js";

// Agents in a team run may ask Orqestra to search the web (a need of kind "web"), when the person allowed web search
// for the project. Before, an approved web search in the chat gave agents no way to search at all.

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-web-")); });
afterEach(() => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* temp */ } });

const APPROVE = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
const isReview = (p: string) => p.includes("Review another agent's work");
const fileOf = (p: string) => /Deliver exactly these files: ([^\s,]+)/.exec(p)?.[1] ?? "x.js";
const deliver = (p: string) => `Done.\n<orqestra-file path="${fileOf(p)}">\n// ${fileOf(p)}\n</orqestra-file>`;
const web = (ref: string) => `<orqestra-need>${JSON.stringify([{ kind: "web", ref, why: "Need the current version." }])}</orqestra-need>`;

class Tool implements ProviderAdapter {
  prompts: string[] = [];
  constructor(readonly id: ProviderId, public script: (prompt: string) => string) {}
  async status(): Promise<ProviderStatus> { return { provider: this.id, name: this.id, installed: true, version: "1", signedIn: true, plan: "pro", subscription: true, models: [], limits: [], problem: null } as ProviderStatus; }
  chat(request: ChatRequest) {
    this.prompts.push(request.text);
    const queue = new EventQueue<ChatEvent>();
    const answer = this.script(request.text);
    setTimeout(() => { queue.push({ type: "completed", text: answer, usage: { inputTokens: 100, outputTokens: 20 } as never, limits: [] }); queue.end(); }, 3);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

const agent = (id: string, role: string, tool: ProviderId): TeamAgent => ({ id, name: id, role, priority: 1, tool, model: null, effort: null });
const plan = () => parsePlan({ goal: "G", tasks: [{ id: "t1", title: "Pin the version", role: "Developer", goal: "Deliver deps.js.", dependsOn: [], deliverables: ["deps.js"], handoff: { acceptance: ["deps.js pins the latest version"] } }] }, ["Developer", "Reviewer"]);

function run(webSearch: TeamWebSearch | undefined, script: (p: string) => string) {
  const events: TeamEvent[] = [];
  const ws = path.join(dir, "ws");
  fs.mkdirSync(ws, { recursive: true });
  const codex = new Tool("codex", script);
  const claude = new Tool("claude", (p) => (isReview(p) ? APPROVE : deliver(p)));
  const r = new TeamRun({ runId: "r1", projectId: "p1", plan: plan(), agents: [agent("dev", "Developer", "codex"), agent("rev", "Reviewer", "claude")], adapters: { codex, claude }, workspace: ws, cwd: dir, emit: (e) => void events.push(e), ...(webSearch ? { webSearch } : {}) });
  return { r, codex, events, last: () => events.filter((e): e is Extract<TeamEvent, { type: "task" }> => e.type === "task" && e.taskId === "t1").at(-1)! };
}

describe("web search for agents in a team run", () => {
  it("reads a web need", () => {
    expect(parseNeeds(web("vite latest version"))).toEqual([{ kind: "web", ref: "vite latest version", task: null, why: "Need the current version." }]);
  });

  it("an agent asks for a web search and gets the sources in its next turn", async () => {
    const asked: { query: string; taskId: string; agentName: string }[] = [];
    const search: TeamWebSearch = async (query, ask) => { asked.push({ query, taskId: ask.taskId, agentName: ask.agentName }); return { ok: true, text: "Sources:\n[1] Vite 9.1 released — https://example.test/vite" }; };
    const h = run(search, (p) => (p.includes("You searched the web for") ? deliver(p) : web("vite latest version")));
    await h.r.start();
    expect(h.codex.prompts[0]).toContain('"kind": "web"');
    expect(asked).toEqual([{ query: "vite latest version", taskId: "t1", agentName: "dev" }]);
    expect(h.codex.prompts[1]).toContain("Vite 9.1 released");
    expect(h.last().status).toBe("done");
  });

  it("without the person's approval agents are not told they can search, and a web need is not given", async () => {
    const h = run(undefined, (p) => (p.includes("Not given: web search is not allowed") ? deliver(p) : web("vite latest version")));
    await h.r.start();
    expect(h.codex.prompts[0]).not.toContain('"kind": "web"');
    expect(h.codex.prompts[1]).toContain("Not given: web search is not allowed in this project");
    expect(h.last().status).toBe("done");
  });

  it(`gives a task at most ${WEB_SEARCHES_PER_TASK} searches`, async () => {
    let n = 0;
    const search: TeamWebSearch = async () => { n += 1; return { ok: true, text: `result ${n}` }; };
    const four = `<orqestra-need>${JSON.stringify([1, 2, 3, 4].map((i) => ({ kind: "web", ref: `query ${i}`, why: "" })))}</orqestra-need>`;
    const h = run(search, (p) => (p.includes("has used its") ? deliver(p) : four));
    await h.r.start();
    expect(n).toBe(WEB_SEARCHES_PER_TASK);
    expect(h.codex.prompts[1]).toContain(`Not given: this task has used its ${WEB_SEARCHES_PER_TASK} web searches`);
  });
});

describe("teamWebSearch", () => {
  const found: WebResearch = { found: true, notes: "Vite 9.1 is the latest.", sources: [{ url: "https://example.test/vite", title: "Vite 9.1", age: null }], queries: ["vite latest"], costMicros: 1000, model: "m" };

  it("is only given when web search is always allowed for the project, and checks again before each search", async () => {
    let allowed = false;
    const calls: string[] = [];
    const search = async (q: string) => { calls.push(q); return found; };
    expect(teamWebSearch(search, () => allowed)).toBeNull();
    allowed = true;
    const s = teamWebSearch(search, () => allowed)!;
    const r = await s("vite latest", { why: "" });
    expect(r).toMatchObject({ ok: true, text: expect.stringContaining("[1] Vite 9.1 — https://example.test/vite") });
    allowed = false;
    expect(await s("again", { why: "" })).toEqual({ ok: false, message: "Web search is no longer allowed in this project." });
    expect(calls).toEqual(["vite latest"]);
  });

  it("turns errors into a refusal the agent can read", async () => {
    expect(await teamWebSearch(async () => ({ error: "Out of credits.", code: "budget" }), () => true)!("q", { why: "" })).toEqual({ ok: false, message: "Out of credits." });
    expect(await teamWebSearch(async () => { throw new Error("offline"); }, () => true)!("q", { why: "" })).toEqual({ ok: false, message: "The web search did not answer." });
  });
});
