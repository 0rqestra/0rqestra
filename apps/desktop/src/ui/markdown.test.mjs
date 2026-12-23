import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { numericColumns, parseBlocks, parseInline, safeLink, shareBlocks } from './markdown.mjs';

const types = (text) => parseBlocks(text).map((b) => b.type);

describe('markdown in the chat', () => {
  it('reads headings, paragraphs, lists, quotes, rules and tables', () => {
    const blocks = parseBlocks('# Plan\n\nFörst detta.\nSamma stycke.\n\n- ett\n- två\n  - inne\n\n1. a\n2. b\n\n> citat\n\n---\n\n| A | B |\n|---|---|\n| 1 | 2 |');
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'paragraph', 'list', 'list', 'quote', 'rule', 'table']);
    expect(blocks[0]).toMatchObject({ level: 1, inline: [{ t: 'text', v: 'Plan' }] });
    expect(blocks[1].inline).toEqual([{ t: 'text', v: 'Först detta.\nSamma stycke.' }]);
    expect(blocks[2].items).toHaveLength(2);
    expect(blocks[2].items[1].map((b) => b.type)).toEqual(['paragraph', 'list']);
    expect(blocks[3]).toMatchObject({ ordered: true, start: 1 });
    expect(blocks[6].head.map((c) => c[0].v)).toEqual(['A', 'B']);
    expect(blocks[6].rows).toHaveLength(1);
  });

  it('keeps code blocks exactly, also while a reply is still being written', () => {
    const code = 'const items = list.filter(e =>\n  e.meal === key);\n\n**not bold**';
    expect(parseBlocks('Här:\n```js\n' + code + '\n```\nKlart.')).toEqual([
      { type: 'paragraph', inline: [{ t: 'text', v: 'Här:' }] },
      { type: 'code', lang: 'js', text: code, closed: true },
      { type: 'paragraph', inline: [{ t: 'text', v: 'Klart.' }] },
    ]);
    expect(parseBlocks('```html\n<div class="x">')[0]).toEqual({ type: 'code', lang: 'html', text: '<div class="x">', closed: false });
    expect(types('$$\nx^2\n$$')).toEqual(['math']);
  });

  it('reads inline formatting', () => {
    expect(parseInline('**fet** och *kursiv* och `kod` och ~~bort~~')).toEqual([
      { t: 'bold', c: [{ t: 'text', v: 'fet' }] }, { t: 'text', v: ' och ' },
      { t: 'italic', c: [{ t: 'text', v: 'kursiv' }] }, { t: 'text', v: ' och ' },
      { t: 'code', v: 'kod' }, { t: 'text', v: ' och ' },
      { t: 'strike', c: [{ t: 'text', v: 'bort' }] },
    ]);
    expect(parseInline('se [sidan](https://example.com) eller https://a.se/x.')).toEqual([
      { t: 'text', v: 'se ' }, { t: 'link', c: [{ t: 'text', v: 'sidan' }], href: 'https://example.com' },
      { t: 'text', v: ' eller ' }, { t: 'link', c: [{ t: 'text', v: 'https://a.se/x' }], href: 'https://a.se/x' }, { t: 'text', v: '.' },
    ]);
    expect(parseInline('snake_case_name och 2*3*4')).toEqual([{ t: 'text', v: 'snake_case_name och 2*3*4' }]);
    expect(parseInline('kostar $5 och $10')).toEqual([{ t: 'text', v: 'kostar $5 och $10' }]);
    expect(parseInline('formeln $E = mc^2$')).toEqual([{ t: 'text', v: 'formeln ' }, { t: 'math', v: 'E = mc^2' }]);
    expect(parseInline('\\*inte kursiv\\*')).toEqual([{ t: 'text', v: '*inte kursiv*' }]);
  });

  it('never makes markup of what it reads', () => {
    const blocks = parseBlocks('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>');
    expect(blocks).toEqual([
      { type: 'paragraph', inline: [{ t: 'text', v: '<script>alert(1)</script>' }] },
      { type: 'paragraph', inline: [{ t: 'text', v: '<img src=x onerror=alert(1)>' }] },
    ]);
  });

  it('opens only web addresses', () => {
    expect(safeLink('https://example.com/a')).toBe('https://example.com/a');
    expect(safeLink('javascript:alert(1)')).toBeNull();
    expect(safeLink('file:///etc/passwd')).toBeNull();
    expect(safeLink('nope')).toBeNull();
  });
});

describe('notes for writers and pictures', () => {
  it('hides HTML comments and Markdown-only notes, keeps the values they wrap', () => {
    const blocks = parseBlocks('<!-- endast-md --> Bara i md. <!-- /endast-md -->\n\nArean är <!-- json:A 1 -->45,3<!-- /json --> m².\n\n<!-- tabell:x -->');
    expect(blocks).toHaveLength(1);
    expect(blocks[0].inline.map((p) => p.v).join('')).toBe('Arean är 45,3 m².');
  });
  it('hides an unclosed comment while a reply is still being written', () => {
    expect(parseBlocks('Klart <!-- json:x').at(0).inline.map((p) => p.v).join('').trim()).toBe('Klart');
  });
  it('makes a picture on its own line a figure, and shows a repeated caption once', () => {
    const blocks = parseBlocks('![Figur 1. Kraft över tid.](figurer/f1.png)\n\nFigur 1. Kraft över tid.\n\nText.');
    expect(blocks[0]).toEqual({ type: 'figure', alt: 'Figur 1. Kraft över tid.', src: 'figurer/f1.png' });
    expect(blocks).toHaveLength(2);
  });
});

