// Files dropped anywhere in the window (window-drop.mjs), with a window that runs capture listeners first and bubble
// listeners after, as a browser does. `inner` stands for a part of the page that handles the event itself.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { hasFiles, watchWindowDrop } from './window-drop.mjs';

function fakeWindow() {
  const listeners = [];
  return {
    addEventListener: (type, listener, capture) => listeners.push({ type, listener, capture: Boolean(capture) }),
    removeEventListener: (type, listener, capture) => {
      const i = listeners.findIndex((l) => l.type === type && l.listener === listener && l.capture === Boolean(capture));
      if (i >= 0) listeners.splice(i, 1);
    },
    count: () => listeners.length,
    fire(type, { files = ['a.txt'], types = ['Files'], zone = false, inner } = {}) {
      let stopped = false;
      const event = {
        type, defaultPrevented: false,
        target: { closest: (selector) => (zone && selector === '[data-drop-zone]' ? {} : null) },
        dataTransfer: { types, files, dropEffect: 'unset' },
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { stopped = true; },
      };
      for (const l of listeners.filter((l) => l.type === type && l.capture)) l.listener(event);
      inner?.(event);
      if (!stopped) for (const l of listeners.filter((l) => l.type === type && !l.capture)) l.listener(event);
      return event;
    },
  };
}

function setup({ accepts = true } = {}) {
  const win = fakeWindow();
  const state = { accepts, dropped: [], hints: [] };
  const stop = watchWindowDrop(win, { accepts: () => state.accepts, onFiles: (files) => state.dropped.push(files), onActive: (on) => state.hints.push(on) });
  return { win, state, stop };
}

describe('files dropped anywhere in the window', () => {
  it('knows a drag that carries files from one that does not', () => {
    expect(hasFiles({ dataTransfer: { types: ['Files'] } })).toBe(true);
    expect(hasFiles({ dataTransfer: { types: ['text/plain', 'text/uri-list'] } })).toBe(false);
    expect(hasFiles({})).toBe(false);
  });

  it('takes files dropped outside the chat panel and gives them to the message box', () => {
    const { win, state } = setup();
    win.fire('dragenter');
    const over = win.fire('dragover');
    expect(over.defaultPrevented).toBe(true);
    expect(over.dataTransfer.dropEffect).toBe('copy');
    expect(state.hints).toEqual([true]);
    const drop = win.fire('drop', { files: ['notes.txt', 'photo.png'] });
    expect(drop.defaultPrevented).toBe(true);
    expect(state.dropped).toEqual([['notes.txt', 'photo.png']]);
    expect(state.hints).toEqual([true, false]);
  });

  it('refuses the drop when the message box is not shown, so the browser does not open the file', () => {
    const { win, state } = setup({ accepts: false });
    win.fire('dragenter');
    const over = win.fire('dragover');
    expect(over.defaultPrevented).toBe(true);
    expect(over.dataTransfer.dropEffect).toBe('none');
    const drop = win.fire('drop');
    expect(drop.defaultPrevented).toBe(true);
    expect(state.dropped).toEqual([]);
    expect(state.hints).toEqual([]);
  });

  it('leaves a part with its own drop alone, and hides the chat hint over it', () => {
    const { win, state } = setup();
    win.fire('dragenter');
    win.fire('dragover');
    const own = (e) => { e.preventDefault(); e.stopPropagation(); };
    const over = win.fire('dragover', { zone: true, inner: own });
    expect(over.dataTransfer.dropEffect).toBe('unset');
    expect(state.hints).toEqual([true, false]);
    win.fire('drop', { zone: true, inner: own });
    expect(state.dropped).toEqual([]);
    // The drop was taken in the drawer: the hint does not come back by itself.
    expect(state.hints).toEqual([true, false]);
  });

  it('ignores drags of text and links, and the hint goes when the drag leaves the window', () => {
    const { win, state } = setup();
    const text = win.fire('dragover', { types: ['text/plain'] });
    expect(text.defaultPrevented).toBe(false);
    win.fire('dragenter');
    win.fire('dragenter');
    win.fire('dragover');
    win.fire('dragleave');
    expect(state.hints).toEqual([true]);
    win.fire('dragleave');
    expect(state.hints).toEqual([true, false]);
  });

  it('removes every listener when it stops', () => {
    const { win, stop } = setup();
    expect(win.count()).toBe(6);
    stop();
    expect(win.count()).toBe(0);
  });

  it('is wired into the app: the chat panel drops through the window, and the Files drawer keeps its own drop', () => {
    const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const app = read('./App.jsx');
    expect(app).toContain("import {watchWindowDrop} from './window-drop.mjs';");
    expect(app).toContain("useEffect(()=>watchWindowDrop(window,{accepts:()=>Boolean(document.querySelector('.composer textarea'))&&!modalShown(),onFiles:files=>void dropRef.current(files),onActive:setDropping}),[]);");
    expect(app).toContain('const dropRef=useRef(addFiles);dropRef.current=addFiles;');
    expect(app).not.toContain('onDrop={e=>{setDropping(false);');
    expect(app).toContain('<strong>Drop files to add them to the chat</strong>');
    expect(app.match(/async function addFiles\(/g)).toHaveLength(1);
    expect(read('./LibraryPanel.jsx')).toContain('data-drop-zone');
    const build = read('../../scripts/build-ui.mjs');
    expect(build).toContain("modules.windowDrop = compile('window-drop.mjs', plain);");
    expect(build).toContain("'./window-drop.mjs': 'windowDrop'");
  });
});
