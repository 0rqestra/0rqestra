import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { IntelligentRouter } from "../intelligent-routing.js";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type TeamEvent } from "./runner.js";
import { parseAgents } from "./team-service.js";

// One task that stops with an error the app did not expect must fail alone: tasks that do not depend on it still run.
// Only the run's limits (requests, cost budget) stop the whole run.

const isReview = (p: string) => /<orqestra-review>/.test(p) && /review/i.test(p.slice(0, 400));
const approve = `<orqestra-review>${JSON.stringify({ approved: true, problems: [] })}</orqestra-review>`;

class Tool implements ProviderAdapter {
  constructor(readonly id: ProviderId) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    const review = isReview(request.text);
    const file = /([a-z]+\.html)/i.exec(request.text)?.[1] ?? "index.html";
    const q = new EventQueue<ChatEvent>();
    setTimeout(() => {
      q.push({ type: "completed", text: review ? approve : `Done.\n<orqestra-file path="${file}">\n<h1>${file}</h1>\n</orqestra-file>`, usage: null, limits: [] });
      q.end();
    }, 5);
    return { events: q, stop: () => { q.push({ type: "cancelled", text: "" }); q.end(); } };
  }
}

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-taskerr-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("a task that stops with an unexpected error", () => {
  it("fails alone, and the tasks that do not depend on it still finish", async () => {
    const plan = parsePlan({ goal: "Pages", tasks: [
      { id: "t1", title: "Broken page", role: "Builder", goal: "Write a.html.", dependsOn: [], deliverables: ["a.html"] },
      { id: "t2", title: "About", role: "Builder", goal: "Write b.html.", dependsOn: [], deliverables: ["b.html"] },
      { id: "t3", title: "Contact", role: "Builder", goal: "Write c.html.", dependsOn: ["t2"], deliverables: ["c.html"] },
    ] }, ["Builder", "Code Reviewer"]);
    const agents = parseAgents([
      { id: "b", name: "Builder", role: "Builder", priority: 1, tool: "claude", model: null, effort: null },
      { id: "r", name: "Reviewer", role: "Code Reviewer", priority: 1, tool: "codex", model: null, effort: null },
    ]);
    // An internal error while choosing the AI for one task (here: the router throws for it).
    const router = { choose: (task: { text: string }) => { if (/Broken/.test(task.text)) throw new Error("internal routing error"); return null; }, record: () => {} } as unknown as IntelligentRouter;
    const events: TeamEvent[] = [];
    await new TeamRun({ plan, agents, adapters: { claude: new Tool("claude"), codex: new Tool("codex") }, pool: ["claude", "codex"], routing: "automatic", router, workspace: dir, cwd: dir, emit: (e) => void events.push(e) }).start();
    const last = new Map<string, string>();
    for (const e of events) if (e.type === "task" ) last.set(e.taskId, e.status);
    expect(last.get("t1")).toBe("failed");
    expect(last.get("t2")).toBe("done");
    expect(last.get("t3")).toBe("done");
  });
});
