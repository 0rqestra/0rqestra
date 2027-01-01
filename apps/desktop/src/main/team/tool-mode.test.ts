import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan, type Plan } from "./plan.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";
import { TOOL_REVIEW, TOOL_WORK } from "./tool-prompts.js";

// Tool mode in a run (root cause G1): workers and reviewers on an AI that runs tools get their own copy of the project.
// The fake AI below works like one with tools: it writes files into its work folder and runs a command there (node).
// No real Claude Code or Codex is started.

let dir: string;
let ws: string;
let copies: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-tool-run-"));
  ws = path.join(dir, "workspace");
  copies = path.join(dir, "copies");
  fs.mkdirSync(ws);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const approve = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
type Work = { files?: Record<string, string>; run?: string; text?: string };
interface Seen { request: ChatRequest; review: boolean; files: string[]; ran: string | null; inFolder: Record<string, string | null> }

class ToolFake implements ProviderAdapter {
  readonly runsTools = true;
  readonly takesSession = true;
  seen: Seen[] = [];
  constructor(readonly id: ProviderId, private readonly work: (request: ChatRequest, n: number) => Work, private readonly reviewAnswer: (n: number) => string = () => approve, private readonly look: string[] = []) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    const all = `${request.stable ?? ""}\n${request.text}`;
    const review = all.includes("Review another agent's work") || all.includes("<orqestra-review>");
    const files = /Deliver exactly these files: ([^\n]+)/.exec(request.text)?.[1]?.split(", ").map((x) => x.trim()) ?? [];
    const inFolder = Object.fromEntries(this.look.map((p) => { try { return [p, fs.readFileSync(path.join(request.workFolder ?? "/nowhere", p), "utf8")]; } catch { return [p, null]; } }));
    const seen: Seen = { request, review, files, ran: null, inFolder };
    this.seen.push(seen);
    let text: string;
    if (review) {
      // A reviewer with tools runs the product and may scribble in its copy: that never reaches the project.
      if (request.workFolder) fs.writeFileSync(path.join(request.workFolder, "index.html"), "REVIEWER SCRIBBLE");
      text = this.reviewAnswer(this.seen.filter((s) => s.review).length);
    } else {
      const w = this.work(request, this.seen.filter((s) => !s.review).length);
      if (request.workFolder) {
        for (const [p, c] of Object.entries(w.files ?? {})) { fs.mkdirSync(path.dirname(path.join(request.workFolder, p)), { recursive: true }); fs.writeFileSync(path.join(request.workFolder, p), c); }
        if (w.run) seen.ran = execFileSync(process.execPath, ["-e", w.run], { cwd: request.workFolder, encoding: "utf8" });
        text = `› Ran \`node -e ...\`\n\n${w.text ?? "Built it; the check printed ok."}`;
      } else text = `Done.\n${files.map((f) => `<orqestra-file path="${f}">\n// ${f}\n</orqestra-file>`).join("\n")}`;
    }
    const queue = new EventQueue<ChatEvent>();
    setTimeout(() => { queue.push({ type: "completed", text, usage: { inputTokens: 100, outputTokens: 40 }, limits: [] }); queue.end(); }, 5);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

const roles = ["Builder", "Code Reviewer"];
const builder: TeamAgent = { id: "b1", name: "Builder", role: "Builder", priority: 1, tool: "claude", model: null, effort: null };
const reviewer: TeamAgent = { id: "r1", name: "Reviewer", role: "Code Reviewer", priority: 1, tool: "codex", model: null, effort: null };
const onePage = () => parsePlan({ goal: "A page", tasks: [{ id: "t1", title: "Page", role: "Builder", goal: "Write the page", dependsOn: [], deliverables: ["index.html", "app.js"] }] }, roles);

async function run(plan: Plan, claude: ToolFake, codex: ToolFake, more: Partial<ConstructorParameters<typeof TeamRun>[0]> = {}) {
  const events: TeamEvent[] = [];
  await new TeamRun({ plan, agents: [builder, reviewer], adapters: { claude, codex }, workspace: ws, cwd: dir, agentTools: true, toolCopies: copies, emit: (e) => void events.push(e), ...more }).start();
  return { events, finished: events.at(-1) as Extract<TeamEvent, { type: "run-finished" }> };
}

describe("a team run with tools", () => {
  it("lets the worker build and run in its own copy; its changes are reviewed in another copy and written to the project", async () => {
    fs.writeFileSync(path.join(ws, "app.js"), "export const v = 1;\n");
    const claude = new ToolFake("claude", () => ({ files: { "index.html": "<h1>Built</h1>", "app.js": "export const v = 2;\n" }, run: "const fs=require('fs');process.stdout.write(fs.readFileSync('app.js','utf8').includes('v = 2')?'ok':'no')" }));
    const codex = new ToolFake("codex", () => ({}), () => approve, ["index.html", "app.js"]);
    const { events, finished } = await run(onePage(), claude, codex);
    expect(finished.status).toBe("done");
    const work = claude.seen[0]!;
    // It ran in a copy under the copies folder, with commands, on the tool prompt (no file format).
    expect(work.request.workFolder?.startsWith(copies)).toBe(true);
    expect(work.request.cwd).toBe(work.request.workFolder);
    expect(work.request.workCommands).toBe(true);
    expect(work.ran).toBe("ok");
    expect(work.request.text).toContain(TOOL_WORK.split("\n")[0]);
    expect(work.request.text).not.toContain("<orqestra-file");
    // The project got the delivered files, not the reviewer's scribble.
    expect(fs.readFileSync(path.join(ws, "index.html"), "utf8")).toBe("<h1>Built</h1>");
    expect(fs.readFileSync(path.join(ws, "app.js"), "utf8")).toBe("export const v = 2;\n");
    // The reviewer had its own copy with the delivery applied, and was told it has tools.
    const review = codex.seen.find((s) => s.review)!;
    expect(review.request.workFolder?.startsWith(copies)).toBe(true);
    expect(review.request.workFolder).not.toBe(work.request.workFolder);
    expect(review.inFolder).toEqual({ "index.html": "<h1>Built</h1>", "app.js": "export const v = 2;\n" });
    expect(review.request.text).toContain(TOOL_REVIEW.split("\n")[0]);
    expect(review.request.text).not.toContain("You have no tools");
    // The diff the reviewer reads is the pipeline's own.
    expect(review.request.text).toContain("-export const v = 1;");
    // Usage and files are reported as for a text answer; every copy is gone at the end.
    expect(events.filter((e) => e.type === "usage")).toHaveLength(2);
    expect(events).toContainEqual(expect.objectContaining({ type: "files", taskId: "t1" }));
    expect(fs.readdirSync(copies)).toEqual([]);
  });

  it("never applies a change outside the task's files", async () => {
    const claude = new ToolFake("claude", () => ({ files: { "index.html": "<h1>x</h1>", "app.js": "1", "hack.js": "evil()", "notes/other.md": "x" } }));
    const codex = new ToolFake("codex", () => ({}));
    const { events, finished } = await run(onePage(), claude, codex);
    expect(finished.status).toBe("done");
    expect(fs.existsSync(path.join(ws, "hack.js"))).toBe(false);
    expect(fs.existsSync(path.join(ws, "notes"))).toBe(false);
    expect(JSON.stringify(events)).toContain("Not applied from your copy: hack.js (outside this task's files), notes/other.md (outside this task's files)");
  });

  it("sends the problems of a rejected attempt back into the same copy", async () => {
    const claude = new ToolFake("claude", (_r, n) => (n === 1 ? { files: { "index.html": "<h1>one</h1>", "app.js": "1", "node_modules/lib/x.js": "installed" } } : { files: { "index.html": "<h1>two</h1>" } }));
    const codex = new ToolFake("codex", () => ({}), (n) => (n === 1 ? '<orqestra-review>{"approved": false, "problems": ["Say two"]}</orqestra-review>' : approve));
    const { finished } = await run(onePage(), claude, codex);
    expect(finished.status).toBe("done");
    const [first, second] = claude.seen;
    expect(second!.request.workFolder).toBe(first!.request.workFolder);
    expect(second!.request.text).toContain("fix these problems there:\n- Say two");
    expect(fs.readFileSync(path.join(ws, "index.html"), "utf8")).toBe("<h1>two</h1>");
    expect(fs.existsSync(path.join(ws, "node_modules"))).toBe(false);
  });

  it("in solo mode, the lead builder does every task in one copy and continues its conversation", async () => {
    const plan = parsePlan({ goal: "Game", tasks: [
      { id: "core", title: "Core", role: "Builder", goal: "Core", dependsOn: [], deliverables: ["game.js"] },
      { id: "ui", title: "UI", role: "Builder", goal: "UI", dependsOn: ["core"], deliverables: ["index.html"] },
    ] }, roles);
    const claude = new ToolFake("claude", (r) => (r.text.includes("Deliver exactly these files: game.js")
      ? { files: { "game.js": "export const game = 1;", "node_modules/three/index.js": "three" } }
      : { files: { "index.html": "<script src=game.js></script>" }, run: "const fs=require('fs');process.stdout.write(String(fs.existsSync('node_modules/three/index.js')))" }));
    const codex = new ToolFake("codex", () => ({}), undefined, ["game.js", "index.html"]);
    const { events, finished } = await run(plan, claude, codex, { mode: "solo" });
    expect(events).toContainEqual(expect.objectContaining({ type: "mode", mode: "solo" }));
    const work = claude.seen.filter((s) => !s.review);
    expect(work).toHaveLength(2);
    expect(work[1]!.request.workFolder).toBe(work[0]!.request.workFolder);
    // The packages it installed for the first task are still there for the second.
    expect(work[1]!.ran).toBe("true");
    expect(work[0]!.request.session?.resume).toBe(false);
    expect(work[1]!.request.session).toEqual({ id: work[0]!.request.session!.id, resume: true });
    expect(fs.readFileSync(path.join(ws, "index.html"), "utf8")).toBe("<script src=game.js></script>");
    expect(finished.status).toBe("done");
    // The copy goes when the run ends.
    expect(fs.existsSync(work[0]!.request.workFolder!)).toBe(false);
    // The one review of the whole job also gets its own copy of the project as delivered (both tasks' files), so it can
    // build and try the product; the copy is thrown away after the review.
    const whole = codex.seen.find((s) => s.review && /whole job/i.test(s.request.text))!;
    expect(whole.request.workFolder?.startsWith(copies)).toBe(true);
    expect(whole.request.workFolder).not.toBe(work[0]!.request.workFolder);
    expect(whole.inFolder).toMatchObject({ "game.js": "export const game = 1;", "index.html": "<script src=game.js></script>" });
    expect(whole.request.text).toContain(TOOL_REVIEW.split("\n")[0]);
    expect(fs.existsSync(whole.request.workFolder!)).toBe(false);
  });

  it("answers in text as before when tool mode is off, or when the AI cannot run tools", async () => {
    const claude = new ToolFake("claude", () => ({}));
    const codex = new ToolFake("codex", () => ({}));
    const { finished } = await run(onePage(), claude, codex, { agentTools: false });
    expect(finished.status).toBe("done");
    expect(claude.seen[0]!.request.workFolder).toBeUndefined();
    expect(claude.seen[0]!.request.cwd).toBe(dir);
    expect(fs.readFileSync(path.join(ws, "index.html"), "utf8")).toBe("// index.html");
    // An AI without tools (runsTools not set) keeps the text mode even with tool mode on.
    const plain = new ToolFake("claude", () => ({}));
    Object.defineProperty(plain, "runsTools", { value: false });
    await run(onePage(), plain, new ToolFake("codex", () => ({})));
    expect(plain.seen[0]!.request.workFolder).toBeUndefined();
    expect(fs.existsSync(copies) ? fs.readdirSync(copies) : []).toEqual([]);
  });
});