describe('tables in replies', () => {
  const table = (md) => parseBlocks(md).find((b) => b.type === 'table');

  it('right-aligns columns of numbers, but not the first column, which names the rows', () => {
    const t = table('| Year | Sold | Price | Share | Note |\n|---|---|---|---|---|\n| 2024 | 1,240 | 42 kr | 38% | **Best** |\n| 2025 | 860 | $3.50 | – | New |\n| 2026 | −7 | 1 200 | 12.5% | n/a |');
    expect(t.numeric).toEqual([true, true, true, true, false]);
    expect(t.align).toEqual([null, 'right', 'right', 'right', null]);
  });

  it('follows the alignment the table sets in its separator row', () => {
    const t = table('| Item | Price | Share | Note |\n|:--|--:|:--:|---|\n| Bread | 42 kr | 30% | fresh |\n| Bun | 1,200 | 2% | new |');
    expect(t.align).toEqual(['left', 'right', 'center', null]);
  });

  it('does not take words, versions or dates for numbers', () => {
    const t = table('| Name | Version | Date | Mixed |\n|---|---|---|---|\n| a | v1.2.0 | 2026-12-23 | 12 apples |\n| b | 2.0.1-beta | 2026-12-24 | 3 |');
    expect(t.numeric).toEqual([false, false, false, false]);
    expect(numericColumns([[], []], 1)).toEqual([false]);
  });

  it('gives each cell its alignment and the even digits of numbers', () => {
    const src = readFileSync(new URL('./Markdown.jsx', import.meta.url), 'utf8');
    expect(src).toContain("const cellAlign = (b, k) => (b.align?.[k] ? { textAlign: b.align[k] } : undefined);");
    expect(src).toContain("<td key={k} style={cellAlign(b, k)} className={b.numeric?.[k] ? 'md-num' : undefined}>");
  });
});

describe('checklists and colored boxes in replies', () => {
  it('reads "- [ ]" and "- [x]" as tasks and takes the box off the text', () => {
    const [list] = parseBlocks('- [x] Hero\n- [ ] Menu\n  with prices\n- plain');
    expect(list.checks).toEqual([true, false, null]);
    expect(list.items.map((it) => it[0].inline[0].v)).toEqual(['Hero', 'Menu\nwith prices', 'plain']);
    expect(parseBlocks('1. [ ] first\n2. [X] second')[0]).toMatchObject({ ordered: true, checks: [false, true] });
  });

  it('keeps links, empty boxes and lists without tasks as they were', () => {
    expect(parseBlocks('- [x](https://example.com) link')[0].checks).toBeUndefined();
    expect(parseBlocks('- [ ]')[0].checks).toBeUndefined();
    expect(parseBlocks('- a\n- b')[0]).not.toHaveProperty('checks');
  });

  it("reads GitHub's alerts as colored boxes, with a title when one follows", () => {
    const [tip, warning] = parseBlocks('> [!TIP]\n> Put the hours in the footer.\n\n> [!warning] Big photos\n> Keep them small.');
    expect(tip).toMatchObject({ type: 'callout', kind: 'tip', title: null });
    expect(tip.blocks[0].inline[0].v).toBe('Put the hours in the footer.');
    expect(warning).toMatchObject({ type: 'callout', kind: 'warning', title: 'Big photos' });
    expect(types('> [!NOTE]\n> a\n\n> [!IMPORTANT]\n> b\n\n> [!CAUTION]\n> c')).toEqual(['callout', 'callout', 'callout']);
    expect(types('> [!SOMETHING]\n> text')).toEqual(['quote']);
    expect(types('> [!TI')).toEqual(['quote']);
  });

  it('reads a quote that starts with a bold label as a box, in English or Swedish, and keeps the label', () => {
    const [note, warning] = parseBlocks('> **Note:** prices come from the sheet.\n\n> **Varning:** spara först.');
    expect(note).toMatchObject({ type: 'callout', kind: 'note', labeled: true });
    expect(note.blocks[0].inline[0]).toMatchObject({ t: 'bold' });
    expect(warning.kind).toBe('warning');
    expect(types('> **Note that** this is a quote.')).toEqual(['quote']);
    expect(types('> Just a quote.')).toEqual(['quote']);
  });

  it('finds boxes and tasks inside lists too', () => {
    const [list] = parseBlocks('- Step one\n  > [!TIP]\n  > Save first.\n- Step two');
    expect(list.items[0].map((b) => b.type)).toEqual(['paragraph', 'callout']);
  });

  it('shows tasks as read-only checkboxes and boxes as notes with an icon and a title', () => {
    const src = readFileSync(new URL('./Markdown.jsx', import.meta.url), 'utf8');
    expect(src).toContain('<input type="checkbox" className="md-check" checked={done} disabled readOnly />');
    expect(src).toContain("case 'callout': return <Callout b={b} isNew={isNew} live={live} />;");
    expect(src).toContain('role="note"');
    const css = readFileSync(new URL('./livechat.css', import.meta.url), 'utf8');
    for (const kind of ['tip', 'important', 'warning', 'caution']) expect(css).toContain(`.md .md-callout.is-${kind}{--md-c:light-dark(`);
    expect(css).toContain('.doc-page .md-callout,.doc-page .md-tasks{color-scheme:light}');
  });
});

