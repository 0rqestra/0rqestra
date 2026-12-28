// What went wrong in this window, kept so that a person can add it when they report a problem (Help → Report a
// problem → Copy details). It stays in memory on this computer and is never sent anywhere: the person copies the text,
// reads it and decides where to paste it.

const MAX = 20;
const errors = [];

// Keys, tokens, email addresses and the person's own folders never belong in a report.
const HIDE = [
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, '<key>'],
  [/\bsb_(?:secret|publishable)_[A-Za-z0-9_-]{8,}/g, '<key>'],
  [/\bAIza[0-9A-Za-z_-]{20,}/g, '<key>'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,})/g, '<token>'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '<token>'],
  [/\b(Bearer|Basic|token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 <token>'],
  [/([?&#](?:key|token|access_token|refresh_token|code|secret|password|sig|signature)=)[^&\s"']+/gi, '$1<hidden>'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>'],
  [/[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s'"):]+/gi, '~'],
  [/(?:\/Users|\/home)\/[^/\s'"):]+/g, '~'],
  // A long run without dots or slashes is a key or a token, never a word or a path.
  [/[A-Za-z0-9+_-]{40,}={0,2}/g, '<long value>'],
];

export function scrub(text) {
  let out = String(text ?? '');
  for (const [pattern, replacement] of HIDE) out = out.replace(pattern, replacement);
  return out;
}

function messageOf(error) {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && typeof error.message === 'string') return error.message;
  try { return JSON.stringify(error) ?? String(error); } catch { return String(error); }
}

// Where it happened: the first components React names, or else the first lines of the stack.
function whereOf(error, componentStack) {
  const lines = String(componentStack || (error instanceof Error ? error.stack : '') || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const frames = componentStack ? lines : lines.filter((l) => l.startsWith('at '));
  return frames.slice(0, 4).join('\n');
}

// Noise the browser itself raises, which says nothing about Orqestra.
const BENIGN = /ResizeObserver loop|^Script error\.?$/;

export function noteError(kind, error, componentStack = '', now = Date.now()) {
  const message = scrub(messageOf(error)).trim().slice(0, 500);
  if (!message || BENIGN.test(message)) return;
  const last = errors[0];
  if (last && last.kind === kind && last.message === message) {
    last.count += 1;
    last.at = now;
    return;
  }
  errors.unshift({ at: now, kind, message, where: scrub(whereOf(error, componentStack)).slice(0, 600), count: 1 });
  if (errors.length > MAX) errors.length = MAX;
}

export const recentErrors = () => errors.map((e) => ({ ...e }));
export function forgetErrors() {
  errors.length = 0;
}

// Errors nothing else caught: a thrown error and a promise nobody waited for. Once per window.
export function watchErrors(target) {
  if (!target?.addEventListener || target.__orqestraWatched) return;
  target.__orqestraWatched = true;
  target.addEventListener('error', (event) => noteError('error', event?.error ?? event?.message));
  target.addEventListener('unhandledrejection', (event) => noteError('promise', event?.reason));
}

const KIND = { error: 'Error', promise: 'Unhandled', render: 'Display', message: 'A message could not be shown', window: 'The window stopped' };
const PLATFORM = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' };
const stamp = (at) => new Date(at).toISOString().replace(/\.\d{3}Z$/, 'Z');

// The text the person copies. `info` is the desktop app's getAppInfo(); the web app has none and names the browser.
// `events` are what the desktop app noticed outside this page (main/problem-log.ts): a crash before this page was
// loaded, a hang, an error in the app itself.
export function reportText({ info = null, list = recentErrors(), events = [], now = Date.now(), userAgent = '' } = {}) {
  const lines = [
    info ? `Orqestra ${info.appVersion}${info.flavorName ? ` (${info.flavorName})` : ''} on ${PLATFORM[info.platform] ?? info.platform}, Electron ${info.electronVersion}` : `Orqestra on the web, ${scrub(userAgent) || 'unknown browser'}`,
    `Copied ${stamp(now)}`,
    '',
  ];
  if (!list.length) lines.push('This window has had no errors since it opened.');
  else {
    lines.push(`Errors in this window, newest first (${list.length}):`);
    for (const e of list) {
      lines.push(`- ${stamp(e.at)} ${KIND[e.kind] ?? e.kind}${e.count > 1 ? ` (${e.count} times)` : ''}: ${e.message}`);
      if (e.where) lines.push(...e.where.split('\n').map((l) => `    ${l}`));
    }
  }
  const seen = (Array.isArray(events) ? events : []).filter((e) => e && typeof e.what === 'string').slice(0, 20);
  if (seen.length) {
    lines.push('', `In the app around this window, newest first (${seen.length}):`);
    for (const e of seen) {
      const at = Number.isFinite(e.at) ? `${stamp(e.at)} ` : '';
      lines.push(`- ${at}${scrub(e.what).slice(0, 500)}${e.count > 1 ? ` (${e.count} times)` : ''}`);
      if (e.where) lines.push(...scrub(e.where).slice(0, 600).split('\n').map((l) => `    ${l}`));
    }
  }
  return lines.join('\n');
}
