// Release acceptance (issue #111), with scripted fakes only: no network, no keys, no paid calls. A padel booking
// site is built by two builders on different tools at the same time, each part is reviewed by another tool, a
// rejected part is fixed, a part that cannot be finished is never reported as done, the window re-plans the missing
// part within the same chain, and Pause and Stop hold.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";
// The window's own bookkeeping: the same code turns the run's events into the card and decides on a re-plan.
// @ts-expect-error The window's code is plain JavaScript.
import { applyTeamEvent, autoRecovery, newTeamRun } from "../../ui/live-chat.mjs";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-padel-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

class Scripted implements ProviderAdapter {
  prompts: string[] = [];
  live = 0;
  maxLive = 0;
  constructor(readonly id: ProviderId, private readonly answer: (prompt: string, n: number) => string | "hang", private readonly ms = 15) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    this.prompts.push(request.text);
    const n = this.prompts.length;
    const queue = new EventQueue<ChatEvent>();
    const text = this.answer(request.text, n);
    this.live += 1;
    this.maxLive = Math.max(this.maxLive, this.live);
    const done = () => { this.live -= 1; };
    if (text !== "hang") setTimeout(() => { done(); queue.push({ type: "completed", text, usage: { inputTokens: 10, outputTokens: 5 }, limits: [] }); queue.end(); }, this.ms);
    return { events: queue, stop: () => { done(); queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

const roles = ["Planner", "Builder", "Code Reviewer"];
const padel = parsePlan({
  goal: "En bokningssida för padelbanor",
  tasks: [
    { id: "page", title: "Bokningssida", role: "Builder", goal: "Sidan med banor och tider", dependsOn: [], deliverables: ["index.html"] },
    { id: "logic", title: "Bokningslogik", role: "Builder", goal: "Boka och avboka en tid", dependsOn: [], deliverables: ["booking.js"] },
    { id: "docs", title: "Instruktioner", role: "Builder", goal: "Hur man bokar", dependsOn: ["page", "logic"], deliverables: ["README.md"] },
  ],
}, roles);

const codexBuilder: TeamAgent = { id: "b1", name: "Builder A", role: "Builder", priority: 1, tool: "codex", model: null, effort: null };
const claudeBuilder: TeamAgent = { id: "b2", name: "Builder B", role: "Builder", priority: 1, tool: "claude", model: null, effort: null };
const reviewer: TeamAgent = { id: "r1", name: "Reviewer", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null };

const file = (p: string, c: string) => `Klart.\n<orqestra-file path="${p}">\n${c}\n</orqestra-file>`;
const approve = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
const reject = (why: string) => `<orqestra-review>{"approved": false, "problems": ["${why}"]}</orqestra-review>`;
const isReview = (p: string) => p.includes("Review another agent's work");
// The page loads the booking logic, so the product uses every file the team made (runner.ts connect) and "done" is earned.
const PAGE = '<h1>Padel</h1>\n<script type="module" src="booking.js"></script>';
const deliver = (p: string) => p.includes("Deliver exactly these files: index.html") ? file("index.html", PAGE)
  : p.includes("Deliver exactly these files: booking.js") ? file("booking.js", "export const book = (slot) => ({ ...slot, booked: true });")
  : file("README.md", "# Boka en bana");

async function runTeam(plan: typeof padel, codex: Scripted, claude: Scripted, control?: (team: TeamRun, events: TeamEvent[]) => Promise<void>) {
  const events: TeamEvent[] = [];
  const team = new TeamRun({ plan, agents: [codexBuilder, claudeBuilder, reviewer], adapters: { codex, claude }, workspace: dir, cwd: dir, emit: (e) => void events.push(e) });
  const done = team.start();
  if (control) await control(team, events);
  await done;
  // The window's card, built from the same events.
  let card = newTeamRun("run-1", plan, 0);
  for (const e of events) card = applyTeamEvent(card, e, 1);
  return { events, card, finished: events.at(-1) as Extract<TeamEvent, { type: "run-finished" }> };
}

describe("padel acceptance (fakes)", () => {
  it("builds the site with two AIs at once, reviews each part with the other tool, and finishes verified", async () => {
    const builderAnswer = (p: string) => (isReview(p) ? approve : deliver(p));
    const codex = new Scripted("codex", builderAnswer, 30);
    const claude = new Scripted("claude", builderAnswer, 30);
    const { events, card, finished } = await runTeam(padel, codex, claude);
    expect(finished.status).toBe("done");
    expect(fs.readFileSync(path.join(dir, "booking.js"), "utf8")).toContain("booked: true");
    expect(fs.existsSync(path.join(dir, "README.md"))).toBe(true);
    // The two independent parts ran at the same time, on different tools.
    const working = events.filter((e) => e.type === "task" && e.status === "working").map((e) => (e as { taskId: string }).taskId);
    expect(working.slice(0, 2).sort()).toEqual(["logic", "page"]);
    expect(codex.prompts.some((p) => !isReview(p))).toBe(true);
    expect(claude.prompts.some((p) => !isReview(p))).toBe(true);
    // Every part was reviewed, and the window has nothing left to re-plan.
    expect(card.tasks.every((t: { status: string }) => t.status === "done")).toBe(true);
    expect(autoRecovery(card)).toMatchObject({ replan: false, why: "done" });
  });

  it("sends a rejected part back, fixes it, and only then calls it done", async () => {
    let logicReviews = 0;
    const answer = (p: string) => {
      // The fix changes booking.js (an answer that resends the rejected version is caught before review).
      if (!isReview(p)) return p.includes("Fix these problems:\n- Avbokning saknas") ? file("booking.js", "export const book = (slot) => ({ ...slot, booked: true });\nexport const cancel = (slot) => ({ ...slot, booked: false });") : deliver(p);
      if (p.includes("Bokningslogik")) { logicReviews += 1; return logicReviews === 1 ? reject("Avbokning saknas") : approve; }
      return approve;
    };
    const codex = new Scripted("codex", answer), claude = new Scripted("claude", answer);
    const { finished } = await runTeam(padel, codex, claude);
    expect([...codex.prompts, ...claude.prompts].some((p) => p.includes("Fix these problems:\n- Avbokning saknas"))).toBe(true);
    expect(finished.status).toBe("done");
    expect(logicReviews).toBeGreaterThanOrEqual(2);
  });

  it("never reports a part it could not finish as done, and the window re-plans just that part within the chain", async () => {
    const answer = (p: string) => (isReview(p) ? (p.includes("Bokningslogik") ? reject("Dubbelbokning är möjlig") : approve) : deliver(p));
    const first = await runTeam(padel, new Scripted("codex", answer), new Scripted("claude", answer));
    expect(first.finished.status).toBe("failed");
    expect(first.card.tasks.find((t: { id: string }) => t.id === "logic").status).toBe("failed");
    expect(first.card.tasks.find((t: { id: string }) => t.id === "docs").status).toBe("blocked");
    expect(first.finished.summary).not.toMatch(/^All /);
    const next = autoRecovery(first.card);
    expect(next.replan).toBe(true);
    expect(next.requirements.map((r: { title: string }) => r.title)).toContain("Bokningslogik");
    expect(next.chain).toMatchObject({ replans: 1 });
    // The re-plan (here written by hand, as the Planner would) builds only what is missing, and is reviewed again.
    const fixed = parsePlan({ goal: padel.goal, tasks: [
      { id: "logic2", title: "Bokningslogik", role: "Builder", goal: "Boka och avboka utan dubbelbokning", dependsOn: [], deliverables: ["booking.js"] },
      { id: "docs2", title: "Instruktioner", role: "Builder", goal: "Hur man bokar", dependsOn: ["logic2"], deliverables: ["README.md"] },
    ] }, roles);
    const good = (p: string) => (isReview(p) ? approve : deliver(p));
    const second = await runTeam(fixed, new Scripted("codex", good), new Scripted("claude", good));
    expect(second.finished.status).toBe("done");
    expect(fs.readFileSync(path.join(dir, "index.html"), "utf8")).toBe(PAGE);
  });

  it("starts nothing new while paused, continues on Resume, and Stop ends it without success", async () => {
    const answer = (p: string) => (isReview(p) ? approve : deliver(p));
    const codex = new Scripted("codex", answer, 40), claude = new Scripted("claude", answer, 40);
    const { finished } = await runTeam(padel, codex, claude, async (team) => {
      await new Promise((r) => setTimeout(r, 5));
      expect(team.pause()).toBe(true);
      const before = codex.prompts.length + claude.prompts.length;
      await new Promise((r) => setTimeout(r, 150));
      expect(codex.prompts.length + claude.prompts.length).toBe(before);
      expect(team.resume()).toBe(true);
    });
    expect(finished.status).toBe("done");

    const hang = new Scripted("codex", () => "hang"), hang2 = new Scripted("claude", () => "hang");
    const stopped = await runTeam(padel, hang, hang2, async (team) => {
      await new Promise((r) => setTimeout(r, 20));
      team.stop();
    });
    expect(stopped.finished.status).toBe("stopped");
    expect(autoRecovery(stopped.card)).toMatchObject({ replan: false, why: "stopped" });
  });
});

// Reviews don't block the next task (engine speed-up, fix 1): a dependent starts on the delivered files while the
// review runs, a rejected and fixed part makes the dependents that used the old version re-check, and the run only
// finishes when every review is settled.
class Timed implements ProviderAdapter {
  prompts: { text: string; at: number }[] = [];
  constructor(readonly id: ProviderId, private readonly answer: (prompt: string) => string, private readonly ms: (prompt: string) => number) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    this.prompts.push({ text: request.text, at: Date.now() });
    const queue = new EventQueue<ChatEvent>();
    const text = this.answer(request.text);
    setTimeout(() => { queue.push({ type: "completed", text, usage: { inputTokens: 10, outputTokens: 5 }, limits: [] }); queue.end(); }, this.ms(request.text));
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

describe("reviews don't block the next task (fakes)", () => {
  const chain = parsePlan({ goal: "En bokningssida för padelbanor", tasks: [
    { id: "logic", title: "Bokningslogik", role: "Builder", goal: "Boka och avboka en tid", dependsOn: [], deliverables: ["booking.js"] },
    { id: "docs", title: "Instruktioner", role: "Builder", goal: "Hur man bokar", dependsOn: ["logic"], deliverables: ["README.md"] },
  ] }, roles);
  const slowReview = (p: string) => (isReview(p) ? 200 : 20);
  const times = (events: { e: TeamEvent; at: number }[], pick: (e: TeamEvent) => boolean) => events.filter((x) => pick(x.e)).map((x) => x.at);

  async function runTimed(codex: Timed, claude: Timed) {
    const events: { e: TeamEvent; at: number }[] = [];
    const team = new TeamRun({ plan: chain, agents: [codexBuilder, claudeBuilder, reviewer], adapters: { codex, claude }, workspace: dir, cwd: dir, emit: (e) => void events.push({ e, at: Date.now() }) });
    await team.start();
    let card = newTeamRun("run-1", chain, 0);
    for (const x of events) card = applyTeamEvent(card, x.e, 1);
    return { events, card, finished: events.at(-1)!.e as Extract<TeamEvent, { type: "run-finished" }> };
  }

  it("starts a dependent on the delivered files before the dependency's review finishes, and is done only after it", async () => {
    const answer = (p: string) => (isReview(p) ? approve : deliver(p));
    const { events, finished, card } = await runTimed(new Timed("codex", answer, slowReview), new Timed("claude", answer, slowReview));
    const docsStarted = times(events, (e) => e.type === "task" && e.taskId === "docs" && e.status === "working")[0]!;
    const logicReviewed = times(events, (e) => e.type === "review" && e.taskId === "logic")[0]!;
    expect(docsStarted).toBeLessThan(logicReviewed);
    // While its review ran, logic was shown as delivered with the review pending, never as done.
    const pending = events.find((x) => x.e.type === "task" && x.e.taskId === "logic" && x.e.status === "reviewing" && /review pending/.test(x.e.note ?? ""));
    expect(pending).toBeTruthy();
    const logicDone = times(events, (e) => e.type === "task" && e.taskId === "logic" && e.status === "done")[0]!;
    expect(logicDone).toBeGreaterThanOrEqual(logicReviewed);
    expect(finished.status).toBe("done");
    expect(card.tasks.every((t: { status: string }) => t.status === "done")).toBe(true);
  });

  it("tells a dependent that used the old version what the fix changed, re-checks it, and finishes only when every review is settled", async () => {
    let logicReviews = 0;
    const answer = (p: string) => {
      if (isReview(p)) {
        if (p.includes("Deliver exactly these files: booking.js") || p.includes("--- booking.js") && p.includes("Bokningslogik") && !p.includes("README.md")) { logicReviews += 1; return logicReviews === 1 ? reject("Avbokning saknas") : approve; }
        return approve;
      }
      if (p.includes("Deliver exactly these files: booking.js")) return p.includes("Fix these problems") ? file("booking.js", "export const book = (s) => ({ ...s, booked: true }); export const cancel = (s) => ({ ...s, booked: false });") : file("booking.js", "export const book = (s) => ({ ...s, booked: true });");
      return file("README.md", "# Boka en bana");
    };
    const codex = new Timed("codex", answer, slowReview), claude = new Timed("claude", answer, slowReview);
    const { events, finished } = await runTimed(codex, claude);
    expect(logicReviews).toBe(2);
    // docs started on the first version, while logic's first review was still running.
    const docsStarted = times(events, (e) => e.type === "task" && e.taskId === "docs" && e.status === "working")[0]!;
    const firstLogicReview = times(events, (e) => e.type === "review" && e.taskId === "logic")[0]!;
    expect(docsStarted).toBeLessThan(firstLogicReview);
    // It was told what changed and why, and checked its work against the fix.
    const notice = events.find((x) => x.e.type === "share" && x.e.share.to.includes("docs"));
    expect(notice).toBeTruthy();
    const recheck = [...codex.prompts, ...claude.prompts].find((p) => !isReview(p.text) && p.text.includes("changed booking.js after you used it"));
    expect(recheck?.text).toContain("Avbokning saknas");
    // Nothing to change in the README, so it kept its approval without another review.
    expect(events.some((x) => x.e.type === "task" && x.e.taskId === "docs" && /nothing to change/.test(x.e.note ?? ""))).toBe(true);
    // The run finished after the last review, and logic was never reported done on the rejected version.
    const lastReview = Math.max(...times(events, (e) => e.type === "review"));
    expect(times(events, (e) => e.type === "run-finished")[0]!).toBeGreaterThanOrEqual(lastReview);
    const logicStatuses = events.filter((x) => x.e.type === "task" && x.e.taskId === "logic").map((x) => (x.e as { status: string }).status);
    expect(logicStatuses.indexOf("done")).toBeGreaterThan(logicStatuses.lastIndexOf("working"));
    expect(finished.status).toBe("done");
  });

  // logic -> docs -> guide, every review slow enough that a dependent could start next to it.
  const deep = parsePlan({ goal: "En bokningssida för padelbanor", tasks: [
    { id: "logic", title: "Bokningslogik", role: "Builder", goal: "Boka och avboka en tid", dependsOn: [], deliverables: ["booking.js"] },
    { id: "docs", title: "Instruktioner", role: "Builder", goal: "Hur man bokar", dependsOn: ["logic"], deliverables: ["README.md"] },
    { id: "guide", title: "Guide", role: "Builder", goal: "En längre guide", dependsOn: ["docs"], deliverables: ["GUIDE.md"] },
  ] }, roles);
  const builds = (p: string, name: string) => !isReview(p) && p.includes(`Deliver exactly these files: ${name}`);
  async function runDeep(logicApprovedAt: number) {
    const events: TeamEvent[] = [];
    let version = 0, reviews = 0;
    const answer = (p: string) => {
      if (isReview(p)) return p.includes("HANDOFF for task logic") ? (++reviews >= logicApprovedAt ? approve : reject("Avbokning saknas")) : approve;
      if (builds(p, "booking.js")) return file("booking.js", `export const version = ${++version};`);
      return file(builds(p, "GUIDE.md") ? "GUIDE.md" : "README.md", "# Boka en bana");
    };
    const codex = new Timed("codex", answer, slowReview), claude = new Timed("claude", answer, slowReview);
    const team = new TeamRun({ plan: structuredClone(deep), agents: [codexBuilder, claudeBuilder, reviewer, { ...reviewer, id: "r2", name: "Reviewer 2" }], adapters: { codex, claude }, workspace: dir, cwd: dir, emit: (e) => void events.push(e) });
    await team.start();
    const at = (id: string, status: string) => events.flatMap((e, i) => (e.type === "task" && e.taskId === id && e.status === status ? [i] : []));
    const rejectedAt = events.findIndex((e) => e.type === "review" && e.taskId === "logic");
    return { events, at, rejectedAt, prompts: [...codex.prompts, ...claude.prompts].map((p) => p.text), finished: events.at(-1) as Extract<TeamEvent, { type: "run-finished" }> };
  }

  it("after a rejection, starts nothing that builds on the work, directly or through others, until a review approves it", async () => {
    const r = await runDeep(3);
    expect(r.finished.status).toBe("done");
    const approvedAt = r.at("logic", "done")[0]!;
    expect(r.rejectedAt).toBeGreaterThan(-1);
    // The early start on the version under its first review is kept.
    expect(r.at("docs", "working")[0]!).toBeLessThan(r.rejectedAt);
    // Two more versions of logic were written and reviewed; no dependent started in between.
    for (const id of ["docs", "guide"]) expect(r.at(id, "working").filter((i) => i > r.rejectedAt && i < approvedAt)).toEqual([]);
    // docs checks its work against the approved version, once, and says while it waits which task it waits for.
    expect(r.prompts.filter((p) => builds(p, "README.md"))).toHaveLength(2);
    expect(r.events.filter((e) => e.type === "task" && e.taskId === "docs" && /rejected "Bokningslogik"/.test(e.note ?? ""))).toHaveLength(1);
  });

  it("spends no more requests on dependents when the work they need never passes review, and blocks them", async () => {
    const r = await runDeep(Number.POSITIVE_INFINITY);
    expect(r.finished.status).toBe("failed");
    expect(r.at("logic", "failed")).toHaveLength(1);
    for (const id of ["docs", "guide"]) {
      expect(r.at(id, "working").filter((i) => i > r.rejectedAt)).toEqual([]);
      const last = r.events.filter((e) => e.type === "task" && e.taskId === id).at(-1);
      expect(last).toMatchObject({ status: "blocked", reason: { kind: "dependency" } });
    }
  });

  it("starts no dependent while paused, even when its dependency is delivered and under review", async () => {
    const answer = (p: string) => (isReview(p) ? approve : deliver(p));
    const codex = new Timed("codex", answer, slowReview), claude = new Timed("claude", answer, slowReview);
    const events: TeamEvent[] = [];
    const team = new TeamRun({ plan: chain, agents: [codexBuilder, claudeBuilder, reviewer], adapters: { codex, claude }, workspace: dir, cwd: dir, emit: (e) => {
      events.push(e);
      if (e.type === "files" && e.taskId === "logic") team.pause();
    } });
    const done = team.start();
    await new Promise((r) => setTimeout(r, 400));
    const docsPrompts = () => [...codex.prompts, ...claude.prompts].filter((p) => !isReview(p.text) && p.text.includes("Deliver exactly these files: README.md")).length;
    expect(docsPrompts()).toBe(0);
    team.resume();
    await done;
    expect(docsPrompts()).toBe(1);
    expect((events.at(-1) as { status: string }).status).toBe("done");
  });
});

describe("the engine keeps tasks that call each other apart (fakes)", () => {
  // The plan runs the server next to the booking logic it calls (benchmark quality run, B-3); the engine waits.
  const sideBySide = parsePlan({ goal: "En bokningssida för padelbanor", tasks: [
    { id: "logic", title: "Bokningslogik", role: "Builder", goal: "Boka och avboka en tid", dependsOn: [], deliverables: ["booking.js"] },
    { id: "page", title: "Bokningssida", role: "Builder", goal: "Sidan som anropar book() i booking.js", dependsOn: [], deliverables: ["index.html"] },
  ] }, roles);

  it("starts the caller only after the code it calls is delivered, and logs why", async () => {
    const answer = (p: string) => (isReview(p) ? approve : deliver(p));
    const { events, finished } = await runTeam(sideBySide, new Scripted("codex", answer), new Scripted("claude", answer));
    expect(events).toContainEqual(expect.objectContaining({ type: "dependency-added", taskId: "page", dependsOn: "logic", file: "booking.js" }));
    const at = (id: string, status: string) => events.findIndex((e) => e.type === "task" && e.taskId === id && e.status === status);
    expect(at("page", "working")).toBeGreaterThan(at("logic", "reviewing"));
    expect(finished.status).toBe("done");
  });

  it("a task that asks for a file another unfinished task writes waits for it and gets the file, instead of being asked again", async () => {
    // Both start at once (the plan names no file); the page then asks for booking.js while logic is still being written.
    const plan = parsePlan({ goal: "En bokningssida för padelbanor", tasks: [
      { id: "logic", title: "Bokningslogik", role: "Builder", goal: "Boka och avboka en tid", dependsOn: [], deliverables: ["booking.js"] },
      { id: "page", title: "Bokningssida", role: "Builder", goal: "Sidan med banor och tider", dependsOn: [], deliverables: ["index.html"] },
    ] }, roles);
    let pageAsks = 0;
    const answer = (p: string) => {
      if (isReview(p)) return approve;
      if (p.includes("Deliver exactly these files: index.html") && !p.includes("export const book")) {
        pageAsks += 1;
        return '<orqestra-need>[{"kind": "file", "ref": "booking.js", "why": "the page calls it"}]</orqestra-need>';
      }
      return deliver(p);
    };
    const { events, finished } = await runTeam(plan, new Scripted("codex", answer, 250), new Scripted("claude", answer, 20));
    expect(pageAsks).toBe(1);
    expect(events).toContainEqual(expect.objectContaining({ type: "dependency-added", taskId: "page", dependsOn: "logic", file: "booking.js", reason: expect.stringMatching(/asked for booking.js during the run/) }));
    expect(events.some((e) => e.type === "task" && e.taskId === "page" && e.status === "waiting" && /Waiting for task logic, which writes booking.js/.test(e.note ?? ""))).toBe(true);
    expect(finished.status).toBe("done");
  });
});

describe("authors check their own work before review (fakes)", () => {
  const one = parsePlan({ goal: "En bokningssida för padelbanor", tasks: [
    { id: "logic", title: "Bokningslogik", role: "Builder", goal: "Boka och avboka en tid", dependsOn: [], deliverables: ["src/booking.ts"] },
  ] }, roles);
  const ts = (p: string) => p.includes("Deliver exactly these files: src/booking.ts")
    ? file("src/booking.ts", p.includes("TS2322") ? "export const book = (slot: { id: number }) => ({ ...slot, booked: true });" : "export const book = (slot) => slot.missing;")
    : file("README.md", "# x");
  const setup = () => fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "p", scripts: { test: "node --test" } }));

  it("sends a failing type check back to its author, fixes it, and only then asks the reviewer, with the result as evidence", async () => {
    setup();
    fs.writeFileSync(path.join(dir, "tsconfig.json"), "{}");
    const ran: string[] = [];
    const checks = { mode: "local" as const, async run(id: "install" | "typecheck" | "test", ws: string) {
      ran.push(id);
      const bad = id === "typecheck" && /slot\.missing/.test(fs.readFileSync(path.join(ws, "src/booking.ts"), "utf8"));
      return { id, ok: !bad, code: bad ? 2 : 0, output: bad ? "src/booking.ts(1,40): error TS2322: Property 'missing' does not exist." : "", ms: 1, note: bad ? "typecheck: 1 error" : id === "typecheck" ? "typecheck clean" : "packages installed" };
    } };
    const answer = (p: string) => (isReview(p) ? approve : ts(p));
    const claude = new Scripted("claude", answer);
    const codex = new Scripted("codex", answer);
    const events: TeamEvent[] = [];
    const team = new TeamRun({ plan: one, agents: [codexBuilder, claudeBuilder, reviewer], adapters: { codex, claude }, workspace: dir, cwd: dir, checks, emit: (e) => void events.push(e) });
    await team.start();
    const prompts = [...codex.prompts, ...claude.prompts];
    const reviews = prompts.filter(isReview);
    // The author saw the type error and fixed it before any review.
    expect(prompts.filter((p) => !isReview(p) && p.includes("TS2322"))).toHaveLength(1);
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toContain("The app ran the project's checks on this version (on this computer): typecheck clean");
    // The author's type check twice (failed, then clean), and the engine's own test check at the end on the same runner.
    expect(ran).toEqual(["install", "typecheck", "typecheck", "test"]);
    expect(events.some((e) => e.type === "task" && e.taskId === "logic" && e.status === "working" && /Fixing before review: typecheck: 1 error/.test(e.note ?? ""))).toBe(true);
    expect((events.at(-1) as { status: string }).status).toBe("done");
  });

  // Seen in a live run (30 December 2026): a red test another task had written made every task that writes tests fail,
  // although each of their own files was right.
  const sums = parsePlan({ goal: "Ett litet bibliotek", tasks: [
    { id: "abs", title: "Absolutbelopp", role: "Builder", goal: "Absolutbeloppet av ett tal", dependsOn: [], deliverables: ["lib/abs.js", "test/abs.test.js"] },
  ] }, roles);
  const sumFiles = (test: string) => `${file("lib/abs.js", "export const abs = Math.abs;")}\n${file("test/abs.test.js", test)}`;
  const runSums = async (failing: { file: string; times: number }, test: (prompt: string) => string) => {
    setup();
    let runs = 0;
    const checks = { mode: "local" as const, async run(id: "install" | "typecheck" | "test") {
      const bad = id === "test" && (runs += 1) <= failing.times;
      return { id, ok: !bad, code: bad ? 1 : 0, output: bad ? `not ok 1 - fails\n  location: '/work/app/${failing.file}:24:10'` : "", ms: 1, note: bad ? "test: 1 test failed" : `${id} passed` };
    } };
    const answer = (p: string) => (isReview(p) ? approve : sumFiles(test(p)));
    const claude = new Scripted("claude", answer);
    const codex = new Scripted("codex", answer);
    const events: TeamEvent[] = [];
    await new TeamRun({ plan: sums, agents: [codexBuilder, claudeBuilder, reviewer], adapters: { codex, claude }, workspace: dir, cwd: dir, checks, emit: (e) => void events.push(e) }).start();
    const prompts = [...codex.prompts, ...claude.prompts];
    const status = events.filter((e) => e.type === "task").at(-1) as { status: string };
    return { events, authors: prompts.filter((p) => !isReview(p)), reviews: prompts.filter(isReview), task: status.status, run: (events.at(-1) as { status: string }).status };
  };

  it("lets an author who stands by the files go on to review when the failing test is not theirs to fix", async () => {
    // Red at both of the author's own checks, as while another task's part is not written yet, and green at the end of
    // the run; the answer never changes.
    const r = await runSums({ file: "test/modulo.test.js", times: 2 }, () => "// the same");
    expect(r.authors).toHaveLength(2);
    expect(r.authors[1]).toContain("send your files back unchanged");
    expect(r.reviews).toHaveLength(1);
    expect(r.reviews[0]).toContain("test: 1 test failed");
    expect([r.task, r.run]).toEqual(["done", "done"]);
    expect(r.events.some((e) => e.type === "task" && e.status === "failed")).toBe(false);
  });

  // Someone else's change can put a type error in the author's files between the two attempts.
  it("still sends back a type error in the author's own files when it stands by them for the tests", async () => {
    setup();
    fs.writeFileSync(path.join(dir, "tsconfig.json"), "{}");
    const runs = { test: 0, typecheck: 0 };
    const checks = { mode: "local" as const, async run(id: "install" | "typecheck" | "test") {
      const n = id === "install" ? 0 : (runs[id] += 1);
      const output = id === "test" && n === 1 ? "not ok 1 - fails\n  location: '/work/app/test/abs.test.js:24:10'" : id === "typecheck" && n === 2 ? "lib/abs.js(1,14): error TS2322: broken." : "";
      return { id, ok: !output, code: output ? 1 : 0, output, ms: 1, note: output ? `${id}: 1 error` : `${id} passed` };
    } };
    const answer = (p: string) => (isReview(p) ? approve : sumFiles(p.includes("TS2322") ? "// fixed" : "// first"));
    const claude = new Scripted("claude", answer);
    const codex = new Scripted("codex", answer);
    const events: TeamEvent[] = [];
    await new TeamRun({ plan: sums, agents: [codexBuilder, claudeBuilder, reviewer], adapters: { codex, claude }, workspace: dir, cwd: dir, checks, emit: (e) => void events.push(e) }).start();
    const authors = [...codex.prompts, ...claude.prompts].filter((p) => !isReview(p));
    expect(authors).toHaveLength(3);
    expect(authors.some((p) => p.includes("TS2322"))).toBe(true);
    expect((events.at(-1) as { status: string }).status).toBe("done");
  });

  it("still sends an author back when its own test fails", async () => {
    const r = await runSums({ file: "test/abs.test.js", times: 1 }, (p) => (p.includes("checks fail on your files") ? "// fixed" : "// first"));
    expect(r.authors).toHaveLength(2);
    expect(r.run).toBe("done");
  });

  it("shows the reviewer the whole delivery after a fix before review, not only the fix", async () => {
    // Long enough that only the changed lines of it would be shown.
    const long = (last: string) => ["// DELIVERED-FIRST", ...Array.from({ length: 120 }, (_, i) => `export const v${i} = ${i};`), last].join("\n");
    const r = await runSums({ file: "test/abs.test.js", times: 1 }, (p) => long(p.includes("checks fail on your files") ? "// fixed" : "// broken"));
    expect(r.authors).toHaveLength(2);
    expect(r.reviews[0]).toContain("DELIVERED-FIRST");
    expect(r.reviews[0]).toContain("// fixed");
  });

  it("runs nothing without checks (no Docker, local checks off), as before", async () => {
    setup();
    const answer = (p: string) => (isReview(p) ? approve : ts(p));
    const { events, finished } = await runTeam(one, new Scripted("codex", answer), new Scripted("claude", answer));
    expect(events.some((e) => e.type === "check")).toBe(false);
    expect(finished.status).toBe("done");
  });
});
