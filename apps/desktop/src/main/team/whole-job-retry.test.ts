// Solo mode (runner.ts finalReview): when the one review of the whole job keeps rejecting it, each task names the builder
// and what the reviewer found, and Retry on any of the tasks retries the whole job with those findings. Scripted fakes only.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import type { RunState } from "./checkpoint.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-whole-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const roles = ["Developer", "Tester", "Code Reviewer"];
const t = (id: string, deliverables: string[], dependsOn: string[] = [], role = "Developer") => ({ id, title: id, role, goal: `Build ${id}.`, dependsOn, deliverables });
const builder: TeamAgent = { id: "b1", name: "Builder A", role: "Developer", priority: 1, tool: "claude", model: null, effort: null };
const reviewer: TeamAgent = { id: "r1", name: "Reviewer", role: "Code Reviewer", priority: 1, tool: "codex", model: null, effort: null };

class Fake implements ProviderAdapter {
  calls: { review: boolean; text: string }[] = [];
  approve = false;
  constructor(readonly id: ProviderId) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    const all = `${request.stable ?? ""}\n${request.text}`;
    const review = all.includes("Review another agent's work");
    this.calls.push({ review, text: request.text });
    const files = /Deliver exactly these files: ([^\n]+)/.exec(request.text)?.[1]?.split(", ").map((x) => x.trim()) ?? [];
    const text = review ? (this.approve ? '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>' : '<orqestra-review>{"approved": false, "problems": ["src/server.js books the same day twice."]}</orqestra-review>')
      : `Done.\n${files.map((f) => `<orqestra-file path="${f}">\n${f === "src/server.js" ? 'import "./db.js";\nimport "./format.js";\n' : ""}export const x = ${this.calls.length};\n</orqestra-file>`).join("\n")}`;
    const queue = new EventQueue<ChatEvent>();
    setTimeout(() => { queue.push({ type: "completed", text, usage: { inputTokens: 10, outputTokens: 5 }, limits: [] }); queue.end(); }, 5);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

const plan = () => parsePlan({ goal: "Padel", tasks: [t("db", ["src/db.js"]), t("server", ["src/server.js"], ["db"]), t("format", ["src/format.js"])] }, roles);

async function rejected() {
  const claude = new Fake("claude"), codex = new Fake("codex");
  const events: TeamEvent[] = [];
  const run = new TeamRun({ plan: plan(), agents: [builder, reviewer], adapters: { claude, codex }, workspace: dir, cwd: dir, mode: "solo", reviewByRisk: true, emit: (e) => void events.push(e) });
  await run.start();
  return { run, claude, codex, events };
}
const finished = (events: TeamEvent[]) => events.filter((e) => e.type === "run-finished").at(-1) as Extract<TeamEvent, { type: "run-finished" }>;
const lastStatus = (events: TeamEvent[], id: string) => (events.filter((e) => e.type === "task" && e.taskId === id).at(-1) as Extract<TeamEvent, { type: "task" }>).status;

describe("a whole job the review does not approve", () => {
  it("names the builder on each task, and says after how many reviews", async () => {
    const { events } = await rejected();
    expect(finished(events).status).toBe("failed");
    const failed = events.filter((e) => e.type === "task" && e.status === "failed") as Extract<TeamEvent, { type: "task" }>[];
    expect(failed.map((e) => e.taskId)).toEqual(["db", "server", "format"]);
    for (const e of failed) {
      // Not the reviewer, who held the task last.
      expect(e.agentId).toBe("b1");
      expect(e.reason).toMatchObject({ kind: "review_rejected", title: "Reviewer did not approve the whole job after 3 reviews.", findings: ["src/server.js books the same day twice."], reviewer: "Reviewer", agentId: "b1", agentName: "Builder A" });
    }
  });

  it("Retry on any of its tasks retries the whole job: the findings go to the task they name, and an approval finishes the run", async () => {
    const { run, claude, codex, events } = await rejected();
    codex.approve = true;
    const before = claude.calls.length;
    // db is not the task the finding names: the retry still fixes server.js, and db keeps what it delivered.
    await run.retry("db", [builder, reviewer]);
    const work = claude.calls.slice(before);
    expect(work).toHaveLength(1);
    expect(work[0]!.text).toContain("Deliver exactly these files: src/server.js");
    expect(work[0]!.text).toContain("Reviewer reviewed the whole job and did not approve it:");
    expect(work[0]!.text).toContain("src/server.js books the same day twice.");
    expect(finished(events).status).toBe("done");
    for (const id of ["db", "server", "format"]) expect(lastStatus(events, id)).toBe("done");
  });

  it("a retry that is rejected again fails after one more review, with the findings kept for the next retry", async () => {
    const { run, claude, codex, events } = await rejected();
    const reviews = codex.calls.length;
    await run.retry("server", [builder, reviewer]);
    expect(codex.calls.length - reviews).toBe(1);
    expect(finished(events).status).toBe("failed");
    codex.approve = true;
    const before = claude.calls.length;
    await run.retry("format", [builder, reviewer]);
    expect(claude.calls.slice(before).map((c) => c.text.includes("did not approve it"))).toEqual([true]);
    expect(finished(events).status).toBe("done");
  });

  it("after a restart, a retry of the task still gets what the reviewer asked for", async () => {
    const claude = new Fake("claude"), codex = new Fake("codex");
    const events: TeamEvent[] = [];
    let saved: RunState | null = null;
    const one = () => parsePlan({ goal: "Padel", tasks: [t("page", ["src/page.js"])] }, roles);
    await new TeamRun({ plan: one(), agents: [builder, reviewer], adapters: { claude, codex }, workspace: dir, cwd: dir, mode: "solo", reviewByRisk: true, emit: (e) => void events.push(e), checkpoints: { save: (s) => { saved = s; } } }).start();
    expect(finished(events).status).toBe("failed");
    codex.approve = true;
    const before = claude.calls.length;
    const restored = new TeamRun({ plan: one(), agents: [builder, reviewer], adapters: { claude, codex }, workspace: dir, cwd: dir, mode: "solo", reviewByRisk: true, emit: (e) => void events.push(e), restore: saved! });
    await restored.retry("page", [builder, reviewer]);
    const fixed = claude.calls.slice(before);
    expect(fixed.some((c) => c.text.includes("Reviewer reviewed the whole job and did not approve it:") && c.text.includes("src/server.js books the same day twice."))).toBe(true);
    expect(finished(events).status).toBe("done");
  });

  it("after a restart, Retry on any task of a whole job still retries the whole job", async () => {
    const claude = new Fake("claude"), codex = new Fake("codex");
    const events: TeamEvent[] = [];
    let saved: RunState | null = null;
    // The plan as the service saves it with the run: in solo mode the tasks are chained one after another.
    const first = plan();
    await new TeamRun({ plan: first, agents: [builder, reviewer], adapters: { claude, codex }, workspace: dir, cwd: dir, mode: "solo", reviewByRisk: true, emit: (e) => void events.push(e), checkpoints: { save: (s) => { saved = s; } } }).start();
    expect(finished(events).status).toBe("failed");
    codex.approve = true;
    const before = claude.calls.length;
    const disk = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
    const restored = new TeamRun({ plan: disk(first), agents: [builder, reviewer], adapters: { claude, codex }, workspace: dir, cwd: dir, mode: "solo", reviewByRisk: true, emit: (e) => void events.push(e), restore: disk(saved!) });
    await restored.retry("db", [builder, reviewer]);
    // Only server.js, the file the finding names, is worked on again, with the finding; db and format keep their work.
    const work = claude.calls.slice(before);
    expect(work).toHaveLength(1);
    expect(work[0]!.text).toContain("Deliver exactly these files: src/server.js");
    expect(work[0]!.text).toContain("Reviewer reviewed the whole job and did not approve it:");
    expect(finished(events).status).toBe("done");
    for (const id of ["db", "server", "format"]) expect(lastStatus(events, id)).toBe("done");
    // The requests after the restart are numbered on from the ones before it: the run card keeps entries by number.
    const seqs = events.filter((e) => e.type === "usage").map((e) => (e as Extract<TeamEvent, { type: "usage" }>).entry.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(seqs.length).toBe(claude.calls.length + codex.calls.length);
  });
});
