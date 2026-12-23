import { describe, expect, it } from "vitest";
import { DEFAULT_RESTART, nextRestart } from "./restart-policy";

const NOW = 10_000_000;

describe("restart policy", () => {
  it("restarts at once the first time, then waits longer each time, up to a cap", () => {
    expect(nextRestart([NOW], NOW)).toEqual({ restart: true, delayMs: 2_000 });
    expect(nextRestart([NOW - 1_000, NOW], NOW)).toEqual({ restart: true, delayMs: 4_000 });
    expect(nextRestart([NOW - 3_000, NOW - 2_000, NOW - 1_000, NOW], NOW)).toEqual({ restart: true, delayMs: 16_000 });
    const loose = { ...DEFAULT_RESTART, maxRestarts: 50 };
    expect(nextRestart(Array.from({ length: 12 }, (_, i) => NOW - (11 - i)), NOW, loose)).toEqual({ restart: true, delayMs: 60_000 });
  });

  it("gives up after too many crashes in the window, so a crash loop ends", () => {
    const crashes = Array.from({ length: DEFAULT_RESTART.maxRestarts + 1 }, (_, i) => NOW - (DEFAULT_RESTART.maxRestarts - i) * 1_000);
    const d = nextRestart(crashes, NOW);
    expect(d.restart).toBe(false);
    expect("reason" in d && d.reason).toMatch(/left stopped/);
    // Exactly the allowed number is still restarted.
    expect(nextRestart(crashes.slice(1), NOW).restart).toBe(true);
  });

  it("forgets crashes older than the window, and ignores times in the future", () => {
    const old = Array.from({ length: 20 }, (_, i) => NOW - DEFAULT_RESTART.windowMs - 1_000 - i);
    expect(nextRestart([...old, NOW], NOW)).toEqual({ restart: true, delayMs: 2_000 });
    expect(nextRestart([NOW + 5_000, NOW], NOW)).toEqual({ restart: true, delayMs: 2_000 });
  });
});
