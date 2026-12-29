import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccessService } from "../access/access-service.js";
import { AccessStore } from "../access/access-store.js";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";
// @ts-expect-error The browser module is plain JavaScript.
import { applyTeamEvent, autoRecovery, newTeamRun } from "../../ui/live-chat.mjs";

// An agent that lacks read access to the person's folder: only the person can give it. It is told once and may deliver
// without; asking again stops the task, instead of eight rounds of questions and two new plans.

let dir: string;
let library: string;
let workspace: string;
beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-access-stop-")));
  library = path.join(dir, "library");
  workspace = path.join(dir, "workspace");
  for (const d of [path.join(library, "docs"), workspace]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(library, "docs", "api.md"), "GET /orders\n");
  fs.writeFileSync(path.join(library, ".env"), "KEY=x");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

class Tool implements ProviderAdapter {
  requests: ChatRequest[] = [];
  constructor(readonly id: ProviderId, private readonly answer: (n: number) => string) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    this.requests.push(request);
    const q = new EventQueue<ChatEvent>();
    q.push({ type: "completed", text: this.answer(this.requests.length), usage: { inputTokens: 1, outputTokens: 1 }, limits: [] });
    q.end();
    return { events: q, stop() {} };
  }
}

const builder: TeamAgent = { id: "bu", name: "Bo", role: "Builder", priority: 1, tool: "codex", model: null, effort: null, agentKey: "bo" };
const reviewer: TeamAgent = { id: "rv", name: "Vera", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null, agentKey: "vera" };
const delivery = '<orqestra-file path="src/orders.js">\nfetch("/orders");\n</orqestra-file>\n<orqestra-brief>{"summary": "Built.", "verified": [], "unresolved": []}</orqestra-brief>';
const need = (kind: string, ref: string) => `<orqestra-need>[{"kind": "${kind}", "ref": "${ref}", "why": "the API"}]</orqestra-need>`;

// Agents read and change a project's folders unless the person says otherwise, so these start from one who did.
async function run(answer: (n: number, folderId: string) => string, setup: (store: AccessStore, folderId: string) => void = (store) => { store.setAgent("p1", "bo", {}); }) {
  const store = new AccessStore(path.join(dir, "data"));
  const folder = store.addFolder("p1", library).folders[0]!;
  setup(store, folder.id);
  const service = new AccessService(store, () => workspace);
  const codex = new Tool("codex", (n) => answer(n, folder.id));
  const claude = new Tool("claude", () => '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>');
  const plan = parsePlan({ goal: "Orders", tasks: [{ id: "t1", title: "Build orders", role: "Builder", goal: "Build it.", dependsOn: [], deliverables: ["src/orders.js"] }] }, ["Builder", "Code Reviewer"]);
  let shown = newTeamRun("run1", plan, 0);
  const events: TeamEvent[] = [];
  await new TeamRun({ plan, agents: [builder, reviewer], adapters: { claude, codex }, workspace, cwd: workspace, emit: (e) => { events.push(e); shown = applyTeamEvent(shown, e); }, computer: service.gateFor("p1", "run1"), library: service.library("p1", library, () => [builder.agentKey, reviewer.agentKey])! }).start();
  return { calls: codex.requests.length, requests: codex.requests, shown, task: shown.tasks[0], events };
}

describe("a task whose agent may not read the person's folder", () => {
  for (const [how, ask] of [
    ["new files each time", (n: number, id: string) => need("computer", `${id}/docs/api${n}.md`)],
    ["the same file again", (_n: number, id: string) => need("computer", `${id}/docs/api.md`)],
    ["searches", (n: number) => need("search", `orders ${n}`)],
    ["a plain file that is only in the unshared folder", () => need("file", "docs/api.md")],
  ] as const) {
    it(`stops at the second request (${how}), says what to allow and plans nothing new`, async () => {
      const { calls, task, shown } = await run(ask);
      expect(calls).toBe(2);
      expect(task).toMatchObject({ status: "blocked", reason: { kind: "access", agentName: "Bo", title: expect.stringMatching(/Bo may not read your project folder/) } });
      expect(autoRecovery(shown)).toMatchObject({ replan: false, why: "person", kind: "access" });
      expect(shown.decisions ?? []).toEqual([]);
    });
  }

  it("may still deliver without the file: the first refusal stops nothing", async () => {
    const { calls, shown, requests } = await run((n, id) => (n === 1 ? need("computer", `${id}/docs/api.md`) : delivery));
    expect(calls).toBe(2);
    expect(shown.status).toBe("done");
    expect(requests[1]!.text).toMatch(/Only the person can allow it/);
  });

  it("is not stopped by wrong paths or a secret file when it may read the folder", async () => {
    const answers = (n: number, id: string) => (n === 1 ? need("computer", `${id}/docs/missing.md`) : n === 2 ? need("computer", `${id}/docs/gone.md`) : n === 3 ? need("file", ".env") : delivery);
    const { shown } = await run(answers, (store, id) => { store.setFolderShared("p1", id, true); });
    expect(shown.status).toBe("done");
  });
});
