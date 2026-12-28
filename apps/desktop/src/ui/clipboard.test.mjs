import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { copyText } from './clipboard.mjs';

const browserClipboard = (fail = false) => {
  const written = [];
  return { written, writeText: async (text) => { if (fail) throw new Error("Failed to execute 'writeText' on 'Clipboard': Write permission denied."); written.push(text); } };
};

describe('copyText', () => {
  it('copies through the main process on the desktop, where the window may not write the clipboard itself', async () => {
    const sent = [];
    const clipboard = browserClipboard(true);
    expect(await copyText('https://example.test/p/1', { bridge: async (text) => { sent.push(text); return true; }, clipboard })).toBe(true);
    expect(sent).toEqual(['https://example.test/p/1']);
    expect(clipboard.written).toEqual([]);
  });

  it('says no when the main process did not copy or the bridge failed', async () => {
    expect(await copyText('x', { bridge: async () => false })).toBe(false);
    expect(await copyText('x', { bridge: async () => { throw new Error('No handler registered'); } })).toBe(false);
  });

  it('uses the browser clipboard on the web, so a refused write is not reported as copied', async () => {
    const bridge = async () => true;
    const clipboard = browserClipboard();
    expect(await copyText('@anna', { web: true, bridge, clipboard })).toBe(true);
    expect(clipboard.written).toEqual(['@anna']);
    expect(await copyText('@anna', { web: true, bridge, clipboard: browserClipboard(true) })).toBe(false);
  });

  it('says no when there is no way to copy, and copies text even when given something else', async () => {
    expect(await copyText('x', { bridge: undefined, clipboard: undefined })).toBe(false);
    const clipboard = browserClipboard();
    expect(await copyText(42, { bridge: undefined, clipboard })).toBe(true);
    expect(await copyText(undefined, { bridge: undefined, clipboard })).toBe(true);
    expect(clipboard.written).toEqual(['42', '']);
  });
});

describe('every copy button goes through copyText', () => {
  // HostingBar.jsx is Edwin's hosting area and is left to him (#201).
  const left = new Set(['clipboard.mjs', 'HostingBar.jsx']);
  const files = readdirSync(new URL('.', import.meta.url)).filter((name) => /\.(jsx|mjs)$/.test(name) && !name.includes('.test.') && !left.has(name));

  it('writes the clipboard nowhere else in the interface', () => {
    expect(files.length).toBeGreaterThan(50);
    for (const name of files) {
      const source = readFileSync(new URL(`./${name}`, import.meta.url), 'utf8');
      expect(source, name).not.toMatch(/navigator\.clipboard\??\.write|orqestra\?\.chat\?\.copy/);
    }
  });

  it('is in the interface bundle', () => {
    const build = readFileSync(new URL('../../scripts/build-ui.mjs', import.meta.url), 'utf8');
    expect(build).toContain("modules.clipboard = compile('clipboard.mjs', plain);");
    expect(build).toContain("'./clipboard.mjs': 'clipboard',");
  });
});
