import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The row under a reply: Copy, Retry, "Open in" and the model label. Measured in the web app at 1024 px with the tree
// open: before, "Open in" broke over two lines and the label was cut off without an ellipsis; after, the buttons keep
// their size, "Open in" stays on one line (78 × 31 px) and the label ends in an ellipsis. Read from the source.
const css = readFileSync(new URL('./look.css', import.meta.url), 'utf8');

describe('the row under a reply in a narrow chat', () => {
  it('keeps the buttons and "Open in" at their size, so only the model label gives way', () => {
    expect(css).toContain('.message-actions>:is(.action-button,.open-as){flex-shrink:0}');
    expect(css).toMatch(/\.open-as-button\{[^}]*white-space:nowrap/);
    expect(css).toMatch(/\.message-who\{[^}]*white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0/);
  });
});
