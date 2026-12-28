import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { appShortcut, HELP_SHORTCUTS, shortcutLabel } from './shortcuts.mjs';

const key = (k, extra = {}) => ({ key: k, ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, ...extra });

describe('Ctrl+/ shows the keyboard shortcuts, as in ChatGPT', () => {
  it('is Ctrl+/ (Cmd+/ on a Mac), also where / needs Shift, as on a Swedish keyboard', () => {
    expect(appShortcut(key('/'))).toBe('help');
    expect(appShortcut(key('/', { shiftKey: true }))).toBe('help');
    expect(appShortcut(key('/', { ctrlKey: false, metaKey: true }))).toBe('help');
    expect(appShortcut(key('/', { ctrlKey: false }))).toBeNull();
    expect(appShortcut(key('/', { altKey: true }))).toBeNull();
    expect(shortcutLabel('help', false)).toBe('Ctrl+/');
    expect(shortcutLabel('help', true)).toBe('⌘/');
  });
  it('is listed in Help and in search, and opens or closes Help', () => {
    expect(HELP_SHORTCUTS.map(([name]) => name)).toContain('help');
    const app = fs.readFileSync(new URL('./App.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(app).toContain("else if(shortcut==='help')setShellDialog(d=>d?.kind==='help'?null:{kind:'help'});");
    expect(app).toContain("{id:'help',label:'Help and keyboard shortcuts',icon:'info',words:'keys',keys:shortcutLabel('help')}");
  });
});
