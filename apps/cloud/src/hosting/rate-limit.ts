// A fixed-window counter per key (a client address, say): at most `max` hits in each `windowMs`. Small and exact, with the clock
// passed in; old keys are dropped as windows end, so the map cannot grow without limit under a flood of different addresses.

export class RateLimiter {
  private readonly hits = new Map<string, { start: number; n: number }>();

  constructor(private readonly max: number, private readonly windowMs: number, private readonly now: () => number = Date.now, private readonly maxKeys = 10_000) {}

  // True when this hit is allowed.
  allow(key: string): boolean {
    const t = this.now();
    let h = this.hits.get(key);
    if (!h || t - h.start >= this.windowMs) {
      if (!h && this.hits.size >= this.maxKeys) this.sweep(t);
      // Still full of live windows: a flood of new keys is refused rather than remembered.
      if (!h && this.hits.size >= this.maxKeys) return false;
      h = { start: t, n: 0 };
      this.hits.set(key, h);
    }
    h.n++;
    return h.n <= this.max;
  }

  private sweep(t: number): void {
    for (const [k, h] of this.hits) if (t - h.start >= this.windowMs) this.hits.delete(k);
  }
}
