// Ctrl+Shift+C copies the chat's last answer and Ctrl+Shift+; its last code block, as in ChatGPT (shortcuts.mjs). The
// answer is copied as its own Copy button copies it (LiveChat.jsx, MessageActions), and a code block as the Copy button
// on the block does (Markdown.jsx). A chart or a diagram drawn from a code block is a picture in the chat, not code.
import { parseBlocks, stripNotes } from './markdown.mjs';
import { replyView } from './reply-view.mjs';
import { isVisualLang } from './visuals.mjs';

// A finished answer, or one that was stopped and keeps what it had written. Not one still being written, and not one
// that failed: that holds the error, not an answer.
const answered = (m) => m?.kind === 'assistant' && (m.status === 'done' || m.status === 'stopped') && typeof m.text === 'string' && m.text.trim() !== '';
const shown = (m) => stripNotes(replyView(m).body);

// The text of the last answer that shows any, or '' when the chat has none.
export function lastAnswer(messages) {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const text = answered(list[i]) ? shown(list[i]).trim() : '';
    if (text) return text;
  }
  return '';
}

// The code blocks in parsed markdown, in reading order, also inside lists and quotes.
function codeIn(blocks, out = []) {
  for (const b of Array.isArray(blocks) ? blocks : []) {
    if (b?.type === 'code' && !isVisualLang(b.lang) && String(b.text || '').trim()) out.push(String(b.text));
    if (Array.isArray(b?.blocks)) codeIn(b.blocks, out);
    if (Array.isArray(b?.items)) for (const item of b.items) codeIn(Array.isArray(item) ? item : item?.blocks, out);
  }
  return out;
}

// The last code block in the chat's answers, newest answer first, or '' when there is none.
export function lastCodeBlock(messages) {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (!answered(list[i])) continue;
    const code = codeIn(parseBlocks(shown(list[i])));
    if (code.length) return code.at(-1).replace(/\n+$/, '');
  }
  return '';
}
