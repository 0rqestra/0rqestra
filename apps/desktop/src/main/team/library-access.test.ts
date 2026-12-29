import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccessService } from "../access/access-service.js";
import { AccessStore } from "../access/access-store.js";
import { VirtualResources } from "../workspace/virtual-resources.js";
import { Workspaces } from "../workspace/index.js";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";

// A team works in the app's own folder. A Library in a folder on this computer that is shared with every agent
// reaches them there: the plan's references, a plain file request and its pictures, read with their permission.

let dir: string;
let library: string;
let workspace: string;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-team-library-")));
  library = path.join(dir, "library");
  workspace = path.join(dir, "workspace");
  for (const d of [path.join(library, "docs"), path.join(library, "design"), workspace]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(library, "docs", "api.md"), "# Orders API\nGET /orders returns the orders.\n");
  fs.writeFileSync(path.join(library, "docs", "rules.md"), "Money is shown in SEK.\n");
  fs.writeFileSync(path.join(library, "design", "logo.png"), PNG);
  fs.writeFileSync(path.join(library, ".env"), "KEY=top-secret");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

class Tool implements ProviderAdapter {
  requests: ChatRequest[] = [];
  readonly takesImages: boolean;
  constructor(readonly id: ProviderId, private readonly answer: (prompt: string, n: number) => string) { this.takesImages = id === "claude" || id === "codex"; }
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    this.requests.push(request);
    const q = new EventQueue<ChatEvent>();
    q.push({ type: "completed", text: this.answer(request.text, this.requests.length), usage: { inputTokens: 1, outputTokens: 1 }, limits: [] });
    q.end();
    return { events: q, stop() {} };
  }
}

const builder: TeamAgent = { id: "bu", name: "Bo", role: "Builder", priority: 1, tool: "codex", model: null, effort: null, agentKey: "bo" };
const reviewer: TeamAgent = { id: "rv", name: "Vera", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null, agentKey: "vera" };
const plan = () => parsePlan({ goal: "An orders page", tasks: [
  { id: "t1", title: "Build the orders page", role: "Builder", goal: "Build the orders page.", dependsOn: [], deliverables: ["src/orders.js"],
    handoff: { references: [{ file: "docs/api.md", why: "The API", full: true }, { file: "design/logo.png", why: "The logo" }], acceptance: ["Lists the orders"] } },
] }, ["Builder", "Code Reviewer"]);
const delivery = '<orqestra-file path="src/orders.js">\nfetch("/orders");\n</orqestra-file>\n<orqestra-brief>{"summary": "Built.", "verified": [], "unresolved": []}</orqestra-brief>';
const approve = () => '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';

async function run(shared: boolean, answer: (prompt: string, n: number) => string = () => delivery) {
  const store = new AccessStore(path.join(dir, "data"));
  const folder = store.addFolder("p1", library).folders[0]!;
  if (shared) store.setFolderShared("p1", folder.id, true);
  const service = new AccessService(store, () => workspace);
  const codex = new Tool("codex", answer);
  const claude = new Tool("claude", approve);
  const events: TeamEvent[] = [];
  await new TeamRun({ plan: plan(), agents: [builder, reviewer], adapters: { claude, codex }, workspace, cwd: workspace, emit: (e) => events.push(e), computer: service.gateFor("p1", "run1"), library: service.library("p1", library)! }).start();
  return { codex, claude, events };
}

