import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { appShortcut, focusesMessageOnOpen, HELP_SHORTCUTS, isDictateShortcut, nextMenuRow, recallsLast, sendsOnEnter, shortcutKeys, shortcutLabel, TOUCH_ONLY, touchOnly, typesIntoMessage } from './shortcuts.mjs';

const key = (k, mods = {}) => ({ key: k, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods });

describe('keyboard shortcuts', () => {
  it('knows search, new chat and the sidebar, with Ctrl or Cmd', () => {
    expect(appShortcut(key('k', { ctrlKey: true }))).toBe('search');
    expect(appShortcut(key('K', { metaKey: true }))).toBe('search');
    expect(appShortcut(key('O', { ctrlKey: true, shiftKey: true }))).toBe('newChat');
    expect(appShortcut(key('b', { ctrlKey: true }))).toBe('sidebar');
  });
  it('opens Settings with Ctrl+, or Cmd+, as most desktop apps do', () => {
    expect(appShortcut(key(',', { ctrlKey: true }))).toBe('settings');
    expect(appShortcut(key(',', { metaKey: true }))).toBe('settings');
    expect(appShortcut(key(','))).toBeNull();
    expect(appShortcut(key(',', { ctrlKey: true, altKey: true }))).toBeNull();
    expect(shortcutLabel('settings', false)).toBe('Ctrl+,');
    expect(shortcutLabel('settings', true)).toBe('⌘,');
    expect(HELP_SHORTCUTS.map(([name]) => name)).toContain('settings');
    const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
    expect(app).toContain("else if(shortcut==='settings')setShellDialog({kind:'settings',tab:'general'});");
    expect(app).toContain("words:'preferences options account',keys:shortcutLabel('settings')}");
  });
  it('leaves ordinary typing and other shortcuts alone', () => {
    expect(appShortcut(key('k'))).toBeNull();
    expect(appShortcut(key('o', { ctrlKey: true }))).toBeNull();
    expect(appShortcut(key('z', { ctrlKey: true }))).toBeNull();
    expect(appShortcut(key('k', { ctrlKey: true, altKey: true }))).toBeNull();
  });
  it('shows the keys the way each system writes them', () => {
    expect(shortcutLabel('newChat', false)).toBe('Ctrl+Shift+O');
    expect(shortcutLabel('search', true)).toBe('⌘K');
    expect(shortcutLabel('dictate', false)).toBe('Ctrl+Shift+M');
  });
  it('starts and stops voice input with Ctrl+Shift+M or Cmd+Shift+M, which is not an app-wide shortcut', () => {
    expect(isDictateShortcut(key('M', { ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(isDictateShortcut(key('m', { metaKey: true, shiftKey: true }))).toBe(true);
    expect(isDictateShortcut(key('m', { ctrlKey: true }))).toBe(false);
    expect(isDictateShortcut(key('m', { ctrlKey: true, shiftKey: true, altKey: true }))).toBe(false);
    expect(appShortcut(key('M', { ctrlKey: true, shiftKey: true }))).toBeNull();
  });
});

describe('↑ in an empty message box', () => {
  it('brings back the last message only from an empty box, without modifiers or a composing input method', () => {
    expect(recallsLast(key('ArrowUp'), '')).toBe(true);
    expect(recallsLast(key('ArrowUp'), 'half a message')).toBe(false);
    // A new line in the box: ↑ moves the cursor up.
    expect(recallsLast(key('ArrowUp'), '\n')).toBe(false);
    expect(recallsLast(key('ArrowUp', { shiftKey: true }), '')).toBe(false);
    expect(recallsLast(key('ArrowUp', { ctrlKey: true }), '')).toBe(false);
    expect(recallsLast(key('ArrowUp', { metaKey: true }), '')).toBe(false);
    expect(recallsLast(key('ArrowUp', { altKey: true }), '')).toBe(false);
    expect(recallsLast(key('ArrowUp', { isComposing: true }), '')).toBe(false);
    expect(recallsLast(key('ArrowUp', { keyCode: 229 }), '')).toBe(false);
    expect(recallsLast(key('ArrowDown'), '')).toBe(false);
    expect(recallsLast(null, '')).toBe(false);
  });

  it('is wired into the message box: the last queued message first, then the last message you wrote', () => {
    const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(app).toContain("onKeyDown={e=>{if(sendsOnEnter(e)){e.preventDefault();sendMessage(e);}else if(recallsLast(e,e.currentTarget.value)&&recallLast())e.preventDefault();}}");
    expect(app).toContain("function recallLast(){const q=(queued[queueKey(project)]||[]).at(-1);if(q){editQueued(q);return true;}const m=project.messages.findLast(x=>x.kind==='user'&&!x.auto&&!x.readOnly);if(!m)return false;editUserMessage(m);return true;}");
  });
  it('gives the focus back to the message box when the edit is cancelled or sent, so you can type on', () => {
    const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(app).toContain('<MessageRewrite text={m.text} onCancel={()=>{setRewriting(null);focusComposer();}}');
    expect(app).toContain('sendLive(text,from.history,from.attachments,keepVersions(project.messages,from.history.length));focusComposer();}');
  });
});

describe('shortcuts in Help and menus', () => {
  it('names every shortcut Help lists, with the right key for the platform', () => {
    // Every entry has keys: Ctrl (Cmd on a Mac) and a key, or a key pressed alone (↑ in an empty message box).
    for (const [name] of HELP_SHORTCUTS) expect(shortcutKeys(name, false).length).toBeGreaterThan(name === 'recall' ? 0 : 1);
    expect(shortcutKeys('recall', true)).toEqual(['↑']);
    expect(shortcutKeys('attach', false)).toEqual(['Ctrl', 'U']);
    expect(shortcutLabel('attach', true)).toBe('⌘U');
    expect(shortcutLabel('newChat', false)).toBe('Ctrl+Shift+O');
  });
});

describe('the platform', () => {
  it('is read once, not every time the app draws a label', () => {
    const src = readFileSync(new URL('./shortcuts.mjs', import.meta.url), 'utf8');
    expect(src).toContain("const isMac = () => (mac ??= typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || ''));");
  });
});

describe('Enter in a message box', () => {
  const enter = (mods = {}) => ({ key: 'Enter', shiftKey: false, ctrlKey: false, metaKey: false, ...mods });
  // Windows checks the files out with CRLF line endings; the checks below are written with LF.
  const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

  it('sends with a keyboard and a mouse, and Shift+Enter starts a new line', () => {
    expect(sendsOnEnter(enter(), false)).toBe(true);
    expect(sendsOnEnter(enter({ ctrlKey: true }), false)).toBe(true);
    expect(sendsOnEnter(enter({ shiftKey: true }), false)).toBe(false);
    expect(sendsOnEnter({ key: 'a' }, false)).toBe(false);
  });

  it("starts a new line with a phone's return key, as in ChatGPT and Claude; Ctrl or Cmd+Enter still sends", () => {
    expect(sendsOnEnter(enter(), true)).toBe(false);
    expect(sendsOnEnter(enter({ metaKey: true }), true)).toBe(true);
    expect(sendsOnEnter(enter({ ctrlKey: true }), true)).toBe(true);
  });

  it('never sends while an input method is still finishing a word', () => {
    expect(sendsOnEnter(enter({ isComposing: true }), false)).toBe(false);
    expect(sendsOnEnter(enter({ nativeEvent: { isComposing: true } }), false)).toBe(false);
    expect(sendsOnEnter(enter({ keyCode: 229 }), false)).toBe(false);
  });

  it('asks the window whether it is a touch screen without a mouse', () => {
    expect(TOUCH_ONLY).toBe('(hover: none) and (pointer: coarse)');
    const before = globalThis.matchMedia;
    try {
      globalThis.matchMedia = (query) => ({ matches: query === TOUCH_ONLY });
      expect(touchOnly()).toBe(true);
      expect(sendsOnEnter(enter())).toBe(false);
      globalThis.matchMedia = () => ({ matches: false });
      expect(touchOnly()).toBe(false);
      expect(sendsOnEnter(enter())).toBe(true);
    } finally {
      globalThis.matchMedia = before;
    }
  });

  it('is the rule in every message box, and Help leaves out the keys on a touch screen', () => {
    for (const file of ['./App.jsx', './TeamBridge.jsx', './AgentPanel.jsx']) {
      const src = read(file);
      expect(src).toContain('sendsOnEnter(e)');
      expect(src).not.toMatch(/key ?=== ?'Enter' ?&& ?!e\.shiftKey/);
    }
    expect(read('./Shell.jsx')).toContain('<h3 className="help-keys-title">Keyboard</h3>');
    expect(read('./shell.css')).toContain('@media (hover:none) and (pointer:coarse){.help-keys-title,.help-keys{display:none}}');
  });
});

describe('typing starts a message, as in ChatGPT and Claude', () => {
  const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const page = { tagName: 'BODY' };
  const conversation = { tagName: 'DIV', classList: { contains: (name) => name === 'chat-scroll' } };
  const button = { tagName: 'BUTTON', classList: { contains: () => false } };

  it('sends a character typed on the page or in the conversation to the message box', () => {
    for (const k of ['h', 'H', 'å', '?', '1', '😀']) {
      expect(typesIntoMessage(key(k), page), k).toBe(true);
      expect(typesIntoMessage(key(k), conversation), k).toBe(true);
    }
    expect(typesIntoMessage(key('H', { shiftKey: true }), page)).toBe(true);
  });

  it('leaves alone keys that do something else, keys in a field or a button, and keys while a dialog is open', () => {
    for (const k of [' ', 'Enter', 'Tab', 'Escape', 'ArrowDown', 'PageUp', 'Backspace', 'Dead', 'Process', 'F5']) expect(typesIntoMessage(key(k), page), k).toBe(false);
    expect(typesIntoMessage(key('k', { ctrlKey: true }), page)).toBe(false);
    expect(typesIntoMessage(key('k', { metaKey: true }), page)).toBe(false);
    expect(typesIntoMessage(key('k', { altKey: true }), page)).toBe(false);
    expect(typesIntoMessage({ ...key('k'), isComposing: true }, page)).toBe(false);
    expect(typesIntoMessage({ ...key('k'), keyCode: 229 }, page)).toBe(false);
    expect(typesIntoMessage({ ...key('k'), defaultPrevented: true }, page)).toBe(false);
    expect(typesIntoMessage(key('k'), button)).toBe(false);
    expect(typesIntoMessage(key('k'), { tagName: 'TEXTAREA' })).toBe(false);
    expect(typesIntoMessage(key('k'), null)).toBe(false);
    expect(typesIntoMessage(key('k'), page, true)).toBe(false);
  });

  it('focuses the message box when the app opens, except on a touch screen or away from something with focus', () => {
    expect(focusesMessageOnOpen({ touch: false, active: page })).toBe(true);
    expect(focusesMessageOnOpen({ touch: false, active: null })).toBe(true);
    expect(focusesMessageOnOpen({ touch: true, active: page })).toBe(false);
    expect(focusesMessageOnOpen({ touch: false, active: button })).toBe(false);
  });

  it('is wired into the app: once for each person signed in, when the box shows with no dialog over it, and on every key', () => {
    const app = read('./App.jsx');
    expect(app).toContain("useEffect(()=>{const who=teamsView?.userId||'signed-out';if(openFocus.current===who||!composerRef.current||dialog||modalShown())return;openFocus.current=who;if(focusesMessageOnOpen({active:document.activeElement}))composerRef.current.focus();});");
    expect(app).toContain("else if(typesIntoMessage(e,document.activeElement,Boolean(dialog)||modalShown()))composerRef.current?.focus();");
    expect(app).toContain("const modalShown=()=>Boolean(document.querySelector('[aria-modal=\"true\"],dialog[open]'));");
  });
});

describe('arrow keys in a menu', () => {
  const rows = ['add', 'project file', 'new chat', 'memory'];
  it('moves down and up with wrapping, and Home and End go to the ends', () => {
    expect(nextMenuRow(rows, 'add', 'ArrowDown')).toBe('project file');
    expect(nextMenuRow(rows, 'memory', 'ArrowDown')).toBe('add');
    expect(nextMenuRow(rows, 'project file', 'ArrowUp')).toBe('add');
    expect(nextMenuRow(rows, 'add', 'ArrowUp')).toBe('memory');
    expect(nextMenuRow(rows, 'new chat', 'Home')).toBe('add');
    expect(nextMenuRow(rows, 'add', 'End')).toBe('memory');
  });
  it('starts at the first row going down and the last going up when focus is outside the rows', () => {
    expect(nextMenuRow(rows, null, 'ArrowDown')).toBe('add');
    expect(nextMenuRow(rows, null, 'ArrowUp')).toBe('memory');
  });
  it('leaves other keys and empty menus alone', () => {
    expect(nextMenuRow(rows, 'add', 'Enter')).toBe(null);
    expect(nextMenuRow(rows, 'add', 'Tab')).toBe(null);
    expect(nextMenuRow([], null, 'ArrowDown')).toBe(null);
    expect(nextMenuRow(null, null, 'ArrowDown')).toBe(null);
  });
  it('is what the + menu and the answer picker use, with focus going in on open and back to the button on Escape', () => {
    const attach = readFileSync(new URL('./Attachments.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(attach).toContain('<div className="attach-menu" role="menu" ref={menu} onKeyDown={arrows}>');
    expect(attach).toContain("useEffect(() => { if (open) menu.current?.querySelector('button')?.focus(); }, [open, files]);");
    expect(attach).toContain("if (menu.current?.contains(document.activeElement)) box.current?.querySelector('.attach-button')?.focus();");
    const picker = readFileSync(new URL('./LiveChat.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(picker).toContain("const row = nextMenuRow([...(menu.current?.querySelectorAll('button:not([disabled])') || [])], document.activeElement, e.key);");
    expect(picker).toContain("if (menu.current?.contains(document.activeElement)) box.current?.querySelector('.picker-button')?.focus();");
  });
});
