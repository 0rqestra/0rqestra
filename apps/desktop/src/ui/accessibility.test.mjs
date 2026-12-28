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

  it('keeps the name of who answered and the words "Open in" at full strength while the icons beside them rest faded (WCAG 1.4.3, 1.4.11)', () => {
    const css = read('look.css');
    expect(css).toContain('.chat-panel .messages .message-live>.message-actions{margin-top:5px;gap:4px}');
    const faded = Number(/\.message-live>\.message-actions>:not\(\.message-who\):not\(\.open-as\):not\(\.message-versions\)\{opacity:([\d.]+)\}/.exec(css)?.[1]);
    expect(css).not.toMatch(/\.message-live>\.message-actions\{[^}]*opacity/);
    // The faded icons still reach 3:1 against the page in both themes (an icon is not text: 3:1 is the bar).
    const [light, dark] = token(css, 'shell-muted');
    const [lightPage, darkPage] = token(css, 'shell-bg');
    expect(contrast(blend(light, lightPage, faded), lightPage)).toBeGreaterThanOrEqual(3);
    expect(contrast(blend(dark, darkPage, faded), darkPage)).toBeGreaterThanOrEqual(3);
    // "Open in" is text: it is not faded, and the muted colour reads at 4.5:1.
    expect(contrast(light, lightPage)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(dark, darkPage)).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps "2/2" of a reply\'s versions at full strength, as text must be (axe: it was 3.5:1)', () => {
    const css = read('look.css');
    expect(css).toMatch(/\.message-live>\.message-actions>:not\(\.message-who\):not\(\.open-as\):not\(\.message-versions\)\{opacity:/);
    expect(read('LiveChat.jsx')).toContain('<span className="message-versions-count" aria-hidden="true">');
    const [light, dark] = token(css, 'shell-muted');
    const [lightPage, darkPage] = token(css, 'shell-bg');
    expect(contrast(light, lightPage)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(dark, darkPage)).toBeGreaterThanOrEqual(4.5);
  });

  it('names the rows on AI accounts by the words they show, and does not repeat a name under itself', () => {
    // axe (label-content-name-mismatch): "Claude: Not installed" as the name of a row that reads "Claude Not installed"
    // could not be found by speech input ("click Claude Not installed").
    const page = read('AddAI.jsx');
    expect(page).not.toMatch(/className="billing-row-open"[^>]*aria-label=/);
    expect(page).toContain('{t.product && t.product !== t.name && <small>{t.product}</small>}');
    expect(page).not.toContain('<small>{t.product || t.by}</small>');
  });

  it('lets the keyboard scroll a code block that is wider than the chat, with a ring while it has focus', () => {
    expect(read('Markdown.jsx')).toContain('<pre tabIndex={0}>');
    expect(read('livechat.css')).toContain('.md-code pre:focus-visible{outline:2px solid var(--shell-accent-text);outline-offset:-2px}');
  });
});

// WCAG contrast of two #rrggbb colours.
const channel = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const luminance = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => channel(parseInt(hex.slice(i, i + 2), 16))); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
// A colour drawn at an opacity over another, as the screen shows it.
const blend = (fg, bg, alpha) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(fg.slice(i, i + 2), 16) * alpha + parseInt(bg.slice(i, i + 2), 16) * (1 - alpha)).toString(16).padStart(2, '0')).join('');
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
