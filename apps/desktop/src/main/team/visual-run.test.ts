import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parsePlan } from "./plan.js";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";
import type { CaptureRequest } from "./visual-check.js";

// Visual quality control in a run (visual-check.ts): the finished product is captured (a fake capture here) and a
// reviewer that takes pictures looks at it; findings go back to the task that wrote it.

// A run with a product: the builder writes shop/index.html, the Reviewer reviews it, then the app looks at the page.
let dir: string;
let workspace: string;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-visual-")));
  workspace = path.join(dir, "workspace");
  fs.mkdirSync(workspace, { recursive: true });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

class Tool implements ProviderAdapter {
  requests: ChatRequest[] = [];
  constructor(readonly id: ProviderId, readonly takesImages: boolean, private readonly answer: (request: ChatRequest, n: number) => string) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    this.requests.push(request);
    const q = new EventQueue<ChatEvent>();
    q.push({ type: "completed", text: this.answer(request, this.requests.length), usage: { inputTokens: 1, outputTokens: 1 }, limits: [] });
    q.end();
    return { events: q, stop() {} };
  }
}

const builder: TeamAgent = { id: "bu", name: "Bo", role: "Builder", priority: 1, tool: "codex", model: null, effort: null, agentKey: "bo" };
const reviewer: TeamAgent = { id: "rv", name: "Vera", role: "Reviewer", priority: 1, tool: "claude", model: null, effort: null, agentKey: "vera" };
const plan = () => parsePlan({
  goal: "A plant shop page",
  brief: { vision: "A calm, green shop.", quality: ["Readable on a phone"], notAsked: ["Accounts"] },
  products: [{ id: "shop", name: "Plant shop", folder: "shop" }],
  tasks: [{ id: "t1", title: "Build the shop page", role: "Builder", goal: "Build the page.", dependsOn: [], deliverables: ["shop/index.html"], product: "shop", handoff: { acceptance: ["Shows the plants"] } }],
}, ["Builder", "Reviewer"]);
const page = (v: number) => `<orqestra-file path="shop/index.html">\n<html><body><h1>Plants v${v}</h1></body></html>\n</orqestra-file>\n<orqestra-brief>{"summary": "Built v${v}.", "verified": [], "unresolved": []}</orqestra-brief>`;
const verdict = (problems: string[]) => `<orqestra-review>${JSON.stringify({ approved: !problems.length, problems })}</orqestra-review>`;
const isVisual = (r: ChatRequest) => `${r.stable ?? ""}\n${r.text}`.includes("visual reviewer");
const FINDING = "On the phone picture the heading overlaps the plant list.";

async function run(looks: (n: number) => string[] | null, options: { capture?: boolean; reviewerImages?: boolean; maxCalls?: number } = {}) {
  let looked = 0;
  const codex = new Tool("codex", false, (_r, n) => page(n));
  const claude = new Tool("claude", options.reviewerImages ?? true, (r) => {
    if (!isVisual(r)) return verdict([]);
    looked += 1;
    return verdict(looks(looked) ?? []);
  });
  const captures: { request: CaptureRequest; html: string }[] = [];
  const captureProduct = async (request: CaptureRequest) => {
    const html = fs.readFileSync(path.join(request.workspace, request.entry), "utf8");
    captures.push({ request, html });
    const shots = request.shots.map((s, i) => {
      const file = path.join(dir, `shot-${captures.length}-${i}.png`);
      fs.writeFileSync(file, PNG);
      return { id: `${captures.length}${i}`.padEnd(24, "0"), name: `${s.name}.png`, kind: "image" as const, mediaType: "image/png", size: PNG.length, path: file };
    });
    return { shots, consoleErrors: ["Uncaught ReferenceError: plants is not defined"], failedRequests: [] };
  };
  const events: TeamEvent[] = [];
  await new TeamRun({
    plan: plan(), agents: [builder, reviewer], adapters: { claude, codex }, workspace, cwd: workspace, emit: (e) => events.push(e),
    ...(options.capture === false ? {} : { captureProduct }),
    ...(options.maxCalls ? { limits: { maxCalls: options.maxCalls } } : {}),
  }).start();
  const finished = events.find((e) => e.type === "run-finished") as Extract<TeamEvent, { type: "run-finished" }>;
  const visual = events.filter((e): e is Extract<TeamEvent, { type: "visual" }> => e.type === "visual");
  return { codex, claude, captures, finished, visual, events };
}