describe('replies that read like a well-made page', () => {
  const src = readFileSync(new URL('./Markdown.jsx', import.meta.url), 'utf8');
  const look = readFileSync(new URL('./look.css', import.meta.url), 'utf8');

  it('fades in only what comes while a reply is written, never what was there when it was drawn', () => {
    expect(src).toContain('if (atMount.current === null) atMount.current = blocks.length;');
    expect(src).toContain('<Blocks blocks={blocks} fresh={streaming ? atMount.current : Infinity} live={streaming} />');
    expect(src).toContain('const atMount = useRef(b.items.length);');
    expect(src).toContain('const fresh = live && j >= atMount.current;');
    expect(look).toContain('.md .md-new{animation:md-in .36s cubic-bezier(.2,.8,.2,1) both}');
    expect(look).toContain('@media (prefers-reduced-motion:reduce){.md .md-new{animation:none}}');
  });

  it('gives headings a clear scale and keeps the items of a list together', () => {
    expect(look).toContain('.message-live .md .md-h1{font-size:1.6em;');
    expect(look).toContain('.message-live .md .md-h2{font-size:1.38em;');
    expect(look).toContain('.message-live .md .md-h3{font-size:1.18em}');
    expect(look).toContain('.message-live .md>.md-h:first-child{margin-top:0}');
    expect(look).toContain('.message-live .md li>p:last-child{margin-bottom:0}');
  });

  it('takes plain text in one step and gives the same parts as trying every rule at every character', () => {
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const atoms = ['\\', '`', '``', '$', '$$', '*', '**', '_', '__', '~', '~~', '!', '[', ']', '(', ')', 'h', 'http', 'https://a.se/x', 'ttp', ':', '/', 'a', 'word', ' ', '\n', '.', '\\(', '\\)', '\\[', '\\]', 'é', '1', '|'];
    for (let n = 0; n < 4000; n++) {
      let text = '';
      for (let k = 1 + Math.floor(next() * 24); k > 0; k--) text += atoms[Math.floor(next() * atoms.length)];
      expect(parseInline(text)).toEqual(parseInline(text, false));
    }
    expect(parseInline('plain words, with no marks at all')).toEqual([{ t: 'text', v: 'plain words, with no marks at all' }]);
    expect(parseInline('see https://a.se and xhttps://b.se, the hhttp')).toEqual([
      { t: 'text', v: 'see ' }, { t: 'link', c: [{ t: 'text', v: 'https://a.se' }], href: 'https://a.se' }, { t: 'text', v: ' and xhttps://b.se, the hhttp' },
    ]);
  });

  it('keeps the blocks that did not change, so only the block that grows is drawn again', () => {
    const before = parseBlocks('# Plan\n\nFirst **part**.\n\n- one\n- tw');
    const after = shareBlocks(before, parseBlocks('# Plan\n\nFirst **part**.\n\n- one\n- two\n\nMore'));
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe(before[1]);
    expect(after[2]).not.toBe(before[2]);
    expect(after[2].items.map((it) => it.blocks?.[0]?.inline?.[0]?.v ?? it)).toBeTruthy();
    expect(after).toHaveLength(4);
    expect(shareBlocks(null, before)).toBe(before);
    expect(shareBlocks(before, parseBlocks('Other'))[0]).not.toBe(before[0]);
    const src = readFileSync(new URL('./Markdown.jsx', import.meta.url), 'utf8');
    expect(src).toContain('return blocks.map((b, i) => <Block key={i} b={b} isNew={i >= fresh} live={live} />);');
    expect(src).toContain('const Block = React.memo(function Block({ b, isNew, live }) {');
  });

  it('shows the minus sign for negative numbers in a column of numbers, and leaves other cells as written', () => {
    const [table] = parseBlocks('| Month | Change |\n|---|---|\n| Jan-Feb | -12 % |\n| Mar | +4 % |');
    expect(table.numeric).toEqual([false, true]);
    const src = readFileSync(new URL('./Markdown.jsx', import.meta.url), 'utf8');
    expect(src).toContain('<Inline parts={b.numeric?.[k] ? signed(c) : c} />');
    expect(src).toContain("const signed = (parts) => parts.map((p) => (p.t === 'text' ? { ...p, v: minusSign(p.v) } : p));");
  });
});

