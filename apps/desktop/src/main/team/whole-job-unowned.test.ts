// Solo mode (runner.ts finalReview): a finding about an existing project file that no task of the run writes. The task
// that fixes the findings may change that file too, and the review sees it before the job is approved. Scripted fakes only.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-unowned-"));
  fs.mkdirSync(path.join(dir, "server"));
  fs.writeFileSync(path.join(dir, "server", "lobby.js"), "export const winner = null;\n");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const roles = ["Developer", "Tester", "Code Reviewer"];
const t = (id: string, deliverables: string[], dependsOn: string[] = []) => ({ id, title: id, role: "Developer", goal: `Build ${id}.`, dependsOn, deliverables });
const builder: TeamAgent = { id: "b1", name: "Builder A", role: "Developer", priority: 1, tool: "claude", model: null, effort: null };
const reviewer: TeamAgent = { id: "r1", name: "Reviewer", role: "Code Reviewer", priority: 1, tool: "codex", model: null, effort: null };
const plan = () => parsePlan({ goal: "Arena", tasks: [t("match", ["server/match.js"]), t("test", ["server/test.js"], ["match"])] }, roles);

const FINDING = "lobby.js still ends the match without a winner.";
const GRANT = "You may also change server/lobby.js";

class Fake implements ProviderAdapter {
  calls: { review: boolean; text: string }[] = [];
  // How many reviews reject before one approves, and what they say.
  rejections = 1;
  finding = FINDING;
  // What the builder puts in lobby.js when it may change it, and a file it never delivers.
  lobbyText = 'export const winner = "survivor";';
  refuse = "";
  // Whether the builder changes lobby.js when told it may (only the first time, so a later round does not resend it).
  private changed = false;
  constructor(readonly id: ProviderId) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    const all = `${request.stable ?? ""}\n${request.text}`;
    const review = all.includes("Review another agent's work");
    this.calls.push({ review, text: all });
    const files = /Deliver exactly these files: ([^\n]+)/.exec(request.text)?.[1]?.split(", ").map((x) => x.trim()) ?? [];
    const body = (f: string) => (f.endsWith(".md") ? "The winner is set in server/helper.js." : `${f === "server/match.js" ? 'import "./lobby.js";' : 'import "./match.js";'}\nexport const x = ${this.calls.length};`);
    const answer = files.filter((f) => f !== this.refuse).map((f) => `<orqestra-file path="${f}">\n${body(f)}\n</orqestra-file>`);
    if (!this.changed && /You may also change [^\n]*server\/lobby\.js/.test(request.text)) {
      this.changed = true;
      answer.push(`<orqestra-file path="server/lobby.js">\n${this.lobbyText}\n</orqestra-file>`);
    }
    const text = review
      ? JSON.stringify(this.calls.filter((c) => c.review).length > this.rejections ? { approved: true, problems: [] } : { approved: false, problems: [this.finding] }).replace(/^/, "<orqestra-review>") + "</orqestra-review>"
      : `Done.\n${answer.join("\n")}`;
    const queue = new EventQueue<ChatEvent>();
    setTimeout(() => { queue.push({ type: "completed", text, usage: { inputTokens: 10, outputTokens: 5 }, limits: [] }); queue.end(); }, 5);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

async function run(setup: (reviews: Fake, builds: Fake) => void = () => {}, guarded = false, what = plan(), agents = [builder, reviewer]) {
  const claude = new Fake("claude"), codex = new Fake("codex");
  setup(codex, claude);
  const events: TeamEvent[] = [];
  const team = new TeamRun({ plan: what, agents, adapters: { claude, codex }, workspace: dir, cwd: dir, mode: "solo", reviewByRisk: true, emit: (e) => void events.push(e), ...(guarded ? { writeGuard: { authorize: async () => {} } } : {}) });
  await team.start();
  return { team, claude, codex, events };
}
const finished = (events: TeamEvent[]) => events.filter((e) => e.type === "run-finished").at(-1) as Extract<TeamEvent, { type: "run-finished" }>;
const lobby = () => fs.readFileSync(path.join(dir, "server", "lobby.js"), "utf8");
const add = (file: string, text = "export {};\n") => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };
const offered = (claude: Fake) => [...new Set(claude.calls.flatMap((c) => /You may also change ([^\n]+)\. Deliver one only/.exec(c.text)?.[1]?.split(", ") ?? []))].sort();
// What is offered when the review says this.
const offeredFor = async (finding: string) => offered((await run((r) => { r.finding = finding; })).claude);

