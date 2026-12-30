import type { ChatEvent } from "./types.js";

// Signs of life while a provider thinks or runs tools before it writes (team/watchdog.ts): at most one "alive" event
// every few seconds, so the event stream stays small.
export function aliveSignal(push: (event: ChatEvent) => void, everyMs = 5000, now: () => number = Date.now): (activity: "thinking" | "tool") => void {
  let last = -Infinity;
  let lastActivity: string | null = null;
  return (activity) => {
    const at = now();
    if (at - last < everyMs && activity === lastActivity) return;
    last = at;
    lastActivity = activity;
    push({ type: "alive", activity });
  };
}
