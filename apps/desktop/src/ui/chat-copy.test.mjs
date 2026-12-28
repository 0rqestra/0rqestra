import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { lastAnswer, lastCodeBlock } from './chat-copy.mjs';
import { appShortcut, helpShortcuts, HELP_SHORTCUTS, shortcutLabel } from './shortcuts.mjs';

const key = (k, extra = {}) => ({ key: k, ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, ...extra });
const said = (text) => ({ id: `u${text.length}`, kind: 'user', text });
const answer = (text, extra = {}) => ({ id: `a${text.length}`, kind: 'assistant', status: 'done', text, ...extra });
const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const shell = readFileSync(new URL('./Shell.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const build = readFileSync(new URL('../../scripts/build-ui.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('copying the last answer and the last code block (as in ChatGPT)', () => {
  it('reads Ctrl+Shift+C, Ctrl+Shift+; and Shift+Esc, also with Cmd and on a Swedish keyboard', () => {
    expect(appShortcut(key('C', { shiftKey: true }))).toBe('copyAnswer');
    expect(appShortcut(key('c', { shiftKey: true, ctrlKey: false, metaKey: true }))).toBe('copyAnswer');
    // Ctrl+C stays the system's copy.
    expect(appShortcut(key('c'))).toBeNull();
    expect(appShortcut(key('C', { shiftKey: true, altKey: true }))).toBeNull();
    // On a US keyboard Shift turns ; into :, on a Swedish one ; is Shift+, already.
    expect(appShortcut(key(':', { shiftKey: true }))).toBe('copyCode');
    expect(appShortcut(key(';', { shiftKey: true }))).toBe('copyCode');
    expect(appShortcut(key(';'))).toBeNull();
    expect(appShortcut({ key: 'Escape', shiftKey: true, ctrlKey: false, metaKey: false, altKey: false })).toBe('focusInput');
    expect(appShortcut({ key: 'Escape', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false })).toBeNull();
    expect(appShortcut({ key: 'Escape', shiftKey: true, ctrlKey: true, metaKey: false, altKey: false })).toBeNull();
    expect(shortcutLabel('copyAnswer', false)).toBe('Ctrl+Shift+C');
    expect(shortcutLabel('copyCode', true)).toBe('⌘Shift;');
    expect(shortcutLabel('focusInput', false)).toBe('Shift+Esc');
  });

  it('copies the last answer as its Copy button does, past one still being written or one that failed', () => {
    const chat = [said('Hi'), answer('First **answer**.'), said('More'), answer('Second answer.'), said('Again'),
      { id: 'f', kind: 'assistant', status: 'failed', text: 'Orqestra AI could not answer.' },
      { id: 's', kind: 'assistant', status: 'streaming', text: 'Being writ' }];
    expect(lastAnswer(chat)).toBe('Second answer.');
    // A stopped answer keeps what it had written, and that can be copied.
    expect(lastAnswer([...chat, answer('Half an ans', { status: 'stopped' })])).toBe('Half an ans');
    expect(lastAnswer([said('Hi')])).toBe('');
    expect(lastAnswer(undefined)).toBe('');
    // Team work and other cards are not answers.
    expect(lastAnswer([answer('Real one.'), { id: 't', kind: 'team', text: 'Run log' }])).toBe('Real one.');
  });

  it('copies the last code block of the newest answer that has one, also in a list, and not a chart', () => {
    const one = answer('Do this:\n\n```js\nconst a = 1;\n```\n\nThen this:\n\n```bash\nnpm test\n```\n');
    const listed = answer('Steps:\n\n1. Install\n\n   ```bash\n   npm i\n   ```\n');
    const chart = answer('Here is a chart:\n\n```chart\n{"type":"bar"}\n```\n');
    expect(lastCodeBlock([said('a'), one])).toBe('npm test');
    expect(lastCodeBlock([said('a'), one, said('b'), listed])).toBe('npm i');
    // An answer without code: the code block before it is still the last one in the chat.
    expect(lastCodeBlock([said('a'), one, said('b'), answer('No code here.'), said('c'), chart])).toBe('npm test');
    expect(lastCodeBlock([said('a'), answer('No code.')])).toBe('');
    expect(lastCodeBlock([answer('```\n\n```')])).toBe('');
  });

  it('runs from the app, says what it did and lists the keys in Help (Find in this chat only on the desktop)', () => {
    expect(app).toContain("else if(shortcut==='copyAnswer')copyLast(lastAnswer(project.messages),'answer');else if(shortcut==='copyCode')copyLast(lastCodeBlock(project.messages),'code block');");
    expect(app).toContain("else if(shortcut==='focusInput'){if(!dialog&&!modalShown())composerRef.current?.focus();}");
    expect(app).toContain("void copyText(text).then(ok=>setToast(ok?`Copied the last ${what}.`:`The last ${what} could not be copied.`));");
    expect(app).toContain('setToast(`This chat has no ${what} to copy yet.`)');
    expect(build).toContain("modules.chatCopy = compile('chat-copy.mjs', plain);");
    expect(build).toContain("'./chat-copy.mjs': 'chatCopy',");
    expect(shell).toContain('{helpShortcuts().map(([name, what]) =>');
    const names = HELP_SHORTCUTS.map(([name]) => name);
    for (const name of ['find', 'focusInput', 'copyAnswer', 'copyCode']) expect(names).toContain(name);
    expect(helpShortcuts(true).map(([name]) => name)).not.toContain('find');
    expect(helpShortcuts(false).map(([name]) => name)).toContain('find');
  });
});
