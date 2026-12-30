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

import { MAX_REQUEST_MS, monotonicNow, requestScale } from "../providers/liveness";

export { MAX_REQUEST_MS };

export type Activity = "waiting" | "thinking" | "tool" | "writing";

// What a request may go without any sign of life, at most (any request may take MAX_REQUEST_MS in all).
export const MAX_SILENCE_MS = 20 * 60_000;
// Answers measured before a typical time counts, and how many are kept.
const SAMPLES_NEEDED = 3;
const SAMPLES_KEPT = 20;

export function silenceLimit(o: { baseMs: number; effort: string | null | undefined; promptChars: number; typicalMs: number | null }): number {
  // A base that is not a positive number (a bad setting) falls back to the cap, never to "stop at once".
  const base = Number.isFinite(o.baseMs) && o.baseMs > 0 ? o.baseMs : MAX_SILENCE_MS;
  // The level of effort, and up to twice as long for a very large prompt (providers/liveness.ts requestScale).
  const scaled = base * requestScale(o.effort, o.promptChars);
  // A slow AI is not a stuck one: twice what it usually takes before its first output.
  const own = o.typicalMs && Number.isFinite(o.typicalMs) && o.typicalMs > 0 ? o.typicalMs * 2 : 0;
  return Math.round(Math.min(Math.max(MAX_SILENCE_MS, base), Math.max(scaled, own)));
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
  // Whether the AI showed any work after the request was sent: thinking, a tool step or text. The provider only
  // starting ("waiting") resets the silence but is not work: a request silent after that is stuck, not slow.
  alive = false;
  readonly limitMs: number;
  private last: number;
  private readonly started: number;
  private checkedAt: number | null = null;
  private done = false;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(private readonly o: { limitMs: number; graceMs?: number; maxMs?: number; now?: () => number; onCheck: (quietMs: number) => void; onStop: (why: WatchEnd) => void }) {
    // A limit that is not a positive number would check at once and never stop: the cap holds instead.
    this.limitMs = Number.isFinite(o.limitMs) && o.limitMs > 0 ? o.limitMs : MAX_SILENCE_MS;
    this.started = this.last = this.now();
    this.timer = setInterval(() => this.tick(), Math.max(10, Math.min(1000, Math.floor(this.limitMs / 4))));
    this.timer.unref?.();
  }

  get graceMs(): number {
    const g = this.o.graceMs;
    return g !== undefined && Number.isFinite(g) && g >= 0 ? g : Math.max(30_000, Math.round(this.limitMs / 2));
  }

  get maxMs(): number {
    const m = this.o.maxMs;
    return m !== undefined && Number.isFinite(m) && m > 0 ? m : MAX_REQUEST_MS;
  }

  sign(activity: Activity): void {
    if (this.done) return;
    this.activity = activity;
    if (activity !== "waiting") this.alive = true;
    this.last = this.now();
    this.checkedAt = null;
  }

  tick(): void {
    if (this.done) return;
    const now = this.now();
    if (now - this.started >= this.maxMs) return this.finish("too_long");
    const quiet = now - this.last;
    if (quiet < this.limitMs) return;
    // The proportional check before anything is stopped: reported once, then a grace period.
    if (this.checkedAt === null) { this.checkedAt = now; this.o.onCheck(quiet); return; }
    if (now - this.checkedAt >= this.graceMs) this.finish("silent");
  }

  end(): void {
    this.done = true;
    clearInterval(this.timer);
  }

  private now(): number {
    // Measured on a clock that only moves forward: a wall-clock jump (the time changed, or set after sleep) neither
    // stops a request as too long without its check nor hides a silence.
    return (this.o.now ?? monotonicNow)();
  }

  private finish(why: WatchEnd): void {
    // At most once, even if a tick was already queued.
    if (this.done) return;
    this.end();
    this.o.onStop(why);
  }
}
