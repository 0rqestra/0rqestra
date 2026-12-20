// Text and structure for the Areas list (Areas.jsx): plain functions, tested without a window. The dots come from the main
// process (areas.ts deriveDots); here they get their words. A dot is never only a colour: each kind has its own shape and text.

export const STATUS_LABELS = { planned: 'Planned', active: 'In progress', stable: 'Stable', paused: 'Paused' };

const list = (names) => (names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const who = (people) => list(people.map((p) => (p.you ? 'You' : p.name)));

// What the person sees and hears for one area: the main mark (working, planned or free), then "needs help" and "no owner".
export function marksFor(state, record) {
  const marks = [];
  const working = state?.working || [];
  const planned = state?.planned || [];
  if (working.length) {
    const detail = working.map((p) => `${p.you ? 'You' : p.name}${p.titles.length ? `: ${p.titles.join('; ')}` : ''}`).join('\n');
    marks.push({ kind: 'working', text: `${who(working)} ${working.length === 1 && !working[0].you ? 'is' : 'are'} working here`, title: `${detail}\nShown while their Orqestra agents work here. Edits made by hand are not shown.` });
  } else if (planned.length) {
    marks.push({ kind: 'planned', text: `${who(planned)} planned this`, title: `${who(planned)} ${planned.length === 1 && !planned[0].you ? 'has' : 'have'} a plan that touches this area but ${planned.length === 1 && !planned[0].you ? 'has' : 'have'} not started it.` });
  } else {
    marks.push({ kind: 'free', text: 'Free', title: 'Nobody is working or planning here right now.' });
  }
  if (record?.needsHelp || state?.needsHelp) marks.push({ kind: 'help', text: record?.needsHelpReason ? `Needs help: ${record.needsHelpReason}` : 'Needs help', title: 'Someone asked for help in this area.' });
  if (state?.ownerless) marks.push({ kind: 'ownerless', text: 'No owner, hand-off missing', title: 'The last person who finished work here has left the team and no hand-off was written after their last task.' });
  return marks;
}

// The rows of the list: every area in order, then "Whole project" (people whose work touches two areas or more) and "Other"
// (work outside every area) when someone is there.
export function areaRows(project) {
  const areas = project?.areas || [];
  const dots = project?.areaDots;
  if (!areas.length) return { rows: [], whole: null, other: null };
  const rows = areas.map((record) => ({ record, marks: marksFor(dots?.areas?.find((a) => a.key === record.key), record) }));
  const whole = dots?.whole?.length ? { marks: marksFor({ working: dots.whole, planned: [] }, null) } : null;
  const o = dots?.other;
  const other = o && (o.working.length || o.planned.length) ? { marks: marksFor(o, null) } : null;
  return { rows, whole, other };
}

export const canEditNotes = (team) => Boolean(team?.members?.find((m) => m.isYou && m.role !== 'viewer'));

// The patch for the fields that changed, or null when nothing did.
export function notesPatch(record, draft) {
  const patch = {};
  if (draft.status !== record.status) patch.status = draft.status;
  if (draft.needsHelp !== record.needsHelp) patch.needsHelp = draft.needsHelp;
  if (draft.needsHelp && draft.reason !== record.needsHelpReason) patch.needsHelpReason = draft.reason;
  if (draft.handoff !== record.handoffText) patch.handoffText = draft.handoff;
  if (draft.interfaceText !== record.interfaceText) patch.interfaceText = draft.interfaceText;
  return Object.keys(patch).length ? patch : null;
}

export const draftOf = (record) => ({ status: record.status, needsHelp: record.needsHelp, reason: record.needsHelpReason, handoff: record.handoffText, interfaceText: record.interfaceText });

// Who may change how the project is split: the owner and workspace admins (the database checks it again).
export const canSplit = (team, project) => Boolean(team?.isOwner || project?.canConfigureWorkspace);

export const SOURCE_TEXT = {
  rules: 'Suggested from your folders.',
  model: 'Suggested by your Manager from the goal.',
  cache: 'Your Manager\'s earlier suggestion for this goal.',
  none: '',
};

// The owner edits a suggestion before approving it: rename, remove. Keys stay as they are.
export const renameArea = (areas, key, name) => areas.map((a) => (a.key === key ? { ...a, name: String(name).slice(0, 60) } : a));
export const removeArea = (areas, key) => areas.filter((a) => a.key !== key).map((a, position) => ({ ...a, position }));
export const approvable = (areas) => areas.length > 0 && areas.every((a) => a.name.trim());