describe("a team run with a shared Library on this computer", () => {
  it("attaches the plan's Library references: text in the prompt, pictures as pictures", async () => {
    const { codex, events } = await run(true);
    expect(events.at(-1)).toMatchObject({ status: "done" });
    const first = codex.requests[0]!;
    expect(first.text).toContain("GET /orders returns the orders.");
    expect(first.text).not.toContain("is not in the project folder");
    expect(first.attachments?.map((a) => [a.name, a.kind, a.path])).toEqual([["logo.png", "image", path.join(library, "design", "logo.png")]]);
    expect(first.text).toContain("A picture (image/png");
  });

  it("tells every agent never to ask the person for secrets", async () => {
    const { codex } = await run(true);
    expect(codex.requests[0]!.text).toContain("Never ask the person for passwords, keys, tokens or what is in a .env or key file");
  });

  it("answers a plain file request from the Library and refuses its secrets", async () => {
    const { codex, events } = await run(true, (_p, n) => n === 1
      ? '<orqestra-need>[{"kind": "file", "ref": "docs/rules.md", "why": "rules"}, {"kind": "file", "ref": ".env", "why": "config"}]</orqestra-need>'
      : delivery);
    expect(events.at(-1)).toMatchObject({ status: "done" });
    expect(codex.requests[1]!.text).toContain("Money is shown in SEK.");
    expect(codex.requests.map((r) => r.text).join("\n")).not.toContain("top-secret");
  });

  it("does not reach a Library that is not shared and not ticked", async () => {
    const { codex, events } = await run(false);
    expect(events.some((e) => e.type === "task" && e.status === "blocked")).toBe(true);
    expect(codex.requests).toHaveLength(0);
  });

  it("edits a Library file as a change: the edit block applies to its text and the reviewer sees a diff", async () => {
    fs.mkdirSync(path.join(library, "src"), { recursive: true });
    fs.writeFileSync(path.join(library, "src", "orders.js"), "const limit = 10;\nfetch(\"/orders\");\n");
    const edit = '<orqestra-edit path="src/orders.js">\n<<<<<<< SEARCH\nconst limit = 10;\n=======\nconst limit = 25;\n>>>>>>> REPLACE\n</orqestra-edit>\n<orqestra-brief>{"summary": "Raised.", "verified": [], "unresolved": []}</orqestra-brief>';
    const { codex, claude, events } = await run(true, () => edit);
    expect(events.at(-1)).toMatchObject({ status: "done" });
    expect(codex.requests[0]!.text).toContain("your current version, from the Workspace Library");
    expect(fs.readFileSync(path.join(workspace, "src", "orders.js"), "utf8")).toContain("const limit = 25;");
    expect(claude.requests[0]!.text).toContain("-const limit = 10;");
    expect(claude.requests[0]!.text).toContain("+const limit = 25;");
    // The person's Library file itself is never written by the team.
    expect(fs.readFileSync(path.join(library, "src", "orders.js"), "utf8")).toContain("const limit = 10;");
  });

  it("sends no pictures to an AI that cannot take them, and says what they are", async () => {
    const store = new AccessStore(path.join(dir, "data"));
    const folder = store.addFolder("p1", library).folders[0]!;
    store.setFolderShared("p1", folder.id, true);
    const service = new AccessService(store, () => workspace);
    const gemini = new Tool("gemini", () => delivery);
    const claude = new Tool("claude", approve);
    const events: TeamEvent[] = [];
    await new TeamRun({ plan: plan(), agents: [{ ...builder, tool: "gemini" }, reviewer], adapters: { claude, gemini } as never, workspace, cwd: workspace, emit: (e) => events.push(e), computer: service.gateFor("p1", "run1"), library: service.library("p1", library)! }).start();
    expect(events.at(-1)).toMatchObject({ status: "done" });
    expect(gemini.requests[0]!.attachments).toBeUndefined();
    expect(gemini.requests[0]!.text).toContain("A picture (image/png");
    expect(service.recent("p1").some((e) => e.target.endsWith("logo.png") && e.allowed)).toBe(true);
  });

  // What the app runs: the team works in the app's own project folder, read through virtual resources.
  it("works with the app's own workspace and virtual resources, without false \"file changed\" retries", async () => {
    const store = new AccessStore(path.join(dir, "data"));
    const folder = store.addFolder("p1", library).folders[0]!;
    store.setFolderShared("p1", folder.id, true);
    const workspaces = new Workspaces(path.join(dir, "app"), { checkoutFor: () => null, grantedFolders: () => [], repoOf: () => null });
    const run = workspaces.dir("p1", "team-run");
    const service = new AccessService(store, (id) => workspaces.dir(id, "team-run"));
    const virtualResources = new VirtualResources(workspaces.resolver.resolve("p1", "team-run"), service);
    const codex = new Tool("codex", (_p, n) => n === 1
      ? '<orqestra-need>[{"kind": "file", "ref": "docs/rules.md", "why": "rules"}]</orqestra-need>' : delivery);
    const claude = new Tool("claude", approve);
    const events: TeamEvent[] = [];
    await new TeamRun({ plan: plan(), agents: [builder, reviewer], adapters: { claude, codex }, workspace: run, cwd: run, emit: (e) => events.push(e), computer: service.gateFor("p1", "run1"), virtualResources, library: service.library("p1", library)! }).start();
    expect(events.at(-1)).toMatchObject({ status: "done" });
    expect(codex.requests[0]!.text).toContain("GET /orders returns the orders.");
    expect(codex.requests[1]!.text).toContain("Money is shown in SEK.");
    expect(codex.requests).toHaveLength(2);
    expect(claude.requests[0]!.text).toContain("GET /orders returns the orders.");
  });
});
