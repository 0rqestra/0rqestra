// A first message typed on the website (orqestra.se) before signing in, carried to the app (app.orqestra.se) and put in
// the message box. It never goes into a URL, a cookie or a request: the site puts it in window.name, which a browser
// keeps on a same-site navigation (and clears on a cross-site one), and the app moves it into its own sessionStorage
// at once, so it survives the beta password and signing in or registering in that tab. Nothing is sent: the person
// reads it in the message box and presses Send.
export const DRAFT_MARK = 'orqestra-start-draft';
export const DRAFT_KEY = 'orqestra.startDraft';
export const DRAFT_MAX = 8000;
export const DRAFT_TTL_MS = 60 * 60 * 1000;

const clean = (text) => (typeof text === 'string' ? text.replace(/\r\n?/g, '\n').trim().slice(0, DRAFT_MAX) : '');

// The website: what goes into window.name for the app ('' for an empty message).
export function packDraft(text, now = Date.now()) {
  const t = clean(text);
  return t ? JSON.stringify({ [DRAFT_MARK]: 1, text: t, at: now }) : '';
}

function unpack(raw, now) {
  if (typeof raw !== 'string' || !raw.includes(DRAFT_MARK)) return null;
  try {
    const v = JSON.parse(raw);
    if (!v || v[DRAFT_MARK] !== 1 || typeof v.at !== 'number' || now - v.at > DRAFT_TTL_MS || v.at - now > 60_000) return null;
    const t = clean(v.text);
    return t ? { text: t, at: v.at } : null;
  } catch { return null; }
}

// The app, as it loads: a draft in window.name moves to sessionStorage, and window.name is cleared either way when it
// held one (also an expired or broken one), so no later page in the tab can read it.
export function adoptDraft(win, storage, now = Date.now()) {
  let raw;
  try { raw = win.name; } catch { return; }
  if (typeof raw !== 'string' || !raw.includes(DRAFT_MARK)) return;
  try { win.name = ''; } catch { /* nothing to clear */ }
  const d = unpack(raw, now);
  if (!d) return;
  try { storage?.setItem(DRAFT_KEY, JSON.stringify({ [DRAFT_MARK]: 1, ...d })); } catch { /* storage off: the draft is lost, nothing else */ }
}

// The app, once the message box is shown: the draft, once (it is removed as it is taken), or null.
export function takeDraft(storage, now = Date.now()) {
  let raw;
  try { raw = storage?.getItem(DRAFT_KEY) ?? null; storage?.removeItem(DRAFT_KEY); } catch { return null; }
  return unpack(raw, now)?.text ?? null;
}
