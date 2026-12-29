import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createReader, guessLanguage, pickVoice, speechParts } from './read-aloud.mjs';

// A speechSynthesis that records what it was asked to say, and plays it when told to.
function fakeSynth(voices = [{ name: 'Alva', lang: 'sv-SE', localService: true }, { name: 'Samantha', lang: 'en-US', localService: true, default: true }]) {
  const queue = [];
  return {
    queue, said: () => queue.map((u) => u.text),
    getVoices: () => voices,
    speak: (u) => queue.push(u),
    cancel: () => { const old = queue.splice(0); for (const u of old) u.onerror?.({ error: 'interrupted' }); },
    finish: () => { const old = queue.splice(0); for (const u of old) u.onend?.(); },
  };
}
class Utterance { constructor(text) { this.text = text; } }
const noWait = () => Promise.resolve();

describe('Read aloud', () => {
  it('says the words of a reply, without marks, code, math, pictures or web addresses', () => {
    const md = [
      '## A **quick** plan', '', 'Use `npm test` and read [the guide](https://example.com/guide). See https://example.com too.<!-- a note -->', '',
      '- First $x^2$ step', '- Second ![chart](c.png) step', '', '```js', 'console.log(1)', '```', '', '| City | Score |', '|---|---|', '| Lund | 9 |', '',
      '> [!NOTE]', '> Save often.',
    ].join('\n');
    expect(speechParts(md)).toEqual(['A quick plan', 'Use npm test and read the guide. See too.', 'First step', 'Second step', 'City, Score', 'Lund, 9', 'Save often.']);
  });

  it('splits a long paragraph after a sentence', () => {
    const parts = speechParts(`${'One two three four five. '.repeat(30)}`, 120);
    expect(parts.length).toBeGreaterThan(5);
    expect(parts.every((p) => p.length <= 120 && p.endsWith('.'))).toBe(true);
  });

  it('knows the language of a reply, so a Swedish reply gets a Swedish voice', () => {
    expect(guessLanguage('Det här är ett svar på svenska, och det är kort.')).toBe('sv');
    expect(guessLanguage('This is the answer, and it is short.')).toBe('en');
    expect(guessLanguage('Das ist die Antwort und sie ist kurz.')).toBe('de');
    expect(guessLanguage('これは短い答えです。')).toBe('ja');
    expect(guessLanguage('这是一个简短的回答。')).toBe('zh');
    expect(guessLanguage('Это короткий ответ.')).toBe('ru');
    expect(guessLanguage('Lund 9')).toBe(null);
    const voices = [{ name: 'Google svenska', lang: 'sv-SE', localService: false }, { name: 'Alva', lang: 'sv_SE', localService: true }];
    // Only a voice on this computer: an online voice would send the reply to another company.
    expect(pickVoice(voices, 'sv').name).toBe('Alva');
    expect(pickVoice([voices[0]], 'sv')).toBe(null);
    expect(pickVoice(voices, null)).toBe(null);
  });

  it('reads one reply at a time, and the button goes back when it ends or is stopped', async () => {
    const synth = fakeSynth();
    const reader = createReader(synth, Utterance, noWait);
    const seen = [];
    reader.subscribe(() => seen.push(reader.current()));
    expect(await reader.read('a', 'Det här är ett svar.\n\nOch det är kort.')).toBe('reading');
    expect(synth.said()).toEqual(['Det här är ett svar.', 'Och det är kort.']);
    expect(synth.queue[0].voice.name).toBe('Alva');
    expect(reader.current()).toBe('a');
    // Another reply stops the first: its pieces end with "interrupted", which does not touch the new reading.
    await reader.read('b', 'This is the second answer, and it is short.');
    expect(reader.current()).toBe('b');
    expect(synth.said()).toEqual(['This is the second answer, and it is short.']);
    synth.finish();
    expect(reader.current()).toBe(null);
    await reader.read('c', 'One more.');
    reader.stop();
    expect(reader.current()).toBe(null);
    expect(synth.queue).toHaveLength(0);
    expect(seen).toEqual(['a', 'b', null, 'c', null]);
  });

  it('says why when there is no voice on this computer or nothing to read', async () => {
    expect(await createReader(fakeSynth([]), Utterance, noWait).read('a', 'Hello there, this is it.')).toBe('no-voice');
    expect(await createReader(fakeSynth(), Utterance, noWait).read('a', '```js\nx()\n```')).toBe('nothing');
    expect(createReader(undefined, undefined).supported).toBe(false);
  });

  it('is under a reply but not under your own messages, and Remembered opens the memory', () => {
    const src = (f) => readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const live = src('./LiveChat.jsx');
    expect(live).toContain('{text && readId && <ReadAloud id={readId} text={text} Icon={Icon} notify={notify}/>}');
    expect(live).toContain('<MessageActions text={body} readId={m.id} ');
    expect(live).toContain('className="memory-saved memory-saved-button"');
    const app = src('./App.jsx');
    expect(app).toContain("onMemory={()=>setDialog({kind:'memory'})}");
    expect(app).not.toMatch(/<MessageActions[^>]*readId/);
    expect(app).toMatch(/ {2}speaker: <>/);
    // Opened from a chat, the memory does not call itself a project's or name a Manager.
    expect(app).toContain('<MemoryDialog memory={project.memory||[]} chat={Boolean(general||project.standaloneChat)}');
    expect(src('./Memory.jsx')).toContain("{chat ? 'Memory' : 'Project memory'}");
  });
});
