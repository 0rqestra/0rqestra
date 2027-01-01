// Plans that bring in features the person did not ask for (main/team/scope.ts): the check with the chat's own words.
// A plan with such tasks never starts by itself. With "Start automatically" on, the Manager is asked once to plan
// again without them (an automatic message, auto: 'scope'); a plan that still has them waits on its card, which names
// them, for the person to start it anyway or ask again.
import { scopeGroups, scopeReplanText, unaskedFeatures } from '../main/team/scope.ts';

const before = (messages, msgId) => {
  const list = Array.isArray(messages) ? messages : [];
  const at = list.findIndex((m) => m?.id === msgId);
  return at < 0 ? list : list.slice(0, at);
};

// The person's own words that led to the plan in message msgId: every message they wrote before it. The app's
// automatic messages (a re-plan, a decision, this check's own request) are not their words, and the plan's brief is
// the planner's retelling, so neither can allow a feature.
export function requestWords(messages, msgId) {
  return before(messages, msgId).filter((m) => m?.kind === 'user' && !m.auto && typeof m.text === 'string').map((m) => m.text).join('\n');
}

// G9: the person's own messages that led to the plan in message msgId, sent with the start (Plan.request), so every
// agent and reviewer reads their words. The messages since the chat's last team run (the earlier ones were another
// piece of work), else the last one they wrote; the app's automatic messages are not their words. At most max
// characters, the newest kept (main caps it again, plan.ts parseRequest).
export function planRequest(messages, msgId, max = 8000) {
  const list = before(messages, msgId);
  const lastRun = list.findLastIndex((m) => m?.kind === 'team');
  const own = (m) => m?.kind === 'user' && !m.auto && typeof m.text === 'string' && m.text.trim();
  const since = list.slice(lastRun + 1).filter(own);
  const words = (since.length ? since : list.filter(own).slice(-1)).map((m) => m.text.trim()).join('\n\n');
  return words.length > max ? words.slice(words.length - max) : words;
}

// What the project already has from earlier runs in this chat (task titles and files), so changing it is not new scope.
export function builtBefore(messages, msgId) {
  return before(messages, msgId).filter((m) => m?.kind === 'team' && m.run).flatMap((m) => (m.run.tasks || []).flatMap((t) => [
    t?.title, ...(Array.isArray(t?.deliverables) ? t.deliverables : []), ...(Array.isArray(t?.files) ? t.files.map((f) => f?.path) : []),
  ])).filter((x) => typeof x === 'string').join('\n');
}

// findings: one per task and category; groups: the same by category, for the card; text: the message that asks the
// Manager to plan again; replan: whether the app may still ask that by itself (once per request: not when the message
// just before this plan is already that request).
export function planScope(messages, msgId, plan) {
  const tasks = Array.isArray(plan?.tasks) ? plan.tasks.filter((t) => t && typeof t.id === 'string') : [];
  const findings = tasks.length ? unaskedFeatures({ tasks: tasks.map((t) => ({ id: t.id, title: String(t.title || ''), goal: String(t.goal || ''), deliverables: Array.isArray(t.deliverables) ? t.deliverables : [] })) }, requestWords(messages, msgId), builtBefore(messages, msgId)) : [];
  if (!findings.length) return { findings, groups: [], text: '', replan: false };
  const lastAsk = before(messages, msgId).findLast((m) => m?.kind === 'user');
  return { findings, groups: scopeGroups(findings), text: scopeReplanText(findings), replan: lastAsk?.auto !== 'scope' };
}
