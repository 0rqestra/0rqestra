import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type RunOptions, type TeamAgent, type TeamEvent } from "./runner.js";

// Philip, 27 December 2026 (the 3D duel with a friend): agents could not start because a teammate's file (match.js) was not
// on this computer, and a file the friend made while the run worked never reached it. In a shared project the run now
// brings in the newest shared files when a task needs one, and the task waits for it (bounded, longer while the
// teammate's run is making it) with a clear reason, instead of being given up. Scripted answers only.

let ws: string;
beforeEach(() => { ws = fs.mkdtempSync(path.join(os.tmpdir(), "orq-teammate-")); });
afterEach(() => { fs.rmSync(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

const APPROVE = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
const isReview = (p: string) => p.includes("Review another agent's work") || p.includes("The whole job");
const file = (name: string, content: string) => `<orqestra-file path="${name}">\n${content}\n</orqestra-file>`;
const agent = (id: string, role: string): TeamAgent => ({ id, name: id, role, priority: 1, tool: "claude", model: null, effort: null });
// The page builds on the teammate's match.js, which no task in this plan writes.
const PLAN = { goal: "3D duel", tasks: [{ id: "t1", title: "Lobby page", role: "Developer", goal: "Deliver index.html that starts a match.", dependsOn: [], deliverables: ["index.html"], handoff: { references: [{ file: "match.js", why: "The friend's match code." }] } }] };
const MATCH = "export function startMatch() { return 1; }";

async function run(more: Partial<RunOptions>, answer: (prompt: string) => string = () => file("index.html", '<script type="module" src="match.js"></script>'), during?: (team: TeamRun, events: TeamEvent[]) => void, plan: unknown = PLAN) {
  const events: TeamEvent[] = [];
  const prompts: string[] = [];
  const claude: ProviderAdapter = {
    id: "claude",
    status: async () => ({ provider: "claude", name: "claude", installed: true, version: "1", signedIn: true, plan: "pro", subscription: true, models: [], limits: [], problem: null }) as ProviderStatus,
    chat: (request: ChatRequest) => {
      const queue = new EventQueue<ChatEvent>();
      const review = isReview(request.text);
      if (!review) prompts.push(request.text);
      setTimeout(() => { queue.push({ type: "completed", text: review ? APPROVE : `Done.\n${answer(request.text)}`, usage: null, limits: [] }); queue.end(); }, 1);
      return { events: queue, stop: () => queue.end() };
    },
  };
  const team = new TeamRun({ plan: parsePlan(plan, ["Developer", "Reviewer"]), agents: [agent("dev", "Developer"), agent("rev", "Reviewer")], adapters: { claude } as never, workspace: ws, cwd: ws, emit: (e) => { events.push(e); during?.(team, events); }, ...more });
  await team.start();
  const finished = events.filter((e): e is Extract<TeamEvent, { type: "run-finished" }> => e.type === "run-finished").at(-1)!;
  const notes = events.filter((e): e is Extract<TeamEvent, { type: "task" }> => e.type === "task" && e.taskId === "t1").map((e) => `${e.status}: ${e.note ?? ""}`);
  return { finished, notes, prompts, status: team.statusOf("t1") };
}

// A teammate's copy that gets match.js on the given call to refresh (the shared copy synced meanwhile).
function teammate(arrivesOnCall: number, coming: (call: number) => boolean = () => false) {
  let calls = 0;
  const kept: string[] = [];
  const shared: NonNullable<RunOptions["sharedFiles"]> = {
    refresh: (keep) => {
      calls += 1;
      if (keep("index.html")) kept.push("index.html");
      if (calls < arrivesOnCall) return [];
      fs.writeFileSync(path.join(ws, "match.js"), MATCH);
      return ["match.js"];
    },
    coming: () => coming(calls),
  };
  return { shared, calls: () => calls, kept };
}

describe("a teammate's file a task needs, in a shared project", () => {
  it("waits for it with a clear reason, brings it in when it arrives, and then does the task", async () => {
    const mate = teammate(3);
    const r = await run({ sharedFiles: mate.shared, fileWait: { maxMs: 5_000, pollMs: 10 } });
    expect(r.notes).toContain("queued: Waiting for match.js from the shared project: it is not on this computer yet.");
    expect(r.status).toBe("done");
    expect(r.finished.status).toBe("done");
    expect(mate.calls()).toBe(3);
    // The run's own files are never replaced by the shared copy.
    expect(mate.kept).toContain("index.html");
  });

  it("is given up with the reason when the file does not arrive in time", async () => {
    const r = await run({ sharedFiles: teammate(Infinity).shared, fileWait: { maxMs: 60, pollMs: 10 } });
    expect(r.status).toBe("blocked");
    expect(r.finished.status).toBe("failed");
    expect(r.notes.at(-1)).toContain("match.js is not in the project folder. It did not reach this computer from the shared project in 0 seconds. If a teammate made it, ask them to apply their changes, then retry.");
  });

  it("keeps waiting past the time limit while the teammate's run is making it", async () => {
    // Their run works for the first 6 looks (together far longer than the limit), then the file arrives.
    const mate = teammate(7, (call) => call < 7);
    const started = Date.now();
    const r = await run({ sharedFiles: mate.shared, fileWait: { maxMs: 15, pollMs: 20 } });
    expect(r.status).toBe("done");
    expect(mate.calls()).toBe(7);
    expect(Date.now() - started).toBeGreaterThan(15);
  });

  it("ends the wait when the person presses Stop", async () => {
    const r = await run({ sharedFiles: teammate(Infinity).shared, fileWait: { maxMs: 60_000, pollMs: 50 } }, undefined, (team, events) => {
      if (events.at(-1)?.type === "task" && (events.at(-1) as { status?: string }).status === "queued") setTimeout(() => team.stop(), 5);
    });
    expect(r.finished.status).toBe("stopped");
    expect(r.status).toBe("stopped");
  });

  it("brings in the newest shared files when an agent asks for a file that is not here", async () => {
    const plan = { goal: "3D duel", tasks: [{ id: "t1", title: "Lobby page", role: "Developer", goal: "Deliver index.html that starts a match.", dependsOn: [], deliverables: ["index.html"] }] };
    const mate = teammate(1);
    const r = await run({ sharedFiles: mate.shared }, (p) => (p.includes(MATCH) ? file("index.html", '<script type="module" src="match.js"></script>') : '<orqestra-need>[{"kind": "file", "ref": "match.js", "why": "the page starts a match"}]</orqestra-need>'), undefined, plan);
    expect(mate.calls()).toBe(1);
    expect(r.prompts.some((p) => p.includes(MATCH))).toBe(true);
    expect(r.status).toBe("done");
  });
});

describe("a solo project", () => {
  it("refuses a mission whose file is not there at once, as before", async () => {
    const r = await run({});
    expect(r.status).toBe("blocked");
    expect(r.notes.at(-1)).toBe("blocked: The mission is not valid: match.js is not in the project folder.");
  });
});
