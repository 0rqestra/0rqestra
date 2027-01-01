// A job with more files than one task, or one plan's tasks, can hold: every file is built, reviewed and counted, and the
// run is not done while any is missing its review (plan.ts splitLargeTasks, runner.ts). Scripted fakes only.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-split-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const builder: TeamAgent = { id: "b1", name: "Builder A", role: "Developer", priority: 1, tool: "claude", model: null, effort: null };
const reviewer: TeamAgent = { id: "r1", name: "Reviewer", role: "Code Reviewer", priority: 1, tool: "codex", model: null, effort: null };
// Code, styling and data: the last two need no review by their kind, and get one as parts of a large task.
const names = (n: number) => Array.from({ length: n }, (_, i) => `src/f${String(i).padStart(3, "0")}.${["js", "css", "json"][Math.floor(i / 8) % 3]}`);

class Fake implements ProviderAdapter {
  calls: { review: boolean; text: string }[] = [];
  constructor(readonly id: ProviderId) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    const all = `${request.stable ?? ""}\n${request.text}`;
    const review = all.includes("Review another agent's work");
    this.calls.push({ review, text: request.text });
    const files = /Deliver exactly these files: ([^\n]+)/.exec(request.text)?.[1]?.split(", ").map((x) => x.trim()) ?? [];
    const text = review ? '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>'
      : `Done.\n${files.map((f) => `<orqestra-file path="${f}">\n${f.endsWith(".json") ? "{}" : f.endsWith(".css") ? "a{}" : "export {};"}\n</orqestra-file>`).join("\n")}`;
    const queue = new EventQueue<ChatEvent>();
    setTimeout(() => { queue.push({ type: "completed", text, usage: { inputTokens: 10, outputTokens: 5 }, limits: [] }); queue.end(); }, 1);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

async function run(count: number, more: Partial<ConstructorParameters<typeof TeamRun>[0]> = {}) {
  const claude = new Fake("claude"), codex = new Fake("codex");
  const events: TeamEvent[] = [];
  const plan = parsePlan({ goal: "Large", tasks: [{ id: "t1", title: "All of it", role: "Developer", goal: "Write the files.", dependsOn: [], deliverables: names(count) }] }, ["Developer"]);
  await new TeamRun({ plan, agents: [builder, reviewer], adapters: { claude, codex }, workspace: dir, cwd: dir, mode: "auto", reviewByRisk: true, emit: (e) => void events.push(e), ...more }).start();
  const calls = [...claude.calls, ...codex.calls];
  const finished = events.filter((e) => e.type === "run-finished").at(-1) as Extract<TeamEvent, { type: "run-finished" }>;
  return { plan, events, builds: calls.filter((c) => !c.review), reviews: calls.filter((c) => c.review), finished };
}
const saved = (count: number) => names(count).filter((f) => fs.existsSync(path.join(dir, f)));

describe("a run with more files than a task holds", () => {
  for (const count of [9, 20, 50, 100]) {
    it(`builds, saves and reviews all ${count} files, one build and one review per part`, async () => {
      const parts = Math.ceil(count / 8);
      const { builds, reviews, finished } = await run(count);
      expect(saved(count)).toHaveLength(count);
      expect(builds).toHaveLength(parts);
      expect(reviews).toHaveLength(parts);
      // Each file is shown whole to a review, and no review gets more than one part's files.
      for (const f of names(count)) expect(reviews.filter((r) => r.text.includes(`--- ${f} (new file) ---`))).toHaveLength(1);
      expect(Math.max(...reviews.map((r) => r.text.match(/\(new file\) ---/g)!.length))).toBeLessThanOrEqual(8);
      expect(finished.status).toBe("done");
      expect(finished.verification).toMatchObject({ reviewed: parts, unreviewed: 0 });
    }, 30_000);
  }

  it("says so up front and is not done when the request limit cannot cover it", async () => {
    const { finished } = await run(50, { requestBudget: { mode: "fixed", planned: 6, hardLimit: null } });
    expect(finished.status).not.toBe("done");
    expect(saved(50).length).toBeLessThan(50);
    expect(finished.summary).toContain("50 files in 7 parts need at least 14 agent requests, and the limit is 6");
  });

  it("is not done when a part could not be reviewed", async () => {
    const { finished } = await run(20, { agents: [builder] });
    expect(finished.status).toBe("failed");
    expect(finished.summary).toContain("not reviewed");
  });
});
