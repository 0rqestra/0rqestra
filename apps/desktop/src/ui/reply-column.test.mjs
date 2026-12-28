import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// A reply is one column (Philip, 34435757: "The chat is one aligned column"). A question, its answer and a limit card
// kept a 32px step in from the avatar column that replies no longer have, so they stood apart from the text above them.
const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('the cards in a reply', () => {
  it('start where the reply text starts', () => {
    const css = read('./livechat.css');
    expect(css).toContain('.messages .message-live .question-card,.messages .message-live .question-answered,.messages .message-live .quota-card{margin-left:0}');
    // The rule wins over each card's own margin by being more specific, wherever it stands in the file.
    for (const card of ['.question-card{margin:14px 0 4px 32px', '.question-answered{margin:12px 0 0 32px', '.quota-card{margin:18px 0 8px 32px']) expect(css).toContain(card);
    // Inside the limit card the text still lines up under its heading, after the clock.
    expect(css).toContain('.quota-card>p{margin:10px 0 0 32px');
  });

  it('are drawn inside the live reply, where the rule applies', () => {
    const chat = read('./LiveChat.jsx');
    const reply = chat.slice(chat.indexOf('<div className={`message message-manager message-live message-${m.status}`}>'));
    expect(reply.indexOf('<QuotaCard')).toBeGreaterThan(0);
    expect(reply.indexOf('question-answered-list')).toBeGreaterThan(0);
    expect(chat).toContain('<div className="question-card question-steps" role="group"');
  });
});
