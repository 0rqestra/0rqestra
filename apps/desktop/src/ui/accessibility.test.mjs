import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// What axe-core (WCAG 2.2 AA and best practice) found in the web app, kept fixed. Each check reads the source, as the
// interface's other layout tests do; the rendered pages were checked with axe itself.
const read = (name) => readFileSync(new URL(`./${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

// The width and height that the last rule for exactly this selector gives.
function lastSize(css, selector) {
  let size = null;
  for (const [, selectors, body] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selectors.split(',').map((s) => s.trim()).includes(selector)) continue;
    const width = body.match(/(?:^|;)\s*width:\s*(\d+)px/);
    const height = body.match(/(?:^|;)\s*height:\s*(\d+)px/);
    if (width && height) size = { width: Number(width[1]), height: Number(height[1]) };
  }
  return size;
}

describe('accessibility', () => {
  it('names the Who answers button with what it shows, so "click Auto" finds it (WCAG 2.5.3)', () => {
    const chat = read('LiveChat.jsx');
    expect(chat).toContain('aria-label={`Who answers: ${label}`}');
    expect(chat).toContain('<span>{label}</span>');
    expect(chat).not.toContain(": 'Who answers'}");
  });

  it('makes the two buttons beside Projects at least 24 px, side by side (WCAG 2.5.8)', () => {
    // look.css loads after app.css, whose rule for every section heading is 23 px.
    expect(lastSize(read('app.css'), '.nav-section-heading .icon-button')).toEqual({ width: 23, height: 23 });
    const size = lastSize(read('look.css'), '.nav-projects-heading .icon-button');
    expect(size.width).toBeGreaterThanOrEqual(24);
    expect(size.height).toBeGreaterThanOrEqual(24);
  });

  it('gives Settings and Help a heading row that is not a second banner for the page', () => {
    const shell = read('Shell.jsx');
    expect(shell).not.toMatch(/<header\b/);
    expect(shell.match(/<div className="settings-head">/g)).toHaveLength(2);
    // The window's own title bar stays the page's one banner.
    expect(read('App.jsx')).toContain('<header className="titlebar">');
  });

  it('lets the keyboard scroll the conversation where the browser does not by itself', () => {
    expect(read('App.jsx')).toContain('<div className="chat-scroll" ref={chatScroll} onScroll={onChatScroll} tabIndex={0} role="region" aria-label="Conversation">');
    // A ring only from the keyboard, drawn inside the edge so the panel does not clip it.
    expect(read('look.css')).toMatch(/\.chat-scroll:focus-visible\{outline:2px solid [^;]+;outline-offset:-2px\}/);
  });

  it('keeps the name of who answered at full strength while the buttons beside it rest faded (WCAG 1.4.3)', () => {
    const css = read('look.css');
    expect(css).toContain('.chat-panel .messages .message-live>.message-actions{margin-top:5px;gap:4px}');
    expect(css).toContain('.chat-panel .messages .message-live>.message-actions>:not(.message-who){opacity:.68}');
    expect(css).not.toMatch(/\.message-live>\.message-actions\{[^}]*opacity/);
  });
});

// WCAG contrast of two #rrggbb colours.
const channel = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const luminance = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => channel(parseInt(hex.slice(i, i + 2), 16))); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
// A colour variable's [light, dark] from shell.css.
const token = (css, name) => css.match(new RegExp(`--${name}:light-dark\\((#[0-9a-f]{6}),(#[0-9a-f]{6})\\)`)).slice(1);
// The dark theme's surfaces as the web app draws them (look.css, orqestra.se's colours): the page and a dialog.
const DARK_PAGE = '#141414';
const DARK_DIALOG = '#1c1c1c';

describe('the accent in the dark theme', () => {
  const shell = read('shell.css');

  it('fills buttons, badges and avatars with a violet that white text reads on (4.5:1)', () => {
    for (const name of ['shell-accent', 'orq-accent']) {
      for (const fill of token(shell, name)) expect(contrast('#ffffff', fill), `${name} ${fill}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('writes accent text and draws focus rings in a lighter violet that reads on the page and in dialogs', () => {
    for (const name of ['shell-accent-text', 'orq-accent-text']) {
      const [light, dark] = token(shell, name);
      expect(contrast(light, '#ffffff')).toBeGreaterThanOrEqual(4.5);
      expect(contrast(dark, DARK_PAGE)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(dark, DARK_DIALOG)).toBeGreaterThanOrEqual(4.5);
    }
    // The light theme looks as before: there the text accent is the accent itself.
    expect(token(shell, 'shell-accent-text')[0]).toBe(token(shell, 'shell-accent')[0]);
    expect(token(shell, 'orq-accent-text')[0]).toBe(token(shell, 'orq-accent')[0]);
  });

  it('uses the text accent wherever the accent is text or a focus ring', () => {
    const sheets = readdirSync(new URL('.', import.meta.url)).filter((name) => name.endsWith('.css'));
    expect(sheets.length).toBeGreaterThan(5);
    for (const name of sheets) {
      const css = read(name);
      expect(css, name).not.toMatch(/(?<=[;{])color:var\(--(orq|shell)-accent[,)]/);
      expect(css, name).not.toMatch(/outline:2px (solid|dashed) var\(--(orq|shell)-accent\)/);
    }
  });

  it('writes a refused GitHub step in red, as the other errors are (it fell back to violet)', () => {
    expect(read('livechat.css')).toContain('.github-repo-error{margin:0;color:light-dark(#9b2c2c,#f2a8a8);');
    expect(read('tree.css')).toContain('.pt-gh.is-refused .pt-line{color:light-dark(#9b2c2c,#f2a8a8)');
  });

  it("gives the tree's Lead badge a fill that white text reads on, in both themes", () => {
    expect(read('look.css')).toMatch(/\.orch-lead-badge\{[^}]*background:var\(--shell-accent\);color:var\(--shell-on-accent\)\}/);
  });

  it('writes "Optional" beside a field large and light enough to read', () => {
    const rule = read('app.css').match(/\.optional\{[^}]*\}/)[0];
    expect(Number(rule.match(/font-size:([\d.]+)px/)[1])).toBeGreaterThanOrEqual(10);
    const [, light, dark] = rule.match(/color:light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\)/);
    expect(contrast(light, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(dark, DARK_DIALOG)).toBeGreaterThanOrEqual(4.5);
  });
});
