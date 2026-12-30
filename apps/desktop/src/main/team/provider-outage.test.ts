import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { MAX_TECHNICAL_SWITCHES, TeamRun, type TeamEvent } from "./runner.js";
import { parseAgents } from "./team-service.js";

// Philip's run on 27 December: Gemini failed one task with a provider error, and the run ended "Not finished: 1 of 4
// parts are done", with the two tasks after it waiting, while Claude and OpenAI were signed in and free. An AI that
// cannot answer is a technical failure, not a verdict on the work: another AI takes the task.

const isReview = (p: string) => /<orqestra-review>/.test(p) && /review/i.test(p.slice(0, 400));
const verdict = (approved: boolean) => `<orqestra-review>${JSON.stringify({ approved, problems: approved ? [] : ["The aim does not follow the server's hit line."] })}</orqestra-review>`;

// Every answer differs, so no retry counts as "changed nothing".
let answers = 0;

// Reviews answered by any working AI: the first `reject` of them ask for changes.
class Reviews { seen = 0; constructor(readonly reject: number) {} }

class Tool implements ProviderAdapter {
  work = 0;
  reviews = 0;
  calls = 0;
  constructor(readonly id: ProviderId, private readonly broken: boolean, private readonly verdicts: Reviews) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    this.calls += 1;
    const review = isReview(request.text);
    if (review) this.reviews += 1; else this.work += 1;
    const file = /deliver[^\n]*?([a-z]+\.js)/i.exec(request.text)?.[1] ?? "game.js";
    const q = new EventQueue<ChatEvent>();
    setTimeout(() => {
      if (this.broken) q.push({ type: "failed", reason: "provider_error", message: "Gemini returned an error (500 INTERNAL).", text: "" });
      else if (review) q.push({ type: "completed", text: verdict(this.verdicts.seen++ >= this.verdicts.reject), usage: null, limits: [] });
      else q.push({ type: "completed", text: `Done.\n<orqestra-file path="${file}">\nexport const ${file.replace(/\W/g, "_")} = ${++answers};\n</orqestra-file>`, usage: null, limits: [] });
      q.end();
    }, 3);
    return { events: q, stop: () => { q.push({ type: "cancelled", text: "" }); q.end(); } };
  }
}

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-outage-")); fs.mkdirSync(path.join(dir, "ws")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const duel = () => parsePlan({ goal: "A 1v1 duel in 3D", tasks: [
  { id: "t1", title: "Koppla siktet till serverns träffbeslut", role: "Builder", goal: "Write aim.js.", dependsOn: [], deliverables: ["aim.js"] },
  { id: "t2", title: "Bygg förstapersonsvyn", role: "Builder", goal: "Write view.js.", dependsOn: ["t1"], deliverables: ["view.js"] },
  { id: "t3", title: "Kontrollera duellen", role: "Builder", goal: "Write check.js.", dependsOn: ["t2"], deliverables: ["check.js"] },
] }, ["Builder", "Code Reviewer"]);

const team = () => parseAgents([
  { id: "s", name: "Stridsutvecklare", role: "Builder", priority: 1, tool: "gemini", model: null, effort: null },
  { id: "r", name: "Reviewer", role: "Code Reviewer", priority: 1, tool: "codex", model: null, effort: null },
]);

async function run(o: { reject: number; pool?: ProviderId[]; broken?: ProviderId[]; agents?: ReturnType<typeof team> }) {
  const verdicts = new Reviews(o.reject);
  const broken = new Set(o.broken ?? ["gemini"]);
  const gemini = new Tool("gemini", broken.has("gemini"), verdicts), claude = new Tool("claude", broken.has("claude"), verdicts), codex = new Tool("codex", broken.has("codex"), verdicts);
  const events: TeamEvent[] = [];
  await new TeamRun({ plan: duel(), agents: o.agents ?? team(), adapters: { gemini, claude, codex }, workspace: path.join(dir, "ws"), cwd: dir,
    emit: (e) => void events.push(e), pool: o.pool ?? ["gemini", "claude", "codex"] }).start();
  const finished = events.find((e) => e.type === "run-finished") as Extract<TeamEvent, { type: "run-finished" }>;
  return { finished, gemini, claude, codex, events };
}

