import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { replyView } from './reply-view.mjs';
import { applyChatEvent } from './live-chat.mjs';

const done = (text, more = {}) => ({ id: 'a1', kind: 'assistant', status: 'done', providerName: 'Orqestra AI', model: 'claude-sonnet-5-5', text, ...more });

describe('a reply is read once per version', () => {
  it('gives the same view for the same message, so an unchanged reply is not parsed again', () => {
    const m = done('Here is **the plan**.');
    const first = replyView(m);
    expect(replyView(m)).toBe(first);
    expect(first.body).toBe('Here is **the plan**.');
    expect(first.label).toBe('Orqestra AI · claude-sonnet-5-5');
  });

  it('reads a new version of the message again', () => {
    let m = { id: 'a2', kind: 'assistant', status: 'streaming', text: 'Buil' };
    const before = replyView(m);
    m = applyChatEvent(m, { type: 'delta', text: 'ding it' });
    const after = replyView(m);
    expect(after).not.toBe(before);
    expect(after.body).toBe('Building it');
    expect(after.facts).toBeNull();
  });

  it('keeps what a finished reply offers: facts it remembered and the steps it took', () => {
    const view = replyView(done('Saved.\n\n<orqestra-remember>The bakery is called Solbacka.</orqestra-remember>'));
    expect(view.remembered.facts).toEqual(['The bakery is called Solbacka.']);
    expect(view.body).not.toMatch(/remember/);
    expect(view.segments.length).toBeGreaterThan(0);
  });

  it('is used by the chat, and the text is drawn again only when it changes', () => {
    const chat = readFileSync(new URL('./LiveChat.jsx', import.meta.url), 'utf8');
    expect(chat).toMatch(/= replyView\(m\);/);
    const markdown = readFileSync(new URL('./Markdown.jsx', import.meta.url), 'utf8');
    expect(markdown).toMatch(/export const Markdown = React\.memo\(function Markdown/);
    expect(markdown).toContain('const blocks = useMemo(() => (shown.current = shareBlocks(shown.current, parseBlocks(');
  });
});
