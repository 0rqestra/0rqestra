import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_REQUEST_MS, MAX_SILENCE_MS, RequestWatch, ResponseTimes, silenceLimit, type WatchEnd } from "./watchdog";

const MIN = 60_000;

describe("silenceLimit: how long a request may go without a sign of life", () => {
  const base = { baseMs: 6 * MIN, effort: null, promptChars: 0, typicalMs: null };

  it("follows the level of effort, the prompt's size and how long this AI took before", () => {
    expect(silenceLimit(base)).toBe(6 * MIN);
    expect(silenceLimit({ ...base, effort: "low" })).toBe(6 * MIN);
    expect(silenceLimit({ ...base, effort: "medium" })).toBe(7.5 * MIN);
    expect(silenceLimit({ ...base, effort: "high" })).toBe(9 * MIN);
    expect(silenceLimit({ ...base, effort: "xhigh" })).toBe(12 * MIN);
    expect(silenceLimit({ ...base, effort: "max" })).toBe(15 * MIN);
    // An unknown level counts as an ordinary one.
    expect(silenceLimit({ ...base, effort: "turbo" })).toBe(6 * MIN);
    // Half again for 100 000 characters, twice for 200 000 and more.
    expect(silenceLimit({ ...base, promptChars: 100_000 })).toBe(9 * MIN);
    expect(silenceLimit({ ...base, promptChars: 200_000 })).toBe(12 * MIN);
    expect(silenceLimit({ ...base, promptChars: 2_000_000 })).toBe(12 * MIN);
    // A slow AI is not a stuck one: twice what it usually takes, when that is longer.
    expect(silenceLimit({ ...base, typicalMs: 5 * MIN })).toBe(10 * MIN);
    expect(silenceLimit({ ...base, typicalMs: MIN })).toBe(6 * MIN);
  });

  it("never goes past MAX_SILENCE_MS, unless the base itself is longer", () => {
    expect(silenceLimit({ ...base, effort: "max", promptChars: 500_000 })).toBe(MAX_SILENCE_MS);
    expect(silenceLimit({ ...base, typicalMs: 60 * MIN })).toBe(MAX_SILENCE_MS);
    expect(silenceLimit({ ...base, baseMs: 30 * MIN, effort: "max" })).toBe(30 * MIN);
  });

  it("gives a number for bad input, never one that stops at once or never", () => {
    for (const odd of [{ promptChars: Number.NaN }, { promptChars: -5 }, { typicalMs: Number.NaN }, { typicalMs: -1 }, { typicalMs: 0 }]) {
      expect(silenceLimit({ ...base, ...odd })).toBe(6 * MIN);
    }
    expect(silenceLimit({ ...base, baseMs: Number.NaN })).toBe(MAX_SILENCE_MS);
    expect(silenceLimit({ ...base, baseMs: 0 })).toBe(MAX_SILENCE_MS);
  });
});

describe("ResponseTimes: how long an AI and model usually take", () => {
  it("has no typical time before three answers, then the time nine in ten came within", () => {
    const t = new ResponseTimes();
    expect(t.typical("claude:opus")).toBeNull();
    t.record("claude:opus", 1000);
    t.record("claude:opus", 3000);
    expect(t.typical("claude:opus")).toBeNull();
    t.record("claude:opus", 2000);
    expect(t.typical("claude:opus")).toBe(3000);
    for (let i = 1; i <= 7; i++) t.record("claude:opus", i * 100);
    // Ten answers: 100..700, 1000, 2000, 3000. The ninth fastest is 2000.
    expect(t.typical("claude:opus")).toBe(2000);
    // Each AI and model on its own.
    expect(t.typical("codex:gpt")).toBeNull();
  });

  it("keeps the last 20 answers and ignores what is not a time", () => {
    const t = new ResponseTimes();
    for (let i = 0; i < 20; i++) t.record("k", 60_000);
    for (let i = 0; i < 20; i++) t.record("k", 1000);
    expect(t.typical("k")).toBe(1000);
    t.record("k", Number.NaN);
    t.record("k", -1);
    t.record("k", Number.POSITIVE_INFINITY);
    expect(t.typical("k")).toBe(1000);
  });
});

