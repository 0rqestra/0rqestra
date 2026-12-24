import { triageRules, TRIAGE_THRESHOLD, type Triage } from "../triage";
import { qualified } from "./assignment";
import type { TeamAgent } from "./runner";

// Step 5 of the three-layer plan (docs/plan-tre-lager-orkestrering.md), behind Settings → AI → Quick fixes (off by
// default): a small, clear change goes straight to one Builder, without the Manager's plan and without an AI review.
// The app's own checks still run on what the Builder delivers (runner.ts: the delivery check, the project's type check
// and tests, the integration check). Only the traffic police's rules decide (triage.ts, no model call), and only when
// they are sure; every other message goes to the Manager as before.
export function quickFixTriage(text: unknown): Triage | null {
  if (typeof text !== "string") return null;
  const triage = triageRules(text);
  return triage.route === "quick_fix" && triage.confidence >= TRIAGE_THRESHOLD ? triage : null;
}

// The Builder that takes a quick fix: the first ready agent that may write code, in the order a plan's task would
// choose it (assignment.ts qualified). Null when the team has none, so the Manager handles the message.
export function quickFixAgent(agents: TeamAgent[]): TeamAgent | null {
  return qualified(agents.filter((a) => a.ready !== false), { capabilities: ["code"], permissions: ["read", "write"], role: "Developer" })[0] ?? null;
}
