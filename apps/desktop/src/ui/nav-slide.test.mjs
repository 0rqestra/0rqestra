import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('./app.css', import.meta.url), 'utf8');

describe('the sidebar and the panels slide', () => {
  it('move with a view transition only when decorations may move, and lay out once in the new state', () => {
    expect(app).toContain("import { flushSync } from 'react-dom';");
    expect(app).toContain("const slide=(kind,update)=>{const root=document.documentElement;const go=()=>flushSync(update);");
    expect(app).toContain("if(typeof document.startViewTransition!=='function'||!decorationMoves(root.getAttribute('data-motion'),window.matchMedia?.('(prefers-reduced-motion: reduce)').matches))return go();");
    // Each kind's class is removed by its last transition only, so a quick second toggle keeps it until the end.
    expect(app).toContain("move.finished.finally(()=>{if(slides[kind]===move){root.classList.remove(kind);delete slides[kind];}});");
    expect(app).toContain("const moveNav=next=>slide('nav-moving',()=>setNavOpen(next));");
    expect(app).toContain("const movePanes=update=>slide('panes-moving',update);");
  });

  it('is used by the sidebar buttons and shortcut, and by the panel buttons, but not when a project or chat opens', () => {
    expect(app).toContain('onClick={()=>moveNav(false)}');
    expect(app).toContain('onClick={()=>moveNav(true)}');
    expect(app).toContain('moveNav(o=>!o);');
    expect(app).not.toMatch(/onClick=\{\(\)=>setNavOpen\(/);
    expect(app).toContain("onClick={()=>movePanes(()=>setView('chat'))}");
    expect(app).toContain("onClick={()=>movePanes(()=>setView('tree'))}");
    expect(app).toContain('onClick={()=>movePanes(showChat)}');
    expect(app).toContain('onClick={()=>movePanes(showTree)}');
    expect(app).not.toMatch(/onClick=\{(showChat|showTree|\(\)=>setView\('(chat|tree)'\))\}/);
    expect(app).toContain("function showChat(){setView(splitFits?'split':'chat');}");
  });

  it('names the panels for these transitions only, so the theme fade stays a fade of the whole window', () => {
    expect(css).toContain('.nav-moving .navigation{view-transition-name:orq-nav}');
    expect(css).toContain('.nav-moving .workspace{view-transition-name:orq-work}');
    expect(css).toContain('.panes-moving .chat-panel{view-transition-name:orq-chat}');
    expect(css).toContain('.panes-moving .tree-panel{view-transition-name:orq-tree}');
    expect(css).not.toMatch(/(^|\n)\.(navigation|workspace|chat-panel|tree-panel)\{view-transition-name/);
    for (const rule of css.match(/[^}\n]*::view-transition-[a-z]+\(orq-[a-z]+\)[^{]*\{/g) || []) expect(rule).toMatch(/:root\.(nav|panes)-moving::view-transition-/);
  });

  it('hides the old picture of a panel that stays, and shows a panel that goes until it has slid or faded out', () => {
    // :not(:only-child) does not match these pseudo-elements in Chromium, so the old picture is hidden by default and a
    // panel that goes (its old picture alone) is shown again.
    expect(css).not.toContain(':not(:only-child)');
    expect(css).toContain(':root.panes-moving::view-transition-old(orq-chat),:root.panes-moving::view-transition-old(orq-tree){animation:none;opacity:0}');
    expect(css).toContain(':root.panes-moving::view-transition-old(orq-tree):only-child{opacity:1;');
    expect(css).toContain(':root.panes-moving::view-transition-old(orq-chat):only-child{opacity:1;');
  });
});
