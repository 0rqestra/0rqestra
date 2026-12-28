import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { MemoryWorkspace } from "../workspace/memory-workspace.fixture.js";
import { refreshRunFolder } from "../workspace/run-folder.js";
import { WorkspaceSync, WorkspaceSyncController } from "../workspace/workspace-sync.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";

// Work package E of the deep audit (27 December 2026, the 3D duel): two computers in one shared project, from one end
// to the other. Each computer has its own AIs, its own team-run folder and its own copy of the shared files, kept up to
// date by the real sync engine against an in-memory workspace server. Philip's team needs match.js, which the friend's
// team makes. On the way the friend's first AI fails (a provider error) and the shared project is unreachable for a
// while (a sync outage). Scripted answers only: no real AI, no network.

const APPROVE = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
const isReview = (p: string) => p.includes("Review another agent's work") || p.includes("The whole job");
const file = (name: string, content: string) => `<orqestra-file path="${name}">\n${content}\n</orqestra-file>`;
const MATCH = "export function startMatch(players) { return { players, round: 1 }; }";
const ANSWERS: Record<string, string> = {
  "match.js": MATCH,
  "index.html": '<script type="module" src="match.js"></script>\n<script type="module" src="score.js"></script>',
  "score.js": "export const score = { you: 0, friend: 0 };",
};

// One AI: answers its tasks from ANSWERS, approves every review, or fails every request (a provider error).
class Tool implements ProviderAdapter {
  readonly work: string[] = [];
  constructor(readonly id: ProviderId, private readonly broken = false) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    const review = isReview(request.text);
    if (!review) this.work.push(request.text);
    const target = /Deliver ([\w.-]+\.\w+)/.exec(request.text)?.[1] ?? "";
    const q = new EventQueue<ChatEvent>();
    setTimeout(() => {
      if (this.broken) q.push({ type: "failed", reason: "provider_error", message: "Gemini returned an error (500 INTERNAL).", text: "" });
      else q.push({ type: "completed", text: review ? APPROVE : `Done.\n${file(target, ANSWERS[target] ?? "")}`, usage: null, limits: [] });
      q.end();
    }, 2);
    return { events: q, stop: () => { q.push({ type: "cancelled", text: "" }); q.end(); } };
  }
}

