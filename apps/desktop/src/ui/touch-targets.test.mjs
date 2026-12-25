// On a touch screen, the buttons a thumb uses most are at least 40 px (Apple asks for 44 px, Google for 48 dp): before,
// the button that opens the sidebar was 29 px, Add and Send under the box to write in 32 px, the account forms' buttons
// 33 px and the Projects heading's buttons 26 px. A mouse keeps the smaller sizes.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./look.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '');

// The body of each @media block with this exact query, braces balanced.
function blocks(query) {
  const out = [];
  for (let at = css.indexOf(`@media ${query}{`); at >= 0; at = css.indexOf(`@media ${query}{`, at + 1)) {
    let depth = 0, i = css.indexOf('{', at);
    const start = i + 1;
    for (; i < css.length; i++) { if (css[i] === '{') depth++; else if (css[i] === '}' && --depth === 0) break; }
    out.push(css.slice(start, i));
  }
  return out.join('\n');
}
const px = (body, selector, prop) => Number(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\>]/g, '\\$&')}\\{[^}]*\\b${prop}:(\\d+)px`).exec(body)?.[1]);

describe('buttons on a touch screen', () => {
  const touch = blocks('(hover:none) and (pointer:coarse)');

  it('are at least 40 px where the thumb goes most', () => {
    expect(px(touch, '.brand>.icon-button', 'width')).toBeGreaterThanOrEqual(40);
    expect(px(touch, '.brand>.icon-button', 'height')).toBeGreaterThanOrEqual(40);
    const composer = '.composer-footer .attach-button,.composer-actions .send-button,.composer-actions .voice-button';
    expect(px(touch, composer, 'width')).toBeGreaterThanOrEqual(40);
    expect(px(touch, composer, 'height')).toBeGreaterThanOrEqual(40);
    expect(px(touch, '.account-card .account-actions .button', 'min-height')).toBeGreaterThanOrEqual(44);
  });

  it('are at least 40 px in the sidebar too, and 36 px in the Projects heading', () => {
    expect(px(touch, '.nav-brand .icon-button,.usage-button', 'width')).toBeGreaterThanOrEqual(40);
    expect(px(touch, '.nav-brand .icon-button,.usage-button', 'height')).toBeGreaterThanOrEqual(40);
    expect(px(touch, '.nav-projects-heading .icon-button', 'height')).toBeGreaterThanOrEqual(36);
  });

  it('stack at full width in the account forms on a phone, with readable labels', () => {
    const phone = blocks('(max-width:480px)');
    expect(phone).toContain('.account-card .account-actions{display:flex;flex-direction:column;align-items:stretch;width:100%;margin-left:0}');
    expect(px(phone, '.account-card .account-actions .button', 'font-size')).toBeGreaterThanOrEqual(15);
  });
});
