import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// Typing in the message box must not re-render the whole window: its text lives in ComposerBox, and App only hears
// when the box goes between empty and not. Measured in the web app (2026-12-23): 3.5 ms of rendering per key at
// 300 messages before, 0.1 ms after, the same at 2 messages. Read from the source, as the window is not rendered here.
const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');

describe('the message box', () => {
  it('keeps its text out of App state, so a key press renders the box alone', () => {
    expect(app).not.toMatch(/const \[input,setInput\]=useState/);
    expect(app).toContain('<ComposerBox textRef={inputText} setterRef={composerSetter} onEmpty={setInputEmpty} boxRef={composerRef}');
    expect(app).toMatch(/function ComposerBox\(\{textRef, setterRef, onEmpty, boxRef, \.\.\.rest\}\)/);
  });

  it('still lets every caller set the text, by value or from the current text, and sends what is in the box', () => {
    expect(app).toContain("const setInput=useCallback(v=>{const next=typeof v==='function'?v(inputText.current):v;");
    expect(app).toContain("const text=inputText.current.trim()||");
    // The send button follows the box being empty, not every key.
    expect(app).toContain('(inputEmpty&&!(pendingFiles[project.id]||[]).length)');
  });

  it('keeps the text when the box is not on screen (another page), and picks it up again', () => {
    expect(app).toContain('const [value,setValue]=useState(textRef.current);');
    expect(app).toContain('setterRef.current=setValue;setValue(textRef.current);');
  });
});
