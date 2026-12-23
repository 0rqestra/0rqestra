// Markdown in the chat, like Claude's own chat: headings, lists, quotes, tables, code blocks and inline
// formatting. This turns text into plain data (blocks and inline parts); Markdown.jsx draws them with
// React. Nothing here produces HTML, so nothing a model writes can become markup or script in the app.

const FENCE = /^(\s{0,3})(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const BULLET = /^(\s*)[-*+]\s+(.*)$/;
const ORDERED = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
// A task in a list, as on GitHub: "- [ ] to do" or "- [x] done".
const TASK = /^\[([ xX])\]\s+/;
// A colored box for a note, tip or warning: GitHub's "> [!TIP]" (a title may follow, as in Obsidian), or a quote that
// starts with a bold label such as "> **Note:**" (English or Swedish).
const ALERT = /^\[!(note|tip|important|warning|caution)\]\s*(.*)$/i;
const LABEL = /^\*\*(note|tip|tips|important|warning|caution|obs|observera|viktigt|varning)[.:!]?\*\*/i;
const LABEL_KIND = { note: 'note', obs: 'note', observera: 'note', tip: 'tip', tips: 'tip', important: 'important', viktigt: 'important', warning: 'warning', varning: 'warning', caution: 'caution' };
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

// Each column's alignment from the separator row: :--- left, :---: center, ---: right, --- not set.
function alignments(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((c) => {
    const t = c.trim();
    return t.startsWith(':') && t.endsWith(':') ? 'center' : t.endsWith(':') ? 'right' : t.startsWith(':') ? 'left' : null;
  });
}

// A cell's text without its formatting, and whether it is a number (1,200 · 42% · $3.50 · −7 · 12 kr · 3.4×). A
// column of numbers is right-aligned with even digits, as in a spreadsheet, unless the table says otherwise. The first
// column names the rows (years, ids), so it stays on the left.
const textOf = (parts) => (parts || []).map((p) => (typeof p.v === 'string' ? p.v : p.c ? textOf(p.c) : '')).join('');
const NUMERIC = /^[-+−]?[$€£]?\s?\d[\d\s,.'’]*(?:\.\d+)?\s?(?:%|‰|kr|sek|usd|eur|ms|s|min|h|kb|mb|gb|tb|x|×|k|m|bn)?$/i;
const EMPTY_CELL = /^(?:|-|–|—|n\/a)$/i;
export function numericColumns(rows, count) {
  return Array.from({ length: count }, (_, k) => {
    const values = rows.map((r) => textOf(r[k]).trim()).filter((t) => !EMPTY_CELL.test(t));
    return values.length > 0 && values.every((t) => NUMERIC.test(t));
  });
}

function cells(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => inlineOf(c.trim().replace(/\\\|/g, '|')));
}

// Notes for the writers, not the reader: HTML comments (the values they wrap stay) and blocks marked for the
// Markdown version only. An unclosed comment (a reply still being written) hides the rest until it closes.
// Code blocks keep theirs.
export function stripNotes(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n').split(/(^```[^\n]*\n[\s\S]*?^```[^\n]*$)/m).map((part, i) => (i % 2 ? part : part
    .replace(/<!--\s*(endast|only)[-_ ]md\s*-->[\s\S]*?<!--\s*\/\s*(endast|only)[-_ ]md\s*-->/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!--[\s\S]*$/, '')
    .replace(/[ \t]+\n/g, '\n'))).join('');
}

