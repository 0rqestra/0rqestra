// A hosted project in the window (the Run, Stop, Restart, Deploy, Share, Copy Link, Open in Browser and Local / Remote
// controls): which state it is in, which buttons make sense right then, and what to show. Plain functions over the status the
// hosting backend reports (apps/cloud/src/hosting/controller.ts), so the buttons can never offer something the project cannot do.
// Not mounted anywhere yet: the desktop has no path to the hosting backend until that is built (docs/hosting-plan.md).

export const HOST_STATES = ['not_deployed', 'queued', 'building', 'starting', 'running', 'updating', 'stopped', 'failed'];

export const HOST_LABEL = {
  not_deployed: 'Not deployed',
  queued: 'Queued',
  building: 'Building',
  starting: 'Starting',
  running: 'Running',
  updating: 'Updating',
  stopped: 'Stopped',
  failed: 'Failed',
};

// States where something is going on and the controls wait.
export const HOST_BUSY = ['queued', 'building', 'starting', 'updating'];

export const HOST_ACCESS_LABEL = { private: 'Only you', shared: 'Project members', public: 'Anyone with the link' };

const state = (status) => (HOST_STATES.includes(status?.state) ? status.state : 'not_deployed');

// Which controls are enabled. Share, Copy Link and Open need an address that works (running, or updating while the old version
// still serves) and a project the person owns: links and access are the owner's. Others it is shared with can open it and, as editors, control it. Deploy is possible whenever nothing is in
// progress; Restart and Stop only for a project that exists.
export function hostControls(view, { where = 'remote', canEdit = true } = {}) {
  const s = state(view);
  const busy = HOST_BUSY.includes(s) || ['queued', 'running'].includes(view?.pending?.status);
  const owned = view?.owned !== false;
  // Everyone a project is shared with, except a viewer (`canEdit` false), controls its hosting; links and access stay with the owner.
  const control = (owned || view?.access === 'shared') && canEdit;
  const live = (s === 'running' || (s === 'updating' && view?.version != null)) && Boolean(view?.url);
  const remote = where === 'remote';
  return {
    run: remote && control && !busy && (s === 'stopped' || s === 'failed') && Boolean(view?.versions?.length),
    stop: remote && control && s === 'running' && !busy,
    restart: remote && control && (s === 'running' || s === 'failed') && !busy,
    deploy: remote && control && !busy,
    share: remote && owned && live,
    copyLink: remote && owned && live,
    // Opening asks the database whether this person may; it is offered to everyone who sees the project.
    open: remote && live,
    rollback: remote && control && !busy && (view?.versions?.length ?? 0) > 1,
  };
}

// The one line under the project's name: the state, and the reason when something went wrong.
export function hostLine(status) {
  const s = state(status);
  if (s === 'failed' || (s === 'running' && status?.lastError)) {
    const why = String(status?.lastError || '').trim().slice(0, 240);
    return why ? `${HOST_LABEL[s]}: ${why}` : HOST_LABEL[s];
  }
  if (s === 'running' && status?.version) return `${HOST_LABEL[s]} · version ${status.version}`;
  return HOST_LABEL[s];
}

// The address to show and copy, only while it works and only when it is a https address we recognise.
export function hostAddress(status, url) {
  const live = HOST_STATES.includes(status?.state) && (status.state === 'running' || (status.state === 'updating' && status.version != null));
  if (!live || typeof url !== 'string') return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

// What Share offers, in order, with who can open at each level.
export function shareChoices(access) {
  return ['private', 'shared', 'public'].map((id) => ({ id, label: HOST_ACCESS_LABEL[id], current: id === access, confirm: id === 'public' }));
}

// A short text for the project's last lines (build or runtime), safe to show: control characters out, long lines cut.
export function hostLogLines(lines, max = 200) {
  // eslint-disable-next-line no-control-regex
  return (Array.isArray(lines) ? lines : []).slice(-max).map((l) => String(l).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').slice(0, 400));
}
