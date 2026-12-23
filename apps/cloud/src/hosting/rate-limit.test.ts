import { describe, expect, it } from "vitest";
import { RateLimiter } from "./rate-limit";

describe("rate limiter", () => {
  it("allows a number of hits per window per key, and starts again in the next window", () => {
    let t = 0;
    const r = new RateLimiter(3, 1_000, () => t);
    expect([1, 2, 3, 4].map(() => r.allow("a"))).toEqual([true, true, true, false]);
    expect(r.allow("b")).toBe(true);
    t = 999;
    expect(r.allow("a")).toBe(false);
    t = 1_000;
    expect(r.allow("a")).toBe(true);
  });

  it("does not grow without limit under a flood of different keys, and recovers when windows end", () => {
    let t = 0;
    const r = new RateLimiter(1, 1_000, () => t, 5);
    for (let i = 0; i < 5; i++) expect(r.allow(`k${i}`)).toBe(true);
    expect(r.allow("new")).toBe(false);
    expect(r.allow("k0")).toBe(false);
    t = 2_000;
    expect(r.allow("new")).toBe(true);
  });
});
