// WCAG 2.2 target size (2.5.8, AA): a button is at least 24 × 24 px, or has room around it. axe-core found one in the
// app that was not: the pin on a row in the sidebar (22 × 22 px, right beside the row's other buttons). It is now as
// big as the delete button on the same row.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const css = fs.readFileSync(path.join(__dirname, 'look.css'), 'utf8').replace(/\r\n/g, '\n');
const size = (selector) => {
  const rule = new RegExp(`^${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\{([^}]*)\\}`, 'm').exec(css)?.[1] ?? '';
  return { width: Number(/(?:^|;)width:(\d+)px/.exec(rule)?.[1]), height: Number(/(?:^|;)height:(\d+)px/.exec(rule)?.[1]) };
};

describe('buttons on a row in the sidebar', () => {
  it('are at least 24 × 24 px: the pin and the delete button beside it', () => {
    for (const selector of ['.nav-row-pin', '.nav-chat-remove']) {
      const { width, height } = size(selector);
      expect(width, selector).toBeGreaterThanOrEqual(24);
      expect(height, selector).toBeGreaterThanOrEqual(24);
    }
  });
});
