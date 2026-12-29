import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { addedText, crumbs, leftOutText, librarySharing, parentOf, readDropped, sizeText } from './library-ui.mjs';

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

  it('a dropped folder with a size (macOS and Linux give it one) is left out, and the files dropped with it are still added', async () => {
    const file = (name, text) => ({ name, size: text.length, type: 'text/plain', arrayBuffer: async () => new TextEncoder().encode(text).buffer });
    const folder = { name: 'assets', size: 128, type: '', arrayBuffer: async () => { throw new DOMException('A requested file or directory could not be found.', 'NotFoundError'); } };
    const r = await readDropped([file('a.txt', 'hi'), folder, file('b.txt', 'yo')]);
    expect(r.files.map((f) => f.name)).toEqual(['a.txt', 'b.txt']);
    expect(r.skipped).toBe(1);
  });

  it('a file that cannot be read is named as that, not as a folder or as one too many', async () => {
    const file = (name, text) => ({ name, size: text.length, type: 'text/plain', arrayBuffer: async () => new TextEncoder().encode(text).buffer });
    const failing = (name, type, error) => ({ name, size: 21, type, arrayBuffer: async () => { throw new DOMException('no', error); } });
    // What Chromium on macOS throws: a folder is NotFoundError, a file without read permission NotReadableError.
    const r = await readDropped([file('a.txt', 'hi'), failing('dir', '', 'NotFoundError'), failing('locked.txt', 'text/plain', 'NotReadableError')]);
    expect(r.files.map((f) => f.name)).toEqual(['a.txt']);
    expect(r.unreadable).toEqual(['locked.txt']);
    expect(r.skipped).toBe(1);
    expect(leftOutText(r)).toBe('Could not read locked.txt, so it was not added. Check that you may open the file. 1 item was left out (folders, or more than 50 at a time).');
    expect(leftOutText({ skipped: 0, unreadable: ['a', 'b', 'c', 'd', 'e'] })).toBe('Could not read a, b, c and 2 more, so they were not added. Check that you may open the files.');
    expect(leftOutText({ skipped: 0, unreadable: [] })).toBe('');
  });
});

describe('the Files button', () => {
  it('shows only where the app can list the project\'s files: the web app has no Library, so no button that opens a dead end', () => {
    const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
    expect(app).toContain('{!general&&window.orqestra?.library&&<button className="checklist-tab" title="Workspace Library: the project\'s files"');
    expect(app).toContain("{page==='project'&&libraryOpen&&!general&&window.orqestra?.library&&<LibraryPanel");
  });
});


describe('after a change in Files', () => {
  it('reads the products again, so a new app gets its box without switching projects', () => {
    const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
    expect(read('./App.jsx')).toContain('<LibraryPanel project={project} Icon={Icon} onChanged={()=>refreshProducts(project.id,false)}');
    expect(read('./LibraryPanel.jsx')).toContain('await load(); onChanged?.(); return r;');
  });
});

describe('sharing the Library folder with every agent', () => {
  const view = (dir) => ({ direct: { dir } });
  const access = { folders: [{ id: 'f1', path: '/home/x/Project', everyoneReads: true }, { id: 'f2', path: '/home/x/Other', everyoneReads: false }] };
  it('offers the switch for the folder the Library is in, when it is one the person granted', () => {
    expect(librarySharing(view('/home/x/Project'), access)).toEqual({ folderId: 'f1', shared: true });
    expect(librarySharing(view('/home/x/other'), access)).toEqual({ folderId: 'f2', shared: false });
  });
  it("offers nothing for the app's own project folder or before anything is read", () => {
    expect(librarySharing(view('/data/projects/p1'), access)).toBeNull();
    expect(librarySharing(null, access)).toBeNull();
    expect(librarySharing(view('/home/x/Project'), null)).toBeNull();
  });
});