describe("a whole-job finding about a file no task writes", () => {
  it("lets the fixing task change it, and reviews it before the job is approved", async () => {
    const { codex, events } = await run();
    expect(lobby()).toContain("survivor");
    const reviews = codex.calls.filter((c) => c.review);
    expect(reviews).toHaveLength(2);
    expect(reviews[1]!.text).toContain('winner = "survivor"');
    expect(events).toContainEqual(expect.objectContaining({ type: "files", files: expect.arrayContaining([expect.objectContaining({ path: "server/lobby.js" })]) }));
    expect(finished(events).status).toBe("done");
  });

  it("keeps the changed file in a later review, also when the next fix does not send it again", async () => {
    const { codex, events } = await run((r) => { r.rejections = 2; });
    const reviews = codex.calls.filter((c) => c.review);
    expect(reviews).toHaveLength(3);
    expect(reviews[2]!.text).toMatch(/Delivered by [^\n]*server\/lobby\.js/);
    expect(finished(events).status).toBe("done");
  });

  it("still allows it when the whole job is retried after the last round", async () => {
    const { team, claude, codex, events } = await run((r) => { r.rejections = 3; });
    expect(finished(events).status).toBe("failed");
    codex.rejections = 0;
    const before = claude.calls.length;
    await team.retry("match", [builder, reviewer]);
    expect(claude.calls.slice(before).some((c) => c.text.includes(GRANT))).toBe(true);
    expect(finished(events).status).toBe("done");
  });

  it("never in a shared project, where the file may be a teammate's", async () => {
    const { claude, events } = await run(undefined, true);
    expect(claude.calls.some((c) => c.text.includes(GRANT))).toBe(false);
    expect(lobby()).toContain("null");
    expect(events.length).toBeGreaterThan(0);
  });

  it("offers nothing for a file the project does not have", async () => {
    const { claude } = await run((r) => { r.finding = "nothing.js is missing a winner."; });
    expect(claude.calls.some((c) => c.text.includes("You may also change"))).toBe(false);
  });

  it("asks the review to name each file by its full path, and lists the project's paths", async () => {
    const { codex } = await run();
    const first = codex.calls.find((c) => c.review)!.text;
    expect(first).toContain("In every problem, name the affected file by its full project path, as listed");
    expect(first).toMatch(/The project's files:\n(?:.*\n)*?.*server\/lobby\.js/);
  });

  it("a path names that file only, never a file of the same name elsewhere", async () => {
    expect(await offeredFor("client/lobby.js ends the match without a winner.")).toEqual([]);
    add("public/lobby.js");
    expect(await offeredFor("server/lobby.js ends the match without a winner.")).toEqual(["server/lobby.js"]);
  });

  it("a file name on its own counts only when exactly one file has it", async () => {
    add("public/lobby.js");
    expect(await offeredFor("lobby.js ends the match without a winner.")).toEqual([]);
    add("index.js"); add("a/index.js"); add("b/index.js");
    expect(await offeredFor("index.js is wrong.")).toEqual([]);
  });

  it("never offers the acceptance checks or the agents' instructions", async () => {
    add("server/orqestra.verify.json", "{}\n"); add("AGENTS.md"); add("docs/CLAUDE.md");
    expect(await offeredFor("orqestra.verify.json, server/orqestra.verify.json, AGENTS.md and docs/CLAUDE.md expect a winner.")).toEqual([]);
  });

  it("shows the change to an offered file as a diff", async () => {
    const { codex } = await run();
    const again = codex.calls.filter((c) => c.review)[1]!.text;
    expect(again).toContain("-export const winner = null;");
    expect(again).toContain('+export const winner = "survivor";');
  });

  it("still shows an offered file that was delivered unchanged", async () => {
    const { codex } = await run((_, builds) => { builds.lobbyText = "export const winner = null;"; });
    expect(codex.calls.filter((c) => c.review)[1]!.text).toContain("export const winner = null;");
  });

  it("keeps the offer beside the files approved research named", async () => {
    add("server/helper.js");
    const research = { id: "find", title: "Find the winner code", role: "Researcher", goal: "Locate where the winner is set.", dependsOn: [], deliverables: ["notes/find.md"] };
    const what = parsePlan({ goal: "Arena", tasks: [research, t("match", ["server/match.js"], ["find"])] }, [...roles, "Researcher"]);
    const researcher: TeamAgent = { ...builder, id: "s1", name: "Researcher A", role: "Researcher" };
    const { claude } = await run((r) => { r.finding = "server/match.js: lobby.js still ends the match without a winner."; }, false, what, [builder, researcher, reviewer]);
    expect(offered(claude)).toContain("server/lobby.js");
    expect(what.tasks[1]!.extra).toEqual(expect.arrayContaining(["server/helper.js", "server/lobby.js"]));
    expect(lobby()).toContain("survivor");
  });

  it("never gives away a file of a task that can still be retried", async () => {
    const what = parsePlan({ goal: "Arena", tasks: [t("match", ["server/match.js"]), t("lobby", ["server/lobby.js"])] }, roles);
    const { claude, events } = await run((_, builds) => { builds.refuse = "server/lobby.js"; }, false, what);
    expect(events).toContainEqual(expect.objectContaining({ type: "task", taskId: "lobby", status: expect.stringMatching(/failed|blocked/) }));
    expect(events.some((e) => e.type === "review")).toBe(true);
    expect(offered(claude)).toEqual([]);
  });
});