export function parseBlocks(text, nested = false) {
  const lines = (nested ? String(text ?? '') : stripNotes(text)).replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let i = 0;
  const paragraph = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ type: 'paragraph', inline: inlineOf(paragraph.join('\n')) });
    paragraph.length = 0;
  };
  while (i < lines.length) {
    const line = lines[i];
    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const marker = fence[2];
      const body = [];
      i += 1;
      // An unclosed fence (a reply still being written) runs to the end.
      while (i < lines.length && !(lines[i].trim().startsWith(marker[0].repeat(marker.length)) && lines[i].trim().replace(/[`~]/g, '') === '')) body.push(lines[i++]);
      const closed = i < lines.length;
      if (closed) i += 1;
      blocks.push({ type: 'code', lang: fence[3] || '', text: body.join('\n'), closed });
      continue;
    }
    const math = mathBlockAt(lines, i);
    if (math) {
      flush();
      blocks.push(math.block);
      i = math.next;
      continue;
    }
    if (!line.trim()) { flush(); i += 1; continue; }
    const heading = HEADING.exec(line);
    if (heading) { flush(); blocks.push({ type: 'heading', level: heading[1].length, inline: inlineOf(heading[2]) }); i += 1; continue; }
    if (RULE.test(line) && !paragraph.length) { blocks.push({ type: 'rule' }); i += 1; continue; }
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      flush();
      const head = cells(line);
      const set = alignments(lines[i + 1]);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
      const numeric = numericColumns(rows, head.length);
      blocks.push({ type: 'table', head, rows, align: head.map((_, k) => set[k] || (numeric[k] && k > 0 ? 'right' : null)), numeric });
      continue;
    }
    if (QUOTE.test(line)) {
      flush();
      const body = [];
      while (i < lines.length && QUOTE.test(lines[i])) body.push(QUOTE.exec(lines[i++])[1]);
      const alert = ALERT.exec(body[0] || '');
      const label = !alert && LABEL.exec(body[0] || '');
      if (alert) blocks.push({ type: 'callout', kind: alert[1].toLowerCase(), title: alert[2].trim() || null, blocks: parseBlocks(body.slice(1).join('\n'), true) });
      else if (label) blocks.push({ type: 'callout', kind: LABEL_KIND[label[1].toLowerCase()], title: null, labeled: true, blocks: parseBlocks(body.join('\n'), true) });
      else blocks.push({ type: 'quote', blocks: parseBlocks(body.join('\n'), true) });
      continue;
    }
    const bullet = BULLET.exec(line);
    const ordered = ORDERED.exec(line);
    if (bullet || ordered) {
      flush();
      const isOrdered = Boolean(ordered && !bullet);
      const indent = (bullet || ordered)[1].length;
      const items = [];
      while (i < lines.length) {
        const b = BULLET.exec(lines[i]);
        const o = ORDERED.exec(lines[i]);
        const m = isOrdered ? o : b;
        if (m && m[1].length <= indent + 1) {
          items.push({ lines: [isOrdered ? m[3] : m[2]], start: isOrdered ? Number(m[2]) : null });
          i += 1;
          continue;
        }
        // Indented lines (nested lists, continued text) belong to the item above.
        if (items.length && lines[i].trim() && /^\s{2,}/.test(lines[i])) { items[items.length - 1].lines.push(lines[i].replace(/^\s{2,4}/, '')); i += 1; continue; }
        if (items.length && !lines[i].trim() && i + 1 < lines.length && /^\s{2,}\S/.test(lines[i + 1])) { items[items.length - 1].lines.push(''); i += 1; continue; }
        break;
      }
      // Tasks: the box is taken off the item's text and kept as done (true) or not (false); other items get null.
      const checks = items.map((it) => { const t = TASK.exec(it.lines[0]); if (!t) return null; it.lines[0] = it.lines[0].slice(t[0].length); return t[1] !== ' '; });
      const list = { type: 'list', ordered: isOrdered, start: items[0]?.start ?? 1, items: items.map((it) => parseBlocks(it.lines.join('\n'), true)) };
      blocks.push(checks.some((c) => c !== null) ? { ...list, checks } : list);
      continue;
    }
    paragraph.push(line);
    i += 1;
  }
  flush();
  // A picture on its own line is a figure; the caption the writer often repeats under it is shown once.
  const out = [];
  for (const b of blocks) {
    if (b.type === 'paragraph' && b.inline.length === 1 && b.inline[0].t === 'image') { out.push({ type: 'figure', alt: b.inline[0].alt, src: b.inline[0].src }); continue; }
    const prev = out[out.length - 1];
    if (prev?.type === 'figure' && b.type === 'paragraph' && prev.alt && b.inline.map((p) => p.v ?? '').join('').trim() === prev.alt.trim()) continue;
    out.push(b);
  }
  return out;
}

// Display math, the way models write it: $$ … $$ or \[ … \] (on their own lines, or with the math on the same
// lines as the markers), and \begin{align} … \end{align} and its relatives standing alone. A block that is not
// closed yet (a reply still being written) runs to the end and is marked open.
const MATH_ENVS = 'equation|align|alignat|gather|multline|flalign|eqnarray|displaymath|math';
const ENV_START = new RegExp(`^\\s*\\\\begin\\{(${MATH_ENVS})(\\*?)\\}`);
function mathBlockAt(lines, i) {
  const line = lines[i];
  const open = /^\s*(\$\$|\\\[)(.*)$/.exec(line);
  if (open) {
    const close = open[1] === '$$' ? '$$' : '\\]';
    const rest = open[2];
    // Only $$ … $$ on one line counts as a block when nothing follows the closing marker.
    const same = rest.indexOf(close);
    if (same >= 0) {
      if (rest.slice(same + close.length).trim()) return null;
      return { block: { type: 'math', text: rest.slice(0, same).trim() }, next: i + 1 };
    }
    const body = rest.trim() ? [rest] : [];
    let j = i + 1;
    for (; j < lines.length; j += 1) {
      const at = lines[j].indexOf(close);
      if (at >= 0) {
        if (lines[j].slice(at + close.length).trim()) break;
        body.push(lines[j].slice(0, at));
        return { block: { type: 'math', text: body.join('\n').trim() }, next: j + 1 };
      }
      body.push(lines[j]);
    }
    if (j < lines.length) return null;
    return { block: { type: 'math', text: body.join('\n').trim(), open: true }, next: lines.length };
  }
  const env = ENV_START.exec(line);
  if (env) {
    const end = `\\end{${env[1]}${env[2]}}`;
    const body = [];
    for (let j = i; j < lines.length; j += 1) {
      body.push(lines[j]);
      if (lines[j].includes(end)) return { block: { type: 'math', text: body.join('\n').trim() }, next: j + 1 };
    }
    return { block: { type: 'math', text: body.join('\n').trim(), open: true }, next: lines.length };
  }
  return null;
}

// While a reply is being written, the end of the text can be math that is not closed yet ("… ger \(\frac{a").
// That tail is left out until its closing marker arrives, so raw code never flashes by. Finished text is unchanged.
export function withoutOpenMath(text) {
  const s = String(text ?? '');
  const lastOpen = s.lastIndexOf('\\(');
  if (lastOpen >= 0 && s.indexOf('\\)', lastOpen) < 0) return s.slice(0, lastOpen);
  // Single $ on the last line: an odd count means one is open. $$ pairs and escaped \$ do not count.
  const start = s.lastIndexOf('\n') + 1;
  const line = s.slice(start);
  if (/^\s*(\$\$|\\\[)/.test(line)) return s; // a display block: parseBlocks marks it open
  const marks = [...line.matchAll(/(?<!\\)\$\$|(?<![\\$])\$(?!\$)/g)];
  const doubles = marks.filter((m) => m[0] === '$$');
  if (doubles.length % 2) return s.slice(0, start + doubles.at(-1).index);
  const singles = marks.filter((m) => m[0] === '$');
  if (singles.length % 2) {
    const at = singles.at(-1).index;
    const after = line.slice(at + 1);
    // A $ that is the very last character waits for the next word. "$5" or "$12.50" is a price, not math being written.
    if (!after || (/^\S/.test(after) && !/^\d[\d.,]*(?:\s|$)/.test(after))) return s.slice(0, start + at);
  }
  return s;
}

// The inline parts of a paragraph, heading or table cell, kept for text seen before: a reply that is being written is
// parsed again each frame, and all of it but the end is the same. The parts are shared, so they are only read.
const inlineSeen = new Map();
function inlineOf(text) {
  let parts = inlineSeen.get(text);
  if (!parts) {
    parts = parseInline(text);
    if (inlineSeen.size >= 2000) inlineSeen.clear();
    inlineSeen.set(text, parts);
  }
  return parts;
}

// The blocks that did not change keep the objects they had, so a reply that is being written only draws again the block
// that grows (Markdown.jsx draws each block with React.memo).
export function shareBlocks(prev, next) {
  if (!prev?.length) return next;
  return next.map((b, i) => (i < prev.length && sameValue(prev[i], b) ? prev[i] : b));
}
function sameValue(a, b) {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => Object.hasOwn(b, k) && sameValue(a[k], b[k]));
}

// The characters an inline rule can start at: escapes and math (\\), math ($), code (`), bold and italic (* _), struck (~),
// images (!), links ([) and bare web addresses (http).
const INLINE_START = /[\\`$*_~![h]/;
const INLINE_NEXT = /[\\`$*_~![]|http/g;

// Inline parts: text, **bold**, *italic*, ~~struck~~, `code`, math ($…$, \(…\), $$…$$) and [links](url). skipPlain false
// tries every rule at every character (the tests compare the two).
export function parseInline(text, skipPlain = true) {
  const out = [];
  const s = String(text ?? '');
  let buf = '';
  const push = (part) => { if (buf) { out.push({ t: 'text', v: buf }); buf = ''; } out.push(part); };
  let i = 0;
  while (i < s.length) {
    // Every rule below starts with one of a few characters. Plain text up to the next of them is taken in one step, so
    // a long reply is not tried against every rule at every character (it is parsed again each frame while written).
    if (skipPlain && (!INLINE_START.test(s[i]) || (s[i] === 'h' && !s.startsWith('http', i)))) {
      INLINE_NEXT.lastIndex = i + 1;
      const next = INLINE_NEXT.exec(s);
      const end = next ? next.index : s.length;
      buf += s.slice(i, end);
      i = end;
      continue;
    }
    const rest = s.slice(i);
    let m;
    // Math first: \( and \[ would otherwise read as escaped brackets.
    if ((m = /^\\\(([\s\S]+?)\\\)/.exec(rest))) { push({ t: 'math', v: m[1].trim() }); i += m[0].length; continue; }
    if ((m = /^\\\[([\s\S]+?)\\\]/.exec(rest))) { push({ t: 'math', v: m[1].trim(), display: true }); i += m[0].length; continue; }
    if ((m = /^\$\$([\s\S]+?)\$\$/.exec(rest))) { push({ t: 'math', v: m[1].trim(), display: true }); i += m[0].length; continue; }
    if (s[i] === '\\' && i + 1 < s.length && /[\\`*_{}[\]()#+\-.!|~$>]/.test(s[i + 1])) { buf += s[i + 1]; i += 2; continue; }
    if ((m = /^(`+)([\s\S]*?[^`])\1(?!`)/.exec(rest))) { push({ t: 'code', v: m[2].replace(/^ (.*) $/, '$1') }); i += m[0].length; continue; }
    if ((m = /^\$([^\s$](?:[^$\n]*[^\s$])?)\$(?!\d)/.exec(rest))) { push({ t: 'math', v: m[1] }); i += m[0].length; continue; }
    if ((m = /^(\*\*|__)(?=\S)([\s\S]*?\S)\1/.exec(rest))) { push({ t: 'bold', c: parseInline(m[2]) }); i += m[0].length; continue; }
    if ((m = /^~~(?=\S)([\s\S]*?\S)~~/.exec(rest))) { push({ t: 'strike', c: parseInline(m[1]) }); i += m[0].length; continue; }
    if ((m = /^(\*|_)(?=\S)([\s\S]*?\S)\1(?![*_\w])/.exec(rest)) && (s[i] === '*' || !/\w/.test(s[i - 1] ?? ''))) { push({ t: 'italic', c: parseInline(m[2]) }); i += m[0].length; continue; }
    if ((m = /^!\[([^\]\n]{0,300})\]\(<?([^)\s>]{1,2000})>?(?:\s+"[^"]*")?\)/.exec(rest))) { push({ t: 'image', alt: m[1], src: m[2] }); i += m[0].length; continue; }
    if ((m = /^\[([^\]\n]{1,300})\]\(([^)\s]{1,2000})\)/.exec(rest))) { push({ t: 'link', c: parseInline(m[1]), href: m[2] }); i += m[0].length; continue; }
    if ((m = /^https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]/.exec(rest)) && !/\w/.test(s[i - 1] ?? '')) { push({ t: 'link', c: [{ t: 'text', v: m[0] }], href: m[0] }); i += m[0].length; continue; }
    buf += s[i];
    i += 1;
  }
  if (buf) out.push({ t: 'text', v: buf });
  return out;
}

// Only web addresses are opened, and only in the user's own browser (main process decides).
export function safeLink(href) {
  try {
    const url = new URL(href);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}
