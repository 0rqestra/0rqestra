import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// Things that ease in. The decisions are tested in chats.test.mjs (messagesEnter) and work-pulse.test.mjs
// (decorationMoves); this checks they are used, from the source, as the window is not rendered here.
const read = (file) => readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
const app = read('App.jsx');
const shell = read('shell.css');
const base = read('app.css');

describe('things easing in', () => {
  it('eases new messages in from code, only when decoration may move', () => {
    expect(app).toContain('<div className="messages" ref={messagesList}>');
    expect(app).toContain("messagesEnter({sameChat:seen.key===chatKey,lastChanged:seen.last!==last,fresh:items.length})&&decorationMoves(document.documentElement.getAttribute('data-motion'),");
  });

  it('opens every menu, dialog and backdrop the same way', () => {
    expect(shell).toContain('.chats-menu-list,.fr-menu-list{animation:shell-drop .16s ease-out;transform-origin:top right}');
    expect(shell).toContain('.open-as-menu,.share-items{animation:shell-drop .16s ease-out;transform-origin:top left}');
    expect(shell).toContain('.fr-dialog,.apply-dialog,.workspace-search[open]{animation:shell-pop .18s ease-out}');
    expect(shell).toContain('.modal-scrim,.fr-scrim,.apply-backdrop,.workspace-search::backdrop{animation:shell-fade .16s ease-out both}');
    expect(base).toMatch(/\.modal\{[^}]*animation:shell-pop \.18s ease-out/);
  });

  it('still stops every CSS animation with Motion off or reduced motion', () => {
    expect(base).toContain(':root[data-motion=off] *:not(.work-anim)');
    expect(base).toContain('@media(prefers-reduced-motion:reduce)');
  });
});
