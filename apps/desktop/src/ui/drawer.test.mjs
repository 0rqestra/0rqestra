import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { dialogFocus, drawerEscape, focusBackTo } from './drawer.mjs';

const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8');
const aside = { closest: () => null };
const field = { closest: (s) => (s.includes('textarea') ? field : null) };
const button = { closest: () => null };
const key = (k, target, extra = {}) => ({ key: k, target, currentTarget: aside, defaultPrevented: false, ...extra });

describe('Escape in a side drawer', () => {
  it('leaves a text box first, so one stray key never throws away what you typed', () => {
    expect(drawerEscape(key('Escape', field))).toBe('leave');
  });

  it('closes the drawer anywhere else in it', () => {
    expect(drawerEscape(key('Escape', button))).toBe('close');
    expect(drawerEscape(key('Escape', aside))).toBe('close');
  });

  it('does nothing for other keys, or when something inside already used Escape', () => {
    expect(drawerEscape(key('Enter', button))).toBe(null);
    expect(drawerEscape(key('Escape', button, { defaultPrevented: true }))).toBe(null);
  });
});

describe('focus when a drawer closes', () => {
  const body = { isConnected: true };
  const opener = { isConnected: true };
  it('goes back to the button that opened it when focus went away with the drawer', () => {
    expect(focusBackTo(opener, body, body)).toBe(opener);
    expect(focusBackTo(opener, null, body)).toBe(opener);
  });
  it('stays where a click put it, and skips an opener that is gone', () => {
    expect(focusBackTo(opener, { isConnected: true }, body)).toBe(null);
    expect(focusBackTo({ isConnected: false }, body, body)).toBe(null);
    expect(focusBackTo(body, body, body)).toBe(null);
  });
});

describe('the drawers', () => {
  it('Files, Checklist and Team Bridge take focus, answer Escape and give focus back', () => {
    for (const [file, call] of [['./LibraryPanel.jsx', 'useDrawer(() => (preview ? setPreview(null) : onClose()))'], ['./ChecklistPanel.jsx', 'useDrawer(onClose)'], ['./TeamBridge.jsx', 'useDrawer(onClose)']]) {
      const src = read(file);
      expect(src).toContain("import { useDrawer } from './Drawer.jsx';");
      expect(src).toContain(`const drawer = ${call};`);
      expect(src).toMatch(/<aside \{\.\.\.drawer\} className=/);
    }
  });

  it('Files closes an open preview first, and Escape in a new name cancels it', () => {
    expect(read('./LibraryPanel.jsx')).toContain("onKeyDown={(e) => { if (e.key === 'Escape') setNaming(null); }}");
  });

  it('the hook moves focus in on open and back on close, and the drawer itself shows no ring', () => {
    const hook = read('./Drawer.jsx');
    expect(hook).toContain('const opener = document.activeElement;');
    expect(hook).toContain('ref.current?.focus({ preventScroll: true });');
    expect(hook).toContain('focusBackTo(opener, document.activeElement, document.body)?.focus({ preventScroll: true });');
    expect(hook).toContain('return { ref, tabIndex: -1, onKeyDown };');
    expect(read('./tasks.css')).toContain('.task-drawer:focus{outline:none}');
    const build = read('../../scripts/build-ui.mjs');
    expect(build).toContain("modules.drawer = compile('drawer.mjs', plain);");
    expect(build).toContain("modules.drawerUI = compile('Drawer.jsx', jsx);");
    expect(build).toContain("'./drawer.mjs': 'drawer', './Drawer.jsx': 'drawerUI',");
  });

  it('slides a closing drawer back out the way it came, and only the drawer moves', () => {
    const app = read('./App.jsx');
    expect(app).toContain("const closeDrawer=update=>slide('drawer-moving',update);");
    expect(app).toContain('onClose={()=>closeDrawer(()=>setLibraryOpen(false))}');
    expect(app).toContain('onClose={()=>closeDrawer(()=>setChecklistOpen(false))}');
    expect(app).toContain('onClose={()=>closeDrawer(()=>{setBridgeOpen(false);');
    expect(app).toContain('if(libraryOpen)closeDrawer(toggle);else toggle();');
    expect(app).toContain('if(checklistOpen)closeDrawer(toggle);else toggle();');
    const css = read('./tasks.css');
    expect(css).toContain('.drawer-moving .task-drawer{view-transition-name:orq-drawer}');
    expect(css).toContain(':root.drawer-moving::view-transition-old(orq-drawer){animation:orq-drawer-out .17s');
    expect(css).toContain(':root.drawer-moving::view-transition-group(root),:root.drawer-moving::view-transition-old(root),:root.drawer-moving::view-transition-new(root){animation:none}');
  });
});

describe('focus when a dialog opens', () => {
  // A small stand-in for a dialog: elements in page order, each with a kind ('input', 'textarea', 'select', 'button').
  const el = (kind, extra = {}) => ({ kind, disabled: false, shown: true, getClientRects() { return this.shown ? [{}] : []; }, ...extra });
  const dialog = (items) => ({
    items,
    contains: (x) => items.includes(x),
    querySelectorAll(selector) {
      const kinds = selector.includes('input') ? ['input', 'textarea', 'select'] : ['button'];
      return items.filter((x) => kinds.includes(x.kind) && x.type !== 'hidden');
    },
  });
  it('gives the first field the focus, not the Close button above it', () => {
    const close = el('button'); const name = el('input'); const save = el('button');
    expect(dialogFocus(dialog([close, name, save]), null)).toBe(name);
  });
  it('leaves the focus on a field the dialog focused itself', () => {
    const close = el('button'); const first = el('input'); const code = el('input');
    expect(dialogFocus(dialog([close, first, code]), code)).toBe(null);
  });
  it('skips a hidden or disabled field, and falls back to the first button', () => {
    const close = el('button'); const file = el('input', { type: 'hidden' }); const off = el('input', { disabled: true }); const gone = el('textarea', { shown: false });
    expect(dialogFocus(dialog([close, file, off, gone]), null)).toBe(close);
    const ok = el('button'); const notShown = el('button', { shown: false });
    expect(dialogFocus(dialog([notShown, ok]), null)).toBe(ok);
    expect(dialogFocus(null, null)).toBe(null);
  });
  it('is what the app\'s dialogs use, with the opener read before a field takes the focus', () => {
    const app = read('./App.jsx').replace(/\r\n/g, '\n');
    const modal = app.slice(app.indexOf('function Modal('));
    expect(modal).toContain('const [opener]=useState(()=>document.activeElement)');
    expect(modal).toContain('dialogFocus(el,document.activeElement)?.focus()');
    expect(modal).toContain('opener?.focus?.()');
    expect(modal).not.toContain("el.querySelector('input,select,button')");
    const rename = read('./ProjectMenu.jsx').replace(/\r\n/g, '\n');
    expect(rename).toContain('field.current?.focus(); field.current?.select();');
  });
});
