// The run's request planning budget. A request is one question to one agent. The planning budget is not a promise of
// success or failure: when it is used up, an adaptive run opens another segment as long as the last one moved the
// work forward; only a limit the person set (or a run that stopped moving) pauses it, and a paused run is resumable.
// Plain code, no AI. The cost budget (money), the provider's usage limit and the requests at once are separate limits
// kept elsewhere (runner.ts, execution.ts ProviderGate).

export type BudgetMode = "fixed" | "adaptive" | "until_done";

export interface BudgetSettings {
  mode: BudgetMode;
  // The first segment, and the size of each further one.
  planned: number;
  // The most requests the run may make in all; null: none set.
  hardLimit: number | null;
}

export const PLANNED_REQUESTS = 100;
// An adaptive run without a limit of the person's own stops after this many segments.
export const ADAPTIVE_SEGMENTS = 3;
export const BUDGET_CHECKPOINTS = [50, 75, 90] as const;

export type BudgetStop = "hard_limit" | "no_progress" | "fixed";

export type BudgetSnapshot = {
  mode: BudgetMode;
  used: number;
  allowed: number;
  hardLimit: number | null;
  segment: number;
};

export function budgetSettings(raw: unknown, planned = PLANNED_REQUESTS): BudgetSettings {
  const v = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const whole = (x: unknown) => (typeof x === "number" && Number.isInteger(x) && x > 0 ? Math.min(x, 10_000) : null);
  const mode: BudgetMode = v.mode === "fixed" || v.mode === "until_done" ? v.mode : "adaptive";
  return { mode, planned: whole(v.planned) ?? planned, hardLimit: whole(v.hardLimit) };
}

// The most one piece of work may make in all.
const ceilingOf = (settings: BudgetSettings) => {
  const own = settings.hardLimit;
  return settings.mode === "fixed" ? Math.min(settings.planned, own ?? settings.planned)
    : own ?? (settings.mode === "adaptive" ? settings.planned * ADAPTIVE_SEGMENTS : Number.POSITIVE_INFINITY);
};

export class RequestBudget {
  private allowedNow: number;
  private segmentNow = 1;
  private progressAtSegment = 0;
  private reported = 0;
  private ceiling: number;

  // spent: requests earlier runs of the same chain used (an automatic re-plan shares the budget).
  constructor(public settings: BudgetSettings, private readonly spent = 0) {
    this.ceiling = ceilingOf(settings);
    this.allowedNow = Math.max(0, Math.min((Math.floor(spent / settings.planned) + 1) * settings.planned, this.ceiling) - spent);
  }

  // How many requests this run may have made before the next segment or a pause.
  get allowed(): number {
    return this.allowedNow;
  }

  // The most this piece of work may make in all, earlier runs of its chain included.
  get most(): number {
    return this.ceiling;
  }

  // Whether another segment could still be opened.
  get canGrow(): boolean {
    return this.settings.mode !== "fixed" && this.ceiling - this.spent > this.allowedNow;
  }

  left(used: number): number {
    return Math.max(0, this.allowedNow - used);
  }

  // Opens another segment when the run may have one. progress only ever grows (finished work): a segment that did
  // not raise it is a run that stopped moving, and more requests would only repeat what already failed.
  extend(used: number, progress: number): { ok: true; allowed: number } | { ok: false; why: BudgetStop } {
    if (this.settings.mode === "fixed") return { ok: false, why: "fixed" };
    // From what was really used: requests that went past the segment at once count, and the next one never lifts the
    // allowance past the most this piece of work may make (PR 712 review: 103 used of 100 gave 153 against a limit of 150).
    const base = Math.max(this.allowedNow, used);
    const room = this.ceiling - this.spent - base;
    if (room <= 0) return { ok: false, why: "hard_limit" };
    if (progress <= this.progressAtSegment) return { ok: false, why: "no_progress" };
    this.progressAtSegment = progress;
    this.segmentNow += 1;
    this.allowedNow = Math.min(base + Math.min(this.settings.planned, room), this.ceiling - this.spent);
    this.reported = 0;
    return { ok: true, allowed: this.allowedNow };
  }

  // The person changed the request settings before continuing: the limits follow, and what was used still counts.
  update(settings: BudgetSettings): void {
    this.settings = settings;
    this.ceiling = ceilingOf(settings);
    this.allowedNow = Math.max(0, Math.min(this.allowedNow, this.ceiling - this.spent));
  }

  // A retry or resume the person (or automatic resume) asked for: a new segment from what has been used.
  // The person's own hard limit is never passed this way either.
  renew(used: number): void {
    const own = this.settings.hardLimit;
    this.allowedNow = Math.min(used + this.settings.planned, own === null ? Number.POSITIVE_INFINITY : own - this.spent);
    this.segmentNow += 1;
    this.reported = 0;
  }

  // The budget checkpoint just passed (50, 75 or 90 percent of what is allowed now), each reported once per segment.
  checkpoint(used: number): number | null {
    if (!this.allowedNow) return null;
    const percent = (used * 100) / this.allowedNow;
    const passed = [...BUDGET_CHECKPOINTS].reverse().find((p) => percent >= p) ?? 0;
    if (passed <= this.reported) return null;
    this.reported = passed;
    return passed;
  }

  snapshot(used: number): BudgetSnapshot {
    return { mode: this.settings.mode, used: used + this.spent, allowed: this.allowedNow + this.spent, hardLimit: Number.isFinite(this.ceiling) ? this.ceiling : null, segment: this.segmentNow };
  }
}

// Requests a plan is expected to need: one per task, one per review it asks for, some for questions and fixes, and
// what the checks at the end may send back. Used to keep requests for reviews and checks near the end of a budget.
export function estimateRequests(tasks: { review?: string[] | undefined; quick?: unknown; panel?: unknown; dependsOn: string[] }[]): { implementation: number; verification: number; total: number } {
  const implementation = tasks.reduce((n, t) => n + (t.panel ? 4 : 1), 0);
  const reviews = tasks.reduce((n, t) => n + (t.quick ? 0 : Math.max(1, t.review?.length ?? 1)), 0);
  const fixes = Math.ceil((implementation + reviews) / 2);
  const verification = reviews + 2;
  return { implementation: implementation + fixes, verification, total: implementation + fixes + verification };
}
