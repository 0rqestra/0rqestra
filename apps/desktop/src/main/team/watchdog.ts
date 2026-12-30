// Watching one request to an AI while it runs (runner.ts ask). Replaces a fixed six-minute limit on the first text
// (PR 712 review: a model that thinks or runs tools for long was stopped as stuck while it worked).
//
// - Any sign of life counts, not only text: the provider started, a thinking or tool step, a token count (the adapters
//   send "alive" for what they see, providers/liveness.ts).
// - How long a request may go without any sign follows the request: the model's level of effort, the size of what it
//   was sent, and how long this AI and model took to answer before in this run.
// - Silent past that limit, it gets one check: it is reported as slow and given a grace period. Only silent through
//   that too is it taken as stuck and stopped.
// - However alive, a request never runs past a hard upper limit.
// Plain code, no AI.

export type Activity = "waiting" | "thinking" | "tool" | "writing";

// Higher levels of effort think longer before they write.
const EFFORT_FACTOR: Record<string, number> = { none: 1, minimal: 1, low: 1, medium: 1.25, high: 1.5, xhigh: 2, max: 2.5 };
// What a request may go without any sign of life, at most, and what any request may take in all.
export const MAX_SILENCE_MS = 20 * 60_000;
export const MAX_REQUEST_MS = 45 * 60_000;
// Answers measured before a typical time counts, and how many are kept.
const SAMPLES_NEEDED = 3;
const SAMPLES_KEPT = 20;

export function silenceLimit(o: { baseMs: number; effort: string | null | undefined; promptChars: number; typicalMs: number | null }): number {
  const effort = EFFORT_FACTOR[o.effort ?? ""] ?? 1;
  // Up to twice as long for a very large prompt (200 000 characters and more).
  const size = 1 + Math.min(1, Math.max(0, o.promptChars) / 200_000);
  // A slow AI is not a stuck one: twice what it usually takes before its first output.
  const own = o.typicalMs ? o.typicalMs * 2 : 0;
  return Math.round(Math.min(Math.max(MAX_SILENCE_MS, o.baseMs), Math.max(o.baseMs * effort * size, own)));
}

// How long each AI and model took to its first output in this run (completed requests only).
export class ResponseTimes {
  private readonly seen = new Map<string, number[]>();

  record(key: string, ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    this.seen.set(key, [...(this.seen.get(key) ?? []), ms].slice(-SAMPLES_KEPT));
  }

  // The time nine in ten answers came within; null until a few were seen.
  typical(key: string): number | null {
    const all = [...(this.seen.get(key) ?? [])].sort((a, b) => a - b);
    if (all.length < SAMPLES_NEEDED) return null;
    return all[Math.min(all.length - 1, Math.ceil(all.length * 0.9) - 1)]!;
  }
}

export type WatchEnd = "silent" | "too_long";

// One request's watch. sign() for every sign of life; checked() when silent past the limit (once per silence); stop()
// when it is stuck or ran too long. end() when the request ends by itself.
export class RequestWatch {
  activity: Activity = "waiting";
  // Whether anything at all came back after the request was sent.
  alive = false;
  private last: number;
  private readonly started: number;
  private checkedAt: number | null = null;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(private readonly o: { limitMs: number; graceMs?: number; maxMs?: number; now?: () => number; onCheck: (quietMs: number) => void; onStop: (why: WatchEnd) => void }) {
    const now = o.now ?? Date.now;
    this.started = this.last = now();
    this.timer = setInterval(() => this.tick(), Math.max(10, Math.min(1000, Math.floor(o.limitMs / 4))));
    this.timer.unref?.();
  }

  get graceMs(): number {
    return this.o.graceMs ?? Math.max(30_000, Math.round(this.o.limitMs / 2));
  }

  sign(activity: Activity): void {
    this.activity = activity;
    this.alive = true;
    this.last = (this.o.now ?? Date.now)();
    this.checkedAt = null;
  }

  tick(): void {
    const now = (this.o.now ?? Date.now)();
    if (now - this.started >= (this.o.maxMs ?? MAX_REQUEST_MS)) return this.finish("too_long");
    const quiet = now - this.last;
    if (quiet < this.o.limitMs) return;
    // The proportional check before anything is stopped: reported once, then a grace period.
    if (this.checkedAt === null) { this.checkedAt = now; this.o.onCheck(quiet); return; }
    if (now - this.checkedAt >= this.graceMs) this.finish("silent");
  }

  end(): void {
    clearInterval(this.timer);
  }

  private finish(why: WatchEnd): void {
    this.end();
    this.o.onStop(why);
  }
}