describe("an AI that cannot answer during a run (Gemini, 27 December)", () => {
  it("gives the task to another signed-in AI, and the run finishes", async () => {
    const { finished, gemini } = await run({ reject: 0 });
    expect(finished.status).toBe("done");
    expect(gemini.work).toBeLessThanOrEqual(2);
  });

  it("does not go back to the failing AI after a review asks for changes on another AI", async () => {
    const { finished, gemini, events } = await run({ reject: 1 });
    expect(JSON.stringify(events.filter((e) => e.type === "task" && (e as { status?: string }).status === "failed"))).toBe("[]");
    expect(finished.status).toBe("done");
    expect(gemini.work).toBeLessThanOrEqual(2);
  });

  it("keeps going when two reviews in a row ask for changes", async () => {
    const { finished } = await run({ reject: 2 });
    expect(finished.status).toBe("done");
  });

  it("ends the run with the task failed when every AI fails, after a bounded number of requests", async () => {
    const { finished, gemini, claude, codex } = await run({ reject: 0, broken: ["gemini", "claude", "codex"] });
    expect(finished.status).toBe("failed");
    // Three counted attempts and at most two not counted, for the first task; the others never start.
    expect(gemini.work + claude.work + codex.work).toBeLessThanOrEqual(3 + MAX_TECHNICAL_SWITCHES);
  });

  it("gives the task to another agent who may do it when there is no AI pool", async () => {
    const agents = parseAgents([
      { id: "s", name: "Stridsutvecklare", role: "Builder", priority: 1, tool: "gemini", model: null, effort: null },
      { id: "c", name: "Claude builder", role: "Builder", priority: 2, tool: "claude", model: null, effort: null },
      { id: "r", name: "Reviewer", role: "Code Reviewer", priority: 1, tool: "codex", model: null, effort: null },
    ]);
    const { finished, events } = await run({ reject: 2, pool: [], agents });
    expect(finished.status).toBe("done");
    expect(JSON.stringify(events)).toMatch(/Gemini could not answer for Stridsutvecklare on Koppla siktet till serverns träffbeslut; Claude builder continued/);
  });

  it("asks the review again on another AI when the reviewer's AI fails, and does not send the work back", async () => {
    const { finished, gemini, claude, events } = await run({ reject: 0, broken: ["codex"] });
    expect(finished.status).toBe("done");
    // One piece of work per task: a failed review is not a problem for the builder to fix.
    // (Work that landed on the failing AI is not counted: it was given to another AI.)
    expect(gemini.work + claude.work).toBe(3);
    const done = events.filter((e) => e.type === "task" && (e as { status?: string }).status === "done") as unknown as { attempt: number }[];
    expect(done.map((t) => t.attempt)).toEqual([1, 1, 1]);
    expect(JSON.stringify(events)).not.toMatch(/Fixing: Reviewer/);
  });

  it("asks the other reviewer when a named reviewer's AI fails, without a pool, and stops asking the failing one first", async () => {
    const agents = parseAgents([
      { id: "s", name: "Stridsutvecklare", role: "Builder", priority: 1, tool: "claude", model: null, effort: null },
      { id: "r1", name: "Rex", role: "Code Reviewer", priority: 1, tool: "codex", model: null, effort: null },
      { id: "r2", name: "Ria", role: "Code Reviewer", priority: 2, tool: "claude", model: null, effort: null },
    ]);
    const { finished, codex, events } = await run({ reject: 0, broken: ["codex"], pool: [], agents });
    expect(finished.status).toBe("done");
    expect(events.filter((e) => e.type === "task" && (e as { status?: string }).status === "unverified")).toHaveLength(0);
    // The first failure moves the review to Ria; after the second Rex is tried last, not first for every task.
    expect(codex.reviews).toBeLessThanOrEqual(2);
  });

  it("keeps the work, not verified, when no reviewer can answer, and the tasks after it go on", async () => {
    const { finished, gemini, events } = await run({ reject: 0, broken: ["codex"], pool: [] });
    const statuses = events.filter((e) => e.type === "task").map((e) => (e as { status?: string }).status);
    expect(statuses).not.toContain("failed");
    expect(statuses).not.toContain("blocked");
    expect(statuses.filter((x) => x === "unverified")).toHaveLength(3);
    expect(gemini.work).toBe(3);
    expect(JSON.stringify(events)).toMatch(/Built, but no reviewer could answer \(Reviewer: Gemini returned an error/);
    expect(JSON.stringify(events)).not.toMatch(/Reviewer: Reviewer:/);
    expect(finished.status).not.toBe("failed");
  });
});
