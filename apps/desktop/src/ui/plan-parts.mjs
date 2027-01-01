// The plan as it will run: a task with more files than one agent writes becomes parts (main/team/plan.ts). The same code
// splits it here, so the plan card and the run card show the parts the run starts, each file under one of them.
import { MAX_FILES_PER_TASK, parsePlan } from '../main/team/plan.ts';

export function splitPlan(plan) {
  if (!plan?.tasks?.some((t) => (t.deliverables || []).length > MAX_FILES_PER_TASK)) return plan;
  let made;
  // A plan the app refuses is shown as it is: the card says why it cannot start.
  try { made = parsePlan(plan, [...new Set(plan.tasks.map((t) => t.role))]).tasks; } catch { return plan; }
  const own = new Map(plan.tasks.map((t) => [t.id, t]));
  return { ...plan, tasks: made.map((t) => ({ ...own.get(t.part ?? t.id), ...(t.part ? { part: t.part } : {}), id: t.id, title: t.title, goal: t.goal, dependsOn: t.dependsOn, deliverables: t.deliverables })) };
}

export function planSizeNote(tasks) {
  if (!tasks?.some((t) => t.part)) return null;
  return `Large tasks are split into parts of at most ${MAX_FILES_PER_TASK} files: ${tasks.length} parts in all, so at least ${tasks.length} agent requests before any review or fix.`;
}
