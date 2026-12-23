import { describe, expect, it } from 'vitest';
import { addedText, crumbs, parentOf, readDropped, sizeText } from './library-ui.mjs';

describe('Workspace Library in the window', () => {
  it('builds the breadcrumb and the parent folder', () => {
    expect(crumbs('')).toEqual([{ name: 'Project folder', path: '' }]);
    expect(crumbs('a/b').map((c) => c.path)).toEqual(['', 'a', 'a/b']);
    expect(parentOf('a/b')).toBe('a');
    expect(parentOf('a')).toBe('');
  });
  it('writes sizes people read', () => {
    expect(sizeText(12)).toBe('12 B');
    expect(sizeText(2048)).toBe('2 kB');
    expect(sizeText(5 * 1024 * 1024)).toBe('5.0 MB');
  });
  it('says exactly which files were added and that nothing was overwritten', () => {
    expect(addedText(['logo.png'], '')).toBe('Added 1 file to the project folder: logo.png.');
    expect(addedText(['img/a.png', 'img/a (2).png'], 'img')).toBe('Added 2 files to “img”: a.png, a (2).png. One name was already taken, so a number was added; nothing was overwritten.');
    expect(addedText(['1', '2', '3', '4', '5'], '')).toMatch(/1, 2, 3 and 2 more/);
    expect(addedText([], 'x')).toBe('Nothing was added to “x”.');
  });
  it('reads dropped files and leaves out dropped folders', async () => {
    const file = (name, text) => ({ name, size: text.length, type: 'text/plain', arrayBuffer: async () => new TextEncoder().encode(text).buffer });
    const folder = { name: 'dir', size: 0, type: '', arrayBuffer: async () => new ArrayBuffer(0) };
    const r = await readDropped([file('a.txt', 'hi'), folder]);
    expect(r.files.map((f) => f.name)).toEqual(['a.txt']);
    expect(r.files[0].bytes).toBeInstanceOf(Uint8Array);
    expect(r.skipped).toBe(1);
    expect((await readDropped([file('a', 'x'), file('b', 'y')], 1)).skipped).toBe(1);
  });
});
