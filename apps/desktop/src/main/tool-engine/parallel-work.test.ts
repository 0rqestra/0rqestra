// Parallel work in the Tool Engine (the chat with Orqestra AI, working directly, and the cloud worker): how many models
// actually work at the same time on a website job. Local only:
// a scripted fake AI with fixed delays, a temporary folder, no network, no keys, no cost.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assessTask } from "../intelligent-routing";
import { ToolEngine } from "./engine";
import type { OfferedModel } from "./router";
import type { ModelClient, ModelTurn, ToolCall, TurnRequest } from "./standard";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-par-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const ABLE = { tools: true, vision: true, pdf: true, reasoning: true };
const MODELS: OfferedModel[] = [
  { id: "claude-opus-x", abilities: ABLE, outputPrice: 75 },
  { id: "gpt-x", abilities: { ...ABLE, reasoning: false }, outputPrice: 10 },
  { id: "claude-haiku-x", abilities: ABLE, outputPrice: 4 },
];
let n = 0;
const call = (name: string, args: Record<string, unknown>): ToolCall => ({ id: `c${++n}`, name, arguments: JSON.stringify(args) });
const turn = (calls: ToolCall[]): ModelTurn => ({ text: "", toolCalls: calls, finish: calls.length ? "tool_calls" : "stop", usage: { inputTokens: 1000, outputTokens: 100, cachedInputTokens: 0, chargedMicros: 2000, estimated: false } });

const WEBSITE = "Bygg en webbplats för en padelhall: backend med bokningar, design, frontend, undersidor, villkor och tester.";
const PARTS = [
  { title: "Backend", role: "Builder", areas: ["server"] },
  { title: "Design", role: "Designer", areas: ["styles"] },
  { title: "Frontend", role: "Builder", areas: ["web"] },
  { title: "Pages", role: "Builder", areas: ["pages"] },
  { title: "Terms and docs", role: "Writer", areas: ["docs"] },
];
const STEP_MS = 40;

// A fake AI where every model turn takes STEP_MS; it records when each turn ran, per agent.
function website(intervals: { agent: string; start: number; end: number }[], replies: string[]): ModelClient {
  const lead = [
    () => turn(PARTS.map((p) => call("delegate", { ...p, instructions: `Build ${p.title}.`, need: "standard" }))),
    () => turn([call("wait_for_agents", {})]),
    () => turn([call("finish", { status: "done", summary: "Website done." })]),
  ];
  let at = 0;
  const workerSteps = new Map<string, number>();
  return {
    name: "fake",
    async turn(r: TurnRequest) {
      const agent = r.metadata.agent ?? "?";
      const start = performance.now();
      await new Promise((d) => setTimeout(d, STEP_MS));
      intervals.push({ agent, start, end: performance.now() });
      const lastTool = [...r.messages].reverse().find((m) => m.role === "tool") as { content: string } | undefined;
      if (lastTool && agent === "Lead") replies.push(lastTool.content);
      if (r.system.includes("lead engineer")) return (lead[at++] ?? (() => turn([call("finish", { status: "done", summary: "done" })])))();
      const step = workerSteps.get(agent) ?? 0;
      workerSteps.set(agent, step + 1);
      if (step === 0) return turn([call("write_file", { path: `${PARTS.find((p) => agent.startsWith(p.role))?.areas[0] ?? "x"}/${agent.replace(/\W/g, "")}.txt`, content: "ok" })]);
      return turn([call("finish", { status: "done", summary: `${agent} done` })]);
    },
  };
}

function peak(intervals: { start: number; end: number }[]): number {
  const edges = intervals.flatMap((i) => [[i.start, 1], [i.end, -1]] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let now = 0, max = 0;
  for (const [, d] of edges) { now += d; max = Math.max(max, now); }
  return max;
}

async function measure(qualityFirst: boolean) {
  const intervals: { agent: string; start: number; end: number }[] = [];
  const replies: string[] = [];
  const t0 = performance.now();
  const r = await new ToolEngine({ folder: dir, goal: WEBSITE, ...(qualityFirst ? { currentRequest: WEBSITE, qualityFirst: true } : {}), client: website(intervals, replies), models: MODELS, commands: false, browse: false, approve: async () => true }).run();
  const workers = new Set(intervals.filter((i) => i.agent !== "Lead").map((i) => i.agent));
  return { status: r.status, wallMs: Math.round(performance.now() - t0), calls: intervals.length, workers: workers.size, peak: peak(intervals), refused: replies.filter((c) => /No more agents/.test(c)).length };
}

describe("parallel work on a website job", () => {
  it("sizes a website build that also asks for tests as a build, not as test work", () => {
    const a = assessTask({ surface: "tool-engine", text: WEBSITE, message: WEBSITE, agentic: true, qualityFirst: true });
    expect(a.reasons).toContain("substantial implementation");
    expect(a.need).toBe("strong");
  });

  it("runs at least three parts at the same time with Orqestra AI (quality first) and with an own connection", async () => {
    for (const qualityFirst of [true, false]) {
      const m = await measure(qualityFirst);
      console.log("PARALLEL", qualityFirst ? "quality-first" : "own", JSON.stringify(m));
      expect(m.status).toBe("done");
      expect(m.workers).toBeGreaterThanOrEqual(3);
      expect(m.peak).toBeGreaterThanOrEqual(3);
      // The run's own limit of agents at the same time (maxParallel 4) still holds.
      expect(m.peak).toBeLessThanOrEqual(4);
    }
  });

  it("answers a simple question with one model and no other agents", async () => {
    const intervals: { agent: string; start: number; end: number }[] = [];
    const client: ModelClient = { name: "fake", async turn(r) { intervals.push({ agent: r.metadata.agent ?? "?", start: 0, end: 0 }); return turn([call("finish", { status: "done", summary: "4" })]); } };
    const r = await new ToolEngine({ folder: dir, goal: "Vad är 2+2?", currentRequest: "Vad är 2+2?", qualityFirst: true, client, models: MODELS, commands: false, browse: false }).run();
    expect(r.status).toBe("done");
    expect(new Set(intervals.map((i) => i.agent))).toEqual(new Set(["Lead"]));
    expect(r.summary).not.toMatch(/at most \d+ agents/);
  });
});
