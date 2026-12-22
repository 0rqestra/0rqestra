import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type TeamEvent } from "./runner.js";
import { parseAgents } from "./team-service.js";

// One connection (Orqestra AI) offers models from several families. A model that fails with a provider error is not
// asked again in the run: the agent continues on another family's model, so one model's outage does not fail the run.

const isReview = (p: string) => /<orqestra-review>/.test(p) && /review/i.test(p.slice(0, 400));
const approve = `<orqestra-review>${JSON.stringify({ approved: true, problems: [] })}</orqestra-review>`;

class Gateway implements ProviderAdapter {
  readonly id = "claude" as const;
  asked: { model: string | null | undefined; review: boolean }[] = [];
  constructor(private readonly broken: Set<string>) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    const review = isReview(request.text);
    this.asked.push({ model: request.model, review });
    const q = new EventQueue<ChatEvent>();
    setTimeout(() => {
      if (request.model && this.broken.has(request.model)) q.push({ type: "failed", reason: "provider_error", message: "Upstream returned 502.", text: "" });
      else q.push({ type: "completed", text: review ? approve : `Done.\n<orqestra-file path="index.html">\n<h1>Hi</h1>\n</orqestra-file>`, usage: null, limits: [] });
      q.end();
    }, 5);
    return { events: q, stop: () => { q.push({ type: "cancelled", text: "" }); q.end(); } };
  }
}

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-fallback-")); fs.mkdirSync(path.join(dir, "ws")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const plan = () => parsePlan({ goal: "Site", tasks: [{ id: "t1", title: "Build the page", role: "Builder", goal: "Write index.html.", dependsOn: [], deliverables: ["index.html"] }] }, ["Builder", "Code Reviewer"]);
const toolModels = { conn_orqestraai: [{ id: "kimi-k2.6", efforts: [] }, { id: "claude-opus-5-5", efforts: [] }, { id: "claude-fable-5-2", efforts: [] }, { id: "claude-sonnet-4-6", efforts: [] }, { id: "gpt-5.5", efforts: [] }] };
const unused = () => { throw new Error("not used"); };

async function run(broken: string[], pinned = false) {
  const gateway = new Gateway(new Set(broken));
  const events: TeamEvent[] = [];
  const agents = parseAgents([
    { id: "b", name: "Ängsdesigner", role: "Builder", priority: 1, tool: "conn_orqestraai", model: "kimi-k2.6", effort: null, ...(pinned ? { modelPinned: true } : {}) },
    { id: "r", name: "Reviewer", role: "Code Reviewer", priority: 1, tool: "conn_orqestraai", model: "gpt-5.5", effort: null },
  ]);
  const adapters = { claude: { status: unused, chat: unused } as unknown as ProviderAdapter, codex: { status: unused, chat: unused } as unknown as ProviderAdapter, connections: { adapter: () => gateway, statuses: async () => [] } };
  await new TeamRun({ plan: plan(), agents, adapters, workspace: path.join(dir, "ws"), cwd: dir, emit: (e) => void events.push(e), toolModels }).start();
  return { gateway, finished: events.find((e) => e.type === "run-finished") as Extract<TeamEvent, { type: "run-finished" }> };
}

describe("a failing model on a multi-model connection", () => {
  it("is replaced by another family's model after a provider error, and the run finishes", async () => {
    const { gateway, finished } = await run(["kimi-k2.6"]);
    const work = gateway.asked.filter((a) => !a.review).map((a) => a.model);
    expect(work[0]).toBe("kimi-k2.6");
    expect(work.slice(1).length).toBeGreaterThan(0);
    expect(work.slice(1).every((m) => m !== "kimi-k2.6")).toBe(true);
    expect(finished.status).toBe("done");
    expect(finished.summary).toContain("continued on");
  });

  it("never switches to a frontier model or a dearer class than the one that failed", async () => {
    const { gateway } = await run(["kimi-k2.6"]);
    const retries = gateway.asked.filter((a) => !a.review).slice(1).map((a) => a.model);
    expect(retries).not.toContain("claude-fable-5-2");
    expect(retries).not.toContain("claude-opus-5-5");
  });

  it("keeps a model the person chose for their own agent, and says how to change it", async () => {
    const { gateway, finished } = await run(["kimi-k2.6"], true);
    expect(gateway.asked.filter((a) => !a.review).every((a) => a.model === "kimi-k2.6")).toBe(true);
    expect(finished.status).not.toBe("done");
    expect(finished.summary).toContain("the model you chose for Ängsdesigner");
  });

  it("keeps a model that works", async () => {
    const { gateway, finished } = await run([]);
    expect(gateway.asked.filter((a) => !a.review).map((a) => a.model)).toEqual(["kimi-k2.6"]);
    expect(finished.status).toBe("done");
  });
});
