import { afterEach, describe, expect, it, vi } from "vitest";
import { aliveSignal, duration, LifeTimer, MAX_REQUEST_MS, requestScale, type LifeEnd } from "./liveness";
import type { ChatEvent } from "./types";

describe("aliveSignal", () => {
  it("sends one sign per activity every few seconds, and a change of activity at once", () => {
    let now = 0;
    const events: ChatEvent[] = [];
    const alive = aliveSignal((e) => events.push(e), 5000, () => now);
    alive("thinking");
    now = 1000;
    alive("thinking");
    now = 4999;
    alive("thinking");
    expect(events).toEqual([{ type: "alive", activity: "thinking" }]);
    // A tool step right after thinking is sent, and so is thinking again after it.
    now = 5000;
    alive("tool");
    now = 5001;
    alive("thinking");
    now = 5002;
    alive("thinking");
    expect(events.map((e) => (e as { activity: string }).activity)).toEqual(["thinking", "tool", "thinking"]);
    now = 10_001;
    alive("thinking");
    expect(events).toHaveLength(4);
  });

  it("is not held back by a clock that went back", () => {
    let now = 100_000;
    const events: ChatEvent[] = [];
    const alive = aliveSignal((e) => events.push(e), 5000, () => now);
    alive("tool");
    now = 1000;
    alive("tool");
    expect(events).toHaveLength(2);
  });
});

describe("requestScale", () => {
  it("is 1 for a small ordinary request, more for effort and a large prompt, at most 5", () => {
    expect(requestScale(null, 0)).toBe(1);
    expect(requestScale("high", 0)).toBe(1.5);
    expect(requestScale(undefined, 100_000)).toBe(1.5);
    expect(requestScale("max", 10_000_000)).toBe(5);
    expect(requestScale("unknown", Number.NaN)).toBe(1);
  });
});

describe("LifeTimer: a provider's own limits on one request", () => {
  afterEach(() => vi.useRealTimers());

  function timer(quietMs: number, maxMs?: number) {
    let now = 0;
    const ends: LifeEnd[] = [];
    const t = new LifeTimer({ quietMs, ...(maxMs !== undefined ? { maxMs } : {}), now: () => now, onEnd: (why) => ends.push(why) });
    return { t, ends, at: (ms: number) => { now = ms; t.check(); }, set: (ms: number) => { now = ms; } };
  }

  it("ends a request with no sign of life for quietMs", () => {
    const { t, ends, at } = timer(1000);
    at(999);
    expect(ends).toEqual([]);
    at(1000);
    expect(ends).toEqual(["quiet"]);
    at(5000);
    expect(ends).toEqual(["quiet"]);
    t.clear();
  });

  it("lets a request that keeps showing life run, up to the hard upper limit", () => {
    const { ends, at, set, t } = timer(1000, 10_000);
    for (let ms = 500; ms < 10_000; ms += 500) { set(ms); t.touch(); at(ms); }
    expect(ends).toEqual([]);
    at(10_000);
    expect(ends).toEqual(["max"]);
  });

  it("uses MAX_REQUEST_MS by default and never waits longer than it for life", () => {
    const { t } = timer(10 * 60 * 60_000);
    expect(t.maxMs).toBe(MAX_REQUEST_MS);
    expect(t.quietMs).toBe(MAX_REQUEST_MS);
    t.clear();
    const bad = timer(Number.NaN, Number.NaN);
    expect(bad.t.maxMs).toBe(MAX_REQUEST_MS);
    expect(bad.t.quietMs).toBe(MAX_REQUEST_MS);
    bad.t.clear();
  });

  it("checks on its own timer and stops it when ended or cleared", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance", "Date"] });
    const ends: LifeEnd[] = [];
    const t = new LifeTimer({ quietMs: 100, onEnd: (why) => ends.push(why) });
    vi.advanceTimersByTime(80);
    t.touch();
    vi.advanceTimersByTime(80);
    expect(ends).toEqual([]);
    vi.advanceTimersByTime(50);
    expect(ends).toEqual(["quiet"]);
    expect(vi.getTimerCount()).toBe(0);
    const cleared = new LifeTimer({ quietMs: 100, onEnd: (why) => ends.push(why) });
    cleared.clear();
    vi.advanceTimersByTime(1000);
    expect(ends).toEqual(["quiet"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is not ended by a jump of the wall clock (the time changed, or set after sleep)", () => {
    // Only the wall clock is faked: the timer measures on the monotonic clock.
    vi.useFakeTimers({ toFake: ["Date"] });
    const ends: LifeEnd[] = [];
    const t = new LifeTimer({ quietMs: 60_000, maxMs: 120_000, onEnd: (why) => ends.push(why) });
    vi.setSystemTime(Date.now() + 10 * 60 * 60_000);
    t.check();
    expect(ends).toEqual([]);
    t.clear();
  });

  it("says a time in minutes or seconds", () => {
    expect(duration(40_000)).toBe("40 seconds");
    expect(duration(12 * 60_000)).toBe("12 minutes");
  });
});

// PR 712 integration review: a step that runs long and prints (a test run) is a sign of life, not silence.
describe("which Codex notifications are signs of life", () => {
  it("a running step's output and progress count as a tool at work; the answer's text and approvals do not", async () => {
    const { codexActivity } = await import("./codex.js");
    expect(codexActivity("item/commandExecution/outputDelta", {})).toBe("tool");
    expect(codexActivity("item/fileChange/outputDelta", {})).toBe("tool");
    expect(codexActivity("item/started", { item: { type: "commandExecution" } })).toBe("tool");
    expect(codexActivity("item/reasoning/textDelta", {})).toBe("thinking");
    expect(codexActivity("item/agentMessage/delta", {})).toBeNull();
    expect(codexActivity("item/commandExecution/requestApproval", {})).toBeNull();
    expect(codexActivity("item/started", { item: { type: "userMessage" } })).toBeNull();
  });
});
