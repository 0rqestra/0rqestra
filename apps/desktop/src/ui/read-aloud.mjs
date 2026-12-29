// Read aloud, as in ChatGPT: a reply is spoken by a voice on this computer (the Web Speech API). Nothing goes to an AI
// or to Orqestra. Browsers also offer online voices (Chrome's Google voices send the text to Google), so only a voice on
// this computer is chosen; without one for the reply's language, the system's default voice reads it.
import { parseBlocks, parseInline, stripNotes } from './markdown.mjs';

const WEB_ADDRESS = /^(https?:\/\/|www\.)\S*$/i;

// The words of inline Markdown. Marks are dropped, a link says its text, and pictures, math and bare web addresses are
// left out: read letter by letter, they are noise.
function words(parts) {
  let out = '';
  for (const p of parts || []) {
    if (p.t === 'text' || p.t === 'code') out += p.v;
    else if (p.t === 'link') { const said = words(p.c); if (!WEB_ADDRESS.test(said.trim())) out += said; }
    else if (p.c) out += words(p.c);
  }
  return out;
}
const tidy = (s) => s.replace(/\s+/g, ' ').trim();
// A table cell is already inline Markdown; a callout's title is text.
const cell = (v) => tidy(words(Array.isArray(v) ? v : parseInline(String(v ?? ''))));

function partsOf(blocks, out) {
  for (const b of blocks || []) {
    if (b.type === 'paragraph' || b.type === 'heading') out.push(tidy(words(b.inline)));
    else if (b.type === 'list') for (const item of b.items) partsOf(item, out);
    else if (b.type === 'quote' || b.type === 'callout') { if (b.title) out.push(cell(b.title)); partsOf(b.blocks, out); }
    else if (b.type === 'table') for (const row of [b.head, ...b.rows]) out.push(row.map(cell).filter(Boolean).join(', '));
    // Code, math, pictures and lines are not read: the reader can see them.
  }
  return out;
}

// A long paragraph is split after a sentence: some voices stop by themselves in a long utterance.
function sentences(text, max) {
  if (text.length <= max) return [text];
  const out = [];
  let current = '';
  for (const s of text.match(/[^.!?。！？]+(?:[.!?。！？]+|$)\s*/g) || [text]) {
    if (current && current.length + s.length > max) { out.push(current.trim()); current = ''; }
    current += s;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

// What Read aloud says for a reply: one piece per paragraph, heading, list item or table row.
export function speechParts(markdown, max = 300) {
  return partsOf(parseBlocks(stripNotes(markdown)), []).filter(Boolean).flatMap((p) => sentences(p, max));
}

// The reply's language, so that a Swedish reply is not read by an English voice. Other scripts by their letters;
// languages in Latin letters by their most common words. null when it is not clear.
const SCRIPTS = [['ko', /\p{Script=Hangul}/u], ['ja', /[\p{Script=Hiragana}\p{Script=Katakana}]/u], ['zh', /\p{Script=Han}/u],
  ['ru', /\p{Script=Cyrillic}/u], ['ar', /\p{Script=Arabic}/u], ['he', /\p{Script=Hebrew}/u], ['el', /\p{Script=Greek}/u],
  ['th', /\p{Script=Thai}/u], ['hi', /\p{Script=Devanagari}/u]];
const COMMON = {
  sv: 'och är att det som inte för med på jag du har kan om av till ett den vi ni eller också',
  en: 'the and is are of to in that it you for with this not can be or your have',
  de: 'und der die das ist nicht ich mit sie ein eine zu auf für es sich auch',
  fr: 'le la les et est un une des pas que pour dans vous du ce sur qui',
  es: 'el los las y es una que para con por se del lo como más',
};
const WORDS = Object.fromEntries(Object.entries(COMMON).map(([lang, list]) => [lang, new Set(list.split(' '))]));
export function guessLanguage(text) {
  const letters = [...String(text || '')].filter((c) => /\p{L}/u.test(c));
  if (!letters.length) return null;
  const latin = letters.filter((c) => /\p{Script=Latin}/u.test(c)).length;
  // Japanese is written with Han characters too: any kana makes it Japanese.
  const counts = SCRIPTS.map(([lang, re]) => [lang, letters.filter((c) => re.test(c)).length]);
  const kana = counts.find(([lang]) => lang === 'ja')[1];
  const [script, most] = counts.reduce((a, b) => (b[1] > a[1] ? b : a));
  if (most > latin) return script === 'zh' && kana ? 'ja' : script;
  const hits = Object.fromEntries(Object.keys(WORDS).map((lang) => [lang, 0]));
  for (const w of String(text).toLowerCase().match(/\p{L}+/gu) || []) for (const lang in WORDS) if (WORDS[lang].has(w)) hits[lang] += 1;
  const [best, second] = Object.entries(hits).sort((a, b) => b[1] - a[1]);
  return best[1] >= 2 && best[1] > second[1] ? best[0] : null;
}

// A voice on this computer for the language: the system's own choice first.
export function pickVoice(voices, lang) {
  if (!lang) return null;
  const local = (voices || []).filter((v) => v.localService && String(v.lang || '').toLowerCase().replace('_', '-').split('-')[0] === lang);
  return local.find((v) => v.default) || local[0] || null;
}

// Reads one reply at a time: starting another stops the first. `current()` is the id of the reply being read, for the
// button that shows Stop; `subscribe` is for useSyncExternalStore.
export function createReader(synth, Utterance, wait = (ms) => new Promise((r) => setTimeout(r, ms))) {
  let current = null;
  let run = 0;
  const listeners = new Set();
  const set = (id) => { if (current === id) return; current = id; for (const l of listeners) l(); };
  // Chrome lists its voices only after it was first asked for them.
  try { synth?.getVoices?.(); } catch { /* no voices yet */ }
  const voices = async () => {
    let list = synth.getVoices?.() || [];
    for (let i = 0; !list.length && i < 10; i += 1) { await wait(100); list = synth.getVoices?.() || []; }
    return list;
  };
  const stop = () => { run += 1; synth?.cancel(); set(null); };
  return {
    supported: Boolean(synth && Utterance),
    current: () => current,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    stop,
    // 'reading', or why not: 'nothing' (only code, math or pictures) or 'no-voice' (none on this computer).
    async read(id, markdown) {
      run += 1;
      const mine = run;
      synth.cancel();
      const parts = speechParts(markdown);
      if (!parts.length) { set(null); return 'nothing'; }
      const list = await voices();
      if (mine !== run) return 'reading';
      if (!list.length) { set(null); return 'no-voice'; }
      const lang = guessLanguage(parts.join(' '));
      const voice = pickVoice(list, lang);
      parts.forEach((text, i) => {
        const u = new Utterance(text);
        if (voice) { u.voice = voice; u.lang = voice.lang; }
        if (i === parts.length - 1) u.onend = () => { if (mine === run) set(null); };
        // A stopped reading ends its queued pieces with an error; a real error stops the rest of this one.
        u.onerror = (e) => { if (mine === run && e?.error !== 'interrupted' && e?.error !== 'canceled') stop(); };
        synth.speak(u);
      });
      set(id);
      return 'reading';
    },
  };
}

export const reader = createReader(globalThis.speechSynthesis, globalThis.SpeechSynthesisUtterance);
