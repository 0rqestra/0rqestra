import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type TeamEvent } from "./runner.js";
import { parseAgents } from "./team-service.js";

// An AI tool that keeps failing (a provider error or a crash, as Gemini did in a real run) must not get every task first:
// after its second failure in the run, the tasks go to the other agents first.

const isReview = (p: string) => /<orqestra-review>/.test(p) && /review/i.test(p.slice(0, 400));
const approve = `<orqestra-review>${JSON.stringify({ approved: true, problems: [] })}</orqestra-review>`;

class Tool implements ProviderAdapter {
  work = 0;
  constructor(readonly id: ProviderId, private readonly broken: boolean) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    const review = isReview(request.text);
    if (!review) this.work += 1;
    const file = /deliver[^\n]*?([a-z]+\.html)/i.exec(request.text)?.[1] ?? "index.html";
    const q = new EventQueue<ChatEvent>();
    setTimeout(() => {
      if (this.broken) q.push({ type: "failed", reason: "crashed", message: "The CLI exited with code 1.", text: "" });
      else q.push({ type: "completed", text: review ? approve : `Done.\n<orqestra-file path="${file}">\n<h1>${file}</h1>\n</orqestra-file>`, usage: null, limits: [] });
      q.end();
    }, 5);
    return { events: q, stop: () => { q.push({ type: "cancelled", text: "" }); q.end(); } };
  }
}

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-toolfail-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("an AI tool that keeps failing", () => {
  it("is tried last after its second failure, and the run finishes on the other agent", async () => {
    const plan = parsePlan({ goal: "Pages", tasks: [
      { id: "t1", title: "Home", role: "Builder", goal: "Write a.html.", dependsOn: [], deliverables: ["a.html"] },
      { id: "t2", title: "About", role: "Builder", goal: "Write b.html.", dependsOn: ["t1"], deliverables: ["b.html"] },
      { id: "t3", title: "Contact", role: "Builder", goal: "Write c.html.", dependsOn: ["t2"], deliverables: ["c.html"] },
    ] }, ["Builder", "Code Reviewer"]);
    const agents = parseAgents([
      { id: "g", name: "Gemini builder", role: "Builder", priority: 1, tool: "gemini", model: null, effort: null },
      { id: "c", name: "Claude builder", role: "Builder", priority: 2, tool: "claude", model: null, effort: null },
      { id: "r", name: "Reviewer", role: "Code Reviewer", priority: 1, tool: "codex", model: null, effort: null },
    ]);
    const gemini = new Tool("gemini", true), claude = new Tool("claude", false), codex = new Tool("codex", false);
    const events: TeamEvent[] = [];
    await new TeamRun({ plan, agents, adapters: { gemini, claude, codex }, workspace: dir, cwd: dir, emit: (e) => void events.push(e) }).start();
    const finished = events.find((e) => e.type === "run-finished") as Extract<TeamEvent, { type: "run-finished" }>;
    expect(finished.status).toBe("done");
    // t1 and t2 each tried Gemini once; t3 went to Claude first.
    expect(gemini.work).toBe(2);
    expect(claude.work).toBe(3);
    expect(JSON.stringify(events)).toMatch(/failed 2 times in this run/);
  });
});
