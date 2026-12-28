// Draws chat Markdown (markdown.mjs) as React elements, like Claude's chat: readable text, real lists and
// tables, and code in its own block with a Copy button. Text is only ever text here: no HTML is parsed. The one
// exception is math, which KaTeX draws (math.mjs): its HTML comes from KaTeX with trust off, never from the model.
import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { parseBlocks, parseInline, safeLink, shareBlocks, withoutOpenMath } from './markdown.mjs';
import { highlight } from './highlight.mjs';
import { copyText } from './clipboard.mjs';
import { GalleryImage } from './ImageGallery.jsx';
import { mathFallback, renderMath } from './math.mjs';
import { isVisualLang, minusSign } from './visuals.mjs';
import { watchFresh } from './fresh-text.mjs';
import { decorationMoves } from './work-pulse.mjs';
import { blockDir, inlineDir } from './text-dir.mjs';
import { VisualBlock } from './Visual.jsx';

// An equation as readable text, for when KaTeX cannot draw it: \cdot → ·, x_{a} → x with a lowered a.
const Equation = ({ src }) => mathFallback(src).map((p, i) => (p.s === 'sub' ? <sub key={i}>{p.t}</sub> : p.s === 'sup' ? <sup key={i}>{p.t}</sup> : <React.Fragment key={i}>{p.t}</React.Fragment>));

// One expression, drawn by KaTeX. While a display block is still being written (open), the last version that could be
// drawn stays on screen, and before there is one a quiet placeholder shows: no half-written code.
// block: a block of its own (a div); math inside a paragraph is always a span, also when shown as display math.
function MathView({ src, display = false, block = false, open = false }) {
  const html = renderMath(src, display);
  const last = useRef(null);
  if (html) last.current = html;
  const Tag = block ? 'div' : 'span';
  const className = display ? 'md-math-block' : 'md-math';
  if (html) return <Tag className={`${className} md-katex`} dangerouslySetInnerHTML={{ __html: html }} />;
  if (open) return last.current
    ? <Tag className={`${className} md-katex md-math-pending`} dangerouslySetInnerHTML={{ __html: last.current }} />
    : <Tag className={`${className} md-math-pending`} aria-label="Equation being written">…</Tag>;
  return <Tag className={`${className} md-math-text`}><Equation src={src} /></Tag>;
}

// Where pictures in the text come from: a project's folders, relative to the document (set by whoever shows
// a report or a reply). Without it, a picture shows as its caption.
export const MarkdownImages = createContext(null);

function joinPath(base, src) {
  const parts = [];
  for (const p of `${base ? `${base}/` : ''}${src}`.split('/')) {
    if (!p || p === '.') continue;
    if (p === '..') { if (!parts.length) return null; parts.pop(); } else parts.push(p);
  }
  return parts.join('/');
}

function Picture({ alt, src, figure }) {
  const where = useContext(MarkdownImages);
  const [url, setUrl] = useState(null);
  const local = !/^[a-z]+:/i.test(src) && !src.startsWith('/') && /\.(png|jpe?g|gif|webp)$/i.test(src);
  const rel = where?.projectId && local ? joinPath(where.base || '', src) : null;
  useEffect(() => {
    let live = true;
    if (rel) window.orqestra?.chat?.workImage?.(where.projectId, rel, true).then((u) => { if (live) setUrl(u || null); }).catch(() => {});
    return () => { live = false; };
  }, [where?.projectId, rel]);
  const caption = alt ? <Inline parts={parseInline(alt)} /> : null;
  if (!figure) return url ? <img className="md-inline-img" src={url} alt={alt} /> : <em>{caption}</em>;
  return <figure className="md-figure">
    {url && <GalleryImage className="md-figure-img" item={{ kind: 'work', projectId: where.projectId, path: rel, name: alt || src }} src={url} alt={alt}/>}
    {caption && <figcaption>{caption}</figcaption>}
  </figure>;
}

function Inline({ parts }) {
  return parts.map((p, i) => {
    switch (p.t) {
      case 'bold': return <strong key={i}><Inline parts={p.c} /></strong>;
      case 'italic': return <em key={i}><Inline parts={p.c} /></em>;
      case 'strike': return <del key={i}><Inline parts={p.c} /></del>;
      case 'code': return <code key={i} className="md-inline-code">{p.v}</code>;
      case 'math': return <MathView key={i} src={p.v} display={Boolean(p.display)} />;
      case 'image': return <Picture key={i} alt={p.alt} src={p.src} />;
      case 'link': {
        const href = safeLink(p.href);
        return href
          ? <a key={i} href={href} className="md-link" title={href} onClick={(e) => { e.preventDefault(); window.orqestra?.chat?.openLink?.(href); }}><Inline parts={p.c} /></a>
          : <span key={i}><Inline parts={p.c} /></span>;
      }
      default: return <React.Fragment key={i}>{p.v}</React.Fragment>;
    }
  });
}

