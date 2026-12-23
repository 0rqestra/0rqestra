import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./livechat.css', import.meta.url), 'utf8');

describe('the bottom row of the message box', () => {
  it('stays one row in a narrow chat: the AI picker shrinks and ends its name in "…"', () => {
    expect(css).toContain('.composer-footer{min-width:0;flex-wrap:nowrap}');
    expect(css).not.toContain('.composer-footer{min-width:0;flex-wrap:wrap;row-gap:6px}');
    // The add and send buttons keep their size; only the picker gives way.
    expect(css).toContain('.composer-footer>:not(.chat-target){flex-shrink:0}');
    expect(css).toContain('.composer-footer>.chat-target{flex:0 1 auto;min-width:0}');
    // The name is the span that is not the chevron, whether a logo comes before it or not.
    expect(css).toContain('.composer-footer .picker-button>span:not(.picker-chevron){min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}');
  });

  it('keeps the full name in the picker button\'s tooltip', () => {
    const live = readFileSync(new URL('./LiveChat.jsx', import.meta.url), 'utf8');
    expect(live).toMatch(/className=\{`picker-button \$\{open \? 'is-open' : ''\}`\}[^>]*title=\{/);
  });
});
