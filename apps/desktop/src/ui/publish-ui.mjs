import { HOST_ACCESS_LABEL, HOST_BUSY, HOST_STATES, hostAddress, hostControls } from './hosting-ui.mjs';

// What the Publish box in the preview's header says (PublishMenu.jsx). It reads the same hosting view as the hosting row
// (HostingBar.jsx, hosting-ui.mjs) and asks hosting for the same things: a deploy, who may open it, a stop.

const stateOf = (view) => (HOST_STATES.includes(view?.state) ? view.state : 'not_deployed');
const working = (view) => HOST_BUSY.includes(stateOf(view)) || ['queued', 'running'].includes(view?.pending?.status);

// The line at the top: a dot and a word. `tone`: off, busy, live or error.
export function publishState(view) {
  const s = stateOf(view);
  if (working(view)) return { tone: 'busy', label: !view?.versions?.length && view?.version == null ? 'Publishing…' : 'Updating…' };
  if (s === 'failed') return { tone: 'error', label: 'Could not publish', detail: String(view?.lastError || '').trim().slice(0, 240) || null };
  if (s === 'running') return { tone: 'live', label: view.asleep ? 'Paused' : 'Published' };
  if (s === 'stopped') return { tone: 'off', label: 'Unpublished' };
  return { tone: 'off', label: 'Not published' };
}

// The button at the bottom. Published: Update puts the current files out again (hosting cannot tell yet whether they changed).
// `inCloud` false: on this computer only, so publishing first needs the files in Orqestra Cloud (`cloudFirst`, hosting-ui.mjs).
export function publishAction(view, { canEdit = true, inCloud = true } = {}) {
  const state = publishState(view);
  if (state.tone === 'busy') return { label: state.label, disabled: true };
  const controls = hostControls(view, { canEdit, inCloud });
  if (controls.cloudFirst) return { label: 'Publish', disabled: true, cloudFirst: true, why: 'This project is saved on your computer only. Keep its files in Orqestra Cloud first.' };
  if (!controls.deploy) return { label: 'Publish', disabled: true, why: 'You can view this project but not change it.' };
  if (state.tone === 'error') return { label: 'Try again', disabled: false };
  return { label: state.tone === 'live' ? 'Update' : 'Publish', disabled: false };
}

// The card that explains publishing, shown until it is closed (and only while nothing is out).
export function publishIntro(view, name, { shared = false } = {}) {
  const it = String(name || '').trim().slice(0, 60) || 'it';
  if (view?.inApp === true) {
    return { title: 'Ready to put it online?', text: shared
      ? `Publishing puts ${it} on Orqestra's servers, so everyone in the project can open it. They see your changes when you publish again.`
      : `Publishing puts ${it} on Orqestra's servers, so it runs without this computer. Your changes go out when you publish again.` };
  }
  return { title: 'Ready to put it online?', text: `Publishing gives ${it} its own web address. Visitors see what you published, not the changes you make afterwards, until you publish again.` };
}

// The address: the hosted one while it works, split so the name stands out. Seen inside the app, a project has none.
export function publishAddress(view) {
  if (view?.inApp === true) return { kind: 'none', text: 'No web address: it opens inside Orqestra.' };
  const url = hostAddress(view, view?.url);
  if (!url) return { kind: 'none', text: 'It gets its own address when you publish it.' };
  const host = new URL(url).host;
  const dot = host.indexOf('.');
  return { kind: 'url', url, name: dot > 0 ? host.slice(0, dot) : host, suffix: dot > 0 ? host.slice(dot) : '' };
}

const WHO = {
  private: 'Only you can open it',
  shared: 'Everyone in the project can open it',
  public: 'Anyone with the link can open it',
};

// Who can open it, and the choices when the person may change it: the owner, once it is out and has an address. The same
// two as the hosting row's Share (a project's members are chosen there, with the project).
export function publishVisibility(view, { shared = false } = {}) {
  if (view?.inApp === true) return { current: shared ? 'shared' : 'private', label: shared ? WHO.shared : WHO.private, choices: [] };
  const current = ['private', 'shared', 'public'].includes(view?.access) ? view.access : 'private';
  const choices = hostControls(view).share
    ? ['private', 'public'].map((id) => ({ id, label: HOST_ACCESS_LABEL[id], current: id === current, confirm: id === 'public' }))
    : [];
  return { current, label: WHO[current], choices };
}

// The check for keys in the files (main/preview/publish-check.ts). Null hides the row: not asked, failed, or no file here.
export function securityLine(check) {
  if (!check) return null;
  if (check.loading) return { tone: 'busy', text: 'Looking for keys and passwords in the files…' };
  if (check.error || !(check.checked > 0 || check.incomplete || check.unread)) return null;
  const findings = Array.isArray(check.findings) ? check.findings.filter((f) => f && typeof f.file === 'string') : [];
  // Not every file was read: publishing stops, whatever was found in the ones that were.
  if (check.incomplete) return { tone: 'warn', blocked: true, ...(findings.length ? { files: [...new Set(findings.map((f) => f.file))] } : {}), text: 'Not every file could be checked for keys', detail: `${check.incomplete} Publishing is stopped until every file can be checked.` };
  if (!findings.length && check.unread) return { tone: 'warn', text: 'Not every file could be checked for keys', detail: `${check.unread} What cannot be read is not sent from this computer.` };
  if (!findings.length) return { tone: 'ok', text: 'No keys or passwords in the files' };
  const files = [...new Set(findings.map((f) => f.file))];
  const kinds = [...new Set(findings.map((f) => String(f.kind || 'a key')))];
  const one = files.length === 1;
  return {
    tone: 'warn',
    files,
    text: one ? `A key in ${files[0]}` : `Keys in ${files.length} files`,
    detail: `${kinds.join(', ').replace(/^./, (c) => c.toUpperCase())}. Anyone who can open it can read ${one ? 'that file' : 'those files'}. Keep keys in Secrets instead.`,
  };
}

// The ⋮ menu: what else can be done with a published product right now.
export function publishMenu(view, { canEdit = true } = {}) {
  const c = hostControls(view, { canEdit });
  return [
    c.open && { id: 'open', label: view?.inApp === true ? 'Open it' : 'Open the site' },
    c.copyLink && { id: 'link', label: 'Copy a 24-hour link' },
    c.stop && { id: 'unpublish', label: 'Unpublish', danger: true },
  ].filter(Boolean);
}
