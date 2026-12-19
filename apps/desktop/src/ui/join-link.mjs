// Arriving from an invite link (https://<web address>/app/#join=<code>): the code is kept for the session (sessionStorage, so it
// survives going to Google and back, and is gone when the tab closes), the address is cleaned, and once the person is signed in the code
// is redeemed with the same call as an email code (teams.acceptInvite). Nothing about the project is shown before sign-in.
export const PENDING_KEY = 'orqestra-pending-join';
export const PENDING_MS = 60 * 60_000;
const CODE = /[0-9A-Fa-f]{6}-[0-9A-Fa-f]{6}-[0-9A-Fa-f]{6}-[0-9A-Fa-f]{6}|[0-9A-Fa-f]{24}/;

export const INVITED_TEXT = 'You’re invited to a project on Orqestra. Create an account or sign in to join.';
export const LINK_BROKEN = 'This invite link doesn’t work any more. Ask the person who sent it for a new one.';

// The invite code in a pasted link or in pasted code text (null: none).
export function parseJoin(text) {
  const t = typeof text === 'string' ? text.trim().slice(0, 500) : '';
  const hash = /#join=([^\s&]+)/.exec(t)?.[1];
  let source = t;
  if (hash) { try { source = decodeURIComponent(hash); } catch { return null; } }
  const found = CODE.exec(source);
  return found ? found[0].toUpperCase() : null;
}

// Only the part after # counts: a code in a query string or the path is not an invite link.
export function joinFromAddress(href) {
  const hash = typeof href === 'string' && href.includes('#') ? href.slice(href.indexOf('#')) : '';
  return /^#join=/.test(hash) ? parseJoin(hash) : null;
}

export function rememberJoin(storage, code, now = Date.now()) {
  try { storage.setItem(PENDING_KEY, JSON.stringify({ code, at: now })); } catch { /* kept for this page only */ }
}

export function pendingJoin(storage, now = Date.now()) {
  try {
    const saved = JSON.parse(storage.getItem(PENDING_KEY) || 'null');
    if (saved && typeof saved.code === 'string' && now - saved.at < PENDING_MS && now >= saved.at - 60_000) return saved.code;
    storage.removeItem(PENDING_KEY);
  } catch { /* nothing waiting */ }
  return null;
}

export function forgetJoin(storage) {
  try { storage.removeItem(PENDING_KEY); } catch { /* nothing to forget */ }
}

// What a person is told when joining did not work: one plain sentence, whatever the reason the server gave.
export function joinError(message) {
  const text = String(message || '');
  if (/already in the team|already a member/i.test(text)) return 'You are already in this project.';
  if (/invite code was not found|withdrawn|already been used|has expired|invite_/i.test(text)) return LINK_BROKEN;
  if (/shares its team|other projects/i.test(text)) return 'This project can’t be joined with a link right now. Ask the person who sent it.';
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') || LINK_BROKEN;
}

// The shared project that appeared in the account's teams after joining (null: none new).
export function newSharedProject(before, after) {
  const known = new Set((before?.teams || []).flatMap((t) => (t.projects || []).map((p) => p.id)));
  for (const team of after?.teams || []) for (const p of team.projects || []) if (!known.has(p.id)) return { id: p.id, name: p.name };
  return null;
}
