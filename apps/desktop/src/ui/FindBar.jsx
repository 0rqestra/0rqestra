import React, { useEffect, useRef, useState } from 'react';
import { findMatches, isFindShortcut, MAX_MATCHES, nextMatch } from './find-in-chat.mjs';

// Find in this chat, as in the ChatGPT and Claude desktop apps: Ctrl+F (Cmd+F) opens a small bar over the conversation,
// onOpenChange tells App, which then draws the whole chat (a long one shows its newest messages only, chats.mjs),
// Enter and Shift+Enter go to the next and the previous match, and Escape closes it and gives focus back. The matches are
// drawn with the CSS Highlight API, so the conversation's own text is never changed. The desktop app only (App.jsx): a
// browser has a find bar of its own.
const ALL = 'orq-find';
const ACTIVE = 'orq-find-active';
const canPaint = () => typeof CSS !== 'undefined' && Boolean(CSS.highlights) && typeof Highlight === 'function';
const unpaint = () => { if (canPaint()) { CSS.highlights.delete(ALL); CSS.highlights.delete(ACTIVE); } };
const Glyph = ({ d }) => <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d}/></svg>;

// Bring a match into view: sideways inside a wide code block, then up or down to the middle of the conversation, unless
// it is already in view (clear of the bar at the top).
function reveal(range, root) {
  const side = range.startContainer.parentElement?.closest('pre');
  if (side) {
    const r = range.getBoundingClientRect();
    const b = side.getBoundingClientRect();
    if (r.left < b.left || r.right > b.right) side.scrollLeft += r.left - b.left - b.width / 3;
  }
  const r = range.getBoundingClientRect();
  const b = root.getBoundingClientRect();
  if (r.top < b.top + 56 || r.bottom > b.bottom - 24) root.scrollTop += r.top - b.top - b.height / 2;
}

export function FindBar({ root, onOpenChange }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState({ count: 0, at: -1 });
  const input = useRef(null);
  const ranges = useRef([]);
  const at = useRef(-1);
  const back = useRef(null);

  const show = (i, scroll) => {
    const list = ranges.current;
    at.current = i;
    if (canPaint()) {
      if (list.length) CSS.highlights.set(ALL, new Highlight(...list)); else CSS.highlights.delete(ALL);
      if (list[i]) CSS.highlights.set(ACTIVE, new Highlight(list[i])); else CSS.highlights.delete(ACTIVE);
    }
    if (scroll && list[i] && root?.current) reveal(list[i], root.current);
    setFound({ count: list.length, at: i });
  };
  const search = (q, keep, scroll) => {
    const el = root?.current;
    const doc = el?.ownerDocument;
    ranges.current = el ? findMatches(el, q).map(([s, e]) => { const r = doc.createRange(); r.setStart(s.node, s.offset); r.setEnd(e.node, e.offset); return r; }) : [];
    show(ranges.current.length ? Math.min(Math.max(keep, 0), ranges.current.length - 1) : -1, scroll);
  };
  const step = (backwards) => { if (ranges.current.length) show(nextMatch(at.current, ranges.current.length, backwards), true); };
  const close = () => {
    setOpen(false);
    onOpenChange?.(false);
    ranges.current = [];
    at.current = -1;
    unpaint();
    const to = back.current;
    back.current = null;
    if (to?.isConnected) to.focus();
  };

  useEffect(() => {
    const onKey = (e) => {
      // Not over a dialog: Ctrl+F there is the dialog's own business.
      if (!isFindShortcut(e) || !root?.current || document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      if (!input.current) { back.current = document.activeElement; onOpenChange?.(true); }
      setOpen(true);
      requestAnimationFrame(() => { input.current?.focus(); input.current?.select(); });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [root, onOpenChange]);
  // A new word searches again from the first match, once the typing stops for a moment.
  useEffect(() => {
    if (!open) return undefined;
    const t = setTimeout(() => search(query, 0, true), 120);
    return () => clearTimeout(t);
  }, [open, query]);
  // A reply that streams in, or another chat opened, while the bar is open is searched too; the screen does not jump.
  useEffect(() => {
    const el = root?.current;
    if (!open || !el || typeof MutationObserver !== 'function') return undefined;
    let t = null;
    const watch = new MutationObserver(() => { clearTimeout(t); t = setTimeout(() => search(query, at.current, false), 300); });
    watch.observe(el, { childList: true, subtree: true, characterData: true });
    return () => { clearTimeout(t); watch.disconnect(); };
  }, [open, query, root]);
  // Gone with the chat (the tree alone, another page): nothing stays marked, and App stops drawing every message for it.
  useEffect(() => () => { unpaint(); onOpenChange?.(false); }, []);

  if (!open) return null;
  const words = query.trim();
  const total = found.count >= MAX_MATCHES ? `${MAX_MATCHES}+` : String(found.count);
  return (
    <div className="find-bar" role="search" aria-label="Find in this chat">
      <input ref={input} className="find-input" value={query} placeholder="Find in this chat" aria-label="Find in this chat" spellCheck={false}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey); }
          else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
        }}/>
      <span className="find-count" aria-live="polite">{words ? (found.count ? `${found.at + 1} of ${total}` : 'No results') : ''}</span>
      <button type="button" className="find-button" aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={!found.count} onClick={() => step(true)}><Glyph d="m6 15 6-6 6 6"/></button>
      <button type="button" className="find-button" aria-label="Next match" title="Next match (Enter)" disabled={!found.count} onClick={() => step(false)}><Glyph d="m6 9 6 6 6-6"/></button>
      <button type="button" className="find-button" aria-label="Close find" title="Close (Esc)" onClick={close}><Glyph d="M6 6l12 12M18 6 6 18"/></button>
    </div>
  );
}