let dir: string;
const controllers: WorkspaceSyncController[] = [];
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-two-computers-")); });
afterEach(() => {
  for (const c of controllers.splice(0)) c.stop();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

// One computer in the shared project: its copy of the shared files (synced in the background, as the app does), the
// folder its team works in, and what the app does between them.
function computer(server: MemoryWorkspace, name: string) {
  const root = path.join(dir, name);
  const sync = new WorkspaceSync({ dir: path.join(root, "sync"), backend: server.client(name), settleMs: 0 });
  const phases: string[] = [];
  // The real controller, with its pauses shortened (it waits 5 s to a minute after a failure).
  const controller = new WorkspaceSyncController(sync, { watch: false, pollMs: 10, debounceMs: 0, setTimer: (fn, ms) => setTimeout(fn, Math.min(ms, 15)), onStatus: (s) => { if (phases.at(-1) !== s.phase) phases.push(s.phase); } });
  controllers.push(controller);
  const run = path.join(root, "team-run");
  fs.mkdirSync(run, { recursive: true });
  const at = (base: string, rel: string) => path.join(base, ...rel.split("/"));
  const read = (base: string, rel: string) => (fs.existsSync(at(base, rel)) ? fs.readFileSync(at(base, rel), "utf8") : null);
  return {
    sync, controller, run, phases,
    // Before a start and while a team works (team-ipc.ts bringShared): the newest shared files into the run folder.
    bring: (keep?: (rel: string) => boolean) => refreshRunFolder({ shared: sync.filesDir, run, record: path.join(root, "run-folder.json"), ...(keep ? { during: { keep } } : {}) }),
    // Review changes, Apply (access-service.ts applyRun, tested on its own): the run's files into the shared copy.
    apply: (files: string[]) => {
      for (const f of files) { fs.mkdirSync(path.dirname(at(sync.filesDir, f)), { recursive: true }); fs.copyFileSync(at(run, f), at(sync.filesDir, f)); }
      controller.trigger(0);
    },
    inRun: (rel: string) => read(run, rel),
    shared: (rel: string) => read(sync.filesDir, rel),
  };
}

const until = async (ok: () => boolean, what: string, ms = 5_000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};
const taskEvents = (events: TeamEvent[], id: string) => events.filter((e): e is Extract<TeamEvent, { type: "task" }> => e.type === "task" && e.taskId === id);
const finishedOf = (events: TeamEvent[]) => events.find((e): e is Extract<TeamEvent, { type: "run-finished" }> => e.type === "run-finished");
const agent = (id: string, role: string, tool: ProviderId): TeamAgent => ({ id, name: id, role, priority: 1, tool, model: null, effort: null });

describe("two computers in one shared project (the 3D duel, with fakes)", () => {
  it("Philip's task waits for the friend's file through a provider error and a sync outage, then both teams finish", async () => {
    const server = new MemoryWorkspace();
    const philip = computer(server, "philip");
    const friend = computer(server, "friend");
    philip.controller.start();
    friend.controller.start();

    // Philip's plan: the lobby page builds on the friend's match.js, which no task in it writes; the scoreboard after it.
    const philipAi = { claude: new Tool("claude"), codex: new Tool("codex") };
    const philipEvents: TeamEvent[] = [];
    let friendWorking = true;
    const philipRun = new TeamRun({
      plan: parsePlan({ goal: "3D duel", tasks: [
        { id: "t1", title: "Lobby page", role: "Developer", goal: "Deliver index.html that starts a match.", dependsOn: [], deliverables: ["index.html"], handoff: { references: [{ file: "match.js", why: "The friend's match code." }] } },
        { id: "t2", title: "Scoreboard", role: "Developer", goal: "Deliver score.js with the score of the match.", dependsOn: ["t1"], deliverables: ["score.js"] },
      ] }, ["Developer", "Reviewer"]),
      agents: [agent("dev", "Developer", "claude"), agent("rev", "Reviewer", "codex")],
      adapters: philipAi as never, workspace: philip.run, cwd: philip.run,
      emit: (e) => void philipEvents.push(e),
      // While the friend's run holds match.js (reservations), the wait stays open; after it, at most 4 seconds.
      sharedFiles: { refresh: (keep) => philip.bring(keep), coming: () => friendWorking },
      fileWait: { maxMs: 4_000, pollMs: 10 },
    }).start();
    await until(() => taskEvents(philipEvents, "t1").some((e) => e.status === "queued" && e.note === "Waiting for match.js from the shared project: it is not on this computer yet."), "Philip's task to wait for match.js");

    // The shared project cannot be reached while the friend's team works.
    server.down = true;
    const friendAi = { gemini: new Tool("gemini", true), claude: new Tool("claude"), codex: new Tool("codex") };
    const friendEvents: TeamEvent[] = [];
    await new TeamRun({
      plan: parsePlan({ goal: "3D duel", tasks: [{ id: "t1", title: "Match code", role: "Builder", goal: "Deliver match.js that starts a match.", dependsOn: [], deliverables: ["match.js"] }] }, ["Builder", "Code Reviewer"]),
      agents: [agent("b", "Builder", "gemini"), agent("r", "Code Reviewer", "codex")],
      adapters: friendAi as never, workspace: friend.run, cwd: friend.run, pool: ["gemini", "claude", "codex"],
      emit: (e) => void friendEvents.push(e),
    }).start();
    friendWorking = false;
    // The provider error was not the end: another of the friend's AIs did the task, as its first attempt.
    expect(finishedOf(friendEvents)?.status).toBe("done");
    expect(friendAi.gemini.work.length).toBeGreaterThan(0);
    expect(friendAi.claude.work.some((p) => p.includes("Deliver match.js"))).toBe(true);
    expect(taskEvents(friendEvents, "t1").filter((e) => e.status === "done").map((e) => e.attempt)).toEqual([1]);
    expect(friend.inRun("match.js")).toBe(MATCH);

    // The friend applies the file while the project is unreachable: it stays on their computer, and Philip still waits.
    friend.apply(["match.js"]);
    await until(() => friend.phases.includes("host_unavailable") && philip.phases.includes("host_unavailable"), "both computers to see the outage");
    expect(server.files.has("match.js")).toBe(false);
    expect(taskEvents(philipEvents, "t1").at(-1)?.status).toBe("queued");
    expect(philip.inRun("match.js")).toBeNull();

    // The project is back: the change goes up, comes down to Philip, into his run, and his tasks run in order.
    server.down = false;
    await philipRun;
    expect(server.files.get("match.js")?.by).toBe("friend");
    expect(philip.shared("match.js")).toBe(MATCH);
    expect(philip.inRun("match.js")).toBe(MATCH);
    expect(finishedOf(philipEvents)?.status).toBe("done");
    expect(philipAi.claude.work.find((p) => p.includes("Deliver index.html"))).toContain(MATCH);
    // The scoreboard waits for the lobby page: it starts once the page is delivered (its review may still run).
    const t1Delivered = philipEvents.indexOf(taskEvents(philipEvents, "t1").find((e) => e.status === "reviewing")!);
    const t2Started = philipEvents.indexOf(taskEvents(philipEvents, "t2").find((e) => e.status === "working")!);
    expect(t1Delivered).toBeGreaterThan(-1);
    expect(t2Started).toBeGreaterThan(t1Delivered);
    expect(taskEvents(philipEvents, "t2").filter((e) => e.status === "done")).toHaveLength(1);
    expect(philip.phases.at(-1)).toBe("idle");

    // And back the other way: Philip applies his files, and the friend's next start brings them in beside match.js.
    philip.apply(["index.html", "score.js"]);
    await until(() => friend.shared("index.html") !== null && friend.shared("score.js") !== null, "Philip's files to reach the friend");
    expect(friend.bring().sort()).toEqual(["index.html", "score.js"]);
    expect(friend.inRun("index.html")).toBe(ANSWERS["index.html"]);
    expect(friend.inRun("match.js")).toBe(MATCH);
  }, 20_000);

  it("gives up with the reason, and nothing half-copied, when the outage outlasts the wait", async () => {
    const server = new MemoryWorkspace();
    const philip = computer(server, "philip");
    philip.controller.start();
    server.down = true;
    const events: TeamEvent[] = [];
    await new TeamRun({
      plan: parsePlan({ goal: "3D duel", tasks: [{ id: "t1", title: "Lobby page", role: "Developer", goal: "Deliver index.html that starts a match.", dependsOn: [], deliverables: ["index.html"], handoff: { references: [{ file: "match.js", why: "The friend's match code." }] } }] }, ["Developer", "Reviewer"]),
      agents: [agent("dev", "Developer", "claude"), agent("rev", "Reviewer", "codex")],
      adapters: { claude: new Tool("claude"), codex: new Tool("codex") } as never, workspace: philip.run, cwd: philip.run,
      emit: (e) => void events.push(e),
      sharedFiles: { refresh: (keep) => philip.bring(keep), coming: () => false },
      fileWait: { maxMs: 80, pollMs: 10 },
    }).start();
    expect(finishedOf(events)?.status).toBe("failed");
    expect(taskEvents(events, "t1").at(-1)?.status).toBe("blocked");
    expect(taskEvents(events, "t1").at(-1)?.note).toContain("match.js is not in the project folder. It did not reach this computer from the shared project");
    expect(philip.phases).toContain("host_unavailable");
    expect(fs.readdirSync(philip.run).filter((f) => f.endsWith(".orqestra-tmp"))).toEqual([]);
  }, 20_000);
});
