// Guards against runaway traffic to the Teams backend (Supabase REST, RPC and Realtime).
//
// In December 2026 one announcement started the next (workspace.version, see announceVersion in
// teams-service.ts) and a few computers sent millions of Realtime broadcasts a day without anyone noticing.
// Three guards make such a loop cheap and visible, without changing what a person sees:
//
//   TrafficMeter   counts requests and broadcasts per kind over the last minute and warns once (in the main
//                  log) when a kind goes far above what normal use produces. With ORQ_TRAFFIC_LOG=1 it also
//                  logs a summary every minute (used to measure before and after a change).
//   Coalescer      a refresh started by a broadcast runs at once; more broadcasts for the same thing within
//                  a short interval are merged into one refresh at its end. While a kind looks abnormal the
//                  interval grows, so a loop through the server slows down to a trickle instead of spinning.
//   RateGate       an upper bound on how often this computer writes one kind of entry; entries over the
//                  bound wait (nothing is dropped).

export type Timer = unknown;
type SetTimer = (fn: () => void, ms: number) => Timer;

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

// Per minute, far above normal use (a busy team run writes a few entries a second at most). Keys are
// matched by prefix; the longest matching prefix wins.
export const DEFAULT_LIMITS: Record<string, number> = {
  "": 240,
  "POST /rest/v1/rpc/": 120,
  "POST /rest/v1/rpc/append_work_event": 90,
  "POST /rest/v1/rpc/save_member_tree": 30,
  "rt:": 180,
  // Project channels joined again: more than this is a connection that comes and goes.
  "rt:rejoined": 30,
};

export interface TrafficMeterOptions {
  now?: () => number;
  limits?: Record<string, number>;
  // Called once per kind per quiet period when the kind goes over its limit.
  onAbnormal?: (key: string, perMinute: number, limit: number) => void;
  quietMs?: number;
}

export class TrafficMeter {
  private readonly buckets = new Map<string, { at: number[]; n: number[] }>();
  private readonly total = new Map<string, number>();
  private readonly warned = new Map<string, number>();
  private readonly now: () => number;
  private readonly limits: Record<string, number>;

  constructor(private readonly o: TrafficMeterOptions = {}) {
    this.now = o.now ?? Date.now;
    this.limits = o.limits ?? DEFAULT_LIMITS;
  }

  limit(key: string): number {
    let best = "";
    for (const prefix of Object.keys(this.limits)) if (key.startsWith(prefix) && prefix.length >= best.length) best = prefix;
    return this.limits[best] ?? Infinity;
  }

  // Counts one request or message; returns how many of this kind the last minute held.
  note(key: string): number {
    const t = this.now();
    const second = Math.floor(t / SECOND);
    const b = this.buckets.get(key) ?? { at: [], n: [] };
    this.buckets.set(key, b);
    while (b.at.length && b.at[0]! <= second - 60) { b.at.shift(); b.n.shift(); }
    if (b.at[b.at.length - 1] === second) b.n[b.n.length - 1]! += 1;
    else { b.at.push(second); b.n.push(1); }
    this.total.set(key, (this.total.get(key) ?? 0) + 1);
    const count = b.n.reduce((s, x) => s + x, 0);
    const limit = this.limit(key);
    if (count > limit && t - (this.warned.get(key) ?? -Infinity) >= (this.o.quietMs ?? 10 * MINUTE)) {
      this.warned.set(key, t);
      this.o.onAbnormal?.(key, count, limit);
    }
    return count;
  }

  perMinute(key: string): number {
    const b = this.buckets.get(key);
    if (!b) return 0;
    const second = Math.floor(this.now() / SECOND);
    let n = 0;
    for (let i = 0; i < b.at.length; i += 1) if (b.at[i]! > second - 60) n += b.n[i]!;
    return n;
  }

  abnormal(key: string): boolean {
    return this.perMinute(key) > this.limit(key);
  }

  totals(): Record<string, number> {
    return Object.fromEntries([...this.total].sort((a, b) => b[1] - a[1]));
  }

  reset(): void {
    this.buckets.clear();
    this.total.clear();
    this.warned.clear();
  }
}

// The shared meter for this app. Abnormal traffic is written to the main log, never shown as an error.
export const traffic = new TrafficMeter({
  onAbnormal: (key, perMinute, limit) => console.warn(`[traffic] abnormal: ${key} ${perMinute}/min (normal is under ${limit}/min)`),
});

// A request's kind: the method and the path without its query (ids and filters are left out).
export function requestKey(method: string, path: string): string {
  return `${method.toUpperCase()} ${path.split("?")[0]!.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ":id")}`;
}

// With ORQ_TRAFFIC_LOG=1, a summary of the last minute every minute (for measuring). Returns a stop function.
export function logTrafficEvery(meter: TrafficMeter = traffic, setTimer: (fn: () => void, ms: number) => Timer = (fn, ms) => setInterval(fn, ms), clear: (t: Timer) => void = (t) => clearInterval(t as ReturnType<typeof setInterval>)): () => void {
  let last: Record<string, number> = {};
  const t = setTimer(() => {
    const now = meter.totals();
    const delta = Object.entries(now).map(([k, v]) => [k, v - (last[k] ?? 0)] as const).filter(([, d]) => d > 0);
    last = now;
    console.log(`[traffic] minute ${JSON.stringify(Object.fromEntries(delta))}`);
  }, MINUTE);
  return () => clear(t);
}

export interface CoalescerOptions {
  minMs?: number;
  // While the meter says a key is abnormal, refreshes for it run at most this often.
  slowMs?: number;
  meter?: TrafficMeter;
  now?: () => number;
  setTimer?: SetTimer;
}

// Runs fn for a key at once, then at most once per interval: calls in between become one call at its end.
export class Coalescer {
  private readonly state = new Map<string, { last: number; timer: Timer | null; fn: () => void }>();
  private readonly now: () => number;
  private readonly setTimer: SetTimer;

  constructor(private readonly o: CoalescerOptions = {}) {
    this.now = o.now ?? Date.now;
    this.setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  }

  private gap(key: string): number {
    const meterKey = `rt:${key.split("|")[0]}`;
    return this.o.meter?.abnormal(meterKey) ? (this.o.slowMs ?? 15 * SECOND) : (this.o.minMs ?? SECOND);
  }

  run(key: string, fn: () => void): void {
    const s = this.state.get(key) ?? { last: -Infinity, timer: null, fn };
    this.state.set(key, s);
    s.fn = fn;
    if (s.timer) return;
    const wait = s.last + this.gap(key) - this.now();
    if (wait <= 0) {
      s.last = this.now();
      fn();
      return;
    }
    s.timer = this.setTimer(() => {
      s.timer = null;
      s.last = this.now();
      s.fn();
    }, wait);
  }
}

// At most `perMinute` passes per key in any minute. wait(key) says how long until the next one may pass.
export class RateGate {
  private readonly sent = new Map<string, number[]>();
  private readonly now: () => number;

  constructor(private readonly perMinute: number, now?: () => number) {
    this.now = now ?? Date.now;
  }

  wait(key: string): number {
    const t = this.now();
    const list = (this.sent.get(key) ?? []).filter((x) => x > t - MINUTE);
    this.sent.set(key, list);
    return list.length < this.perMinute ? 0 : list[0]! + MINUTE - t;
  }

  pass(key: string): void {
    const list = this.sent.get(key) ?? [];
    list.push(this.now());
    this.sent.set(key, list);
  }
}
