import { describe, expect, it } from 'vitest';
import { adoptDraft, DRAFT_KEY, DRAFT_MAX, DRAFT_TTL_MS, packDraft, takeDraft } from './start-draft.mjs';

const memory = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }; };

describe('a first message carried from the website to the app', () => {
  it('moves from window.name to sessionStorage, and is taken once', () => {
    const win = { name: packDraft('  Build me a website for my padel club  ', 1000) };
    const s = memory();
    adoptDraft(win, s, 2000);
    expect(win.name).toBe('');
    expect(s.m.has(DRAFT_KEY)).toBe(true);
    expect(takeDraft(s, 3000)).toBe('Build me a website for my padel club');
    expect(takeDraft(s, 3000)).toBeNull();
  });

  it('leaves another window.name alone and refuses old, future, broken or empty drafts', () => {
    const other = { name: 'someone-else' };
    adoptDraft(other, memory(), 0);
    expect(other.name).toBe('someone-else');
    for (const name of [packDraft('x', 0), packDraft('x', 10 * 60_000 + DRAFT_TTL_MS), '{"orqestra-start-draft":1,"text":', JSON.stringify({ 'orqestra-start-draft': 1, text: '   ', at: 5 })]) {
      const win = { name };
      const s = memory();
      adoptDraft(win, s, DRAFT_TTL_MS + 1);
      expect(win.name).toBe('');
      expect(takeDraft(s, DRAFT_TTL_MS + 1)).toBeNull();
    }
    expect(packDraft('   ')).toBe('');
  });

  it('caps the length and survives storage that throws', () => {
    expect(JSON.parse(packDraft('a'.repeat(DRAFT_MAX + 50), 1)).text).toHaveLength(DRAFT_MAX);
    const broken = { getItem: () => { throw new Error('off'); }, setItem: () => { throw new Error('off'); }, removeItem: () => {} };
    expect(() => adoptDraft({ name: packDraft('hi', 1) }, broken, 2)).not.toThrow();
    expect(takeDraft(broken, 2)).toBeNull();
  });
});
