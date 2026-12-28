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

  it('stands just above the message box while a chat is open, centred on it and no wider than the box', () => {
    // With the tree beside the chat a 560 px toast reached over the sidebar and the tree; now it lines up with the box.
    expect(css).toContain('@supports (anchor-name:--a){.composer-wrap{anchor-name:--composer}.composer{anchor-name:--composer-box}.toast{position-anchor:--composer;bottom:calc(anchor(top,17px) + 6px);margin-inline:0;justify-self:anchor-center;max-width:min(560px,calc(100vw - 32px),anchor-size(--composer-box width,100vw))}}');
    // One message box is the anchor: the chat's.
    expect(read('App.jsx').match(/className="composer-wrap"/g)).toHaveLength(1);
    expect(read('App.jsx').match(/className="composer"/g)).toHaveLength(1);
  });

  it('stays where it was without a message box, or where anchor positioning is missing', () => {
    // The fallback and the gap add up to the old place, and the old rule is still the base.
    const base = /\.toast\{position:fixed;bottom:(\d+)px;left:0;right:0;margin-inline:auto;width:max-content;/.exec(css);
    expect(base).not.toBeNull();
    const [, fallback, gap] = /bottom:calc\(anchor\(top,(\d+)px\) \+ (\d+)px\)/.exec(css);
    expect(Number(fallback) + Number(gap)).toBe(Number(base[1]));
    // Without a box the width falls back to the old limit (min(560px, 100vw - 32px)).
    expect(css).toContain('max-width:min(560px,calc(100vw - 32px));animation:toast-in');
    // Other pages replace the chat, so no message box is left to stand above.
    expect(read('App.jsx')).toMatch(/:page==='accounts'\?<AddAIPage /);
  });
});
