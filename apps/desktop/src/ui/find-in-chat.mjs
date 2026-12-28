// Find in this chat (Ctrl+F, Cmd+F on a Mac) in the desktop app, whose window has no find bar of its own; a browser keeps
// its own. The conversation is searched as it reads: across bold text or a link inside a sentence, but never from one
// paragraph into the next, and never in a box you type in, on a button or in what is hidden (a closed section).

export const MAX_MATCHES = 1000;
const SKIP = 'textarea,input,select,button,script,style,[aria-hidden="true"],.find-bar';
const BLOCK = 'p,li,td,th,h1,h2,h3,h4,h5,h6,pre,blockquote,div,dd,dt,summary,figcaption';

export function isFindShortcut(e) {
  return Boolean((e?.ctrlKey || e?.metaKey) && !e.shiftKey && !e.altKey && String(e.key || '').toLowerCase() === 'f');
}

// Lower case and plain spaces, one character at a time, so that every position in the folded text is the same position
// in the page's text. A soft line break or a no-break space in the page matches a space you type.
const fold = (s) => [...String(s ?? '')].map((c) => {
  if (/\s/.test(c)) return ' ';
  const low = c.toLowerCase();
  return low.length === c.length ? low : c;
}).join('');

// Where the query occurs in pieces of text ({ text, block } in reading order: the pieces of one block read as one text),
// as [[piece, offset], [piece, offset]] for the start and the end of each match. Case is ignored; at most max matches,
// so a one-letter search in a long chat stays quick.
export function matchSpans(pieces, query, max = MAX_MATCHES) {
  const q = fold(query);
  if (!q.trim() || !pieces?.length) return [];
  const at = [];
  let text = '';
  pieces.forEach((piece, i) => {
    // A new paragraph, list item or cell: a break that no query can cross.
    if (i && piece.block !== pieces[i - 1].block) text += '\u0000';
    at.push(text.length);
    text += piece.text;
  });
  // The piece a position is in: a start is in the piece it begins (the next one, at a border), an end in the piece it closes.
  const place = (pos, end) => {
    let lo = 0;
    let hi = at.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (end ? at[mid] < pos : at[mid] <= pos) lo = mid; else hi = mid - 1;
    }
    return [lo, pos - at[lo]];
  };
  const hay = fold(text);
  const out = [];
  for (let i = hay.indexOf(q); i >= 0 && out.length < max; i = hay.indexOf(q, i + q.length)) out.push([place(i, false), place(i + q.length, true)]);
  return out;
}

// The page's side: the text under root that a person can see, and each match as a start and an end { node, offset }
// (for a Range).
export function findMatches(root, query, max = MAX_MATCHES) {
  if (!root?.ownerDocument || !fold(query).trim()) return [];
  const seen = new Map();
  const shown = (el) => {
    if (!seen.has(el)) seen.set(el, !el.closest(SKIP) && (typeof el.checkVisibility !== 'function' || el.checkVisibility()));
    return seen.get(el);
  };
  const walker = root.ownerDocument.createTreeWalker(root, 4, { acceptNode: (n) => (n.nodeValue && n.parentElement && shown(n.parentElement) ? 1 : 2) });
  const nodes = [];
  const pieces = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    nodes.push(n);
    pieces.push({ text: n.nodeValue, block: n.parentElement.closest(BLOCK) });
  }
  return matchSpans(pieces, query, max).map(([[a, x], [b, y]]) => [{ node: nodes[a], offset: x }, { node: nodes[b], offset: y }]);
}

// The match after (or before) the current one, round the ends; from none, the first (or the last).
export function nextMatch(at, count, back = false) {
  if (!count) return -1;
  return ((at < 0 ? (back ? 0 : -1) : at) + (back ? -1 : 1) + count) % count;
}
