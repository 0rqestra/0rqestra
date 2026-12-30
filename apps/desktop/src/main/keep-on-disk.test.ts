import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepOnDisk } from "./keep-on-disk";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the window's record of a running team is written to disk", () => {
  it("writes it while a team is at work and once more when it has ended, and not otherwise", () => {
    let teams = 0;
    let written = 0;
    const stop = keepOnDisk(() => teams > 0, () => { written += 1; }, 5_000);
    vi.advanceTimersByTime(15_000);
    expect(written).toBe(0);
    teams = 1;
    vi.advanceTimersByTime(10_000);
    expect(written).toBe(2);
    teams = 0;
    vi.advanceTimersByTime(20_000);
    expect(written).toBe(3);
    stop();
    teams = 1;
    vi.advanceTimersByTime(10_000);
    expect(written).toBe(3);
  });
});
