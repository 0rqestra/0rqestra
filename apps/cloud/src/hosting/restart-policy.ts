// When a hosted project crashes: start it again, how long to wait, and when to stop trying. Plain code with no clock of
// its own (`now` is passed in), so a crash loop is the same decision in a test as on the server.

export interface RestartPolicy {
  // Crashes allowed inside the window before the project is left stopped (the first crash is number 1).
  maxRestarts: number;
  windowMs: number;
  // The wait before the first restart; it doubles with each crash in the window, up to the cap.
  baseDelayMs: number;
  maxDelayMs: number;
}

export const DEFAULT_RESTART: RestartPolicy = { maxRestarts: 5, windowMs: 10 * 60_000, baseDelayMs: 2_000, maxDelayMs: 60_000 };

export type RestartDecision = { restart: true; delayMs: number } | { restart: false; reason: string };

// `crashes`: when each crash happened, in ms, including the one that just happened (at `now`). Crashes older than the window
// no longer count, so a project that ran well for a while starts fresh.
export function nextRestart(crashes: number[], now: number, policy: RestartPolicy = DEFAULT_RESTART): RestartDecision {
  const recent = crashes.filter((t) => t > now - policy.windowMs && t <= now);
  if (recent.length > policy.maxRestarts) {
    return { restart: false, reason: `It stopped ${recent.length} times in ${Math.round(policy.windowMs / 60_000)} minutes, so it is left stopped. Fix the cause and start it again.` };
  }
  const n = Math.max(1, recent.length);
  return { restart: true, delayMs: Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (n - 1)) };
}
