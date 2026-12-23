import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FADE_MS, FADE_STEPS, freshTracker, locate, watchFresh } from './fresh-text.mjs';

describe('new text in a reply fades in', () => {
  it('does not count what is there at the first look as new', () => {
    const t = freshTracker();
    t.see(120, 0);
    expect(t.steps(10)).toEqual([]);
    expect(t.fading).toBe(false);
  });

  it('fades each part from its arrival, faintest first, and lets it go after the fade', () => {
    const t = freshTracker();
    t.see(10, 0);
    t.see(16, 100);
    t.see(22, 150);
    expect(t.steps(150)).toEqual([{ from: 10, to: 16, step: 0 }, { from: 16, to: 22, step: 0 }]);
    expect(t.steps(100 + FADE_MS / 2).map((s) => s.step)).toEqual([FADE_STEPS / 2, 2]);
    expect(t.steps(100 + FADE_MS).map((s) => s.from)).toEqual([16]);
    expect(t.steps(150 + FADE_MS)).toEqual([]);
    expect(t.fading).toBe(false);
  });

  it('keeps the parts inside the text when it gets shorter (markup that turns into formatting)', () => {
    const t = freshTracker();
    t.see(10, 0);
    t.see(20, 10);
    t.see(14, 20);
    expect(t.steps(30)).toEqual([{ from: 10, to: 14, step: 0 }]);
    t.see(8, 40);
    expect(t.steps(50)).toEqual([]);
  });

  it('finds where an offset of the whole text falls in its last text nodes', () => {
    const tail = [{ length: 5, start: 15 }, { length: 6, start: 9 }, { length: 9, start: 0 }];
    expect(locate(tail, 17)).toEqual({ index: 0, offset: 2 });
    expect(locate(tail, 20)).toEqual({ index: 0, offset: 5 });
    expect(locate(tail, 9)).toEqual({ index: 1, offset: 0 });
    expect(locate(tail.slice(0, 2), 3)).toBeNull();
  });

  it('does nothing where the page cannot highlight text', () => {
    expect(typeof watchFresh({})).toBe('function');
  });

  it('fades only while a reply is written, never with reduced motion, and paints with highlights', () => {
    const md = readFileSync(new URL('./Markdown.jsx', import.meta.url), 'utf8');
    expect(md).toContain("if (!streaming || !decorationMoves(document.documentElement.getAttribute('data-motion'), window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)) return undefined;");
    expect(md).toContain('return watchFresh(box.current);');
    const css = readFileSync(new URL('./livechat.css', import.meta.url), 'utf8');
    for (let i = 0; i < FADE_STEPS; i++) expect(css).toContain(`::highlight(md-fresh-${i}){color:rgb(from currentColor r g b / `);
    const build = readFileSync(new URL('../../scripts/build-ui.mjs', import.meta.url), 'utf8');
    expect(build).toContain("modules.freshText = compile('fresh-text.mjs', plain);");
    expect(build).toContain("'./fresh-text.mjs': 'freshText'");
  });
});
