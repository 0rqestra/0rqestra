// The Hosting page (HostingPage.jsx): every project the person has on Orqestra's servers, and how much room there is.
// Plain functions over hosting.overview(). Nothing here names another account: capacity is counts only.
import { HOST_BUSY, HOST_LABEL, HOST_STATES, problemText, requestProblem, underWay } from './hosting-ui.mjs';

const stateOf = (p) => (HOST_STATES.includes(p?.state) ? p.state : 'not_deployed');
const pendingNow = (p) => ['queued', 'running'].includes(p?.pending?.status);

// What the chip says. A running app that sleeps is Paused; a first deploy nobody has taken yet is Queued.
export function overviewStatus(p) {
  const s = stateOf(p);
  const doing = underWay(p);
  if (doing) return { id: doing === 'Starting' || doing === 'Restarting' ? 'starting' : 'updating', label: doing };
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

// The hosting of a shared project's app is named <shared project id>-<app key> (main/hosting/artifacts.ts).
const SHARED_APP = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})-[0-9a-f]{16}$/;
const sharedIdOf = (p) => p.shared?.sharedProjectId ?? SHARED_APP.exec(p.project)?.[1] ?? null;
const folderOf = (p) => (p.app && p.app !== '.' ? p.app : null);

// `locals`: the projects on this computer and the shared projects the person is in, { id, name, sharedProjectId? }.
function projectOf(p, locals) {
  const shared = sharedIdOf(p) ?? p.project;
  return locals.find((l) => l.id === p.project) ?? locals.find((l) => l.sharedProjectId === shared) ?? null;
}

export function projectLabel(p, locals = []) {
  return p.name || projectOf(p, locals)?.name || folderOf(p) || `Project ${String(p.project).slice(0, 8)}`;
}

// Says that a row is an app of a shared project, not the project itself; empty for the project itself.
export function projectDetail(p, locals = []) {
  if (!p.shared && !SHARED_APP.test(p.project)) return '';
  const label = projectLabel(p, locals);
  const of = projectOf(p, locals)?.name;
  const folder = folderOf(p);
  return [of && of !== label ? `App of ${of}` : 'App of a shared project', folder !== label ? folder : null].filter(Boolean).join(' · ');
}

// What a row says is wrong: a command that just failed here, one the server turned away, and why the project is failed or warned.
export function rowProblems(p, failed = '') {
  const own = (p.state === 'failed' || p.state === 'running') && problemText(p);
  return [...new Set([failed, requestProblem(p), own].filter(Boolean).map(plainProblem))];
}

// A deploy that was turned away is worth a row for this long.
const FRESH_REFUSAL_MS = 6 * 60 * 60 * 1000;

// Never deployed, nothing waiting and no recent refusal: there is nothing to see or do, so no row.
export function visibleProjects(projects, now = Date.now()) {
  return projects.filter((p) => {
    if (stateOf(p) !== 'not_deployed' || p.version != null || p.versions?.length || pendingNow(p)) return true;
    return p.pending?.status === 'failed' && !(now - Date.parse(p.pending.finishedAt ?? '') > FRESH_REFUSAL_MS);
  });
}

// Older hosting workers write "Only 1 projects".
export const plainProblem = (text) => String(text).replace(/\bOnly 1 projects\b/g, 'Only 1 project');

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
