// The project's Activity Center: what every chat is doing, read from the chats' own messages. No model
// call, no stored status: the same messages always give the same answer, so a restart or a second window
// shows what the chats show. A chat is never "completed" while something in it is unresolved.
import { anyFailed, PHASE_LABEL, parsePlan, parseQuestion, partsLine, resumeAtText, runPhase, runStatusText, slowLine, visibleText } from './live-chat.mjs';
import { allChats, spacesOf } from './spaces.mjs';

// Highest first: what a chat with several things going on is summed up as.
export const STATUSES = ['needs_input', 'approval', 'running', 'usage_limit', 'failed', 'interrupted', 'blocked', 'paused', 'queued', 'completed', 'cancelled', 'idle'];
export const STATUS_LABEL = {
  needs_input: 'Needs input', approval: 'Approval required', running: 'Running', usage_limit: 'Usage limit', failed: 'Failed',
  interrupted: 'Interrupted', blocked: 'Blocked', paused: 'Paused', queued: 'Queued', completed: 'Completed', cancelled: 'Cancelled', idle: 'Idle',
};
const ATTENTION = new Set(['needs_input', 'approval', 'usage_limit', 'failed', 'interrupted']);
export const FILTERS = [
  { id: 'all', label: 'All', match: () => true },
  { id: 'running', label: 'Running', match: (s) => s === 'running' },
  { id: 'attention', label: 'Needs attention', match: (s) => ATTENTION.has(s) },
  { id: 'completed', label: 'Completed', match: (s) => s === 'completed' },
  { id: 'queued', label: 'Queued', match: (s) => s === 'queued' },
  { id: 'paused', label: 'Paused', match: (s) => s === 'paused' },
  { id: 'blocked', label: 'Blocked', match: (s) => s === 'blocked' },
  { id: 'failed', label: 'Failed', match: (s) => s === 'failed' },
];
export const summaryStatus = (statuses) => STATUSES.find((s) => statuses.includes(s)) || 'idle';

const line = (text, max = 160) => {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};

function replyItem(m, latest) {
  const who = m.agent?.name || m.providerName || 'Manager';
  const item = (status, title, extra = {}) => ({ type: 'reply', status, who, title, startedAt: m.startedAt || null, ...extra });
  const planning = m.planning;
  if (planning?.status === 'running') return item('running', 'Planning the work', { who: planning.plannerName || who, startedAt: planning.startedAt || m.startedAt || null });
  if (m.status === 'streaming') {
    return m.permission
      ? item('approval', 'Allow a web search?', { detail: line(m.permission.reason) })
      : item('running', line(visibleText(m.text)) || 'Writing a reply', { detail: m.working?.activity ? line(m.working.activity) : null });
  }
  // What is over only counts for the newest turn: an older failure or question was already moved on from.
  if (!latest) return null;
  if (planning?.status === 'failed') return item(planning.interrupted ? 'interrupted' : 'failed', 'The plan was not made', { detail: line(planning.error) });
  if (m.status === 'failed') return item(m.reason === 'usage_limit' ? 'usage_limit' : 'failed', m.reason === 'usage_limit' ? `${who} reached its usage limit` : 'The reply failed', { detail: line(m.error) });
  if (m.status === 'stopped') return item(m.interrupted ? 'interrupted' : 'cancelled', m.interrupted ? 'Interrupted when the app closed' : 'Stopped');
  if (m.status !== 'done') return null;
  const asked = m.answered ? [] : parseQuestion(m.text).questions;
  if (asked.length) return item('needs_input', line(asked[0].question), { questions: asked });
  if (m.startRefused) return item('blocked', 'The plan could not start', { detail: line(m.startRefused) });
  const plan = m.planStarted || m.queued ? null : planning?.plan || (String(m.text || '').includes('<orqestra-plan') ? parsePlan(m.text).plan : null);
  if (plan) return item('approval', 'A plan is waiting for you', { detail: line(plan.goal) });
  return item('completed', line(visibleText(m.text)) || 'Replied');
}

