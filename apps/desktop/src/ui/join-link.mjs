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

// First load and same-document navigation use the same path. undefined: unrelated hash; null: invalid invite.
// Remove even a malformed invite fragment before persisting anything. Never redeem it here.
export function takeJoinFromAddress(win, storage, now = Date.now()) {
  try {
    const url = new URL(win.location.href);
    if (!url.hash.startsWith('#join=')) return undefined;
    const code = joinFromAddress(url.href);
    win.history.replaceState(win.history.state, '', url.pathname + url.search);
    if (code) rememberJoin(storage, code, now); else forgetJoin(storage);
    return code;
  } catch { return undefined; }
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
  if (after?.joinedProjectId) return (after.teams || []).flatMap(t => t.projects || []).find(p => p.id === after.joinedProjectId) || null;
  const known = new Set((before?.teams || []).flatMap((t) => (t.projects || []).map((p) => p.id)));
  for (const team of after?.teams || []) for (const p of team.projects || []) if (!known.has(p.id)) return { id: p.id, name: p.name };
  return null;
}

// Membership is already granted. Attach immediately, without checkout or waiting for account sync.
export async function connectJoinedProject(view, { projects, web, link, adopt, open, current }) {
  const project = (view?.teams || []).flatMap(t => t.projects || []).find(p => p.id === view.joinedProjectId);
  if (!project || !current()) return;
  const locals = projects();
  const existing = locals.find(p => p.sharedProjectId === project.id) || locals.find(p => p.id === project.link?.localProjectId);
  let localId = existing?.id || 'shared-' + project.id;
  let linked = view;
  if (!project.repo || web) linked = await link(project.id, localId);
  if (!current()) return;
  // Account sync may finish while the direct link is being saved. Reuse its project too.
  const synced = projects().find(p => p.sharedProjectId === project.id);
  if (synced && synced.id !== localId) {
    localId = synced.id;
    if (!project.repo || web) linked = await link(project.id, localId);
  }
  if (!current()) return;
  adopt(linked || view, project.id, project.name, localId);
  open(localId, project.name, linked || view);
}
