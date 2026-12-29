// Whether work that paused only because a subscription's usage limit was reached may go on by itself (Settings → AI,
// "Continue after a usage limit", off by default). The window asks; this decides, from what the run saved about itself.
// A run goes on only when it ended by itself, a task's own limit named its reset, that time has passed, and it has not
// already gone on by itself too many times. Every other case is left to the person.
import { sharedLimits } from "../providers/limits-store";
import { isProviderId, type ToolId } from "../providers/types";

// In a row, without the person: a limit that comes back every time is not tried for ever.
export const MAX_AUTO_RESUMES = 5;
// A provider's clock and this computer's can differ a little: a request right at the reset could be refused again.
export const RESET_MARGIN_MS = 60_000;

// How a run ended. halted: its own limits (requests, budget) ended it. None: it is working, or the app closed meanwhile.
export type RunEnd = "done" | "failed" | "stopped" | "halted";
// The limit a task stopped at. resetsAt (seconds since the epoch) is null when it was unknown or already past.
export interface TaskLimit { provider: ToolId; model?: string | null; resetsAt: number | null }

// due: these tasks can go on now. later: ask again then (milliseconds). never: the person decides.
export type AutoResume = { due: string[] } | { later: number } | { never: string };

export function autoResume(run: { ended: RunEnd | null; resumes: number; limits: Map<string, TaskLimit> }, nowMs: number): AutoResume {
  if (run.ended === "stopped") return { never: "You stopped this run." };
  if (run.ended !== "failed") return { never: "This run did not pause because of a usage limit alone." };
  if (run.resumes >= MAX_AUTO_RESUMES) return { never: `This run has already continued by itself ${MAX_AUTO_RESUMES} times.` };
  const due: string[] = [];
  let later = Infinity;
  for (const [id, limit] of run.limits) {
    if (!limit.resetsAt || !isProviderId(limit.provider)) continue;
    const at = limit.resetsAt * 1000 + RESET_MARGIN_MS;
    // What the app knows now goes first: another request may have reached a new limit since.
    const now = sharedLimits.limit(limit.provider, limit.model);
    if (now && !now.reset) continue;
    const from = Math.max(at, now?.reset ? now.reset * 1000 + RESET_MARGIN_MS : 0);
    if (from <= nowMs) due.push(id);
    else later = Math.min(later, from);
  }
  if (due.length) return { due };
  return Number.isFinite(later) ? { later } : { never: "It is not known when the usage limit resets." };
}
