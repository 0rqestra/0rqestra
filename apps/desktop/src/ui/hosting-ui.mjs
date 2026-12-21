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
// still serves). Deploy is possible whenever nothing is in progress; Restart and Stop only for a project that exists.
export function hostControls(status, { where = 'remote' } = {}) {
  const s = state(status);
  const busy = HOST_BUSY.includes(s);
  const live = s === 'running' || (s === 'updating' && Boolean(status?.current));
  return {
    run: !busy && (s === 'stopped' || s === 'failed') && Boolean(status?.versions?.length),
    stop: s === 'running',
    restart: s === 'running' || s === 'failed',
    deploy: !busy && where === 'remote',
    share: live && where === 'remote',
    copyLink: live && where === 'remote',
    open: live && where === 'remote',
    rollback: !busy && (status?.versions?.length ?? 0) > 1,
  };
}

// The one line under the project's name: the state, and the reason when something went wrong.
export function hostLine(status) {
  const s = state(status);
  if (s === 'failed' || (s === 'running' && status?.lastError)) {
    const why = String(status?.lastError || '').trim().slice(0, 240);
    return why ? `${HOST_LABEL[s]}: ${why}` : HOST_LABEL[s];
  }
  if (s === 'running' && status?.current?.version) return `${HOST_LABEL[s]} · version ${status.current.version}`;
  return HOST_LABEL[s];
}

// The address to show and copy, only while it works and only when it is a https address we recognise.
export function hostAddress(status, url) {
  const live = HOST_STATES.includes(status?.state) && (status.state === 'running' || (status.state === 'updating' && status.current));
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
