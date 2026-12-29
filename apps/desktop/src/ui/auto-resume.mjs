// Continue after a usage limit (Settings → AI, off by default): which run the window asks the main process to go on with,
// and when. The main process decides whether it may (main/team/auto-resume.ts). Free of React, so it is unit-tested.

export const RESUME_MARGIN_MS = 60_000;

// When the newest team run of each project can go on: it ended by itself with a task that stopped at a limit whose reset
// is known. A run that was stopped, undone or planned again, or that a newer run followed, is never one of them.
export function limitedRuns(projects) {
  const out = [];
  for (const p of projects || []) {
    const m = (p?.messages || []).filter((x) => x?.kind === 'team' && x.run).at(-1);
    const at = m && resumeAt(m.run);
    if (at) out.push({ projectId: p.id, messageId: m.id, run: m.run, at, key: `${m.run.id}:${at}` });
  }
  return out;
}

// When a run could go on by itself (milliseconds), or null. A provider's reset is in seconds.
export function resumeAt(run) {
  if (run?.status !== 'failed' || run.undone || ['sent', 'decision'].includes(run.autoReplan)) return null;
  const resets = (run.tasks || []).filter((t) => ['failed', 'blocked'].includes(t.status) && t.reason?.kind === 'usage_limit').map((t) => t.reason.resetsAt).filter((r) => Number.isFinite(r) && r > 0);
  return resets.length ? Math.min(...resets) * 1000 + RESUME_MARGIN_MS : null;
}

// asked: what the main process answered for a run's limit (key): not before this time (Infinity: left to the person).
export function nextResume(runs, asked) {
  return runs.map((r) => ({ ...r, at: Math.max(r.at, asked.get(r.key) ?? 0) })).filter((r) => Number.isFinite(r.at)).sort((a, b) => a.at - b.at)[0] || null;
}
