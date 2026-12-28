import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(join(here, file), 'utf8').replace(/\r\n/g, '\n');

// A toast stood 23px from the bottom of the window, centred on the window: in a chat that is on top of the message
// box, over the text being written, the send button and the model picker (measured in the app: 1366 and 900 px).
describe('where a toast stands', () => {
  const css = read('app.css');

  it('stands just above the message box while a chat is open, centred on it', () => {
    expect(css).toContain('@supports (anchor-name:--a){.composer-wrap{anchor-name:--composer}.toast{position-anchor:--composer;bottom:calc(anchor(top,17px) + 6px);margin-inline:0;justify-self:anchor-center}}');
    // One message box is the anchor: the chat's.
    expect(read('App.jsx').match(/className="composer-wrap"/g)).toHaveLength(1);
  });

  it('stays where it was without a message box, or where anchor positioning is missing', () => {
    // The fallback and the gap add up to the old place, and the old rule is still the base.
    const base = /\.toast\{position:fixed;bottom:(\d+)px;left:0;right:0;margin-inline:auto;width:max-content;/.exec(css);
    expect(base).not.toBeNull();
    const [, fallback, gap] = /bottom:calc\(anchor\(top,(\d+)px\) \+ (\d+)px\)/.exec(css);
    expect(Number(fallback) + Number(gap)).toBe(Number(base[1]));
    // Other pages replace the chat, so no message box is left to stand above.
    expect(read('App.jsx')).toMatch(/:page==='accounts'\?<AddAIPage /);
  });
});
