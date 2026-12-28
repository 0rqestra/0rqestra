// Find in this chat (find-in-chat.mjs, FindBar.jsx): what is found, how Enter moves, which keys open it, and its colours.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isFindShortcut, matchSpans, MAX_MATCHES, nextMatch } from './find-in-chat.mjs';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('what Find in this chat finds', () => {
  it('reads a sentence as one text, across bold words and links, but not from one paragraph into the next', () => {
    const pieces = [{ text: 'Use the ', block: 'p1' }, { text: 'Stop', block: 'p1' }, { text: ' button.', block: 'p1' }, { text: 'Next part', block: 'p2' }];
    expect(matchSpans(pieces, 'the stop button')).toEqual([[[0, 4], [2, 7]]]);
    expect(matchSpans(pieces, 'button.next')).toEqual([]);
    expect(matchSpans(pieces, 'NEXT')).toEqual([[[3, 0], [3, 4]]]);
  });

  it('starts a match in the piece it begins and ends it in the piece it closes', () => {
    const pieces = [{ text: 'ab', block: 'p' }, { text: 'cd', block: 'p' }];
    expect(matchSpans(pieces, 'cd')).toEqual([[[1, 0], [1, 2]]]);
    expect(matchSpans(pieces, 'ab')).toEqual([[[0, 0], [0, 2]]]);
  });

  it('ignores case, and a line break or a no-break space matches a typed space', () => {
    const pieces = [{ text: 'Hello\nWorld and\u00a0more', block: 'p' }];
    expect(matchSpans(pieces, 'hello world')).toEqual([[[0, 0], [0, 11]]]);
    expect(matchSpans(pieces, 'and more')).toEqual([[[0, 12], [0, 20]]]);
  });

  it('keeps every match where it is when a letter has a longer lower case', () => {
    expect(matchSpans([{ text: 'İzmir abc', block: 'p' }], 'abc')).toEqual([[[0, 6], [0, 9]]]);
  });

  it('finds every match once, and no more than the limit', () => {
    expect(matchSpans([{ text: 'aaaa', block: 'p' }], 'aa')).toHaveLength(2);
    expect(matchSpans([{ text: 'a'.repeat(MAX_MATCHES + 50), block: 'p' }], 'a')).toHaveLength(MAX_MATCHES);
  });

  it('finds nothing for an empty search', () => {
    for (const query of ['', '   ', null, undefined]) expect(matchSpans([{ text: 'text', block: 'p' }], query)).toEqual([]);
    expect(matchSpans([], 'text')).toEqual([]);
  });
});

describe('moving between matches', () => {
  it('goes round the ends, both ways, and starts at the first or the last', () => {
    expect([nextMatch(-1, 3), nextMatch(0, 3), nextMatch(2, 3)]).toEqual([0, 1, 0]);
    expect([nextMatch(-1, 3, true), nextMatch(0, 3, true), nextMatch(2, 3, true)]).toEqual([2, 2, 1]);
    expect(nextMatch(0, 0)).toBe(-1);
  });
});

describe('the keys', () => {
  it('opens with Ctrl+F or Cmd+F, also with Caps Lock, and not with Shift or Alt', () => {
    expect(isFindShortcut({ ctrlKey: true, key: 'f' })).toBe(true);
    expect(isFindShortcut({ metaKey: true, key: 'f' })).toBe(true);
    expect(isFindShortcut({ ctrlKey: true, key: 'F' })).toBe(true);
    expect(isFindShortcut({ ctrlKey: true, shiftKey: true, key: 'F' })).toBe(false);
    expect(isFindShortcut({ ctrlKey: true, altKey: true, key: 'f' })).toBe(false);
    expect(isFindShortcut({ key: 'f' })).toBe(false);
  });
});

describe('in the app', () => {
  it('is on the conversation in the desktop app, and the browser keeps its own find on the web', () => {
    const app = read('./App.jsx');
    expect(app).toContain("import {FindBar} from './FindBar.jsx';");
    expect(app).toContain('{!window.__ORQESTRA_WEB__&&<FindBar root={chatScroll} onOpenChange={setFinding}/>}');
    // A long chat draws only its newest messages; while Find is open it draws them all, so it finds the earlier ones too.
    expect(app).toContain("useEffect(()=>{if(!finding||!shownFrom)return;const el=chatScroll.current;keepFromBottom.current=el?el.scrollHeight-el.scrollTop:null;setChatFrom({key:chatKey,from:0});},[finding,shownFrom,chatKey]);");
    const bar = read('./FindBar.jsx');
    expect(bar).toContain('if (!input.current) { back.current = document.activeElement; onOpenChange?.(true); }');
    expect(bar).toContain('    setOpen(false);\n    onOpenChange?.(false);');
    const build = read('../../scripts/build-ui.mjs');
    expect(build).toContain("modules.findInChat = compile('find-in-chat.mjs', plain);");
    expect(build).toContain("modules.findBarUI = compile('FindBar.jsx', jsx);");
    expect(build).toContain("'./find-in-chat.mjs': 'findInChat', './FindBar.jsx': 'findBarUI',");
  });

  it('marks the matches with the highlights the stylesheet colours, and the current one stands out readably', () => {
    const bar = read('./FindBar.jsx');
    const css = read('./livechat.css');
    expect(bar).toContain("const ALL = 'orq-find';");
    expect(bar).toContain("const ACTIVE = 'orq-find-active';");
    const all = css.match(/::highlight\(orq-find\)\{background-color:light-dark\((#[0-9a-f]{6}),(#[0-9a-f]{6})\)\}/);
    const active = css.match(/::highlight\(orq-find-active\)\{background-color:light-dark\((#[0-9a-f]{6}),(#[0-9a-f]{6})\);color:(#[0-9a-f]{6})\}/);
    expect(all && active).toBeTruthy();
    const lum = (hex) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    // The text keeps its own colour on every match (#141414 light, #ececec dark: look.css --shell-text).
    expect(contrast(all[1], '#141414')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(all[2], '#ececec')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(active[1], active[3])).toBeGreaterThanOrEqual(4.5);
    expect(contrast(active[2], active[3])).toBeGreaterThanOrEqual(4.5);
    expect(all[1]).not.toBe(active[1]);
    expect(all[2]).not.toBe(active[2]);
    // app.css rings every focused field; here the ring goes round the whole bar instead.
    expect(css).toContain('.find-bar:has(.find-input:focus-visible){outline:2px solid var(--shell-accent-text);outline-offset:-1px}\n.find-input:focus-visible{outline:none}');
    expect(css).toContain('.find-button:focus-visible{outline:2px solid var(--shell-accent-text);outline-offset:1px}');
  });
});
