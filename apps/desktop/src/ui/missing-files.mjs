// What Review changes says when the chosen files need others the folder would still lack (main/access/completeness.ts).

const list = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0] || '');

// runId: the run under review; null in the project-wide list.
export function missingLine(m, runId = null) {
  const needs = `${list(m.neededBy)} need${m.neededBy.length === 1 ? 's' : ''} ${m.path}`;
  if (m.outdated) return `${needs}, and a newer version of it is waiting${m.here ? ' in this review' : ' from another run'}. Your folder has the older one.`;
  if (m.here) return `${needs}, which is not selected.`;
  if (m.state === 'waiting') return `${needs}, which ${m.runId === runId ? 'is waiting in this run' : 'an earlier run made'} and nobody has applied${m.agent ? ` (by ${m.agent})` : ''}.`;
  if (m.state === 'blocked') return `${needs}, which cannot be applied. ${m.reason || ''}`.trim();
  if (m.state === 'team') return `${needs}, which is only in the team's own folder.`;
  return `${needs}, which is not in the project.`;
}

// The missing files that can be selected right here.
export const selectable = (missing) => missing.filter((m) => m.here).map((m) => m.path);
// Other runs that hold a missing file.
export const otherRuns = (missing, runId) => [...new Set(missing.filter((m) => !m.here && m.state === 'waiting' && m.runId && m.runId !== runId).map((m) => m.runId))];
