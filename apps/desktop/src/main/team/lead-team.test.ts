import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan, type Plan } from "./plan.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";
import { TOOL_LEAD, TOOL_SPECIALIST } from "./tool-prompts.js";

// Work modes in a run (work-mode.ts) with agent tools on: a lead with specialists, and one lead builder. The fake AI
// works like one with tools: it writes files into its work folder and reports what it found there when it started.
// No real Claude Code or Codex is started.

let dir: string;
let ws: string;
let copies: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-lead-run-"));
  ws = path.join(dir, "workspace");
  copies = path.join(dir, "copies");
  fs.mkdirSync(ws);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const approve = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
interface Seen { request: ChatRequest; agent: string; files: string[]; inFolder: Record<string, string | null> }
type Work = Record<string, string>;

class ToolFake implements ProviderAdapter {
  readonly runsTools = true;
  readonly takesSession = true;
  seen: Seen[] = [];
  constructor(readonly id: ProviderId, private readonly work: (agent: string, files: string[]) => Work, private readonly look: string[] = []) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    const all = `${request.stable ?? ""}\n${request.text}`;
    const review = all.includes("Review another agent's work") || all.includes("<orqestra-review>");
    let text = approve;
    if (!review) {
      const agent = /Your name in the team: ([^.\n]+)\./.exec(request.text)?.[1] ?? "";
      const files = /Deliver exactly these files: ([^\n]+)/.exec(request.text)?.[1]?.split(", ").map((x) => x.trim().replace(/\.$/, "")) ?? [];
      const folder = request.workFolder ?? "/nowhere";
      const inFolder = Object.fromEntries(this.look.map((p) => { try { return [p, fs.readFileSync(path.join(folder, p), "utf8")]; } catch { return [p, null]; } }));
      this.seen.push({ request, agent, files, inFolder });
      for (const [p, c] of Object.entries(this.work(agent, files))) { fs.mkdirSync(path.dirname(path.join(folder, p)), { recursive: true }); fs.writeFileSync(path.join(folder, p), c); }
      text = "› Ran `npm start`\n\nBuilt it; it starts.";
    }
    const queue = new EventQueue<ChatEvent>();
    setTimeout(() => { queue.push({ type: "completed", text, usage: { inputTokens: 100, outputTokens: 40 }, limits: [] }); queue.end(); }, 5);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

const roles = ["Developer", "Code Reviewer"];
const agent = (id: string, name: string, tool: "claude" | "codex", role = "Developer"): TeamAgent => ({ id, name, role, priority: id === "lead" ? 0 : 1, tool, model: null, effort: null });
const lead = agent("lead", "Lead", "claude");
const server = agent("s1", "Server builder", "codex");
const client = agent("s2", "Client builder", "claude");
const reviewer = agent("r1", "Reviewer", "codex", "Code Reviewer");

async function run(plan: Plan, adapters: { claude: ToolFake; codex: ToolFake }, agents: TeamAgent[], more: Partial<ConstructorParameters<typeof TeamRun>[0]> = {}) {
  const events: TeamEvent[] = [];
  await new TeamRun({ plan, agents, adapters, workspace: ws, cwd: dir, agentTools: true, toolCopies: copies, mode: "auto", emit: (e) => void events.push(e), ...more }).start();
  return { events, finished: events.at(-1) as Extract<TeamEvent, { type: "run-finished" }> };
}

const SKELETON_PKG = JSON.stringify({ name: "gym", scripts: { start: "node src/main.js" }, dependencies: { three: "^0.160.0" } }, null, 2);

describe("a lead with specialists, all with tools", () => {
  const saas = () => parsePlan({ goal: "A complete SaaS app for gym bookings with a frontend, a backend API, a database and billing", tasks: [
    { id: "t1", title: "Skeleton", role: "Developer", goal: "The runnable skeleton", dependsOn: [], deliverables: ["package.json", "src/main.js"] },
    { id: "t2", title: "Server", role: "Developer", goal: "The API", dependsOn: ["t1"], deliverables: ["server/api.js"] },
    { id: "t3", title: "Client", role: "Developer", goal: "The screens", dependsOn: ["t1"], deliverables: ["client/app.js"] },
    { id: "t4", title: "Integrate", role: "Developer", goal: "Integrate, run, test and polish", dependsOn: ["t2", "t3"], deliverables: ["src/wire.js"] },
  ] }, roles);

  it("builds the skeleton first, gives the areas to specialists in copies made from it, and integrates in the lead's copy", async () => {
    const work = (name: string, files: string[]): Work => {
      if (files.includes("src/main.js")) return { "package.json": SKELETON_PKG, "src/main.js": "// skeleton\n" };
      if (files.includes("server/api.js")) return { "server/api.js": "export const api = 1;\n", "package.json": JSON.stringify({ name: "gym", scripts: { start: "node other.js", "start:api": "node server/api.js" }, dependencies: { three: "^0.160.0", express: "^4.19.0" } }, null, 2) };
      if (files.includes("client/app.js")) return { "client/app.js": "export const app = 1;\n", "src/main.js": "// specialist tried to change the skeleton\n" };
      if (files.includes("src/wire.js")) return { "src/wire.js": "import '../server/api.js';\nimport '../client/app.js';\nimport './extra.js';\n", "src/main.js": "import './wire.js';\n", "server/api.js": "export const api = 2; // polished by the lead\n", "src/extra.js": "export const extra = true;\n" };
      throw new Error(`unexpected task for ${name}`);
    };
    const look = ["src/main.js", "server/api.js", "client/app.js"];
    const claude = new ToolFake("claude", work, look);
    const codex = new ToolFake("codex", work, look);
    const { events, finished } = await run(saas(), { claude, codex }, [lead, server, client, reviewer]);
    expect(finished.status).toBe("done");
    expect(events).toContainEqual(expect.objectContaining({ type: "mode", mode: "team", work: "lead_specialists", lead: ["t1", "t4"] }));
    const seen = [...claude.seen, ...codex.seen];
    const of = (file: string) => seen.find((s) => s.files.includes(file))!;
    const [skeleton, api, app, wire] = [of("src/main.js"), of("server/api.js"), of("client/app.js"), of("src/wire.js")];
    // The lead builder does the skeleton and the integration, in one copy, with its conversation continued.
    expect(skeleton.agent).toBe("Lead");
    expect(wire.agent).toBe("Lead");
    expect(wire.request.workFolder).toBe(skeleton.request.workFolder);
    expect(wire.request.session?.resume).toBe(true);
    expect(wire.request.text).toContain(TOOL_LEAD.split("\n")[0]);
    // Specialists work in their own copies, made from the project with the lead's skeleton in it.
    expect(new Set([api.agent, app.agent])).toEqual(new Set(["Server builder", "Client builder"]));
    for (const s of [api, app]) {
      expect(s.request.workFolder).not.toBe(skeleton.request.workFolder);
      expect(s.inFolder["src/main.js"]).toBe("// skeleton\n");
      expect(s.request.text).toContain(TOOL_SPECIALIST);
      expect(s.request.text).not.toContain(TOOL_LEAD.split("\n")[0]);
    }
    // The lead's copy was brought up to date with the specialists' merged deliveries before it integrated.
    expect(wire.inFolder).toMatchObject({ "server/api.js": "export const api = 1;\n", "client/app.js": "export const app = 1;\n" });
    // The lead may polish a specialist's file, change its own skeleton and add a new file; a specialist may not change the
    // skeleton (its attempt was not applied).
    expect(fs.readFileSync(path.join(ws, "server/api.js"), "utf8")).toBe("export const api = 2; // polished by the lead\n");
    expect(fs.readFileSync(path.join(ws, "src/extra.js"), "utf8")).toBe("export const extra = true;\n");
    expect(fs.readFileSync(path.join(ws, "src/main.js"), "utf8")).toBe("import './wire.js';\n");
    expect(JSON.stringify(events)).toContain("src/main.js (outside this task's files)");
    // The server specialist's new library is merged into the lead's package.json; its changed start script is not.
    const pkg = JSON.parse(fs.readFileSync(path.join(ws, "package.json"), "utf8"));
    expect(pkg.dependencies).toEqual({ three: "^0.160.0", express: "^4.19.0" });
    expect(pkg.scripts).toEqual({ start: "node src/main.js", "start:api": "node server/api.js" });
    expect(JSON.stringify(events)).toContain("scripts.start: kept");
    expect(fs.readdirSync(copies)).toEqual([]);
  });

  it("keeps one lead builder when the plan has no separable areas", async () => {
    const plan = parsePlan({ goal: "A complete SaaS app with a frontend, a backend API, a database and billing", tasks: [
      { id: "a", title: "A", role: "Developer", goal: "A", dependsOn: [], deliverables: ["a.js"] },
      { id: "b", title: "B", role: "Developer", goal: "B", dependsOn: [], deliverables: ["b.js"] },
    ] }, roles);
    const work = (_n: string, files: string[]): Work => Object.fromEntries(files.map((f) => [f, `// ${f}\n`]));
    const claude = new ToolFake("claude", work);
    const codex = new ToolFake("codex", work);
    const { events, finished } = await run(plan, { claude, codex }, [lead, server, client, reviewer]);
    expect(finished.status).toBe("done");
    expect(events).toContainEqual(expect.objectContaining({ type: "mode", mode: "solo", work: "lead" }));
    const seen = [...claude.seen, ...codex.seen];
    expect(seen.map((s) => s.agent)).toEqual(["Lead", "Lead"]);
    expect(seen[1]!.request.workFolder).toBe(seen[0]!.request.workFolder);
  });
});

describe("one lead builder for a coupled product", () => {
  it("gives every task of a game to the lead, who may change what an earlier task wrote", async () => {
    const plan = parsePlan({ goal: "An advanced 3D racing game", tasks: [
      { id: "core", title: "Core", role: "Developer", goal: "Core loop", dependsOn: [], deliverables: ["game.js"] },
      { id: "cars", title: "Cars", role: "Developer", goal: "Cars", dependsOn: [], deliverables: ["cars.js"] },
      { id: "hud", title: "HUD", role: "Developer", goal: "HUD", dependsOn: [], deliverables: ["hud.js"] },
    ] }, roles);
    const work = (_n: string, files: string[]): Work => files.includes("hud.js") ? { "hud.js": "// hud\n", "game.js": "// core, fixed while adding the hud\n" } : Object.fromEntries(files.map((f) => [f, `// ${f}\n`]));
    const claude = new ToolFake("claude", work);
    const codex = new ToolFake("codex", work);
    const { events, finished } = await run(plan, { claude, codex }, [server, lead, client, reviewer]);
    expect(finished.status).toBe("done");
    expect(events).toContainEqual(expect.objectContaining({ type: "mode", mode: "solo", work: "lead" }));
    const seen = [...claude.seen, ...codex.seen];
    expect(new Set(seen.map((s) => s.agent)).size).toBe(1);
    expect(new Set(seen.map((s) => s.request.workFolder)).size).toBe(1);
    expect(fs.readFileSync(path.join(ws, "game.js"), "utf8")).toBe("// core, fixed while adding the hud\n");
  });

  it("decides from the plan's shape as before when agent tools are off", async () => {
    const plan = parsePlan({ goal: "An advanced 3D racing game", tasks: [
      { id: "core", title: "Core", role: "Developer", goal: "Core loop", dependsOn: [], deliverables: ["game.js"] },
    ] }, roles);
    const claude = new ToolFake("claude", () => ({}));
    const codex = new ToolFake("codex", () => ({}));
    const { events } = await run(plan, { claude, codex }, [lead, reviewer], { agentTools: false });
    const mode = events.find((e) => e.type === "mode") as Extract<TeamEvent, { type: "mode" }>;
    expect(mode).toMatchObject({ mode: "solo" });
    expect(mode.work).toBeUndefined();
  });
});
