// Security review of PR 712: the automatic resume after a usage pause must not fire on a run the person undid after the
// timer was set, and a sign of life from the AI must not hide the web search card.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyChatEvent, usageResumeAt, usageResumeStill } from './live-chat.mjs';

const read = (file) => fs.readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const paused = (extra = {}) => ({ id: 't', kind: 'team', run: { id: 'r', status: 'paused', pause: { reason: 'usage', detail: '', resetsAt: 1_900_000_000 }, tasks: [], ...extra } });

describe('the automatic resume after a usage pause', () => {
  it('reads the run again when the timer fires, and resumes only what still waits for the same reset', () => {
    const m = paused();
    const due = usageResumeAt(m);
    expect(usageResumeStill([{ id: 'u', kind: 'user' }, m], 't', due)).toBe(m);
    // Undo after the timer was set.
    expect(usageResumeStill([paused({ undone: { restored: ['a.js'], removed: [] } })], 't', due)).toBeNull();
    // The person resumed it, or it ended otherwise.
    expect(usageResumeStill([paused({ status: 'running' })], 't', due)).toBeNull();
    expect(usageResumeStill([paused({ status: 'stopped' })], 't', due)).toBeNull();
    // Another reset time: the effect sets a new timer for that one.
    expect(usageResumeStill([paused({ pause: { reason: 'usage', detail: '', resetsAt: 1_900_000_600 } })], 't', due)).toBeNull();
    // The message is gone (another chat, a deleted message).
    expect(usageResumeStill([], 't', due)).toBeNull();
    expect(usageResumeStill(null, 't', due)).toBeNull();
  });

  it('is wired so in App.jsx: undone is a dependency, and fire() checks the current messages before the retry', () => {
    const app = read('App.jsx');
    const start = app.indexOf('const resumed=useRef(new Set());');
    const end = app.indexOf('const autoStarted=useRef(new Set());', start);
    const effect = app.slice(start, end);
    expect(start).toBeGreaterThan(0);
    expect(effect).toContain('resumeMessages.current=project.messages;');
    const check = effect.indexOf('const now=usageResumeStill(resumeMessages.current,m.id,due);if(!now)return;');
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(effect.indexOf('retryRef.current('));
    expect(effect).toContain('void retryRef.current(now.id,now.run,null,{resume:true,auto:true})');
    expect(effect).toContain('Boolean(project.messages.at(-1)?.run?.undone)');
  });
});

describe('a sign of life from the AI in the chat', () => {
  it('changes nothing about the reply, and keeps the web search card', () => {
    const asking = applyChatEvent({ id: 'a', kind: 'assistant', status: 'streaming', text: 'Hi', provider: 'codex' }, { type: 'permission', need: 'web', reason: 'facts', query: 'q' });
    expect(asking.permission).toBeTruthy();
    expect(applyChatEvent(asking, { type: 'alive', activity: 'thinking' })).toBe(asking);
    // Any other event still ends the card, as before.
    expect(applyChatEvent(asking, { type: 'delta', text: '!' }).permission).toBeNull();
  });
});
