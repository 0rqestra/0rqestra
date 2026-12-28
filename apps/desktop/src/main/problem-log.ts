// What went wrong outside the window's page while the app has been running: the page crashing or not responding, and
// errors in the main process. The page keeps its own errors (ui/problem-report.mjs) but loses them when it reloads, so
// without this the crash would be missing from the report a person copies right after it (Help → Copy details).
// Kept in memory and never sent anywhere; the page hides keys, addresses and folders when it builds the report.

export interface Problem {
  at: number;
  what: string;
  where: string;
  count: number;
}

const MAX = 20;
const problems: Problem[] = [];

export function noteProblem(what: string, where = "", now = Date.now()): void {
  const text = what.trim().slice(0, 500);
  if (!text) return;
  const last = problems[0];
  if (last && last.what === text) {
    last.count += 1;
    last.at = now;
    return;
  }
  problems.unshift({ at: now, what: text, where: where.slice(0, 600), count: 1 });
  if (problems.length > MAX) problems.length = MAX;
}

// An error the main process did not catch: its message, and the first lines of its stack as where it happened.
export function noteMainError(error: unknown, now = Date.now()): void {
  const message = error instanceof Error ? error.message || error.name : String(error);
  const stack = error instanceof Error ? (error.stack ?? "") : "";
  const where = stack
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("at "))
    .slice(0, 3)
    .join("\n");
  noteProblem(`Error in the app: ${message}`, where, now);
}

export const recentProblems = (): Problem[] => problems.map((p) => ({ ...p }));

export function forgetProblems(): void {
  problems.length = 0;
}
