import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { blockDir, blocksDir, inlineDir, textDir } from './text-dir.mjs';
import { parseBlocks, parseInline } from './markdown.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ui = (file) => fs.readFileSync(path.join(here, file), 'utf8').replace(/\r\n/g, '\n');

describe('the direction a piece of a reply reads in', () => {
  it('reads Arabic, Hebrew and the other right-to-left scripts from the right, and everything else from the left', () => {
    for (const rtl of ['مرحبا', 'שלום', 'ہیلو دنیا', 'سلام دنیا', 'ܫܠܡܐ', 'ދިވެހި', '«مرحبا»', '12345 مرحبا', '— שלום!']) expect(textDir(rtl), rtl).toBe('rtl');
    for (const ltr of ['Hello', 'Hej då', 'Привет', '你好', 'こんにちは', '12 apples', '"Quoted" مرحبا']) expect(textDir(ltr), ltr).toBe('ltr');
  });

  it('leaves text with no letter to the direction around it', () => {
    for (const none of ['', '12345', '3.14 + 2', '👍🏽 🎉', '—', null, undefined]) expect(textDir(none), String(none)).toBeUndefined();
  });

  it('takes the first letter of inline parts, in code and links too, but not a picture', () => {
    expect(inlineDir(parseInline('**مرحبا** world'))).toBe('rtl');
    expect(inlineDir(parseInline('`npm install` ثم شغّل'))).toBe('ltr');
    expect(inlineDir(parseInline('![logo](https://orqestra.se/a.png) שלום'))).toBe('rtl');
    expect(inlineDir(parseInline('[שלום](https://orqestra.se) and more'))).toBe('rtl');
    expect(inlineDir(parseInline('42 — 7'))).toBeUndefined();
  });

  it('gives a list, a quote and a table the direction of their first words', () => {
    const [list, quote, table] = parseBlocks('- العنصر الأول\n- second\n\n> اقتباس\n\n| 1 | الاسم |\n|---|---|\n| 2 | موز |');
    expect([list.type, quote.type, table.type]).toEqual(['list', 'quote', 'table']);
    expect(blockDir(list)).toBe('rtl');
    expect(blockDir(quote)).toBe('rtl');
    expect(blockDir(table)).toBe('rtl');
    expect(blockDir(parseBlocks('- First\n- العنصر')[0])).toBe('ltr');
    expect(blocksDir(parseBlocks('```js\nconst x = 1;\n```\n\nمرحبا'))).toBe('rtl');
    expect(blockDir(parseBlocks('```js\nconst x = 1;\n```')[0])).toBeUndefined();
    expect(blockDir(parseBlocks('---')[0])).toBeUndefined();
  });

  it('is set on paragraphs, headings, lists, quotes and tables, and their padding and lines follow it', () => {
    const md = ui('Markdown.jsx');
    expect(md).toContain("import { blockDir, inlineDir } from './text-dir.mjs';");
    expect(md).toMatch(/<p className=\{cls\(\)\} dir=\{inlineDir\(b\.inline\)\}>/);
    expect(md).toMatch(/<Tag className=\{cls\(`md-h md-h\$\{b\.level\}`\)\} dir=\{inlineDir\(b\.inline\)\}>/);
    expect(md).toMatch(/<Tag className=\{cls\} dir=\{blockDir\(b\)\}/);
    expect(md).toContain('<blockquote className={cls()} dir={blockDir(b)}>');
    expect(md).toContain('<table dir={blockDir(b)}>');
    // A right-to-left list has its bullets, and a quote its line, on the right: start and end, never left and right.
    const css = ui('livechat.css') + ui('look.css');
    const answerRules = css.split('\n').filter((line) => /(^|,)\s*(\.message-live )?\.md (ul|ol|li|blockquote|th|td|\.md-tasks)\b/.test(line));
    expect(answerRules.length).toBeGreaterThan(5);
    for (const rule of answerRules) expect(rule, rule).not.toMatch(/(padding|margin|border)-(left|right)|text-align:(left|right)/);
    expect(css).toContain('.md blockquote{margin:0 0 .8em;padding:2px 0;padding-inline-start:14px;border-inline-start:3px solid var(--shell-line);');
  });

  it('follows what is written in the chat box, the edit box and your own sent message', () => {
    expect(ui('App.jsx')).toContain('return <textarea ref={boxRef} dir="auto" {...rest}');
    expect(ui('LiveChat.jsx')).toContain('<textarea ref={box} dir="auto" value={value} rows={1} aria-label="Edit your message"');
    expect(ui('look.css')).toContain('.message-user .message-body{unicode-bidi:plaintext}');
  });

  it('does the same in the guest chat on orqestra.se', () => {
    const css = ui('../../../web/site/site.css');
    expect(css).toMatch(/\.thread\{[^}]*text-align:start\}/);
    expect(css).toMatch(/\.thread li\{[^}]*unicode-bidi:plaintext\}/);
    expect(ui('../../../web/site/index.html')).toContain('<textarea id="start-message" dir="auto"');
  });

  it('is bundled', () => {
    const build = fs.readFileSync(path.join(here, '../../scripts/build-ui.mjs'), 'utf8');
    expect(build).toContain("modules.textDir = compile('text-dir.mjs', plain);");
    expect(build).toContain("'./text-dir.mjs': 'textDir'");
  });
});
