// Fas 1 (docs/ai-arkitektur-rotorsaker.md, G1 and G7): how a piece of work is split, chosen before it is planned. With
// agent tools on (tool-workspace.ts), one lead developer with the whole product in mind and a terminal does better on a
// coupled product (one runnable thing: a game, an app, a site) than several agents who each write a part they cannot run
// together; parallel work only pays when the product has areas that are clearly separable and big enough.
//
// - lead: one lead builder with tools does every task in order, in one persistent copy of the project.
// - lead_specialists: the lead builds the skeleton first (structure, contracts, entry point, run script, runnable), then
//   specialists with tools take well-separated areas side by side, each in its own copy made from the lead's skeleton,
//   and the lead integrates, runs, tests and polishes the whole against the brief at the end.
// - team: the earlier parallel text mode, used when agent tools are off or no agent can use them (team-mode.ts then
//   decides solo or team from the plan's shape, as before).
//
// Pure and deterministic: the same signals give the same decision, before planning (from the request and the brief) and
// when the run starts (the same words plus the plan's structure), so the Manager, the Planner and the runner agree.
import { ancestors, type Plan, type PlanTask } from "./plan";

export type WorkMode = "lead" | "lead_specialists" | "team";
export const WORK_MODES: WorkMode[] = ["lead", "lead_specialists", "team"];
export const isWorkMode = (v: unknown): v is WorkMode => WORK_MODES.includes(v as WorkMode);
export type Need = "light" | "standard" | "strong";

export interface WorkSignals {
  // What is being made: the person's request, the brief, the plan's goal and vision (any of them, joined).
  text: string;
  // The "Agents use tools" setting for this work.
  tools: boolean;
  // How many agents (or connected AIs, before the team exists) can work with tools (Claude Code, Codex).
  toolAgents: number;
  // The project's assessment (routing.ts projectNeed or intelligent-routing assessTask), when known.
  need?: Need | null;
  // Agents at once (the person's setting): 1 leaves no room for specialists.
  maxParallel?: number | null;
  // Requests the run may make: specialists cost coordination (a skeleton, more reviews, an integration step).
  requests?: number | null;
  // Files the product already has: a change to an existing product stays with one builder unless it is large.
  existingFiles?: number;
}

export type Coupling = "coupled" | "separable";
export type Size = "small" | "medium" | "large";
export interface WorkModeDecision { mode: WorkMode; why: string; coupling: Coupling; size: Size; kind: ProductKind; reasons: string[] }

// Fewer requests than this and specialists' coordination does not fit: one lead builder.
export const SPECIALIST_MIN_REQUESTS = 40;
// At least this many specialist areas for lead_specialists to pay off (one area is just the lead's own work).
export const MIN_SPECIALIST_AREAS = 2;

export type ProductKind = "game" | "site" | "app" | "service" | "system" | "document" | "code";

// The kind of product from its words (English and Swedish). Order matters: a system of services is checked before a
// single service, a game before an app, a document before code.
const SYSTEM = /\b(micro-?services?|mikrotjänster|(several|multiple|separate|independent|three|four|five|flera|separata|oberoende)\s+(back-?end\s+)?(services|servers|workers|apis|tjänster|servrar)|services?\s+(that\s+)?(talk|communicate)\s+(to|with)\s+each other|message (queue|broker)|event[- ]driven|monorepo with)\b/i;
// Swedish joins words ("racingspel", "företagshemsida", "forskningsrapport"), so its words match at the end of a word too.
const GAME = /\b(game|games|racing|platformer|shooter|arcade|puzzle|tetris|snake|pong|roguelike)\b|spel(et|en)?\b/i;
const DOCUMENT = /\b(report|essay|thesis|dissertation|white ?paper|handbook|manual|book|chapters?|article|documentation|study guide)\b|(rapport|uppsats|avhandling|examensarbete|handbok|kapitel|artikel|dokumentation|studiematerial)(en|et)?\b/i;
const SITE = /\b(website|web ?site|landing ?page|marketing (site|page)|homepage|home page|portfolio|one-?pager|blog)\b|(webbplats|hemsida|landningssida|startsida)(en)?\b/i;
const APP = /\b(saas|web ?app|webapp|application|app|dashboard|crm|booking (system|app)|bokningssystem|admin (panel|page)|full[- ]?stack|front-?end and back-?end|backend and frontend|mobile app|mobilapp|platform|plattform|portal|editor|tool|verktyg)\b/i;
const SERVICE = /\b(rest(ful)? api|graphql|api|endpoint|back-?end( service)?|server|cli|command[- ]line|library|bibliotek|sdk|bot|script)\b/i;

export function productKind(text: string): ProductKind {
  if (SYSTEM.test(text)) return "system";
  if (GAME.test(text)) return "game";
  const rest = text.replace(new RegExp(DOCUMENT.source, "gi"), "");
  if (DOCUMENT.test(text) && !APP.test(rest) && !SERVICE.test(rest) && !SITE.test(rest)) return "document";
  if (SITE.test(text)) return "site";
  if (APP.test(text)) return "app";
  if (SERVICE.test(text)) return "service";
  return DOCUMENT.test(text) ? "document" : "code";
}

