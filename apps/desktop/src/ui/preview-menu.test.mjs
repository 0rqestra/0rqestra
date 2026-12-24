import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { previewMenu, WIDTHS } from './preview-menu.mjs';

const ids = (items) => items.map((i) => i.id);

describe('the preview’s More menu', () => {
  it('holds the widths and the project folder for a page or a game', () => {
    const items = previewMenu({ folder: true });
    expect(ids(items)).toEqual(['width-desktop', 'width-tablet', 'width-phone', 'folder']);
    expect(items.filter((i) => i.group === 'Width').map((i) => [i.label, i.checked])).toEqual([['Desktop', true], ['Tablet', false], ['Phone', false]]);
    expect(previewMenu({ device: 'phone' }).find((i) => i.checked).width).toBe('phone');
    expect(items.at(-1)).toMatchObject({ label: 'Open project folder', icon: 'folder' });
    expect(items.at(-1).checked).toBeUndefined();
  });

  it('leaves the folder out where the window cannot open it (the web version)', () => {
    expect(ids(previewMenu({ folder: false }))).toEqual(WIDTHS.map(([w]) => `width-${w}`));
  });

  it('adds a running app’s log, browser and restart; a phone app turns instead of changing width', () => {
    const web = previewMenu({ isApp: true, kind: 'web', live: true, running: true, container: true, folder: true });
    expect(ids(web)).toEqual(['width-desktop', 'width-tablet', 'width-phone', 'log', 'browser', 'restart', 'folder']);
    expect(previewMenu({ isApp: true, kind: 'web', live: true, log: true }).find((i) => i.id === 'log').label).toBe('Hide the log');
    const phone = previewMenu({ isApp: true, kind: 'mobile-web', live: true, running: true, container: true });
    expect(ids(phone)).toEqual(['rotate', 'log', 'browser', 'restart']);
    expect(previewMenu({ isApp: true, kind: 'mobile-web', landscape: true })[0].label).toBe('Turn to portrait');
  });

  it('has nothing to start or open for an app that is stopped, and no log for an API', () => {
    expect(ids(previewMenu({ isApp: true, kind: 'desktop', frame: false }))).toEqual([]);
    expect(ids(previewMenu({ isApp: true, kind: 'desktop', frame: false, live: true }))).toEqual(['log', 'restart']);
    expect(ids(previewMenu({ isApp: true, kind: 'api', frame: false, live: true, running: true, container: true }))).toEqual(['browser', 'restart']);
  });
});

describe('the preview’s header', () => {
  const preview = readFileSync(new URL('./Preview.jsx', import.meta.url), 'utf8');
  const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');

  it('keeps Select, Reload, Fullscreen, More and Close, and moves the rest into More', () => {
    const header = preview.slice(preview.indexOf('{isApp && <KindPicker'), preview.indexOf('{hosted && <HostingBar'));
    const order = ['>Stop</button>', "'Select'", 'aria-label="Reload the preview"', 'aria-label="Fullscreen preview"', '<PreviewMore items={more}', 'aria-label="Close preview"'].map((s) => header.indexOf(s));
    expect(order.every((at, i) => at > (order[i - 1] ?? -1))).toBe(true);
    for (const gone of ['aria-label="Preview width"', 'aria-label="Open project folder"', 'aria-label="Back to the team tree"', 'aria-label="Rotate the phone"', 'title="Show what the app prints"', '>Restart</button>', 'aria-label="Open in your browser"']) expect(header).not.toContain(gone);
  });

  it('closes in one place: no tree button beside Close and no second Close preview in the project header', () => {
    expect(preview).not.toContain('title="Back to the team tree"');
    expect(preview.match(/aria-label="Close preview"/g)).toHaveLength(3);
    expect(app).not.toContain('>Close preview</button>');
    expect(app).toContain('onTree={closePreview} onClose={closePreview}');
  });

  it('is a real menu: arrow keys, Escape back to the button, radio items for the width', () => {
    expect(preview).toContain('aria-haspopup="menu" aria-expanded={open}');
    expect(preview).toContain("role={item.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={item.checked}");
    expect(preview).toContain("if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); button.current?.focus(); return; }");
    expect(preview).toContain('const next = { ArrowDown: at + 1, ArrowUp: at - 1 + all.length, Home: 0, End: all.length - 1 }[e.key];');
  });

  it('has a header bar of its own with a readable status, instead of floating over the page', () => {
    const css = readFileSync(new URL('./livechat.css', import.meta.url), 'utf8');
    expect(css).toContain('.tree-panel.preview-panel>.panel-header{position:relative;flex:none;border-bottom:1px solid var(--shell-line)}');
    expect(css).toMatch(/\.preview-panel \.tree-panel-title \.count-label\{font-size:11\.5px;/);
  });

  it('keeps the segmented style the hosting row uses', () => {
    const css = readFileSync(new URL('./livechat.css', import.meta.url), 'utf8');
    expect(css).toContain('.preview-devices{display:flex;');
    expect(readFileSync(new URL('./HostingBar.jsx', import.meta.url), 'utf8')).toContain('className="preview-devices"');
  });
});
