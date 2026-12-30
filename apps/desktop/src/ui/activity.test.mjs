import { describe, expect, it } from 'vitest';
import { projectActivity, summaryStatus } from './activity.mjs';

const user = { id: 'u', kind: 'user', text: 'do it' };
const reply = (extra) => ({ id: 'a', kind: 'assistant', status: 'done', text: 'Done.', providerName: 'Claude', ...extra });
const run = (extra) => ({ id: 'r', kind: 'team', run: { id: 'run1', status: 'running', goal: 'Build it', tasks: [], ...extra } });
const project = (...chats) => ({ id: 'p', chatId: 'c0', chats: chats.map((messages, i) => ({ id: `c${i}`, title: `Chat ${i}`, ...(i ? { messages } : {}) })), messages: chats[0] });
const statuses = (messages) => projectActivity(project(messages)).items.map((x) => x.status);
const QUESTION = 'Which one?\n<orqestra-question>{"question":"Which sign-in?","options":[{"label":"Email"},{"label":"Google"}]}</orqestra-question>';

describe('statuses', () => {
  it('reads what a reply is doing', () => {
    expect(statuses([user, reply({ status: 'streaming' })])).toEqual(['running']);
    expect(statuses([user, reply({ status: 'streaming', permission: { need: 'web', reason: 'facts' } })])).toEqual(['approval']);
    expect(statuses([user, reply({ status: 'failed', reason: 'usage_limit' })])).toEqual(['usage_limit']);
    expect(statuses([user, reply({ status: 'failed' })])).toEqual(['failed']);
    expect(statuses([user, reply({ status: 'stopped' })])).toEqual(['cancelled']);
    expect(statuses([user, reply({ status: 'stopped', interrupted: true })])).toEqual(['interrupted']);
    expect(statuses([user, reply()])).toEqual(['completed']);
  });

  it('asks for input until a question is answered or the person moves on', () => {
    expect(statuses([user, reply({ text: QUESTION })])).toEqual(['needs_input']);
    expect(statuses([user, reply({ text: QUESTION, answered: { kind: 'option' } })])).toEqual(['completed']);
    expect(statuses([user, reply({ text: QUESTION }), { ...user, id: 'u2' }])).toEqual([]);
  });

  it('never sums up a chat as completed while something in it is unresolved', () => {
    const card = { id: 'q', kind: 'agentQuestion', key: 'k', question: 'Which database?', status: 'pending' };
    const done = projectActivity(project([user, reply(), card])).chats[0];
    expect(done.status).toBe('needs_input');
    expect(summaryStatus(['completed', 'running'])).toBe('running');
    expect(summaryStatus([])).toBe('idle');
  });

  it('reads team runs, including pauses and waiting for the team server', () => {
    expect(statuses([user, run()])).toEqual(['running']);
    expect(statuses([user, run({ paused: true })])).toEqual(['paused']);
    expect(statuses([user, run({ coordination: { message: 'waiting' } })])).toEqual(['blocked']);
    expect(statuses([user, run({ status: 'done' })])).toEqual(['completed']);
    expect(statuses([user, run({ status: 'failed', capacity: [{}] })])).toEqual(['usage_limit']);
    // Paused for lack of resources is never a failure or a block, and offers no Stop or Pause (item.waiting).
    expect(statuses([user, run({ status: 'paused', pause: { reason: 'budget' }, tasks: [{ status: 'blocked' }] })])).toEqual(['paused']);
    expect(statuses([user, run({ status: 'paused', pause: { reason: 'usage' }, tasks: [{ status: 'blocked' }] })])).toEqual(['usage_limit']);
    // The same status words as the run card (live-chat.mjs runStatusText): a usage pause is "Budget reached".
    expect(projectActivity(project([user, run({ status: 'paused', pause: { reason: 'usage' } })])).items[0]).toMatchObject({ waiting: true, label: 'Budget reached' });
    const progress = projectActivity(project([user, run({ tasks: [{ status: 'done' }, { status: 'working', title: 'API' }] })])).items[0];
    expect(progress).toMatchObject({ progress: '1 of 2 tasks done', detail: 'Working on API' });
  });
});

describe('the project', () => {
  it('covers every chat, the queue included, and counts what needs the person', () => {
    const p = project([user, reply({ status: 'streaming' })], [user, reply({ text: QUESTION })], [user, reply({ status: 'failed' })]);
    const activity = projectActivity(p, { queued: [{ id: 'q1', chatId: 'c2', text: 'next' }] });
    expect(activity.counts).toMatchObject({ running: 1, attention: 2, queued: 1, failed: 1, completed: 0 });
    expect(activity.chats.map((c) => c.status)).toEqual(['running', 'needs_input', 'failed']);
  });

  it('leaves archived chats out', () => {
    const p = project([user, reply()], [user, reply()]);
    p.chats[1].archived = true;
    expect(projectActivity(p).chats).toHaveLength(1);
  });
});
