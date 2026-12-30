import type { ChatEvent } from "./types.js";

// How long one request to an AI may take in all, however alive it is (the safe upper limit, also team/watchdog.ts).
export const MAX_REQUEST_MS = 45 * 60_000;

// Higher levels of effort think longer before they show anything.
const EFFORT_FACTOR: Record<string, number> = { none: 1, minimal: 1, low: 1, medium: 1.25, high: 1.5, xhigh: 2, max: 2.5 };

// How many times longer than a small, low-effort request this one may go before it shows anything: its level of
// effort, and up to twice as long for a very large prompt (200 000 characters and more). 1 to 5.
export function requestScale(effort: string | null | undefined, promptChars: number): number {
  const level = EFFORT_FACTOR[effort ?? ""] ?? 1;
  const chars = Number.isFinite(promptChars) ? Math.max(0, promptChars) : 0;
  return level * (1 + Math.min(1, chars / 200_000));
}

// Signs of life while a provider thinks or runs tools before it writes (team/watchdog.ts): at most one "alive" event
// every few seconds for the same activity, so the event stream stays small. A change of activity is always sent.
export function aliveSignal(push: (event: ChatEvent) => void, everyMs = 5000, now: () => number = Date.now): (activity: "thinking" | "tool") => void {
  let last = -Infinity;
  let lastActivity: string | null = null;
  return (activity) => {
    const at = now();
    // A clock that went back (the computer's time was changed) does not hold the next sign back.
    if (activity === lastActivity && at >= last && at - last < everyMs) return;
    last = at;
    lastActivity = activity;
    push({ type: "alive", activity });
  };
}

export type LifeEnd = "quiet" | "max";

// A clock for how long something took: it only moves forward, so a changed wall-clock time (or the computer's clock
// set right after sleep) never makes a request look older than it is. Date.now where there is no such clock.
export const monotonicNow = (): number => (typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now());

// A provider's own time limits on one request (Codex, Claude Code, text CLIs), in place of a fixed time limit that
// stopped a model that was thinking or running tools for long (PR 712 review). touch() for every sign of life the
// provider sends (any event or output, thinking and tool steps included). It ends the request:
// - "quiet": nothing at all came for quietMs (the tool hangs);
// - "max": the request ran for maxMs in all, however alive (the hard upper limit).
// The team's own watch (team/watchdog.ts) normally decides first; this also guards a chat, which has no such watch.
export class LifeTimer {
  private readonly started: number;
  private last: number;
  private done = false;
  private readonly timer: ReturnType<typeof setInterval>;
  readonly quietMs: number;
  readonly maxMs: number;

  constructor(private readonly o: { quietMs: number; maxMs?: number | undefined; now?: () => number; onEnd: (why: LifeEnd) => void }) {
    this.maxMs = positive(o.maxMs, MAX_REQUEST_MS);
    this.quietMs = Math.min(this.maxMs, positive(o.quietMs, this.maxMs));
    this.started = this.last = this.now();
    this.timer = setInterval(() => this.check(), Math.max(10, Math.min(2000, Math.floor(this.quietMs / 4))));
    this.timer.unref?.();
  }

  touch(): void {
    this.last = this.now();
  }

  check(): void {
    if (this.done) return;
    const at = this.now();
    if (at - this.started >= this.maxMs) return this.end("max");
    if (at - this.last >= this.quietMs) this.end("quiet");
  }

  clear(): void {
    this.done = true;
    clearInterval(this.timer);
  }

  private now(): number {
    return (this.o.now ?? monotonicNow)();
  }

  private end(why: LifeEnd): void {
    this.clear();
    this.o.onEnd(why);
  }
}

// "12 minutes" or "40 seconds", for a message.
export function duration(ms: number): string {
  return ms >= 60_000 ? `${Math.round(ms / 60_000)} minutes` : `${Math.round(ms / 1000)} seconds`;
}

function positive(ms: number | undefined, fallback: number): number {
  return typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? ms : fallback;
}
