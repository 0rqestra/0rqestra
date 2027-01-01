// Orchestrator to orchestrator: who plans a piece of work, in two steps.
//
// 1. A strong orchestrator (Opus level: the strongest model that is not a frontier model) takes the request and judges
//    how complex it is: by the router's rules, and by its own rating when the rules are unsure (see TeamService.plan).
// 2. Normal and medium work it plans itself. Heavy or architecture-critical work goes to the most capable orchestrator
//    there is (a frontier model, or the models the person configured as top), which plans the whole thing. When no
//    stronger model is available, the first orchestrator plans and says so.
//
// Pure: no model call here. The caller passes the first orchestrator's rating (advice) and emits the phases.
import { adviseAssessment, FRONTIER_ONLY, FRONTIER_SCORE, planningEffort, planningEffortFloor, type ComplexityAdvice, type IntelligentRouter, type RouteAssessment, type RoutingCandidate, type RoutingChoice, type RoutingTask } from "./intelligent-routing";
import { profileOf } from "./model-profiles";
import { LEAD_QUALITY } from "./lead";

export type OrchestrationPhase = "routing" | "planning" | "dispatching";
// What the window is told while a plan is made (team:event, before the run exists). routing: the request reaches the
// first orchestrator (from "user"), or the first hands over to the top one (handover). planning: the chosen orchestrator
// writes the plan. dispatching: the plan is ready and its tasks go to these agents.
export interface PlanPhase {
  phase: OrchestrationPhase;
  requestId: string;
  tool: string;
  model: string | null;
  from?: string;
  handover?: boolean;
  why?: string;
  tasks?: { id: string; role: string; agentId: string | null }[];
}

export interface OrchestratorChoice {
  // Step 1: the strong orchestrator that took the request and judged it.
  first: RoutingChoice;
  // Step 2: the orchestrator that plans the work (the first one, or the top one it handed over to).
  planner: RoutingChoice;
  escalated: boolean;
  // Complexity 1-5 the decision rests on.
  complexity: number;
  why: string;
}

export interface OrchestratorOptions {
  // The first orchestrator's own rating, when it was asked (the rules were unsure).
  advice?: ComplexityAdvice | null;
  // Complexity (1-5) from which the work goes to the top orchestrator. 5 by default: exceptional work only.
  escalateAt?: number;
  // Models the person counts as top orchestrators (best first). Default: the frontier models and the Astra models.
  top?: string[];
  budgetMicros?: number | null;
}

// Words that mark architecture-critical work: it counts one level higher, so a hard design task reaches the top.
const ARCHITECTURE = /\b(architecture|arkitektur\w*|system design|systemdesign|migration\w*|migrer\w*|security model|säkerhetsmodell\w*|rewrite|skriv om hela|refactor the whole|data model|datamodell\w*|distributed|distribuerad\w*|scalab\w*|skalbar\w*)\b/i;

// The most capable orchestrators by default: the frontier models (Claude Fable) and the Astra models.
export const isTopModel = (model: string) => FRONTIER_ONLY.has(model) || /(^|[-_.])astra($|[-_.])/i.test(model);

const nameOf = (model: string) => profileOf(model)?.name ?? model;
const key = (c: { provider: string; model: string }) => `${c.provider}\u001f${c.model}`;

// The complexity the decision rests on: the first orchestrator's rating when it gave one, else the rules' own scale.
export function complexityOf(assessment: RouteAssessment, text: string, advice?: ComplexityAdvice | null): number {
  const base = advice?.level ?? assessment.complexity ?? Math.max(1, Math.min(5, Math.round(1 + assessment.score)));
  return Math.min(5, base + (ARCHITECTURE.test(text) && base >= 3 ? 1 : 0));
}

