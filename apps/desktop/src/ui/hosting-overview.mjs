// The Hosting page (HostingPage.jsx): every project the person has on Orqestra's servers, and how much room there is.
// Plain functions over hosting.overview(). Nothing here names another account: capacity is counts only.
import { HOST_BUSY, HOST_LABEL, HOST_STATES } from './hosting-ui.mjs';

const stateOf = (p) => (HOST_STATES.includes(p?.state) ? p.state : 'not_deployed');
const pendingNow = (p) => ['queued', 'running'].includes(p?.pending?.status);

// What the chip says. A running app that sleeps is Paused; a first deploy nobody has taken yet is Queued.
export function overviewStatus(p) {
  const s = stateOf(p);
  if (s === 'running' && p.asleep) return { id: 'paused', label: 'Paused' };
  if (s === 'not_deployed' && pendingNow(p)) return { id: 'queued', label: HOST_LABEL.queued };
  return { id: s, label: HOST_LABEL[s] };
}

export function overviewControls(p) {
  const s = stateOf(p);
  const may = p?.canControl === true && !HOST_BUSY.includes(s) && !pendingNow(p);
  const hasVersion = (p?.versions?.length ?? 0) > 0 || p?.version != null;
  return { start: may && (s === 'stopped' || s === 'failed') && hasVersion, stop: may && s === 'running' };
}

// `locals`: the projects on this computer, { id, name, sharedProjectId? }.
export function projectLabel(p, locals = []) {
  const local = locals.find((l) => l.id === p.project) ?? (p.shared ? locals.find((l) => l.sharedProjectId === p.shared.sharedProjectId) : null);
  return p.name || local?.name || p.app || String(p.project).slice(0, 8);
}

const ORDER = ['running', 'paused', 'updating', 'starting', 'building', 'queued', 'failed', 'stopped', 'not_deployed'];
export function sortProjects(projects, locals = []) {
  return [...projects].sort((a, b) => ORDER.indexOf(overviewStatus(a).id) - ORDER.indexOf(overviewStatus(b).id) || projectLabel(a, locals).localeCompare(projectLabel(b, locals)));
}

const KINDS = [['containers', 'Server apps', 'server apps'], ['sites', 'Static sites', 'static sites']];
const roomIn = (c) => c && c.used < c.max && c.mine < c.perUser;

export function capacityRows(capacity) {
  if (!capacity) return null;
  return KINDS.filter(([id]) => capacity[id]).map(([id, label, many]) => {
    const c = capacity[id];
    const limit = c.mine >= c.perUser ? `You have reached your limit of ${c.perUser} ${many}. Stop one to start another.`
      : c.used >= c.max ? `The server is full: every place for ${many} is in use. Stop one of yours, or try again later.`
        : null;
    return { id, label, total: `${c.used} of ${c.max} in use`, yours: `${c.mine} of ${c.perUser} yours`, limit };
  });
}

// Refused for lack of room, as opposed to a project that is too big (a size limit).
export function isCapacityRefusal(message) {
  const text = String(message || '');
  return /server is full|can run at once|\blimit\b/i.test(text) && !/\b[KMG]B\b|\bfiles?\b/i.test(text);
}

// An old capacity refusal, read again against the capacity of now.
export function capacityNote(message, capacity) {
  if (!capacity || !isCapacityRefusal(message)) return null;
  return roomIn(capacity[/\bstatic\b|\bsites?\b/i.test(message) ? 'sites' : 'containers']) ? 'There is room now. Try again.' : null;
}