// Areas a product has that can be built apart once a skeleton pins the contracts between them: a client and a server
// and its data for an app, services for a system, sections or chapters for a long document. A game, a site or a single
// service is one runnable whole whose parts change together (the loop, the renderer, the physics; the sections share one
// design), so it stays coupled however big it is.
const SEPARATE_AREAS = /\b(front-?end|back-?end|client|server|database|databas|admin|worker|mobile|api and|and (an? )?api|accounts?|billing|betalning|payments?|notifications?|sections?|chapters?|kapitel|avsnitt|delar)\b/gi;
const LONG_DOCUMENT = /\b(long|comprehensive|extensive|detailed|thorough|in-depth|full|complete|lång|omfattande|utförlig|grundlig|detaljerad)\b|\b\d{1,3}\s*(pages|sidor)\b|\b[3-9]\s*\d{3}\s*(words|ord)\b|\b\d{2,}\s*000\s*(words|ord)\b/i;
const LARGE = /\b(large|big|complete|full|full-featured|production|enterprise|comprehensive|ambitious|advanced|complex|stor|komplett|fullständig|avancerad|omfattande|ambitiös|professionell|professional)\b/i;

function sizeOf(text: string, need: Need | null | undefined): Size {
  if (need === "light") return "small";
  const large = LARGE.test(text);
  if (need === "strong" && large) return "large";
  if (need === "strong" || need === "standard" || large) return "medium";
  return text.length > 900 ? "medium" : "small";
}

function couplingOf(kind: ProductKind, text: string): { coupling: Coupling; areas: number } {
  const areas = new Set((text.match(SEPARATE_AREAS) ?? []).map((a) => a.toLowerCase().replace(/^(api and|and (an? )?api)$/, "api").replace(/-/g, ""))).size;
  if (kind === "system") return { coupling: "separable", areas: Math.max(areas, MIN_SPECIALIST_AREAS) };
  if (kind === "app") return { coupling: areas >= 2 ? "separable" : "coupled", areas };
  if (kind === "document") return { coupling: LONG_DOCUMENT.test(text) ? "separable" : "coupled", areas: Math.max(areas, LONG_DOCUMENT.test(text) ? MIN_SPECIALIST_AREAS : 0) };
  return { coupling: "coupled", areas };
}

export function chooseWorkMode(s: WorkSignals): WorkModeDecision {
  const text = s.text ?? "";
  const kind = productKind(text);
  const size = sizeOf(text, s.need);
  const { coupling } = couplingOf(kind, text);
  const base = { coupling, size, kind };
  if (!s.tools) return { mode: "team", why: "Agent tools are off: the team answers in text, side by side where the plan allows.", reasons: ["agent tools off"], ...base };
  if (s.toolAgents < 1) return { mode: "team", why: "No agent in the team can work with tools (Claude Code or Codex): the team answers in text.", reasons: ["no tool-capable agent"], ...base };
  const reasons = [`${KIND_LABEL[kind]}`, coupling === "coupled" ? "one coupled product" : "clearly separable areas", `${size} size`];
  const lead = (why: string, extra: string[] = []): WorkModeDecision => ({ mode: "lead", why, reasons: [...reasons, ...extra], ...base });
  if (coupling === "coupled") return lead(`${capital(KIND_LABEL[kind])}: one coupled product, so one lead developer with tools builds, runs and polishes all of it.`);
  if (size === "small") return lead("Separable areas, but small: one lead developer with tools does it faster than a team.");
  if (s.existingFiles && s.existingFiles > 0 && size !== "large") return lead("A change to an existing product: one lead developer with tools who sees the whole of it.");
  if (s.toolAgents < 2) return lead("Only one agent can work with tools, so specialists would not run side by side: one lead developer.", ["one tool-capable agent"]);
  if (s.maxParallel === 1) return lead("One agent at a time (your setting): one lead developer.", ["one agent at a time"]);
  if (s.requests !== undefined && s.requests !== null && s.requests < SPECIALIST_MIN_REQUESTS) return lead(`Too few requests left (${s.requests}) for specialists' coordination: one lead developer.`, ["small request budget"]);
  return { mode: "lead_specialists", why: `${capital(KIND_LABEL[kind])} with clearly separable areas and ${size} size: the lead builds a runnable skeleton, specialists with tools build the areas side by side from it, and the lead integrates, runs and polishes the whole.`, reasons, ...base };
}

const KIND_LABEL: Record<ProductKind, string> = { game: "a game", site: "a website", app: "an app", service: "a single service", system: "a system of several services", document: "a document", code: "code" };
const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

