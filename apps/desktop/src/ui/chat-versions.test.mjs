import { describe, expect, it } from 'vitest';
import { MAX_VERSIONS, keepVersions, showVersion, versionRows } from './chat-versions.mjs';

const user = (id, text, extra = {}) => ({ id, kind: 'user', text, ...extra });
const answer = (id, text) => ({ id, kind: 'assistant', status: 'done', text });
// What sendLive does: the history, then a new user message with what keepVersions gave, then a new answer.
const ask = (messages, index, id, text) => [...messages.slice(0, index), user(`u${id}`, text, keepVersions(messages, index)), answer(`a${id}`, `answer ${id}`)];

describe('Retry and Edit keep the answer they replace, as in ChatGPT and Claude', () => {
  const chat = [user('u0', 'Hello'), answer('a0', 'Hi'), user('u1', 'Write a poem'), answer('a1', 'answer 1')];

  it('keeps the old turn when an answer is retried, and shows 2/2 under the new answer', () => {
    const after = ask(chat, 2, 2, 'Write a poem');
    expect(after.map((m) => m.id)).toEqual(['u0', 'a0', 'u2', 'a2']);
    expect(after[2].versions).toEqual([[user('u1', 'Write a poem'), answer('a1', 'answer 1')]]);
    expect(versionRows(after).get('a2')).toEqual({ index: 2, at: 1, count: 2 });
    expect(versionRows(after).has('u2')).toBe(false);
  });

  it('goes back to the old answer and forward again without losing either', () => {
    const after = ask(chat, 2, 2, 'Write a poem');
    const back = showVersion(after, 2, 0);
    expect(back.map((m) => m.id)).toEqual(['u0', 'a0', 'u1', 'a1']);
    expect(versionRows(back).get('a1')).toEqual({ index: 2, at: 0, count: 2 });
    const forward = showVersion(back, 2, 1);
    expect(forward.map((m) => m.id)).toEqual(['u0', 'a0', 'u2', 'a2']);
    expect(forward[2].versions[0].map((m) => m.id)).toEqual(['u1', 'a1']);
  });

  it('shows the pages under the question when the message was edited', () => {
    const after = ask(chat, 2, 2, 'Write a haiku');
    expect(versionRows(after).get('u2')).toEqual({ index: 2, at: 1, count: 2 });
    expect(versionRows(after).has('a2')).toBe(false);
  });

  it('numbers a third version after the two before, also when made from the first one', () => {
    const two = ask(chat, 2, 2, 'Write a poem');
    const fromFirst = showVersion(two, 2, 0);
    const three = ask(fromFirst, 2, 3, 'Write a poem');
    expect(versionRows(three).get('a3')).toEqual({ index: 2, at: 2, count: 3 });
    expect(three[2].versions.map((v) => v[0].id)).toEqual(['u1', 'u2']);
    expect(showVersion(three, 2, 1).map((m) => m.id)).toEqual(['u0', 'a0', 'u2', 'a2']);
  });

  it('keeps what came after an earlier turn with that turn, so switching it swaps the whole rest', () => {
    const two = ask(chat, 2, 2, 'Write a poem');
    const longer = [...two, user('u9', 'Thanks'), answer('a9', 'You are welcome')];
    const back = showVersion(longer, 2, 0);
    expect(back.map((m) => m.id)).toEqual(['u0', 'a0', 'u1', 'a1']);
    expect(showVersion(back, 2, 1).map((m) => m.id)).toEqual(['u0', 'a0', 'u2', 'a2', 'u9', 'a9']);
  });

  it('leaves the chat as it is for a version that does not exist, or the one shown', () => {
    const two = ask(chat, 2, 2, 'Write a poem');
    expect(showVersion(two, 2, 5)).toBe(two);
    expect(showVersion(two, 2, 1)).toBe(two);
    expect(showVersion(two, 1, 0)).toBe(two);
    expect(showVersion(chat, 2, 0)).toBe(chat);
    expect(keepVersions(chat, 1)).toEqual({});
  });

  it(`keeps at most ${MAX_VERSIONS} versions of one turn, dropping the oldest`, () => {
    let c = chat;
    for (let i = 2; i < MAX_VERSIONS + 5; i += 1) c = ask(c, 2, i, 'Write a poem');
    expect(c[2].versions).toHaveLength(MAX_VERSIONS - 1);
    expect(versionRows(c).get(c[3].id)).toMatchObject({ count: MAX_VERSIONS, at: MAX_VERSIONS - 1 });
  });

  it('never sends the kept versions to the AI: the history has only the shown turn', async () => {
    const { historyFor } = await import('./live-chat.mjs');
    const after = ask(chat, 2, 2, 'Write a poem');
    expect(JSON.stringify(historyFor(after))).not.toContain('answer 1');
  });
});

import fs from 'node:fs';
const source = (name) => fs.readFileSync(new URL(name, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('the chat keeps and shows the versions', () => {
  const app = source('./App.jsx');
  it('Retry and Edit hand the turn they replace to the new user message', () => {
    expect(app).toContain('sendLive(user.text,ms.slice(0,u),(user.attachments||[]).filter(a=>a.id),{...keepVersions(ms,u),...(other?{target:other}:{})});');
    expect(app).toContain('sendLive(text,from.history,from.attachments,keepVersions(project.messages,from.history.length));');
    expect(app).toContain('...(opts.versions?.length?{versions:opts.versions,version:opts.version}:{})');
  });
  it('shows ‹ n/m › under the answer and the question, and does not switch while something works in the project', () => {
    expect(app).toContain("<MessageActions text={m.text} Icon={Icon} versions={versionsFor(m.id)}");
    expect(app).toMatch(/\?\(\)=>retryReply\(m\.id\):null\} versions=\{versionsFor\(m\.id\)\}/);
    expect(app).toContain('function showTurnVersion(index,to){if(versionsBusy)return;');
    // teamRuns is a ref declared further up; reading it before its declaration would throw when the window draws.
    expect(app.indexOf('const teamRuns=useRef(')).toBeLessThan(app.indexOf('const versionsBusy='));
    const chat = source('./LiveChat.jsx');
    expect(chat).toContain('aria-label="Previous version"');
    expect(chat).toContain('versions={versions} Icon={Icon}');
    expect(source('../../scripts/build-ui.mjs')).toContain("'./chat-versions.mjs': 'chatVersions'");
  });
});
