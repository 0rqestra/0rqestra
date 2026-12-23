import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('./app.css', import.meta.url), 'utf8');

describe('the sidebar slides in and out', () => {
  it('moves with a view transition only when decorations may move, and lays out once in the new state', () => {
    expect(app).toContain("import { flushSync } from 'react-dom';");
    expect(app).toContain("const moveNav=next=>{const go=()=>flushSync(()=>setNavOpen(next));");
    expect(app).toContain("if(typeof document.startViewTransition!=='function'||!decorationMoves(root.getAttribute('data-motion'),window.matchMedia?.('(prefers-reduced-motion: reduce)').matches))return go();");
    // The class is removed by the last transition only, so a quick second toggle keeps it until the end.
    expect(app).toContain("move.finished.finally(()=>{if(navMove===move)root.classList.remove('nav-moving');});");
  });

  it('is used by the hide and show buttons and by the shortcut', () => {
    expect(app).toContain('onClick={()=>moveNav(false)}');
    expect(app).toContain('onClick={()=>moveNav(true)}');
    expect(app).toContain('moveNav(o=>!o);');
    expect(app).not.toMatch(/onClick=\{\(\)=>setNavOpen\(/);
  });

  it('names the panels for this transition only, so the theme fade stays a fade of the whole window', () => {
    expect(css).toContain('.nav-moving .navigation{view-transition-name:orq-nav}');
    expect(css).toContain('.nav-moving .workspace{view-transition-name:orq-work}');
    expect(css).not.toMatch(/(^|\n)\.navigation\{view-transition-name/);
    for (const rule of css.match(/[^}\n]*::view-transition-[a-z]+\(orq-[a-z]+\)[^{]*\{/g) || []) expect(rule).toContain(':root.nav-moving::view-transition-');
  });
});
