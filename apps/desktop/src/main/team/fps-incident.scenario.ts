import fs from "node:fs";
import path from "node:path";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";

// The multiplayer FPS run that failed, as a deterministic scenario with fake providers (docs/adaptiv-orkestrering.md):
// seven tasks, more requests than the plan allowed, match logic that is rejected three times, a 3D client whose first
// agent never answers, a reviewer whose AI is down, a teammate who edits a file while it is being written, and the
// two-client test that waits for both. It uses only what the engine had before the adaptive orchestration, so the same
// scenario runs against the earlier code for the comparison in that document.

const APPROVE = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
const reject = (problem: string) => `<orqestra-review>${JSON.stringify({ approved: false, problems: [problem] })}</orqestra-review>`;
const isReview = (p: string) => p.includes("Review another agent's work");
const taskOf = (p: string) => /HANDOFF for task ([\w-]+)/.exec(p)?.[1] ?? "?";
const block = (name: string, content: string) => `<orqestra-file path="${name}">\n${content}\n</orqestra-file>`;

const MATCH = "arena/server/match.js";
const STUB = "export const ROUND_SECONDS = 300;\n\nexport function startMatch(players) {\n  // TODO\n}\n\nexport function endMatch() {\n  // TODO\n}\n";
// A provider that never answers gives up after its own limit (ten minutes and more in the app).
export const SILENT_PROVIDER_MS = 1_500;

const task = (id: string, title: string, deliverables: string[], dependsOn: string[] = []) => ({ id, title, role: "Developer", goal: `${title}: deliver ${deliverables.join(", ")}.`, dependsOn, deliverables });
export const FPS_TASKS = [
  task("setup", "Shared protocol, map and package setup", ["arena/shared/protocol.js", "arena/shared/map.js"]),
  task("predator", "Predator AI", ["arena/server/predator.js"], ["setup"]),
  task("lobby", "Lobby and WebSocket server", ["arena/server/lobby.js", "arena/server/index.js"], ["setup"]),
  task("lobbyui", "Lobby interface", ["arena/public/lobby.js"], ["setup"]),
  task("match", "Match logic", [MATCH], ["setup"]),
  task("client", "3D client and HUD", ["arena/public/client.js", "arena/public/hud.js"], ["setup", "lobbyui"]),
  task("e2e", "Two-client test", ["arena/test/two-clients.test.js"], ["lobby", "match", "client"]),
];

export interface FpsResult {
  status: string;
  summary: string;
  tasks: Record<string, string>;
  // Requests the run counted, and how they split between writing and reviewing.
  requests: number;
  work: number;
  reviews: number;
  workByTask: Record<string, number>;
  // Characters sent in all prompts: the input a provider would be paid in tokens for.
  promptChars: number;
  switches: { from: string; to: string }[];
  failedEvents: string[];
  match: string;
  events: TeamEvent[];
  ms: number;
}