export function chooseOrchestrator(router: IntelligentRouter, task: RoutingTask, candidates: RoutingCandidate[], options: OrchestratorOptions = {}): OrchestratorChoice | null {
  const rules = router.assess(task);
  const named = new Set(options.top ?? []);
  const isTop = (model: string) => (named.size ? named.has(model) : isTopModel(model));
  // Step 1 is never a top model and never a weak one: the strongest of the rest at leading quality, at its medium level.
  const firstAssessment: RouteAssessment = { ...rules, score: Math.min(rules.score, FRONTIER_SCORE - 0.01), advice: null, requiredQuality: Math.max(rules.requiredQuality, LEAD_QUALITY) };
  const ranked = router.rank(task, candidates.filter((c) => !isTop(c.model)), { assessment: firstAssessment, budgetMicros: options.budgetMicros ?? null, judgeOnly: true });
  const byModel = new Map<string, RoutingChoice & { rank: number }>();
  for (const o of ranked) {
    const known = byModel.get(key(o));
    if (!known || (o.effort === "medium" && known.effort !== "medium")) byModel.set(key(o), o);
  }
  const strongest = [...byModel.values()].sort((a, b) => b.expectedQuality - a.expectedQuality || a.rank - b.rank);
  const pick = strongest.find((o) => o.expectedQuality >= LEAD_QUALITY - 1e-9) ?? strongest[0];
  // Without any other model, a top model takes step 1 too (there is nothing else to judge with).
  const anyTop = !pick ? router.rank(task, candidates, { assessment: { ...rules, score: Math.max(rules.score, FRONTIER_SCORE) }, budgetMicros: options.budgetMicros ?? null })[0] : null;
  const firstRanked = pick ?? anyTop;
  if (!firstRanked) return null;
  const first = strip(firstRanked);
  const text = task.message ?? task.text ?? "";
  const complexity = complexityOf(rules, text, options.advice);
  const escalateAt = Math.max(1, Math.min(5, options.escalateAt ?? 5));
  // The first orchestrator rates the work at its own level; when it plans too, the plan reasons at least at the
  // planning floor (planningEffortFloor), judged by the rules, or by its rating when that is higher.
  const effortsOf = (model: string) => candidates.find((c) => c.model === model && c.provider === first.provider)?.efforts;
  // The rating may lower the plan's floor no further than the rules put it (it can raise it).
  const advised = options.advice ? adviseAssessment(rules, options.advice) : rules;
  const judged = { ...advised, score: Math.max(rules.score, advised.score) };
  const planningFirst = (why: string, score = judged.score): OrchestratorChoice => ({ first, planner: { ...first, effort: planningEffort(effortsOf(first.model), planningEffortFloor({ ...judged, score }), first.effort) }, escalated: false, complexity, why });
  if (complexity < escalateAt) {
    return planningFirst(`${nameOf(first.model)} plans this itself: complexity ${complexity} of 5.`);
  }
  // Step 2: the top orchestrator, in the person's order; the strongest by the router when none is named or offered.
  const heavy: RouteAssessment = { ...rules, score: Math.max(rules.score, FRONTIER_SCORE), requiredQuality: Math.max(rules.requiredQuality, 4.9) };
  const tops = router.rank({ ...task, planning: true }, candidates.filter((c) => isTop(c.model) && key(c) !== key(first)), { assessment: heavy, budgetMicros: options.budgetMicros ?? null });
  const order = options.top?.length ? options.top : [];
  tops.sort((a, b) => (order.includes(a.model) ? order.indexOf(a.model) : 99) - (order.includes(b.model) ? order.indexOf(b.model) : 99) || b.expectedQuality - a.expectedQuality);
  const chosen = tops[0];
  if (!chosen) {
    return planningFirst(`Complexity ${complexity} of 5 calls for the top orchestrator, but none is available, so ${nameOf(first.model)} plans.`, Math.max(judged.score, FRONTIER_SCORE));
  }
  return { first, planner: strip(chosen), escalated: true, complexity, why: `${nameOf(first.model)} judged complexity ${complexity} of 5 and handed the planning to ${nameOf(chosen.model)}.` };
}

function strip(option: RoutingChoice & { rank?: number }): RoutingChoice {
  const c = { ...option };
  delete c.rank;
  return c;
}

// The first orchestrator's rating, read from its short answer ("LEVEL: 4 — why"). null when it gave none.
export function readLevel(text: string): ComplexityAdvice | null {
  const m = /\bLEVEL\s*[:=]\s*([1-5])\b\s*[-—:]?\s*(.*)/i.exec(text);
  return m ? { level: Number(m[1]), why: m[2]!.trim().slice(0, 200) } : null;
}

export const LEVEL_PROMPT = [
  "You are the first orchestrator in Orqestra. Judge how complex the work below is to plan and carry out, for a team of AI agents.",
  "1 trivial, 2 simple, 3 moderate, 4 hard (many parts, expert judgement), 5 very hard or architecture-critical (system design, migrations, security models, work where a wrong plan is costly).",
  "Answer with one line only: LEVEL: <1-5> — <a few words why>.",
].join("\n");