function runItem(m, latest) {
  const run = m.run;
  const tasks = run.tasks || [];
  const done = tasks.filter((t) => t.status === 'done' || t.status === 'unverified').length;
  const item = (status, extra = {}) => ({
    type: 'run', status, who: run.direct?.name || 'Team', title: line(run.goal) || 'Team run', runId: run.id, startedAt: run.startedAt || null, endedAt: run.endedAt || null,
    progress: tasks.length ? `${done} of ${tasks.length} tasks done` : null, files: (run.files || []).map((f) => f.path).slice(0, 20), ...extra,
  });
  if (run.status === 'running') {
    if (run.coordination) return item('blocked', { label: PHASE_LABEL.waiting_dependency, detail: line(run.coordination.message) });
    const now = tasks.find((t) => t.status === 'working' || t.status === 'reviewing');
    // A slow request on that part says what the AI is doing, so a long think does not read as stuck.
    const slow = now ? (run.slow || []).filter((x) => x.taskId === now.id && (x.kind === 'review') === (now.status === 'reviewing')).at(-1) : null;
    const doing = now ? `${now.status === 'reviewing' ? 'Reviewing' : now.attempt > 1 ? 'Fixing' : 'Working on'} ${now.title}` : null;
    return item(run.paused ? 'paused' : 'running', { label: PHASE_LABEL[runPhase(run)], detail: doing ? line(slow ? `${doing}: ${slowLine(slow)}` : doing) : null });
  }
  if (!latest) return null;
  // Every part's status apart (failed, budget reached, reviewed…), so one never hides another.
  const parts = partsLine(run) || null;
  const status = runStatusText(run);
  // Paused because resources ran out. "Nothing failed" only when nothing did.
  if (run.status === 'paused') {
    const usage = run.pause?.reason === 'usage';
    const failed = anyFailed(run);
    const next = usage ? resumeAtText(run.pause) || 'It continues when usage is available again.' : 'Resume on the run continues from here.';
    return item(usage ? 'usage_limit' : 'paused', { waiting: true, label: status.text, ...(parts ? { progress: parts } : {}), detail: `${usage ? 'The AI usage limit is reached.' : 'The budget for this work is used up.'} ${failed ? 'Some parts also failed.' : 'Nothing failed.'} ${next}` });
  }
  // Stopped by the app (the window closed): ready to resume. Stopped by the person: cancelled, and Continue plans the rest.
  if (run.status === 'stopped') return item(run.interrupted ? 'interrupted' : 'cancelled', { label: status.text, detail: line(run.summary) });
  if (run.status === 'done') return item('completed', { label: status.text, detail: line(run.summary) });
  const out = run.capacity?.length ? 'usage_limit' : tasks.some((t) => t.status === 'failed') ? 'failed' : tasks.some((t) => t.status === 'blocked') ? 'blocked' : 'failed';
  // Failed parts beside parts that wait for the budget or usage: both are said ("Failed · Budget reached"), and Resume
  // continues the waiting ones.
  return item(out, { label: status.text, ...(parts ? { progress: parts } : {}), detail: line(run.summary) });
}

function chatItems(chat) {
  const messages = chat.messages || [];
  let lastUser = -1;
  messages.forEach((m, i) => { if (m.kind === 'user') lastUser = i; });
  const items = [];
  messages.forEach((m, i) => {
    const latest = i > lastUser;
    let item = null;
    if (m.kind === 'assistant') item = replyItem(m, latest);
    else if (m.kind === 'team' && m.run) item = runItem(m, latest);
    else if (m.kind === 'agentQuestion' && !m.answered && m.status !== 'answered') item = { type: 'agentQuestion', status: 'needs_input', who: m.askers?.[0]?.agentName || 'A specialist', title: line(m.question), detail: line(m.why), card: m, startedAt: null };
    else if (m.kind === 'user' && m.queued && !m.queued.started && !m.queued.dropped) item = { type: 'waiting', status: 'blocked', who: 'Team', title: line(m.text) || 'Waiting work', detail: 'Waiting for files a teammate holds', startedAt: null };
    if (item) items.push({ ...item, messageId: m.id });
  });
  return items;
}

// queued: the window's own queue of messages waiting for a free slot (scheduler.mjs), [{chatId, text, id}].
export function projectActivity(project, { queued = [] } = {}) {
  const spaces = new Map(spacesOf(project).map((s) => [s.id, s.name]));
  const chats = allChats(project)
    .filter((chat) => !chat.archived)
    .map((chat) => {
      const items = chatItems(chat);
      for (const q of queued.filter((x) => x.chatId === chat.id)) items.push({ type: 'queued', status: 'queued', who: 'Manager', title: line(q.text), detail: q.reason || null, queueId: q.id, startedAt: null });
      return {
        chatId: chat.id, title: chat.title, spaceId: chat.spaceId, space: spaces.get(chat.spaceId) || 'General', current: chat.current, updatedAt: chat.updatedAt || 0,
        status: summaryStatus(items.map((x) => x.status)), items: items.map((x, i) => ({ ...x, key: `${chat.id}:${x.messageId || x.queueId || i}`, chatId: chat.id })),
      };
    })
    .filter((chat) => chat.items.length);
  const items = chats.flatMap((c) => c.items);
  const count = (id) => items.filter((x) => FILTERS.find((f) => f.id === id).match(x.status)).length;
  return { chats, items, counts: Object.fromEntries(FILTERS.map((f) => [f.id, count(f.id)])) };
}

// The number shown on the Activity button: what waits for the person.
export const attentionCount = (project) => projectActivity(project).counts.attention;
