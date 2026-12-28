// Which way a piece of a reply reads. Arabic, Hebrew and the other right-to-left scripts read from the right: a
// paragraph, heading, list, quote or table written in one of them gets dir="rtl" (Markdown.jsx), so it lines up on the
// right, its full stop lands at its end and a list's bullets stand on the right, as in ChatGPT and Claude.
//
// As with the browser's dir="auto", the first letter decides. It is worked out here because dir="auto" on a list or a
// quote skips everything inside that has a dir of its own (each paragraph does), so a list of Arabic items would still
// read from the left.

const LETTER = /\p{L}/u;
const RIGHT_TO_LEFT = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}\p{Script=Samaritan}\p{Script=Mandaic}\p{Script=Hanifi_Rohingya}\p{Script=Yezidi}]/u;

// 'rtl' or 'ltr' from the first letter of the text. Undefined when it has no letter (only digits, punctuation or
// emoji), so the element keeps the direction around it.
export function textDir(text) {
  const m = LETTER.exec(String(text ?? ''));
  return m ? (RIGHT_TO_LEFT.test(m[0]) ? 'rtl' : 'ltr') : undefined;
}

// The same for inline parts (markdown.mjs parseInline). A picture has no text, as in the browser.
export function inlineDir(parts) {
  for (const p of parts || []) {
    const d = p.c ? inlineDir(p.c) : p.t === 'image' ? undefined : textDir(p.v);
    if (d) return d;
  }
  return undefined;
}

// The same for parsed blocks (markdown.mjs parseBlocks): the first block with a letter decides. Code and math are left
// out: they always read from the left.
export function blocksDir(blocks) {
  for (const b of blocks || []) {
    const d = blockDir(b);
    if (d) return d;
  }
  return undefined;
}

export function blockDir(b) {
  switch (b?.type) {
    case 'heading': case 'paragraph': return inlineDir(b.inline);
    case 'quote': case 'callout': return blocksDir(b.blocks);
    case 'list': for (const item of b.items || []) { const d = blocksDir(item); if (d) return d; } return undefined;
    case 'table': for (const row of [b.head || [], ...(b.rows || [])]) for (const cell of row) { const d = inlineDir(cell); if (d) return d; } return undefined;
    default: return undefined;
  }
}
