// A cloud run in the chat (CloudRun.jsx): what the window keeps of it while it follows the run. Everything shown
// comes from the run's rows in the database (main/cloud/cloud-runs.ts); nothing here is made up.

export const CLOUD_ACTIVE = ['queued', 'running', 'waiting'];
export const CLOUD_LABEL = {
  queued: 'Waiting for a cloud worker',
  running: 'Working in the cloud',
  waiting: 'Waiting for your answer',
  done: 'Done',
  blocked: 'Blocked',
  limit: 'Stopped at a limit',
  stopped: 'Stopped',
  failed: 'Did not finish',
  cancelled: 'Cancelled',
};

const MAX_STEPS = 300;

// Where a project's work that needs a terminal or a workspace runs: its own choice, else the app's default
// (the web app: cloud; the desktop app: this computer).
export function runsOn(project, defaults) {
  if (project?.runsOn === 'cloud' || project?.runsOn === 'local') return project.runsOn;
  return defaults?.runsOn === 'cloud' ? 'cloud' : 'local';
}

// The run's instructions, from the approved plan: its goal and its tasks. Nothing is cut: a text longer than a cloud run
// takes is refused with the reason (main/cloud/cloud-runs.ts).
export function cloudGoal(plan) {
  const tasks = Array.isArray(plan?.tasks) ? plan.tasks : [];
  const lines = tasks.map((t) => `- ${String(t.title || '').slice(0, 300)}${t.role ? ` (${String(t.role).slice(0, 80)})` : ''}${t.deliverables ? `: ${String(Array.isArray(t.deliverables) ? t.deliverables.join(', ') : t.deliverables)}` : ''}`);
  const goal = String(plan?.goal || '').trim();
  return [goal, lines.length ? `Tasks:\n${lines.join('\n')}` : ''].filter(Boolean).join('\n\n');
}

export function cloudBudget(maxMicros, spentMicros) {
  const left = Math.floor(Number(maxMicros) - (Number(spentMicros) || 0));
  return Math.max(1, Math.min(5_000_000, Number.isFinite(left) ? left : 1));
}

export function newCloudRun(id, now = Date.now()) {
  return { id, status: 'queued', startedAt: now, after: 0, agents: {}, steps: [], questions: [], files: [], previews: [], cost: null, summary: null, attempt: 0, stopRequested: false };
}

// Adds what the database returned (cloud:view) to what the window has.
export function mergeCloudView(state, view) {
  if (!view?.run) return state;
  const agents = { ...state.agents };
  const steps = [...state.steps];
  let after = state.after;
  for (const e of view.events || []) {
    if (!(e.id > after)) continue;
    after = e.id;
    const d = e.data || {};
    if (e.kind === 'agent' && typeof d.id === 'string') agents[d.id] = { id: d.id, name: String(d.name || 'Agent'), role: String(d.role || ''), status: String(d.status || ''), task: typeof d.task === 'string' ? d.task : '', summary: typeof d.summary === 'string' ? d.summary : null };
    else if (e.kind === 'step' || e.kind === 'status' || e.kind === 'text') steps.push({ id: e.id, agent: e.kind === 'status' ? null : String(d.agent || ''), text: String(d.text || '').slice(0, 2000), at: e.at });
  }
  const r = view.run;
  return {
    ...state,
    status: r.status,
    attempt: r.attempt,
    summary: r.summary,
    stopRequested: r.stopRequested,
    files: r.files,
    previews: r.previews,
    questions: view.questions || [],
    cost: view.cost || state.cost,
    after,
    agents,
    steps: steps.slice(-MAX_STEPS),
    endedAt: CLOUD_ACTIVE.includes(r.status) ? null : (r.finishedAt ? Date.parse(r.finishedAt) || null : null),
  };
}

const dollars = (micros) => {
  const d = (Number(micros) || 0) / 1_000_000;
  return d === 0 ? '$0' : d < 0.01 ? '<$0.01' : `$${d.toFixed(2)}`;
};

// The run's cost as recorded when it finished: AI, then the machine (CPU and memory), storage and network.
export function cloudCostText(cost) {
  if (!cost) return null;
  const machine = (cost.cpu || 0) + (cost.memory || 0);
  return { total: dollars(cost.total), parts: [`AI ${dollars(cost.ai)}`, `compute ${dollars(machine)}`, `storage ${dollars(cost.storage)}`, `network ${dollars(cost.network)}`] };
}
