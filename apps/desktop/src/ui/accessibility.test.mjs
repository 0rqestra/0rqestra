import { readFileSync } from 'node:fs';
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
