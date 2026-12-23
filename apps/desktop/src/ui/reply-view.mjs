// What one reply in the chat shows, worked out once for each version of the message. Messages are replaced, never
// changed in place (applyChatEvent in live-chat.mjs), so every reply but the one being written keeps its object. When
// the chat is drawn again for each new word of that reply, the other replies are not read and parsed again.
import { parsePlan, parsePlanRequest, parseQuestion, parseRemember, quotaNotice, usageLine, visibleText, withoutQuotaError } from './live-chat.mjs';
import { chatFacts } from './reply-facts.mjs';
import { splitSteps } from './work-steps.mjs';

const views = new WeakMap();

export function replyView(m) {
  const known = m && typeof m === 'object' ? views.get(m) : undefined;
  if (known) return known;
  // Work directly: Claude Code (or Codex) worked in the folder itself, not the Manager.
  const direct = /works directly/.test(m.routedReason || '');
  // "Auto" shows which model it chose once the tool says so.
  const modelName = m.model && m.model !== 'default' && m.model !== 'auto' ? m.model : null;
  const label = direct
    ? [m.providerName, modelName].filter(Boolean).join(' · ')
    : m.routed
    ? `Auto → ${[m.providerName, modelName].filter(Boolean).join(' · ')}`
    : [m.providerName, m.auto ? `Auto${modelName ? ` → ${modelName}` : ''}` : modelName, m.effort].filter(Boolean).join(' · ');
  const usage = m.status === 'done' ? usageLine(m) : '';
  // Facts saved to project memory are not part of the reply's text.
  const remembered = m.status === 'done' ? parseRemember(m.text) : { text: m.text, facts: [] };
  const source = remembered.text;
  const asked = m.status === 'done' ? parseQuestion(source) : { body: visibleText(source), question: null, questions: [] };
  const planned = m.status === 'done' && !asked.question ? parsePlan(source) : { body: asked.body, plan: null };
  const requested = m.status === 'done' && !asked.question && !planned.plan ? parsePlanRequest(source) : { body: planned.body, brief: null };
  const quota = quotaNotice(m);
  const rawBody = requested.brief ? requested.body : planned.plan ? planned.body : asked.body;
  const body = quota ? withoutQuotaError(rawBody, m.error) : rawBody;
  // Teams answers (m.readOnly) are informational: no plan, plan request or question in them is offered.
  const question = m.readOnly ? null : asked.question;
  const facts = m.status !== 'streaming' && !direct ? chatFacts(m) : null;
  const view = {
    direct, label, usage, remembered, quota, body,
    question, questions: question ? asked.questions : [],
    plan: m.readOnly ? null : planned.plan,
    brief: m.readOnly ? null : requested.brief,
    // Work directly: steps fold into one line each, like Claude Code ("Ran 3 commands ›").
    segments: splitSteps(body),
    facts, hasFacts: Boolean(facts && (facts.sections.length || facts.about.length)),
  };
  if (m && typeof m === 'object') views.set(m, view);
  return view;
}
