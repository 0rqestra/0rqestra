// G8: a team run gets one review of the whole product after each part passed its own review and the integration and
// test checks: against the person's words, the brief and its rubric. A rejection sends the parts whose files it names
// back (reviewed again like any redo), the whole is re-checked from the diff, and the rounds are capped as in solo mode.
// Scripted fakes only; no AI runs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan, type Plan } from "./plan.js";
import { MAX_FINAL_ROUNDS, TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-whole-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const roles = ["Developer", "Code Reviewer"];
const t = (id: string, deliverables: string[]) => ({ id, title: id, role: "Developer", goal: `Build ${id}.`, dependsOn: [], deliverables });
const product = (extra: Partial<Plan> = {}): Plan => ({ ...parsePlan({ goal: "A racing game", tasks: [t("track", ["game/track.js"]), t("cars", ["game/cars.js"]), t("hud", ["game/hud.js"])] }, roles), ...extra });

const builderA: TeamAgent = { id: "b1", name: "Builder A", role: "Developer", priority: 1, tool: "claude", model: null, effort: null };
const builderB: TeamAgent = { id: "b2", name: "Builder B", role: "Developer", priority: 1, tool: "claude", model: null, effort: null };
const sameFamily: TeamAgent = { id: "r1", name: "Claude reviewer", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null };
const otherFamily: TeamAgent = { id: "r2", name: "Codex reviewer", role: "Code Reviewer", priority: 2, tool: "codex", model: null, effort: null };

const APPROVE = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
const isWhole = (text: string) => text.includes("HANDOFF for task whole-job");

class Fake implements ProviderAdapter {
  calls: { who: string; review: boolean; whole: boolean; text: string; prompt: string }[] = [];
  constructor(readonly id: ProviderId, private readonly wholeAnswer: (n: number) => string = () => APPROVE) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    const all = `${request.stable ?? ""}\n${request.text}`;
    const review = all.includes("Review another agent's work");
    const whole = review && isWhole(request.text);
    const who = /Your name in the team: (.+?)\./.exec(request.text)?.[1] ?? "?";
    this.calls.push({ who, review, whole, text: request.text, prompt: all });
    const files = /Deliver exactly these files: ([^\n]+)/.exec(request.text)?.[1]?.split(", ").map((x) => x.trim()) ?? [];
    const fixed = request.text.includes("did not approve it");
    const text = whole ? this.wholeAnswer(this.calls.filter((c) => c.whole).length) : review ? APPROVE
      : `Done.\n${files.map((f) => `<orqestra-file path="${f}">\nexport const x = ${fixed ? 2 : 1};\n</orqestra-file>`).join("\n")}`;
    const queue = new EventQueue<ChatEvent>();
    setTimeout(() => { queue.push({ type: "completed", text, usage: { inputTokens: 10, outputTokens: 5 }, limits: [] }); queue.end(); }, 5);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

async function run(wholeAnswer?: (n: number) => string, plan = product(), mode: "team" | "solo" = "team") {
  const claude = new Fake("claude", wholeAnswer), codex = new Fake("codex", wholeAnswer);
  const events: TeamEvent[] = [];
  await new TeamRun({ plan, agents: [builderA, builderB, sameFamily, otherFamily], adapters: { claude, codex }, workspace: dir, cwd: dir, mode, reviewByRisk: true, emit: (e) => void events.push(e) }).start();
  const calls = [...claude.calls, ...codex.calls];
  return { events, calls, wholes: calls.filter((c) => c.whole), finished: events.at(-1) as Extract<TeamEvent, { type: "run-finished" }> };
}

describe("the review of the whole product in a team run", () => {
  it("runs once after every part passed its own review, by a reviewer of another model family, and sees the person's words", async () => {
    const request = "Make it a really beautiful racing game.";
    const plan = product({ request, brief: { vision: "Fast and polished.", quality: ["The track looks really beautiful"], notAsked: [], ambition: { words: ["really beautiful"], level: "comparable to a polished commercial racing game" } } });
    const { events, calls, wholes, finished } = await run(undefined, plan);
    expect(events).toContainEqual(expect.objectContaining({ type: "mode", mode: "team" }));
    expect(calls.filter((c) => c.review && !c.whole).length).toBeGreaterThanOrEqual(3);
    expect(wholes).toHaveLength(1);
    const whole = wholes[0]!;
    // After the parts' own reviews, never before.
    expect(calls.indexOf(whole)).toBe(calls.length - 1);
    expect(whole.who).toBe("Codex reviewer");
    for (const f of ["game/track.js", "game/cars.js", "game/hud.js"]) expect(whole.text).toContain(f);
    expect(whole.text).toContain("each part approved in its own review");
    expect(whole.prompt).toContain(`"""\n${request}\n"""`);
    expect(whole.prompt).toContain("score every quality item of the brief and every quote of the person's ambition from 1 to 5");
    // The same card lines as the solo review of the whole job.
    expect(events).toContainEqual(expect.objectContaining({ type: "task", status: "reviewing", note: "One review of the whole job" }));
    const at = events.findIndex((e) => e.type === "task" && e.note === "One review of the whole job");
    expect(events.slice(at).filter((e) => e.type === "review" && e.reviewerId === "r2" && e.approved)).toHaveLength(3);
    expect(events).toContainEqual(expect.objectContaining({ type: "task", status: "done", note: "Approved by Codex reviewer in one review of the whole job." }));
    expect(finished.status).toBe("done");
  });

  it("sends the part whose file a finding names back, and a second round that re-checks the diff can pass", async () => {
    const { calls, wholes, finished, events } = await run((n) => (n === 1 ? '<orqestra-review>{"approved": false, "problems": ["game/cars.js: the cars do not fit the track."]}</orqestra-review>' : APPROVE));
    const work = calls.filter((c) => !c.review);
    expect(work.filter((c) => c.text.includes("Deliver exactly these files: game/cars.js"))).toHaveLength(2);
    expect(work.filter((c) => c.text.includes("Deliver exactly these files: game/track.js"))).toHaveLength(1);
    expect(work.find((c) => c.text.includes("Deliver exactly these files: game/cars.js") && c.text.includes("reviewed the whole job and did not approve it"))).toBeTruthy();
    expect(wholes).toHaveLength(2);
    expect(wholes[1]!.text).toContain("This is a re-check of a fix");
    expect(wholes[1]!.text).toContain("+export const x = 2;");
    expect(wholes[1]!.text).not.toContain("--- game/track.js");
    expect(events).toContainEqual(expect.objectContaining({ type: "task", taskId: "cars", status: "waiting" }));
    expect(fs.readFileSync(path.join(dir, "game", "cars.js"), "utf8")).toContain("x = 2");
    expect(finished.status).toBe("done");
  });

  it("stops after the solo review's rounds and never reports a product it keeps rejecting as done", async () => {
    const { wholes, finished, events } = await run(() => '<orqestra-review>{"approved": false, "problems": ["game/hud.js is unreadable."]}</orqestra-review>');
    expect(wholes).toHaveLength(MAX_FINAL_ROUNDS + 1);
    expect(finished.status).toBe("failed");
    const hud = events.filter((e) => e.type === "task" && e.taskId === "hud").at(-1);
    expect(hud).toMatchObject({ status: "failed", reason: { kind: "review_rejected" } });
    // The parts the findings did not name keep their own approval.
    expect(events.filter((e) => e.type === "task" && e.taskId === "track").at(-1)).toMatchObject({ status: "done" });
  });

  it("is not asked for when only one part wrote files, or in solo mode twice", async () => {
    const one = parsePlan({ goal: "A page", tasks: [t("page", ["page.js"])] }, roles);
    expect((await run(undefined, one)).wholes).toHaveLength(0);
    const solo = await run(undefined, product(), "solo");
    expect(solo.wholes).toHaveLength(1);
    expect(solo.finished.status).toBe("done");
  });
});
