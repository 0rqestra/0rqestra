// Text and structure for the "Bring into my folder" dialog (ApplyIncoming.jsx): plain functions, tested without a window. The dialog shows what teammates
// shared, file by file, with the difference, and writes only what the person picks. Keep mine is the default for a file the person has changed too.

export const STATE_TEXT = { new: 'New file', changed: 'Updated by a teammate', same: 'Already the same', conflict: 'You changed this file too', refused: 'Not taken' };
export const CHOICE_TEXT = { mine: 'Keep mine', theirs: 'Use theirs', both: 'Keep both' };
export const CHOICE_HELP = {
  mine: 'Nothing is written. Your file stays as it is.',
  theirs: 'Your file is replaced. A copy of yours is saved first, outside the project.',
  both: 'Their version is saved next to yours as a ".shared" copy. Your file stays.',
};

// What each file starts as: new and updated files are picked, a conflict is "Keep mine", the rest are left alone. Tool settings
// (.claude, .vscode and the like) can start programs, so they are never picked for the person.
export function initialPicks(files) {
  const picks = {};
  for (const f of files) {
    if ((f.state === 'new' || f.state === 'changed') && !f.settings) picks[f.path] = 'theirs';
    else if (f.state === 'conflict') picks[f.path] = 'mine';
  }
  return picks;
}

// What is sent when the person clicks: only files they picked, and only the three known choices.
export function choicesToSend(files, picks) {
  const out = {};
  for (const f of files) {
    const c = picks[f.path];
    if ((f.state === 'new' || f.state === 'changed' || f.state === 'conflict') && (c === 'theirs' || c === 'mine' || c === 'both')) out[f.path] = c;
  }
  return out;
}

// How many files will be written (Use theirs and Keep both write; Keep mine does not).
export const writeCount = (files, picks) => Object.values(choicesToSend(files, picks)).filter((c) => c !== 'mine').length;

export const diffLabel = (f) => (!f.diff ? '' : f.diff.binary ? 'binary file' : `+${f.diff.added} −${f.diff.removed}`);

// The changed lines with a little context, and a gap marker where lines are left out. The preview holds at most 200 lines per file.
export function visibleLines(diff, context = 2) {
  if (!diff || diff.binary) return [];
  const keep = new Set();
  diff.lines.forEach((l, i) => {
    if (l.kind === 'same') return;
    for (let k = Math.max(0, i - context); k <= Math.min(diff.lines.length - 1, i + context); k++) keep.add(k);
  });
  const out = [];
  let last = -1;
  [...keep].sort((a, b) => a - b).forEach((i) => {
    if (i > last + 1) out.push({ kind: 'gap', text: '…' });
    out.push(diff.lines[i]);
    last = i;
  });
  if (out.length && last < diff.lines.length - 1) out.push({ kind: 'gap', text: '…' });
  return out;
}

export function summaryLines(r) {
  const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
  const out = [];
  if (r.applied.length) out.push(`Brought ${n(r.applied.length, 'file', 'files')} into your folder.`);
  if (r.keptBoth.length) out.push(`Saved ${n(r.keptBoth.length, 'copy', 'copies')} next to yours: ${r.keptBoth.map((b) => b.copy).join(', ')}.`);
  if (r.keptMine.length) out.push(`Kept ${n(r.keptMine.length, 'of your files', 'of your files')} as they were.`);
  if (r.stale.length) out.push(`${n(r.stale.length, 'file changed', 'files changed')} on this computer after the difference was shown, so nothing was written for ${r.stale.length === 1 ? 'it' : 'them'}. Look again.`);
  if (r.refused.length) out.push(`${n(r.refused.length, 'file was', 'files were')} not taken: ${r.refused.map((x) => x.path).join(', ')}.`);
  if (r.backup) out.push('Your earlier versions were saved first, outside the project.');
  if (!out.length) out.push('Nothing was written.');
  return out;
}

// The button is offered when the project is in Orqestra Cloud (or Share goes through GitHub) and this computer has a folder for it, and the area has folders.
export const canBringIn = (project, record) => Boolean(project?.link?.localProjectId && (project.share?.via === 'github' || (project.workspace?.kind === 'managed' && project.workspace.status === 'ready')) && record?.folders?.length);