// Code in its colors (highlight.mjs). Each token is text in a span; added and removed lines of a diff span the block.
function Code({ text, lang }) {
  const tokens = useMemo(() => highlight(text, lang), [text, lang]);
  return tokens.map((tk, i) => tk.t === 'plain' ? <React.Fragment key={i}>{tk.v}</React.Fragment> : <span key={i} className={`hl-${tk.t}`}>{tk.v}</span>);
}

function CodeBlock({ lang, text, closed }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    const done = () => { setCopied(true); setTimeout(() => setCopied(false), 1500); };
    void copyText(text).then((ok) => { if (ok) done(); });
  };
  return <div className="md-code">
    <div className="md-code-head"><span>{lang || 'code'}</span>{closed !== false && <button type="button" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>}</div>
    {/* Focusable, so that a line wider than the chat can be scrolled with the arrow keys (it scrolls sideways). */}
    <pre tabIndex={0}><code><Code text={text} lang={lang}/></code></pre>
  </div>;
}

// A colored box for a note, tip or warning (markdown.mjs), with an icon and a title, as on GitHub and in Notion. A quote
// that starts with a bold label ("**Note:**") keeps the label as its title, in the text.
const CALLOUT_TITLE = { note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution' };
const CALLOUT_ICON = {
  note: <><circle cx="8" cy="8" r="6.25"/><path d="M8 7.4v3.6M8 5.2v.01"/></>,
  tip: <><path d="M6.1 12.4h3.8M6.6 14.3h2.8"/><path d="M8 1.8a4.3 4.3 0 0 0-2.6 7.7c.4.3.7.8.7 1.3v.2h3.8v-.2c0-.5.3-1 .7-1.3A4.3 4.3 0 0 0 8 1.8z"/></>,
  important: <><path d="M2.6 3h10.8v7.6H8.6l-3.1 2.6v-2.6H2.6z"/><path d="M8 5.1v2.6M8 9.2v.01"/></>,
  warning: <><path d="M8 2.2l6.3 11.1H1.7z"/><path d="M8 6.4v3.2M8 11.4v.01"/></>,
  caution: <><path d="M5.4 1.7h5.2l3.7 3.7v5.2l-3.7 3.7H5.4l-3.7-3.7V5.4z"/><path d="M8 5v3.6M8 10.9v.01"/></>,
};

function Callout({ b, isNew, live }) {
  const title = b.title ? <Inline parts={parseInline(b.title)} /> : CALLOUT_TITLE[b.kind];
  return <div className={`md-callout is-${b.kind}${b.labeled ? ' is-labeled' : ''}${isNew ? ' md-new' : ''}`} role="note" aria-label={(b.title || CALLOUT_TITLE[b.kind]).replace(/[*_`~]/g, '')}>
    <svg className="md-callout-icon" viewBox="0 0 16 16" aria-hidden="true">{CALLOUT_ICON[b.kind]}</svg>
    <div className="md-callout-body">
      {!b.labeled && <p className="md-callout-title">{title}</p>}
      <Blocks blocks={b.blocks} live={live} />
    </div>
  </div>;
}

// A list item with a box: a task from "- [ ]" or "- [x]", shown as a real, read-only checkbox, as on GitHub and ChatGPT.
function Task({ done, item, isNew, live }) {
  return <li className={`md-task${done ? ' is-done' : ''}${isNew ? ' md-new' : ''}`}>
    <input type="checkbox" className="md-check" checked={done} disabled readOnly />
    <div className="md-task-text"><Blocks blocks={item} live={live} /></div>
  </li>;
}

// A table column's alignment: the one the table sets, or right for a column of numbers (markdown.mjs).
const cellAlign = (b, k) => (b.align?.[k] ? { textAlign: b.align[k] } : undefined);

// A list. While its reply is still being written (live), the items that come after the list first appeared fade in
// (md-new), one by one as they are written. It reads the way its first item does (text-dir.mjs): an Arabic or Hebrew
// list has its bullets on the right.
function List({ b, isNew, live }) {
  const Tag = b.ordered ? 'ol' : 'ul';
  const atMount = useRef(b.items.length);
  const cls = [b.checks && 'md-tasks', isNew && 'md-new'].filter(Boolean).join(' ') || undefined;
  return <Tag className={cls} dir={blockDir(b)} start={b.ordered && b.start !== 1 ? b.start : undefined}>{b.items.map((item, j) => {
    const fresh = live && j >= atMount.current;
    return b.checks?.[j] == null ? <li key={j} className={fresh ? 'md-new' : undefined}><Blocks blocks={item} live={live} /></li> : <Task key={j} done={b.checks[j]} item={item} isNew={fresh} live={live} />;
  })}</Tag>;
}

// fresh: the first block that came after the text was first drawn. Those blocks fade in (md-new) while the reply is
// written; code, math, pictures and charts have their own way of appearing.
function Blocks({ blocks, fresh = Infinity, live = false }) {
  return blocks.map((b, i) => <Block key={i} b={b} isNew={i >= fresh} live={live} />);
}

// A negative number in a column of numbers shows the minus sign (−), as the key numbers do (visuals.mjs minusSign).
const signed = (parts) => parts.map((p) => (p.t === 'text' ? { ...p, v: minusSign(p.v) } : p));

// One block. A block that did not change keeps its object (shareBlocks), so it is not drawn again while the reply grows.
// Text blocks read the way their first letter does (text-dir.mjs), so Arabic and Hebrew read from the right.
const Block = React.memo(function Block({ b, isNew, live }) {
  const cls = (base) => (isNew ? (base ? `${base} md-new` : 'md-new') : base);
  switch (b.type) {
    case 'heading': { const Tag = `h${Math.min(b.level + 1, 6)}`; return <Tag className={cls(`md-h md-h${b.level}`)} dir={inlineDir(b.inline)}><Inline parts={b.inline} /></Tag>; }
    case 'paragraph': return <p className={cls()} dir={inlineDir(b.inline)}><Inline parts={b.inline} /></p>;
    case 'code': return isVisualLang(b.lang) ? <VisualBlock lang={b.lang} text={b.text} closed={b.closed} live={live}/> : <CodeBlock {...b} />;
    case 'math': return <MathView src={b.text} display block open={Boolean(b.open)} />;
    case 'rule': return <hr className={cls()} />;
    case 'figure': return <Picture alt={b.alt} src={b.src} figure />;
    case 'quote': return <blockquote className={cls()} dir={blockDir(b)}><Blocks blocks={b.blocks} live={live} /></blockquote>;
    case 'callout': return <Callout b={b} isNew={isNew} live={live} />;
    case 'list': return <List b={b} isNew={isNew} live={live} />;
    case 'table': return <div className={cls('md-table-wrap')}><table dir={blockDir(b)}>
      <thead><tr>{b.head.map((c, j) => <th key={j} style={cellAlign(b, j)} className={b.numeric?.[j] ? 'md-num' : undefined}><Inline parts={c} /></th>)}</tr></thead>
      <tbody>{b.rows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k} style={cellAlign(b, k)} className={b.numeric?.[k] ? 'md-num' : undefined}><Inline parts={b.numeric?.[k] ? signed(c) : c} /></td>)}</tr>)}</tbody>
    </table></div>;
    default: return null;
  }
});

// streaming: the text is still being written, so math that is not closed yet at its end is held back.
// Drawn again only when its text changes: in a long chat, a new word in one reply no longer parses every other reply.
// While a reply is written, each new paragraph, heading, list item or table fades in. What was there when the text was
// first drawn, and all of a finished reply, appears at once: a chat that opens or redraws does not flash.
export const Markdown = React.memo(function Markdown({ text, streaming = false }) {
  const shown = useRef(null);
  const blocks = useMemo(() => (shown.current = shareBlocks(shown.current, parseBlocks(streaming ? withoutOpenMath(text) : text))), [text, streaming]);
  const atMount = useRef(null);
  if (atMount.current === null) atMount.current = blocks.length;
  // And the words: new text fades in as it is written (fresh-text.mjs), unless motion is reduced or turned off.
  const box = useRef(null);
  useEffect(() => {
    if (!streaming || !decorationMoves(document.documentElement.getAttribute('data-motion'), window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)) return undefined;
    return watchFresh(box.current);
  }, [streaming]);
  return <div className="md" ref={box}><Blocks blocks={blocks} fresh={streaming ? atMount.current : Infinity} live={streaming} /></div>;
});