describe("a run that looks at its finished product", () => {
  it("sends the findings to the task that wrote the page, looks again after the fix and approves", async () => {
    const { codex, claude, captures, finished, visual } = await run((n) => (n === 1 ? [FINDING] : []));
    expect(finished.status).toBe("done");
    expect(captures).toHaveLength(2);
    expect(captures[0]!.request).toMatchObject({ folder: "shop", entry: "shop/index.html", kind: "web" });
    expect(captures[0]!.request.shots.map((s) => s.name)).toEqual(["desktop", "phone"]);
    expect(captures[0]!.html).toContain("Plants v1");
    expect(captures[1]!.html).toContain("Plants v2");
    // The builder's fix round carries the finding.
    expect(codex.requests).toHaveLength(2);
    expect(codex.requests[1]!.text).toContain(FINDING);
    // The reviewer saw the pictures, the brief and the page's console error.
    const looks = claude.requests.filter(isVisual);
    expect(looks).toHaveLength(2);
    expect(looks[0]!.attachments?.map((a) => a.name)).toEqual(["desktop.png", "phone.png"]);
    expect(`${looks[0]!.stable}\n${looks[0]!.text}`).toContain("A calm, green shop.");
    expect(looks[0]!.text).toContain("plants is not defined");
    expect(looks[1]!.text).toContain(FINDING);
    // The fix was reviewed again before the second look.
    expect(claude.requests.filter((r) => !isVisual(r))).toHaveLength(2);
    expect(visual.map((v) => v.state)).toEqual(["checking", "fixing", "checking", "approved"]);
    expect(finished.summary).toContain("Looked at the finished product Plant shop: 1 problem fixed, then approved");
  });

  it("stops after two rounds of fixes and reports what remains, without failing the run", async () => {
    const { codex, captures, finished, visual } = await run(() => [FINDING]);
    expect(captures).toHaveLength(3);
    expect(codex.requests).toHaveLength(3);
    expect(finished.status).toBe("done");
    expect(visual.at(-1)).toMatchObject({ state: "reported", round: 2, problems: [FINDING] });
    expect(finished.summary).toContain(`Checked Plant shop visually after 2 rounds of fixes; 1 problem remains: ${FINDING}`);
  });

  it("skips the look with a note when no reviewer can see pictures", async () => {
    const { captures, finished, visual, claude } = await run(() => [FINDING], { reviewerImages: false });
    expect(captures).toHaveLength(0);
    expect(claude.requests.filter(isVisual)).toHaveLength(0);
    expect(finished.status).toBe("done");
    expect(visual).toEqual([expect.objectContaining({ state: "skipped", note: expect.stringContaining("no reviewer in the team can look at pictures") })]);
    expect(finished.summary).toContain("Not checked visually (Plant shop)");
  });

  it("changes nothing without a capture", async () => {
    const { captures, finished, visual, claude } = await run(() => [FINDING], { capture: false });
    expect(captures).toHaveLength(0);
    expect(visual).toHaveLength(0);
    expect(claude.requests.filter(isVisual)).toHaveLength(0);
    expect(finished.status).toBe("done");
    expect(finished.summary).not.toMatch(/visual/i);
  });

  it("waits for more budget when the fix cannot be asked for, instead of failing", async () => {
    // One request to build, one to review, one to look: the fix has no request left.
    const { codex, captures, finished, events } = await run(() => [FINDING], { maxCalls: 3 });
    expect(captures).toHaveLength(1);
    expect(codex.requests).toHaveLength(1);
    expect(finished.status).toBe("paused");
    const last = events.filter((e) => e.type === "task" && e.taskId === "t1").at(-1) as Extract<TeamEvent, { type: "task" }>;
    expect(last.status).toBe("blocked");
    expect(JSON.stringify(last)).toContain(FINDING);
    expect(finished.summary).toContain("1 problem the visual check of Plant shop found waits for a fix");
  });
});
