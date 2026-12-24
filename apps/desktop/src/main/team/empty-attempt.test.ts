import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { NO_CHANGE, TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";

// An answer that resends exactly the version a review rejected is caught in code before any review: no reviewer's
// tokens go to a diff of "(no changes)", the next attempt is told so, and another such answer ends the task.

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-empty-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

class ScriptedTool implements ProviderAdapter {
  prompts: string[] = [];
  constructor(readonly id: ProviderId, private readonly script: (prompt: string, n: number) => string) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    this.prompts.push(request.text);
    const queue = new EventQueue<ChatEvent>();
    const answer = this.script(request.text, this.prompts.length);
    setTimeout(() => { queue.push({ type: "completed", text: answer, usage: { inputTokens: 10, outputTokens: 5 }, limits: [] }); queue.end(); }, 1);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

const builder: TeamAgent = { id: "b1", name: "Effect builder", role: "Builder", priority: 1, tool: "codex", model: "gpt-6.1-sol", effort: "high" };
const reviewer: TeamAgent = { id: "r1", name: "Fresh eyes", role: "Code Reviewer", priority: 1, tool: "claude", model: "opus", effort: null };
const plan = parsePlan({ goal: "A game", tasks: [{ id: "t1", title: "Effects", role: "Builder", goal: "Add explosions", dependsOn: [], deliverables: ["index.html"] }] }, ["Planner", "Builder", "Code Reviewer"]);
const file = (c: string) => `Done.\n<orqestra-file path="index.html">\n${c}\n</orqestra-file>`;
const PAGE = "<canvas></canvas>";
const BOOM = "<canvas></canvas><script>explode()</script>";
const approve = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
const reject = '<orqestra-review>{"approved": false, "problems": ["Add a heading"]}</orqestra-review>';

async function run(codex: ScriptedTool, claude: ScriptedTool) {
  const events: TeamEvent[] = [];
  const team = new TeamRun({ plan, agents: [builder, reviewer], adapters: { codex, claude }, workspace: dir, cwd: dir, emit: (e) => void events.push(e) });
  await team.start();
  const t1 = events.filter((e): e is Extract<TeamEvent, { type: "task" }> => e.type === "task" && e.taskId === "t1");
  return { events, last: t1.at(-1)!, notes: t1.map((e) => e.note).filter(Boolean) };
}

describe("an answer that changes nothing", () => {
  it("is sent back at once when it is the rejected version, without a review, and the next attempt is told why", async () => {
    const codex = new ScriptedTool("codex", (_p, n) => file(n < 3 ? PAGE : BOOM));
    const claude = new ScriptedTool("claude", (_p, n) => (n === 1 ? reject : approve));
    const { last, notes } = await run(codex, claude);
    expect(codex.prompts).toHaveLength(3);
    expect(codex.prompts[2]).toContain(`${NO_CHANGE} index.html is exactly the version that was rejected. Fix the problems below in the files.`);
    expect(codex.prompts[2]).toContain("Add a heading");
    // Reviewed: attempt 1 (rejected) and attempt 3 (changed). Attempt 2 resent attempt 1 and cost no review.
    expect(claude.prompts).toHaveLength(2);
    expect(notes).toContain("Trying again: the last answer changed nothing");
    expect(last.status).toBe("done");
    expect(fs.readFileSync(path.join(dir, "index.html"), "utf8")).toBe(BOOM);
  });

  it("resent again ends the task with the reviewer's problems, after a single review", async () => {
    const codex = new ScriptedTool("codex", () => file(PAGE));
    const claude = new ScriptedTool("claude", () => reject);
    const { last } = await run(codex, claude);
    expect(claude.prompts).toHaveLength(1);
    expect(codex.prompts).toHaveLength(3);
    expect(last).toMatchObject({ status: "failed", note: "Add a heading", reason: { kind: "review_rejected", title: "The problems found were not fixed: the answer changed nothing.", findings: ["Add a heading"] } });
  });

  it("is still reviewed when nothing rejected it: files that only match the project (a redo with nothing to change)", async () => {
    fs.writeFileSync(path.join(dir, "index.html"), PAGE);
    const codex = new ScriptedTool("codex", () => file(PAGE));
    const claude = new ScriptedTool("claude", () => approve);
    const { last } = await run(codex, claude);
    expect(codex.prompts).toHaveLength(1);
    expect(claude.prompts).toHaveLength(1);
    expect(last.status).toBe("done");
  });
});
