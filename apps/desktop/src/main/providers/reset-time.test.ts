import { describe, expect, it } from "vitest";
import { resetFromText } from "./reset-time.js";

// Friday 9 October 2026, 12:00 UTC (14:00 in Stockholm, 08:00 in New York).
const now = Date.UTC(2026, 9, 9, 12, 0);
const at = (...parts: [number, number, number, number, number]) => Date.UTC(...parts) / 1000;

describe("the reset time in a tool's own words", () => {
  it("reads a clock time in the zone the message names, today or the next day", () => {
    expect(resetFromText("You've hit your session limit · resets 3pm (Europe/Stockholm)", now)).toBe(at(2026, 9, 9, 13, 0));
    expect(resetFromText("5-hour limit reached ∙ resets 3:30pm (Europe/Stockholm)", now)).toBe(at(2026, 9, 9, 13, 30));
    expect(resetFromText("You've hit your limit · resets 1am (America/New_York)", now)).toBe(at(2026, 9, 10, 5, 0));
    expect(resetFromText("resets 12am (UTC)", now)).toBe(at(2026, 9, 10, 0, 0));
  });

  it("reads a date, with or without a year, also across a change of clocks and a new year", () => {
    expect(resetFromText("You've hit your weekly limit · resets Oct 12, 10am (Europe/Stockholm)", now)).toBe(at(2026, 9, 12, 8, 0));
    expect(resetFromText("resets Oct 26 at 10am (Europe/Stockholm)", now)).toBe(at(2026, 9, 26, 9, 0));
    expect(resetFromText("resets Jan 2, 9am (UTC)", Date.UTC(2026, 11, 30))).toBe(at(2027, 0, 2, 9, 0));
    expect(resetFromText("You've hit your usage limit. Try again at Oct 12th, 2026 3:45 PM (UTC).", now)).toBe(at(2026, 9, 12, 15, 45));
  });

  it("reads a duration and the older form with seconds since the epoch", () => {
    expect(resetFromText("You've hit your usage limit. Try again in 3 days 4 hours 12 minutes.", now)).toBe(now / 1000 + 3 * 86400 + 4 * 3600 + 12 * 60);
    expect(resetFromText(`Claude AI usage limit reached|${now / 1000 + 3600}`, now)).toBe(now / 1000 + 3600);
  });

  it("uses this computer's zone when none is named", () => {
    const local = new Date(now); local.setHours(local.getHours() + 2, 0, 0, 0);
    const h = local.getHours();
    expect(resetFromText(`Try again at ${h % 12 || 12}:00 ${h < 12 ? "AM" : "PM"}.`, now)).toBe(local.getTime() / 1000);
  });

  it("reads a time that passed a moment ago as now, not as the same time tomorrow", () => {
    // Codex leaves out the seconds: a limit until 15:45:40 is told as 3:45 PM, also to a request sent at 15:45:20.
    const late = Date.UTC(2026, 9, 9, 15, 45, 20);
    expect(resetFromText("You've hit your usage limit. Try again at 3:45 PM (UTC).", late)).toBe(late / 1000 + 60);
    expect(resetFromText("Try again at Oct 9th, 2026 3:45 PM (UTC).", late)).toBe(late / 1000 + 60);
    expect(resetFromText("resets 3pm (UTC)", late)).toBe(at(2026, 9, 10, 15, 0));
  });

  it("gives nothing rather than a guess", () => {
    for (const text of ["", "Usage limit reached.", "resets soon", "resets 25pm", "resets 3pm (Mars/Base)", "resets Feb 31, 3pm (UTC)", "resets Mar 1, 3pm (UTC)", "Try again later", "limit reached|1000000000"])
      expect(resetFromText(text, now), text).toBeNull();
  });
});