describe("RequestWatch: one request while it runs", () => {
  afterEach(() => vi.useRealTimers());

  function watch(o: { limitMs?: number; graceMs?: number; maxMs?: number } = {}) {
    let now = 0;
    const checks: number[] = [];
    const stops: WatchEnd[] = [];
    const w = new RequestWatch({ limitMs: o.limitMs ?? 1000, ...(o.graceMs !== undefined ? { graceMs: o.graceMs } : {}), ...(o.maxMs !== undefined ? { maxMs: o.maxMs } : {}), now: () => now, onCheck: (q) => checks.push(q), onStop: (why) => stops.push(why) });
    const at = (ms: number) => { now = ms; w.tick(); };
    return { w, at, checks, stops, set: (ms: number) => { now = ms; } };
  }

  it("checks once when silent past the limit, and stops only after the grace period", () => {
    const { w, at, checks, stops } = watch({ limitMs: 1000, graceMs: 500 });
    at(999);
    expect(checks).toEqual([]);
    at(1000);
    expect(checks).toEqual([1000]);
    // Still silent: no second check, no stop within the grace period.
    at(1200);
    at(1499);
    expect(checks).toEqual([1000]);
    expect(stops).toEqual([]);
    at(1500);
    expect(stops).toEqual(["silent"]);
    // Stopped once only, and the watch is over.
    at(5000);
    expect(stops).toEqual(["silent"]);
    w.end();
  });

  it("starts the silence again on a sign of life, and checks again after a new silence", () => {
    const { w, at, set, checks, stops } = watch({ limitMs: 1000, graceMs: 500 });
    at(1000);
    expect(checks).toEqual([1000]);
    // Alive during the grace period: not stopped.
    set(1400);
    w.sign("thinking");
    at(1600);
    at(2399);
    expect(stops).toEqual([]);
    expect(checks).toEqual([1000]);
    at(2400);
    expect(checks).toEqual([1000, 1000]);
    expect(w.activity).toBe("thinking");
    w.end();
  });

  it("stops a request that is alive but runs past the hard upper limit", () => {
    const { w, at, set, stops } = watch({ limitMs: 1000, maxMs: 5000 });
    for (let t = 500; t < 5000; t += 500) { set(t); w.sign("tool"); at(t); }
    expect(stops).toEqual([]);
    at(5000);
    expect(stops).toEqual(["too_long"]);
    expect(w.alive).toBe(true);
  });

  it("uses MAX_REQUEST_MS as the upper limit and half the limit (at least 30 seconds) as grace by default", () => {
    const { w, at, set, stops } = watch({ limitMs: 10 * MIN });
    expect(w.graceMs).toBe(5 * MIN);
    expect(new RequestWatch({ limitMs: 1000, onCheck: () => {}, onStop: () => {} }).graceMs).toBe(30_000);
    for (let t = MIN; t < MAX_REQUEST_MS; t += MIN) { set(t); w.sign("writing"); at(t); }
    expect(stops).toEqual([]);
    at(MAX_REQUEST_MS);
    expect(stops).toEqual(["too_long"]);
  });

  it("counts thinking, tools and text as work, but not the provider only starting", () => {
    const { w } = watch();
    w.sign("waiting");
    expect(w.alive).toBe(false);
    expect(w.activity).toBe("waiting");
    w.sign("thinking");
    expect(w.alive).toBe(true);
    w.end();
    const other = watch();
    other.w.sign("tool");
    expect(other.w.alive).toBe(true);
    other.w.end();
  });

  it("does nothing once ended, and its timer stops", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance", "Date"] });
    const stops: WatchEnd[] = [];
    const checks: number[] = [];
    const w = new RequestWatch({ limitMs: 100, graceMs: 50, onCheck: (q) => checks.push(q), onStop: (why) => stops.push(why) });
    w.end();
    vi.advanceTimersByTime(10_000);
    w.tick();
    w.sign("thinking");
    expect(checks).toEqual([]);
    expect(stops).toEqual([]);
    expect(w.alive).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("runs on its own timer: check, then stop after the grace period", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance", "Date"] });
    const stops: WatchEnd[] = [];
    const checks: number[] = [];
    const w = new RequestWatch({ limitMs: 100, graceMs: 50, onCheck: (q) => checks.push(q), onStop: (why) => stops.push(why) });
    vi.advanceTimersByTime(99);
    expect(checks).toEqual([]);
    vi.advanceTimersByTime(25);
    expect(checks.length).toBe(1);
    expect(stops).toEqual([]);
    vi.advanceTimersByTime(75);
    expect(stops).toEqual(["silent"]);
    expect(vi.getTimerCount()).toBe(0);
    w.end();
  });

  it("is not stopped as too long by a jump of the wall clock (the time changed, or set after sleep)", () => {
    // Only the wall clock is faked: the watch measures on the monotonic clock.
    vi.useFakeTimers({ toFake: ["Date"] });
    const stops: WatchEnd[] = [];
    const checks: number[] = [];
    const w = new RequestWatch({ limitMs: 60_000, maxMs: 120_000, onCheck: (q) => checks.push(q), onStop: (why) => stops.push(why) });
    vi.setSystemTime(Date.now() + 10 * 60 * MIN);
    w.tick();
    expect(stops).toEqual([]);
    expect(checks).toEqual([]);
    w.end();
  });

  it("holds a safe limit when given a bad one", () => {
    const { w, at, checks } = watch({ limitMs: Number.NaN });
    expect(w.limitMs).toBe(MAX_SILENCE_MS);
    at(1000);
    expect(checks).toEqual([]);
    w.end();
  });
});
