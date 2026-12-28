// The logo is drawn in three places: the app icon (assets/icon/*.svg, rendered by scripts/render-icons.mjs), the mark in
// the app's tree (AppMark in App.jsx) and the mark in the website's tree (ORQ_MARK in apps/web/site/start.mjs). They must
// be the same drawing, so a new logo cannot reach one place and not the others.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
// One spelling for the same drawing: SVG attribute names, short white, no classes, no space between tags.
const plain = (svg) => svg
  .replace(/stroke(Opacity|Width|Linejoin|Linecap)=/g, (_, part) => `stroke-${part.toLowerCase()}=`)
  .replace(/stopColor=/g, 'stop-color=')
  .replace(/ class="[^"]*"/g, '')
  .replace(/#ffffff/gi, '#fff')
  .replace(/>\s+</g, '><')
  .trim();
// What is drawn, after the gradient: the marks name theirs orq-mark-tile, as several can share a page.
const shapes = (svg) => {
  const from = svg.includes('</defs>') ? svg.indexOf('</defs>') + '</defs>'.length : 0;
  const to = svg.includes('</svg>') ? svg.lastIndexOf('</svg>') : svg.length;
  return plain(svg.slice(from, to)).replace(/url\(#orq-mark-tile\)/g, 'url(#tile)');
};
const stops = (svg) => [...plain(svg).matchAll(/stop-color="(#[0-9a-f]{6})"/gi)].map((m) => m[1].toLowerCase());

describe('the Orqestra logo', () => {
  const master = read('../../assets/icon/icon.svg');
  const small = read('../../assets/icon/icon-small.svg');
  const app = read('./App.jsx');
  const mark = app.slice(app.indexOf('function AppMark('), app.indexOf('// Two people in gray, after the name:'));
  const site = read('../../../web/site/start.mjs').match(/const ORQ_MARK = '([^']+)';/)[1];

  it('is the mascot: the conductor’s head with two eyes and a violet bow tie on a dark tile', () => {
    for (const svg of [master, small]) {
      expect(svg).toContain('fill="#27272c" stroke="#d4d4d8"');
      expect(svg.match(/<circle [^>]*fill="#ffffff"\/>/g)).toHaveLength(2);
      expect(svg).toContain('<g fill="#8861ed" stroke="#8861ed"');
      expect(stops(svg)).toEqual(['#212125', '#111114']);
      expect(svg).toMatch(/<rect class="tile" /);
    }
  });

  it('is drawn the same in the app, at both sizes, as in the app icon', () => {
    expect(mark).toContain('const small=size<=48;');
    expect(shapes(mark.slice(mark.indexOf('{small?<>') + '{small?<>'.length, mark.indexOf('</>:<>')))).toBe(shapes(small));
    expect(shapes(mark.slice(mark.indexOf('</>:<>') + '</>:<>'.length, mark.indexOf('</>}</svg>')))).toBe(shapes(master));
    expect(stops(mark)).toEqual(stops(master));
  });

  it('is drawn the same on the website as the small app icon', () => {
    expect(shapes(site)).toBe(shapes(small));
    expect(stops(site)).toEqual(stops(small));
  });
});
