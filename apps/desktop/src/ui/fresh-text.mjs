// Text that has just arrived in a reply fades in, as in ChatGPT and Claude: new characters start faint and reach their
// full color within a third of a second, so a reply flows in instead of jumping. The fade is painted with the CSS Custom
// Highlight API (::highlight(md-fresh-N) in livechat.css): ranges over the text nodes React has drawn, so nothing in the
// page is changed or drawn again. Without that API, or with reduced motion, text simply appears.

export const FADE_MS = 320;
export const FADE_STEPS = 6;

// How long the text of one reply is and when each part of it arrived. What is there at the first look is not new (a
// chat that opens in the middle of a reply shows that part at once).
export function freshTracker() {
  let known = null;
  let parts = [];
  return {
    see(length, now) {
      if (known === null) known = length;
      else if (length > known) parts.push({ from: known, to: length, at: now });
      else if (length < known) parts = parts.map((p) => ({ ...p, from: Math.min(p.from, length), to: Math.min(p.to, length) })).filter((p) => p.to > p.from);
      known = length;
    },
    // The parts still fading, each with its step: 0 just arrived, FADE_STEPS - 1 nearly done.
    steps(now) {
      parts = parts.filter((p) => now - p.at < FADE_MS);
      return parts.map((p) => ({ from: p.from, to: p.to, step: Math.min(FADE_STEPS - 1, Math.floor(((now - p.at) / FADE_MS) * FADE_STEPS)) }));
    },
    get fading() { return parts.length > 0; },
  };
}

// Where an offset in the whole text falls, given the text nodes from the end backwards as { length, start }.
export function locate(tail, offset) {
  for (let i = 0; i < tail.length; i++) if (offset >= tail[i].start) return { index: i, offset: Math.min(offset - tail[i].start, tail[i].length) };
  return null;
}

const g = globalThis;
const supported = () => typeof g.CSS?.highlights?.set === 'function' && typeof g.Highlight === 'function';
const watched = new Map();
let marks = null;
let frame = 0;

function paint(el, steps) {
  if (!steps.length) return;
  const earliest = Math.min(...steps.map((s) => s.from));
  const walker = g.document.createTreeWalker(el, g.NodeFilter.SHOW_TEXT);
  const nodes = [];
  const tail = [];
  let end = el.textContent.length;
  for (let n = walker.lastChild(); n; n = walker.previousNode()) {
    const start = end - n.data.length;
    nodes.push(n);
    tail.push({ length: n.data.length, start });
    end = start;
    if (start <= earliest) break;
  }
  for (const s of steps) {
    const a = locate(tail, s.from);
    const b = locate(tail, s.to);
    if (!a || !b) continue;
    const range = new g.Range();
    range.setStart(nodes[a.index], a.offset);
    range.setEnd(nodes[b.index], b.offset);
    marks[s.step].add(range);
  }
}

function tick(now) {
  marks.forEach((m) => m.clear());
  for (const [el, w] of watched) {
    if (!el.isConnected || (w.ending && !w.tracker.fading)) { watched.delete(el); continue; }
    if (!w.ending) w.tracker.see(el.textContent.length, now);
    paint(el, w.tracker.steps(now));
  }
  frame = watched.size ? g.requestAnimationFrame(tick) : 0;
}

// Fades in what is added to el's text until the returned function is called; what is still fading then finishes.
export function watchFresh(el) {
  if (!supported() || !el) return () => {};
  if (!marks) marks = Array.from({ length: FADE_STEPS }, (_, i) => { const h = new g.Highlight(); g.CSS.highlights.set(`md-fresh-${i}`, h); return h; });
  const w = { tracker: freshTracker(), ending: false };
  watched.set(el, w);
  if (!frame) frame = g.requestAnimationFrame(tick);
  return () => { w.ending = true; };
}
