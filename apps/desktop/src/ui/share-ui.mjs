// Text and structure for Share (ShareArea.jsx and the "what changed" list): plain functions, tested without a window. Share is a button a person presses; it
// shows what would be shared first and sends only that plan. Nothing here is a lock: it never stops anyone from working, it only says what happens.

// What the dialog says first. Cloud: the files arrive by themselves. GitHub ("manual"): they arrive when shared, on a branch that is never main.
export const GITHUB_LIMITS_TEXT = "Up to 50 files and 100 MB per Share. A file over 5 MB is shared but stays in the repository's history even if the branch is deleted; a file over 25 MB is never shared.";
export const BRANCH_RULE = 'The branch stays on GitHub until someone deletes it; Orqestra never deletes branches. It is safe to delete once your teammates have brought the files in.';
export function introText(receives) {
  return receives === 'manual'
    ? `Your teammates get the files that changed in this area through a branch on GitHub named 0rqestra/share/…, never main and never a pull request. It arrives when shared: they see it in “What changed” and bring it into their folder when they choose. Files you remove are removed from the branch, but not from your teammates' folders: removals are not brought in through GitHub. Nothing is sent until you click the button below, and it uses your own GitHub sign-in. ${GITHUB_LIMITS_TEXT}`
    : `Your teammates get the files that changed in this area, through the project's Cloud copy. Nothing goes to GitHub, and nothing is sent until you click the button below. ${LIMITS_TEXT}`;
}

export const LIMITS_TEXT = 'Up to 50 files and 100 MB per Share. A file over 25 MB is never shared.';
export const NOTE_MAX = 200;
// The same words as the main process (main/live/live-filter.ts WITHHELD_TEXT); a test keeps the two in step.
export const WITHHELD_WORDS = {
  secret: 'A key or credential file.', dependency: 'Installed dependencies.', cache: "A tool's cache.", app: 'A version-control or app folder.', junk: 'A temporary file.',
  private: 'Notes or app folders are not shared in the live view.', output: 'Build output or logs.', 'looks-secret': 'The name looks like a secret.', 'has-key': 'Held back: it looks like it contains a key.',
};

