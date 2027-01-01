import { atLeast, EFFORT_ORDER, IntelligentRouter, modelTier, type RouteAssessment, type RoutingNeed, type RoutingTask } from "../intelligent-routing";
import type { Plan, PlanTask } from "./plan";
import type { CallKind } from "./usage-ledger";

export type RoutingMode = "automatic" | "economy" | "balanced" | "performance";
export const ROUTING_MODES: RoutingMode[] = ["automatic", "economy", "balanced", "performance"];
export const isRoutingMode = (v: unknown): v is RoutingMode => ROUTING_MODES.includes(v as RoutingMode);
type RoutingTaskShape = Pick<PlanTask, "role"> & Partial<Pick<PlanTask, "discovery" | "panel" | "title" | "goal" | "deliverables" | "dependsOn" | "requires" | "review" | "handoff">>;

// Models offered by one connected subscription provider.
export interface ToolModel { id: string; efforts: string[] }
export type Need = RoutingNeed;
export { modelTier };

const shared = new IntelligentRouter();

function taskSignals(task: RoutingTaskShape, retryLevel = 0): RoutingTask {
  return {
    surface: "team",
    text: [task.title, task.goal, ...(task.deliverables ?? []), ...(task.handoff?.acceptance ?? []), task.handoff?.verify].filter(Boolean).join("\n"),
    role: task.role,
    ...(task.deliverables ? { deliverables: task.deliverables.length } : {}),
    ...(task.dependsOn ? { dependencies: task.dependsOn.length } : {}),
    acceptanceChecks: task.handoff?.acceptance?.length ?? 0,
    // A review is routed by the difficulty of the work it checks, never a step above it (Philip: cheap, fast models for
    // simple changes and verification; heavy models for architecture and hard bugs). Hard work (security, data, a
    // panel, a retry after a failed attempt) still raises the score of its review as it does the work's.
    review: false,
    discovery: Boolean(task.discovery),
    panel: Boolean(task.panel),
    requiredAbilities: task.requires ?? [],
    retryLevel,
  };
}

// A secondary raise in the fixed Dev modes only (balanced: strong, economy: at least standard). It is never the main
// signal: every mode assesses the task itself and takes the project's floor (projectNeed) for core work.
const HARD_ROLES = new Set(["Builder", "Debugger", "Architect", "Security Reviewer", "Code Reviewer"]);
export const isHardTask = (task: RoutingTaskShape): boolean => HARD_ROLES.has(task.role) || Boolean(task.discovery) || Boolean(task.panel);

const TIERS: Need[] = ["light", "standard", "strong"];
const rankOf = (need: Need) => TIERS.indexOf(need);
const higher = (a: Need, b: Need | null | undefined): Need => (b && rankOf(b) > rankOf(a) ? b : a);
const stepped = (need: Need, steps: number): Need => TIERS[Math.max(0, Math.min(TIERS.length - 1, rankOf(need) + Math.trunc(steps)))]!;
export const belowNeed = (model: string, need: Need): boolean => rankOf(modelTier(model)) < rankOf(need);

// Files that are only documentation, media or dotfile configuration: the one kind of work a light model may keep in a
// project rated strong, and only in a tiny scope (isTrivialTask). Code, styles, data, package.json and build configs
// are not on the list: they shape the product.
const TRIVIAL_FILE = /(?:^|\/)(?:readme|changelog|changes|license|licence|contributing|notice|authors|credits)(?:\.[a-z]+)?$|\.(?:md|mdx|markdown|txt|rst|adoc|png|jpe?g|gif|webp|avif|bmp|ico|svg|mp3|wav|ogg|woff2?|ttf|otf)$|(?:^|\/)\.(?:gitignore|gitattributes|editorconfig|nvmrc|npmrc|prettierrc|prettierignore|eslintignore|dockerignore)$/i;
export const isTrivialFile = (file: string): boolean => TRIVIAL_FILE.test(file.trim());

// Clearly trivial work, by its shape rather than its role's name: one or two deliverables that are all docs, media or
// dotfiles, no discovery or panel, and nothing in its own words that calls it hard.
export function isTrivialTask(task: RoutingTaskShape): boolean {
  const files = task.deliverables ?? [];
  if (task.discovery || task.panel || !files.length || files.length > 2 || !files.every(isTrivialFile)) return false;
  return shared.assess(taskSignals(task)).need !== "strong";
}

