// An answer that stopped at the AI's length limit says so, and the last one offers Continue (main/connections:
// stoppedAtLimit sets event.cutOff).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyChatEvent, CUT_OFF, newAssistant } from './live-chat.mjs';

const read = (name) => readFileSync(new URL(`./${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('an answer cut off at the length limit', () => {
  it('is kept as cut off, and a whole answer is not', () => {
    const start = applyChatEvent(newAssistant('a1', { provider: 'claude', model: null, effort: null }), { type: 'delta', text: 'The first part' });
    expect(applyChatEvent(start, { type: 'completed', text: 'The first part', usage: null, limits: [], cutOff: true })).toMatchObject({ status: 'done', cutOff: true });
    for (const cutOff of [undefined, false, 'yes']) expect(applyChatEvent(start, { type: 'completed', text: 'The first part', usage: null, limits: [], cutOff })).not.toHaveProperty('cutOff');
  });

  it('says so under the answer, and Continue on the last answer sends a short message of yours', () => {
    const chat = read('LiveChat.jsx');
    expect(chat).toContain("{m.status === 'done' && m.cutOff && <div className=\"reply-cutoff\" role=\"status\"><Icon name=\"info\" size={14}/><span>{CUT_OFF.text}</span>");
    // Retry is only given to the last answer while nothing replies (App.jsx), so Continue is too; once used it goes.
    expect(chat).toContain("{onRetry && !m.answered && <button type=\"button\" className=\"button\" disabled={busy} onClick={() => onAnswer(m.id, CUT_OFF.ask, { kind: 'continue', label: 'Continue' })}>Continue</button>}");
    const app = read('App.jsx');
    expect(app).toContain("onRetry={m.id===project.messages[project.messages.length-1]?.id&&!replying[project.id]&&!m.readOnly?()=>retryReply(m.id):null}");
    expect(app).toMatch(/function answerQuestion\(messageId,text,choice\)\{[^\n]*answered:\{kind:choice\.kind,label:choice\.label[^\n]*sendLive\(text,messages\);\}/);
    expect(CUT_OFF.ask).toBe('Continue exactly where you stopped.');
  });
});
