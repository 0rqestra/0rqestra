// Text for "Pause incoming" (Areas.jsx): plain functions, tested without a window. The switch is this person's own; nobody else sees it.
import { shown } from './share-ui.mjs';

export const REMIND_AFTER_MS = 2 * 60 * 60 * 1000;
export const PAUSE_HELP = "Holds back the news about teammates' new Shares, and the list and preview in the Live view, while you test. It does not stop files from being synced. Nobody else sees that you paused. Nothing is written to your folder.";
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const clock = (at) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// What the pause box says. incoming is the project's `incoming` from the main process (absent when the switch is off).
export function pauseState(incoming, areaNames = {}, now = Date.now(), when = clock) {
  if (!incoming?.paused) return { paused: false, button: 'Pause incoming', lines: [], files: [], remind: false };
  const since = incoming.since ? Date.parse(incoming.since) : NaN;
  const names = (incoming.areas || []).map((k) => areaNames[k] || k);
  const lines = [`Incoming is paused${Number.isFinite(since) ? ` since ${when(since)}` : ''}.`];
  lines.push(incoming.waiting ? `${count(incoming.waiting, 'change', 'changes')} waiting${names.length ? ` (${names.join(', ')})` : ''}.` : 'Nothing new has arrived.');
  const remind = Number.isFinite(since) && now - since >= REMIND_AFTER_MS;
  if (remind) lines.push('You paused more than 2 hours ago. Catch up when you are done testing.');
  return { paused: true, button: 'Catch up', lines, files: (incoming.files || []).map(shown), remind };
}