// The project's own assessment, made once where the run is created: the plan's goal, its product brief (the vision,
// the quality goals and, when the plan carries it, the person's ambition in their own words) and the person's request
// when the caller has it, with the size of the build (files that are not docs or media, parts that write them). A
// build's tasks are terse ("AI opponents", one file, one check) and judged alone score as trivial; this floor keeps
// each core task at the strength of the product it is part of.
export type ProjectNeed = Pick<RouteAssessment, "need" | "score" | "reasons">;
export function projectNeed(plan: Pick<Plan, "goal" | "tasks"> & Partial<Pick<Plan, "brief" | "request">>, request?: string): ProjectNeed {
  const brief = plan.brief;
  // The ambition is the person's own words ({ words, level } in the brief); an older plan may carry it as one text.
  const raw = (brief as { ambition?: unknown } | undefined)?.ambition;
  const ambition = typeof raw === "string" ? raw : raw && typeof raw === "object" && Array.isArray((raw as { words?: unknown }).words) ? ((raw as { words: unknown[] }).words.filter((w) => typeof w === "string") as string[]).join("\n") : null;
  const text = [request ?? plan.request, plan.goal, brief?.vision, ...(brief?.quality ?? []), ambition].filter((t): t is string => Boolean(t && t.trim())).join("\n");
  const built = plan.tasks.filter((t) => !t.open && t.deliverables.some((f) => !isTrivialFile(f)));
  const files = new Set(built.flatMap((t) => t.deliverables.filter((f) => !isTrivialFile(f)).map((f) => f.toLowerCase())));
  let a = shared.assess({ surface: "team", text, deliverables: files.size });
  // A product in several parts, or one held to several written quality goals, is substantial whatever its words say.
  if (built.length >= 3) a = atLeast(a, 2, "a build in several parts");
  if (files.size >= 2 && (brief?.quality.length ?? 0) >= 3) a = atLeast(a, 2, "a product brief with quality goals");
  return { need: a.need, score: a.score, reasons: a.reasons };
}

// The least a task may run on, from the project's floor: core work (anything but a trivial task) gets the project's
// need; a review of work on a strong project at least standard. Null: no floor (no project need, or a trivial task).
export function floorNeed(task: RoutingTaskShape, kind: CallKind, project?: Need | null): Need | null {
  if (!project || project === "light" || isTrivialTask(task)) return null;
  return kind === "review" ? (project === "strong" ? "standard" : null) : project;
}

// The need of one request: the task's own assessment in every mode, the project's floor for core work, and one tier
// more for each failed attempt (retryLevel) in every mode. Balanced still raises hard roles to strong and reviews other
// work on standard (so a review of strong work is never light); automatic reviews at the work's own need; economy takes a step down from the assessment (never below the floor), reviewing light unless the work is
// strong. Performance: strong for everything.
export function routingNeed(mode: RoutingMode, task: RoutingTaskShape, kind: CallKind, retryLevel = 0, project?: Need | null): Need {
  if (mode === "performance") return "strong";
  const own = shared.assess(taskSignals(task)).need;
  const floor = floorNeed(task, "worker", project);
  // The fixed modes keep a trivial task (docs or media only, tiny scope) on a light model, as they always did.
  let work = mode !== "automatic" && isTrivialTask(task) ? "light" : own;
  if (mode === "balanced" && isHardTask(task)) work = "strong";
  if (mode === "economy") work = isHardTask(task) ? higher(stepped(work, -1), "standard") : stepped(work, -1);
  work = higher(work, floor);
  let need = work;
  if (kind === "review") {
    need = mode === "automatic" ? work : mode === "balanced" ? (isHardTask(task) ? "strong" : "standard")
      : work === "strong" ? "standard" : "light";
  }
  return stepped(need, Math.max(0, Math.min(3, retryLevel)));
}

// The least reasoning level for a request: work that is strong on its merits (its own assessment, or core work of a
// project rated strong; not a role's name, a trivial task or a review) reasons at least "high", one level more for each
// failed attempt, never "max" (left to escalation and the person). Applied only where the model offers levels, so a
// Manager's lower level for simple work still reaches the tool.
export function effortFloor(task: RoutingTaskShape, kind: CallKind, retryLevel = 0, project?: Need | null): string | null {
  if (kind === "review" || isTrivialTask(task)) return null;
  if (shared.assess(taskSignals(task)).need !== "strong" && floorNeed(task, "worker", project) !== "strong") return null;
  return EFFORT_ORDER[Math.min(EFFORT_ORDER.indexOf("xhigh"), EFFORT_ORDER.indexOf("high") + Math.max(0, Math.trunc(retryLevel)))]!;
}

// Fixed modes remain available in the Dev app. Automatic routing can also rank standard-tier models
// against task signals; legacy modes preserve their previous default-model behavior for standard work.
export function routeModel(need: Need, models: ToolModel[], router: IntelligentRouter = shared, task?: RoutingTask, provider = "team"): { model: string | null; effort: string | null } {
  if ((!task && need === "standard") || !models.length) return { model: null, effort: null };
  const choices = models.filter((m) => m.id !== "default" && m.id !== "auto" && (task ? true : modelTier(m.id) === need));
  if (!choices.length) return { model: null, effort: null };
  const routingTask: RoutingTask = { ...(task ?? { surface: "team" as const }), explicitNeed: need, ...(provider === "conn_orqestraai" ? { qualityFirst: true } : {}), requiredAbilities: [] };
  const choice = router.choose(routingTask, choices.map((m) => ({ provider, model: m.id, efforts: m.efforts, tier: modelTier(m.id) })));
  const picked = choices.find((m) => m.id === choice?.model);
  return picked ? { model: picked.id, effort: choice?.effort ?? null } : { model: null, effort: null };
}
