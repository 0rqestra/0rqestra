import { describe, expect, it } from 'vitest';
import { ago, buildRows, defaultExpanded, fileLink, heading, noteStatusText, parseFileLink, queueSummary, statusInfo } from './live-ui.mjs';

const e = (path, status = 'same') => ({ path, status, unseen: status !== 'same' });

describe('live view text', () => {
  it('names who builds', () => {
    expect(heading({ you: { isBuilder: false }, builderName: 'Edwin' })).toBe('Edwin bygger · Live');
    expect(heading({ you: { isBuilder: true }, builderName: 'Edwin' })).toBe('Du bygger · Live');
  });
  it('shows folders first and opens the ones with changes', () => {
    const entries = [e('README.md'), e('server/index.js', 'changed'), e('server/util.js'), e('ui/page.js')];
    const open = defaultExpanded(entries);
    expect([...open]).toEqual(['server']);
    const rows = buildRows(entries, open);
    expect(rows.map((r) => `${r.kind}:${r.path}`)).toEqual(['dir:server', 'file:server/index.js', 'file:server/util.js', 'dir:ui', 'file:README.md']);
    expect(rows[0].changes).toBe(1);
  });
  it('marks status with a symbol and a word, not only a colour', () => {
    expect(statusInfo('new')).toEqual({ mark: '+', text: 'New' });
    expect(statusInfo('deleted').text).toBe('Removed');
  });
  it('says when', () => {
    expect(ago(1000, 1000)).toBe('just now');
    expect(ago(10_000, 100_000)).toBe('2 min ago');
  });
  it('round-trips a file link for the chat', () => {
    expect(fileLink('src/a b.js', 12)).toBe('orq://file/src/a%20b.js#L12');
    expect(parseFileLink('orq://file/src/a%20b.js#L12')).toEqual({ path: 'src/a b.js', line: 12 });
    expect(parseFileLink('https://example.com')).toBeNull();
  });
  it('says why an idea waits', () => {
    expect(noteStatusText({ status: 'blocked', reason: 'Collides with server/index.js (Edwin).' })).toBe('Collides: server/index.js (Edwin).');
    expect(queueSummary({ waiting: 1, blocked: 2 })).toBe('1 waiting · 2 collide');
  });
});
