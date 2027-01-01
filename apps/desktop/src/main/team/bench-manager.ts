import type { ChatService } from "../chat-service";
import type { ChatEvent, ProviderStatus, RouteDetails, Usage } from "../providers/types";
import { PROJECT_NEEDED } from "../visual-format";

// The Manager's side of the benchmark's headless run (bench.ts, entry "manager"): the raw prompt goes where the app
// sends it. First to Chats (the general chat), whose triage makes a build request a project (PROJECT_NEEDED), then to
// the new project's Manager through the app's own ChatService, with the payload the window sends (App.jsx sendLive):
// the window's default target (Auto when more than one AI is ready), the project's team and the Manager's skills. The
// Manager decides intent, model and level there, and ends with a plan or a brief for the Planner, as in the app.

// The window's plain-JavaScript helpers the Manager step needs (src/ui/live-chat.mjs), passed in with the others.
export interface ManagerHelpers {
  teamMembers(graph: unknown, statuses: unknown, busy?: Set<string>): unknown[];
  managerSkillRefs(graph: unknown): Record<string, unknown>;
  effectiveTarget(target: unknown, statuses: unknown): { provider: string; model: string | null; effort: string | null };
  parsePlan(raw: string): { body: string; plan: unknown | null };
  parsePlanRequest(raw: string): { body: string; brief: string | null };
  parseQuestion?(raw: string): { question: unknown | null };
  parseRemember?(raw: string): { text: string };
  starterTeam?(graph: unknown, statuses: unknown): { graph: unknown };
}

// What one Manager reply came to. project: the triage made it a project; plan: the Manager planned itself; brief: it
// asked the Planner; question: it asked the person (nobody answers in the benchmark); answer: it only answered.
export type ManagerOutcome = "project" | "plan" | "brief" | "question" | "answer" | "failed" | "cancelled";

export interface ManagerTurn {
  round: number;
  purpose: "triage" | "plan" | "replan";
  outcome: ManagerOutcome;
  // Who answered: the last model call the reply started, and how it was chosen (the route shown under a reply).
  provider: string | null;
  model: string | null;
  effort: string | null;
  route: Pick<RouteDetails, "provider" | "model" | "effort" | "complexity" | "chosenBy" | "taskType" | "why"> | null;
  // Every model call the reply made (ChatEvent completed.calls), for the usage and the report.
  calls: { purpose: string; provider: string; model: string | null; effort: string | null; inputTokens: number | null; cachedInputTokens: number | null; outputTokens: number | null }[];
  usage: Usage | null;
  startMs: number;
  endMs: number;
  text: string;
  message?: string;
}

const REQUEST_PREFIX = "bench-chat-";

// The new project's team (App.jsx initialGraph: a chat made a project has only its Manager). "starter-team" is the
// team the New project dialog can add (starterTeam: a Planner, two Builders and a reviewer).
export function startGraph(kind: "manager-only" | "starter-team", statuses: ProviderStatus[], ui: ManagerHelpers): unknown {
  const graph = { nodes: [{ id: "manager", name: "Manager", role: "Manager", priority: 1, agent: null }], edges: [] };
  if (kind === "starter-team" && ui.starterTeam) return ui.starterTeam(graph, statuses).graph;
  return graph;
}

// Sends one message through the ChatService and waits for its end. Never throws: a refused start is a failed turn.
export function chatTurn(chat: ChatService, payload: Record<string, unknown>): Promise<{ events: ChatEvent[]; end: ChatEvent | null; error: string | null }> {
  return new Promise((resolve) => {
    const events: ChatEvent[] = [];
    try {
      chat.start(payload, (_id, event) => {
        events.push(event);
        if (event.type === "completed" || event.type === "failed" || event.type === "cancelled") resolve({ events, end: event, error: null });
      });
    } catch (e) {
      resolve({ events, end: null, error: e instanceof Error ? e.message : String(e) });
    }
  });
}