// A path as people read it: forward slashes, whatever system it came from.
export const shown = (p) => String(p ?? '').replace(/\\/g, '/');
const mb = (n) => `${(n / 1024 / 1024).toFixed(n >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export const GITHUB_OR_CLOUD = "Share needs the project's files in Orqestra Cloud, or a GitHub repository linked to this project.";

// Why the Share button is off, in one line, or null when it can be used. running: a Share is already on its way.
export function disabledReason({ project, team, record, running }) {
  // The main process says how Share works here (project.share): Cloud, GitHub, or off with a reason. Without it (an older view) the Cloud rule below applies.
  if (project?.share && !project.share.via) return project.share.reason || GITHUB_OR_CLOUD;
  if (project?.share?.via === 'github') {
    if (!project.link?.localProjectId) return 'This project has no folder on this computer to share from.';
    if (!team?.members?.find((m) => m.isYou && m.role !== 'viewer')) return 'You can view this project but not share changes.';
    if (!record?.folders?.length) return 'This area has no folders yet, so there is nothing to share.';
    return running ? 'A Share is already running.' : null;
  }
  if (!project?.workspace || project.workspace.kind !== 'managed' || project.workspace.status !== 'ready') return "Share needs the project's files in Orqestra Cloud.";
  if (!project.link?.localProjectId) return 'This project has no folder on this computer to share from.';
  if (!team?.members?.find((m) => m.isYou && m.role !== 'viewer')) return 'You can view this project but not share changes.';
  if (!record?.folders?.length) return 'This area has no folders yet, so there is nothing to share.';
  if (running) return 'A Share is already running.';
  return null;
}

// What the person sees before anything is sent: counts, the files, what is held back and why.
export function planSummary(plan, receives = 'auto') {
  const where = receives === 'manual' ? 'the share branch' : 'the live copy';
  const send = plan.toSend || [];
  const lines = [];
  if (send.length) lines.push(`${count(send.length, 'file', 'files')} to share (${mb(plan.bytes || 0)}).`);
  if (plan.toRemove?.length) lines.push(`${count(plan.toRemove.length, 'file', 'files')} you removed will be removed from ${where}.${receives === 'manual' ? " Teammates do not get removals through GitHub: the files stay in their folders." : ''}`);
  if (!send.length && !plan.toRemove?.length) lines.push(`Nothing to share: ${where} already has everything in this area.`);
  return {
    lines,
    files: send.map((f) => shown(f.path)),
    held: (plan.withheld || []).map((w) => ({ path: shown(w.path), why: WITHHELD_WORDS[w.why] || 'Held back.' })),
    tooLarge: (plan.tooLarge || []).map((f) => ({ path: shown(f.path), why: `${mb(f.size)}: files over 25 MB are never shared.` })),
    clashes: (plan.clashes || []).map(shown),
    blocked: plan.blocked || null,
    warnings: plan.warnings || [],
  };
}

// Before a Share: my tasks in this area that are not verified yet. Only a warning; the person can always share anyway. The words follow what the run
// does: a task is done when a reviewer approved it, or it needed no review and the app's delivery check passed.
export const VERIFIED_HELP = "A task counts as verified when a reviewer approved its work, or when it needed no review and the app's delivery check passed. This is a warning only: you can always share anyway.";
const GATE_STATE = { working: 'still working', failed: 'failed', blocked: 'blocked', not_checked: 'not checked yet' };
export function gateSummary(gate) {
  const list = gate?.unverified || [];
  if (!list.length) return null;
  return {
    line: list.length === 1 ? '1 task in this area is not verified.' : `${list.length} tasks in this area are not verified.`,
    items: list.slice(0, 5).map((t) => `${t.title || t.key} (${GATE_STATE[t.state] || GATE_STATE.not_checked})`),
    more: Math.max(0, list.length - 5),
    help: VERIFIED_HELP,
  };
}

// The Share button inside the plan: off when the plan is refused, empty, still busy, or the note is too long.
export function sendState({ plan, note, busy, gate }) {
  const n = (plan?.toSend?.length || 0);
  const nothing = !n && !plan?.toRemove?.length;
  const rest = (plan?.withheld?.length || 0) + (plan?.tooLarge?.length || 0) + (plan?.clashes?.length || 0) > 0;
  const unverified = (gate?.unverified?.length || 0) > 0;
  const label = n ? `${unverified ? 'Share anyway: ' : rest ? 'Share the rest: ' : 'Share '}${count(n, 'file', 'files')}` : 'Share the removals';
  return { disabled: busy || !plan || nothing || Boolean(plan.blocked) || String(note || '').length > NOTE_MAX, label };
}

// What happened, after the click. The files being shared is never undone by a problem with the announcement.
export function outcomeLines(o) {
  const out = [];
  if (o.failed?.kind === 'blocked') return [o.failed.message];
  if (o.sent.length) out.push(o.ref ? `Shared ${count(o.sent.length, 'file', 'files')} to the branch ${o.ref}${o.commit ? ` (commit ${String(o.commit).slice(0, 7)})` : ''}. Your teammates bring them in from “What changed”.` : `Shared ${count(o.sent.length, 'file', 'files')}.`);
  if (o.removed.length) out.push(`Removed ${count(o.removed.length, 'file', 'files')} from ${o.ref ? 'the share branch' : 'the live copy'}.`);
  if (o.waitingRemovals) out.push(`${count(o.waitingRemovals, 'removal waits', 'removals wait')} for your confirmation in the project's Workspace settings. Nothing is removed for your teammates until then.`);
  if (o.failed?.kind === 'offline') out.push(o.failed.message);
  else if (o.failed) out.push(o.failed.message);
  else if (o.pending) out.push('Some files are not confirmed as uploaded yet. They upload by themselves.');
  if (o.clashes.length) out.push(`${count(o.clashes.length, 'file', 'files')} changed by someone else in the live copy were left as they are: ${o.clashes.map(shown).join(', ')}.`);
  if (o.announced === false) out.push(o.announceProblem || 'Shared, but the announcement is unavailable.');
  if (o.ref && (o.sent.length || o.removed.length)) out.push(BRANCH_RULE);
  if (!out.length) out.push('Nothing was shared.');
  return out;
}

// One line of the "what changed" list: who, when, which area, the note, and the files as written (spaces and other letters included).
export function entryLine(entry, areaName, when = (at) => new Date(at).toLocaleString()) {
  const names = entry.files.map(shown);
  const parts = [];
  if (names.length) parts.push(count(names.length, 'file', 'files'));
  if (entry.removed) parts.push(`${entry.removed} removed`);
  if (entry.unnamed) parts.push(`${entry.unnamed} more not named`);
  if (entry.held) parts.push(`${entry.held} held back`);
  return { who: entry.name, area: areaName || entry.areaKey, when: entry.at ? when(entry.at) : '', note: entry.note, files: names, counts: parts.join(', '), headline: `${entry.name} shared ${areaName || entry.areaKey}`, via: entry.transport === 'github' && entry.ref ? `On GitHub, branch ${entry.ref}. It arrives when you bring it in, as the branch is then: that can be newer than this entry. Files the sharer removed are not removed for you.` : '' };
}

// The newest first. The list the main process sends is already newest first; this keeps it so whatever order it arrives in.
export const newestShares = (shares, limit = 10) => [...(shares || [])].sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, limit);