export async function runFpsIncident(dir: string, options: Record<string, unknown> = {}): Promise<FpsResult> {
  const write = (rel: string, content: string) => { const file = path.join(dir, rel); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); };
  const read = (rel: string) => (fs.existsSync(path.join(dir, rel)) ? fs.readFileSync(path.join(dir, rel), "utf8") : "");
  write(MATCH, STUB);
  write("package.json", JSON.stringify({ scripts: { build: "vite build", test: "node --test" } }));

  const reviewsOf = new Map<string, number>();
  const log = { work: 0, reviews: 0, promptChars: 0 };
  const workByTask: Record<string, number> = {};
  let version = 0;
  let silent = false;
  let edited = false;
  type Answer = string | { fail: "provider_error" } | { silent: true };
  const answer = (tool: ProviderId, prompt: string): Answer => {
    const id = taskOf(prompt);
    if (isReview(prompt)) {
      // The reviewer on this AI is unavailable.
      if (tool === "codex") return { fail: "provider_error" };
      const n = (reviewsOf.get(id) ?? 0) + 1;
      reviewsOf.set(id, n);
      if (id === "match" && n <= 3) return reject("The match never ends when one player is left.");
      if (id === "lobby" && n === 1) return reject("A player who leaves stays in the list.");
      if (id === "predator" && n === 1) return reject("The wolf still attacks players who are out.");
      return APPROVE;
    }
    if (id === "client" && !silent) { silent = true; return { silent: true }; }
    const files = FPS_TASKS.find((t) => t.id === id)?.deliverables ?? [];
    if (id === "match") {
      // Built on the version the agent was shown (on disk when asked)...
      const current = read(MATCH);
      const next = current.replace(/\/\/ TODO\n|\/\/ match rules \d+\n/, `// match rules ${(version += 1)}\n`);
      // ...and a teammate changes another line of the file while the answer is being written.
      if (!edited) { edited = true; write(MATCH, current.replace("ROUND_SECONDS = 300", "ROUND_SECONDS = 600")); }
      return `Done.\n${block(MATCH, next)}`;
    }
    version += 1;
    return `Done.\n${files.map((f) => block(f, `// ${f} ${version}\nexport default ${version};`)).join("\n")}`;
  };

  const tool = (id: ProviderId): ProviderAdapter => ({
    id,
    async status() { return { provider: id, name: id, installed: true, version: "1", signedIn: true, plan: "pro", subscription: true, models: [], limits: [], problem: null } as ProviderStatus; },
    chat(request: ChatRequest) {
      const review = isReview(request.text);
      log[review ? "reviews" : "work"] += 1;
      if (!review) { const id = taskOf(request.text); workByTask[id] = (workByTask[id] ?? 0) + 1; }
      log.promptChars += request.text.length;
      const queue = new EventQueue<ChatEvent>();
      const out = answer(id, request.text);
      let stopped = false;
      const timer = setTimeout(() => {
        if (typeof out === "string") queue.push({ type: "completed", text: out, usage: { inputTokens: 100, outputTokens: 10 } as never, limits: [] });
        else if ("fail" in out) queue.push({ type: "failed", reason: out.fail, message: "The service is unavailable.", text: "" });
        else queue.push({ type: "failed", reason: "timeout", message: "No answer in time.", text: "" });
        queue.end();
      }, typeof out !== "string" && "silent" in out ? SILENT_PROVIDER_MS : 2);
      return { events: queue, stop: () => { if (stopped) return; stopped = true; clearTimeout(timer); queue.push({ type: "cancelled", text: "" }); queue.end(); } };
    },
  }) as ProviderAdapter;

  const agent = (id: string, role: string, priority: number, providerId: ProviderId): TeamAgent => ({ id, name: id, role, priority, tool: providerId, model: null, effort: null });
  const agents = [agent("Cody", "Developer", 1, "codex"), agent("Clara", "Developer", 1, "claude"), agent("Rex", "Reviewer", 1, "codex"), agent("Ria", "Reviewer", 2, "claude")];
  const checks = {
    mode: "local" as const,
    async run(id: "install" | "typecheck" | "build" | "test") {
      const built = id !== "build" || /match rules/.test(read(MATCH));
      return { id, ok: built, code: built ? 0 : 1, output: built ? "" : `${MATCH}: nothing to build`, ms: 1, note: id === "build" ? (built ? "the project builds" : "the build failed") : id === "test" ? "3 tests pass" : "packages installed" };
    },
  };
  const events: TeamEvent[] = [];
  const t0 = Date.now();
  const run = new TeamRun({ plan: parsePlan({ goal: "A multiplayer FPS in a wilderness", tasks: FPS_TASKS }, ["Developer", "Reviewer", "Manager"]), agents, adapters: { codex: tool("codex"), claude: tool("claude") }, workspace: dir, cwd: dir, checks, emit: (e: TeamEvent) => void events.push(e), ...options } as never);
  await run.start();

  const finished = events.filter((e): e is Extract<TeamEvent, { type: "run-finished" }> => e.type === "run-finished").at(-1)!;
  return {
    status: finished.status,
    summary: finished.summary,
    tasks: Object.fromEntries(FPS_TASKS.map((t) => [t.id, run.statusOf(t.id) ?? "?"])),
    requests: finished.calls,
    ...log,
    workByTask,
    switches: events.filter((e): e is Extract<TeamEvent, { type: "switch" }> => e.type === "switch").map((e) => ({ from: e.fromName, to: e.toName })),
    failedEvents: events.filter((e): e is Extract<TeamEvent, { type: "task" }> => e.type === "task" && e.status === "failed").map((e) => e.taskId),
    match: read(MATCH),
    events,
    ms: Date.now() - t0,
  };
}