// Reads a finished reply the way the window does (reply-view.mjs): the remember notes go first, then a question, a
// plan or a plan request.
export function readReply(text: string, ui: ManagerHelpers, triage: boolean): { outcome: ManagerOutcome; plan: unknown | null; brief: string | null } {
  if (triage) return { outcome: text.includes(PROJECT_NEEDED) ? "project" : "answer", plan: null, brief: null };
  const source = ui.parseRemember ? ui.parseRemember(text).text : text;
  if (ui.parseQuestion?.(source).question) return { outcome: "question", plan: null, brief: null };
  const plan = ui.parsePlan(source).plan;
  if (plan) return { outcome: "plan", plan, brief: null };
  const brief = ui.parsePlanRequest(source).brief;
  if (brief) return { outcome: "brief", plan: null, brief };
  return { outcome: "answer", plan: null, brief: null };
}

let counter = 0;
const requestId = () => `${REQUEST_PREFIX}${Date.now().toString(36)}${(counter++).toString(36)}`.slice(0, 64);

// One Manager turn: the payload the window sends for a project message (or, for the triage, a Chats message).
export async function managerTurn(o: {
  chat: ChatService; ui: ManagerHelpers; statuses: ProviderStatus[]; graph: unknown; text: string; history: { role: "user" | "assistant"; text: string }[];
  round: number; purpose: ManagerTurn["purpose"]; at: () => number; extra?: Record<string, unknown>;
}): Promise<{ turn: ManagerTurn; plan: unknown | null; brief: string | null; reply: string }> {
  const target = o.ui.effectiveTarget(null, o.statuses);
  const triage = o.purpose === "triage";
  const payload: Record<string, unknown> = {
    requestId: requestId(), projectId: triage ? "general" : "bench", provider: target.provider, model: target.model, effort: target.effort, history: o.history, text: o.text,
    ...(triage ? {} : { team: o.ui.teamMembers(o.graph, o.statuses, new Set()), manager: o.ui.managerSkillRefs(o.graph) }),
    ...(o.extra ?? {}),
  };
  const startMs = o.at();
  const { events, end, error } = await chatTurn(o.chat, payload);
  const working = events.filter((e): e is Extract<ChatEvent, { type: "working" }> => e.type === "working").at(-1) ?? null;
  const routeEvent = events.filter((e): e is Extract<ChatEvent, { type: "route" }> => e.type === "route").at(-1) ?? null;
  const r = routeEvent?.route ?? null;
  const completed = end?.type === "completed" ? end : null;
  const calls = ((end && "calls" in end ? end.calls : undefined) ?? []).map((c) => ({ purpose: c.purpose, provider: c.provider, model: c.model, effort: c.effort, inputTokens: c.inputTokens, cachedInputTokens: c.cachedInputTokens, outputTokens: c.outputTokens }));
  const text = completed?.text ?? "";
  const read = completed ? readReply(text, o.ui, triage) : { outcome: (end?.type === "cancelled" ? "cancelled" : "failed") as ManagerOutcome, plan: null, brief: null };
  const turn: ManagerTurn = {
    round: o.round, purpose: o.purpose, outcome: read.outcome,
    provider: working?.provider ?? r?.provider ?? (completed ? target.provider : null), model: working?.model ?? r?.model ?? null, effort: working?.effort ?? r?.effort ?? null,
    route: r ? { provider: r.provider, model: r.model, effort: r.effort, complexity: r.complexity, ...(r.chosenBy ? { chosenBy: r.chosenBy } : {}), taskType: r.taskType, why: r.why } : null,
    calls, usage: completed?.usage ?? null, startMs, endMs: o.at(), text: text.slice(0, 4000),
    ...(error ? { message: error } : end?.type === "failed" ? { message: end.message } : {}),
  };
  return { turn, plan: read.plan, brief: read.brief, reply: text };
}
