import { isSpecialistWork } from "./manager-role";
import { wantsTeamWork } from "./providers/history";

// The traffic cop's benchmark (benchmarks/routing/prompts.json, docs/plan-tre-lager-orkestrering.md): labelled
// messages, a classifier, and how often it chose the right route. It costs nothing: no model is called.
export type Route = "answer" | "quick_fix" | "orchestrate" | "clarify";
export const ROUTES: readonly Route[] = ["answer", "quick_fix", "orchestrate", "clarify"];
export interface LabelledPrompt { id: string; set: "dev" | "holdout"; category: string; route: Route; text: string }
// failSafe: the classifier was unsure, or its check failed, and fell back to orchestrate.
export interface Routed { route: Route; failSafe?: boolean }

// Today's gate, before layer 1: in a project with a team (the strict Manager role), the Manager gets the planning
// instructions when the words ask for work or for a specialist (providers/history.ts, manager-role.ts), and otherwise
// answers. It has no quick_fix and no clarify: a small change is planned like any other work, and the Manager may ask
// a question only after a model call.
export function baselineRoute(text: string): Routed {
  // In a project, words that look like a request to see something no longer rule the planning out (VISUAL_IN_PROJECT).
  const plan = wantsTeamWork(text, [], true) || isSpecialistWork(text);
  return { route: plan ? "orchestrate" : "answer" };
}

export interface RouteScore {
  total: number;
  correct: number;
  failSafe: number;
  // Sent a heavier way than it needed (it costs more than it should), or a lighter one (the work may fall short or need
  // another round). answer and clarify weigh nothing, quick_fix one, orchestrate two.
  overRouted: number;
  underRouted: number;
  byCategory: Record<string, { total: number; correct: number }>;
  confusion: Record<Route, Record<Route, number>>;
  misses: { id: string; expected: Route; got: Route }[];
}

const WEIGHT: Record<Route, number> = { answer: 0, clarify: 0, quick_fix: 1, orchestrate: 2 };

export function scoreRoutes(prompts: LabelledPrompt[], classify: (text: string) => Routed): RouteScore {
  const row = () => Object.fromEntries(ROUTES.map((r) => [r, 0])) as Record<Route, number>;
  const score: RouteScore = { total: 0, correct: 0, failSafe: 0, overRouted: 0, underRouted: 0, byCategory: {}, confusion: Object.fromEntries(ROUTES.map((r) => [r, row()])) as RouteScore["confusion"], misses: [] };
  for (const p of prompts) {
    const got = classify(p.text);
    const cat = (score.byCategory[p.category] ??= { total: 0, correct: 0 });
    score.total += 1;
    cat.total += 1;
    score.confusion[p.route][got.route] += 1;
    if (got.failSafe) score.failSafe += 1;
    if (got.route === p.route) {
      score.correct += 1;
      cat.correct += 1;
      continue;
    }
    score.misses.push({ id: p.id, expected: p.route, got: got.route });
    if (WEIGHT[got.route] > WEIGHT[p.route]) score.overRouted += 1;
    if (WEIGHT[got.route] < WEIGHT[p.route]) score.underRouted += 1;
  }
  return score;
}

export const percent = (n: number, of: number) => (of ? Math.round((100 * n) / of) : 0);