// The plan's split for lead_specialists: the lead's first task (the one root every other task builds on), the specialists
// (tasks that build only on that root), and the lead's closing tasks (after every specialist, on the lead's role). Null:
// the plan does not have that shape (no single root, fewer than two specialist areas), and the run keeps one lead builder.
export interface LeadSplit { first: string; specialists: string[]; closing: string[] }
export function leadSplit(plan: Pick<Plan, "tasks">): LeadSplit | null {
  const tasks = plan.tasks.filter((t) => !t.open);
  const ids = new Set(tasks.map((t) => t.id));
  const roots = tasks.filter((t) => !t.dependsOn.some((d) => ids.has(d)));
  if (roots.length !== 1) return null;
  const root = roots[0]!;
  const all = { tasks } as Plan;
  const above = new Map(tasks.map((t) => [t.id, new Set(ancestors(all, t).map((a) => a.id))]));
  if (!tasks.every((t) => t === root || above.get(t.id)!.has(root.id))) return null;
  const specialists = tasks.filter((t) => t !== root && [...above.get(t.id)!].every((a) => a === root.id)).map((t) => t.id);
  if (specialists.length < MIN_SPECIALIST_AREAS) return null;
  const closing = tasks.filter((t) => t !== root && !specialists.includes(t.id) && t.role === root.role && specialists.every((s) => above.get(t.id)!.has(s))).map((t) => t.id);
  if (!closing.length) return null;
  return { first: root.id, specialists, closing };
}

// The text the decision is made from, from a plan (when the run starts): the person's words first, then the plan's own.
export function planText(plan: Pick<Plan, "goal"> & Partial<Pick<Plan, "brief" | "request" | "products">>): string {
  return [plan.request, plan.goal, plan.brief?.vision, ...(plan.brief?.quality ?? []), ...(plan.products ?? []).map((p) => p.name)].filter((t): t is string => Boolean(t && t.trim())).join("\n");
}

// The decision at the start of a run: the same signals as before planning, then the plan's structure. A lead_specialists
// decision whose plan has no lead split falls back to one lead builder (it is never forced into parallel work).
export function runWorkMode(plan: Plan, s: Omit<WorkSignals, "text">): WorkModeDecision & { split?: LeadSplit } {
  const d = chooseWorkMode({ ...s, text: planText(plan) });
  if (d.mode !== "lead_specialists") return d;
  const split = leadSplit(plan);
  if (split) return { ...d, split };
  return { ...d, mode: "lead", why: `${d.why.replace(/:.*$/, "")}, but the plan has no separable areas after a shared skeleton: one lead developer with tools builds all of it.`, reasons: [...d.reasons, "no lead split in the plan"] };
}

// The tasks the lead builder does in its one copy: all of them in lead mode, the skeleton and the closing tasks with
// specialists.
export function leadTaskIds(plan: Pick<Plan, "tasks">, mode: WorkMode, split?: LeadSplit | null): string[] {
  if (mode === "lead") return plan.tasks.filter((t) => !t.open).map((t) => t.id);
  if (mode === "lead_specialists" && split) return [split.first, ...split.closing];
  return [];
}

// What the Planner and the Manager are told to plan for (providers/history.ts): the shape that matches the decision.
export function workModeRule(mode: WorkMode): string | null {
  if (mode === "lead") return [
    "Work mode: one lead developer with tools builds this product. Plan the work as a few tasks in the order it is built, each",
    "depending on the one before, all with the same Developer role; the lead does them one after another in one copy of the",
    "project, keeps the whole product running, and may change any file an earlier task wrote. Put one Developer and one",
    "Reviewer in the team (add a Tester only for orqestra.verify.json).",
  ].join(" ");
  if (mode === "lead_specialists") return [
    "Work mode: a lead developer with specialists, all with tools. Plan exactly this shape: first one lead task (Developer) that",
    "builds the runnable skeleton (the structure, the shared contracts and interfaces, the entry point and the run command,",
    "so the product starts), then specialist tasks that each depend only on that first task and own a clearly separate area",
    "with disjoint files (for example the server and its data, the client screens, a service), and last one lead task",
    "(Developer, the same role as the first) that depends on every specialist task: integrate, run, test and polish the",
    "whole product against the brief. Pin the interfaces between areas in \"contracts\". The team: the lead Developer, one",
    "agent per specialist area, and a Reviewer.",
  ].join(" ");
  return null;
}

// For the run report and the card: which tasks the lead did, in one line.
export function leadNote(plan: Pick<Plan, "tasks">, ids: readonly string[]): string {
  const titles = ids.map((id) => plan.tasks.find((t: PlanTask) => t.id === id)).filter((t): t is PlanTask => Boolean(t)).map((t) => t.id);
  return titles.length ? `The lead builder does ${titles.join(", ")}.` : "";
}

// Before planning (the Manager's and the Planner's prompts): the work mode to plan for, or null when the plan rules stay
// those of agents that answer in text (tools off, no agent that can use them, or the legacy team).
export function planningWorkMode(s: WorkSignals): WorkModeDecision | null {
  const d = chooseWorkMode(s);
  return d.mode === "team" ? null : d;
}
