import fs from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { CHART_COLORS, HOVER_VALUE, barSpacing, chartColors, countText, countable, enterDelays, mathLabel, needsCompactTicks } from './visuals.mjs';
import { FIGURE_PURIFY, formula, isVisualLang, limitedMath, minusSign, parseVisual, samplePlot, sampleSurface, svgImage } from './visuals.mjs';

const require = createRequire(import.meta.url);
const math = limitedMath(require('../../vendor/mathjs/math.min.js'));

describe('reading visual blocks', () => {
  it('knows the block kinds', () => {
    expect(['plot', 'plot3d', 'chart', 'figure', 'mermaid'].every(isVisualLang)).toBe(true);
    expect(isVisualLang('js')).toBe(false);
  });

  it('reads a graph with sliders and fills in sensible defaults', () => {
    const r = parseVisual('plot', '{"title":"y = a·sin(b·x)","x":[-6,6],"functions":[{"expr":"a*sin(b*x)"}],"params":[{"name":"a","min":0,"max":3,"value":1},{"name":"b","min":1,"max":4,"value":9}]}');
    expect(r).toMatchObject({ ok: true, spec: { title: 'y = a·sin(b·x)', x: [-6, 6], y: null, params: [{ name: 'a', value: 1 }, { name: 'b', value: 1 }] } });
  });

  it('refuses what it cannot draw, with a short reason and never the raw block', () => {
    expect(parseVisual('plot', '{not json')).toMatchObject({ ok: false, why: 'The graph could not be read.' });
    expect(parseVisual('plot', '{"functions":[]}')).toMatchObject({ ok: false, why: 'The graph has no function to draw.' });
    expect(parseVisual('plot', '{"functions":[{"expr":"x"}],"params":[{"name":"sin","min":0,"max":1}]}')).toMatchObject({ ok: false });
    expect(parseVisual('chart', '{"x":["a","b"],"series":[{"name":"s","y":[1]}]}')).toMatchObject({ ok: false, why: "The chart's numbers do not match its labels." });
    expect(parseVisual('figure', '<div>hi</div>')).toMatchObject({ ok: false });
    expect(parseVisual('mermaid', 'flowchart LR\n A-->B\n click A "https://example.com"')).toMatchObject({ ok: false });
    expect(parseVisual('mermaid', '%%{init: {"securityLevel": "loose"}}%%\nflowchart LR\n A-->B')).toMatchObject({ ok: false });
    expect(parseVisual('mermaid', 'flowchart LR\n A["<img src=x>"]-->B')).toMatchObject({ ok: false });
    expect(parseVisual('mermaid', 'flowchart LR\n A[Start] --> B{Klar?}')).toMatchObject({ ok: true });
  });

  it('reads a chart, and a pie keeps one series', () => {
    const r = parseVisual('chart', '{"kind":"pie","x":["A","B"],"series":[{"name":"s","y":[1,2]},{"name":"t","y":[3,4]}]}');
    expect(r).toMatchObject({ ok: true, spec: { kind: 'pie', series: [{ name: 's' }] } });
  });
});

describe('formulas', () => {
  it('evaluates plain math with the declared variables and sliders', () => {
    const f = formula(math, 'a*sin(b*x) + 2^x - sqrt(abs(x)) + pi', ['x', 'a', 'b']);
    expect(f.at({ x: 0, a: 1, b: 1 })).toBeCloseTo(1 + Math.PI);
  });

  it('allows nothing but a plain formula', () => {
    for (const bad of ['evaluate("1")', 'import({})', 'x = 5', 'f(x) = x', 'createUnit("foo")', '"text"', 'parse("1")', 'y + 1', 'x ? 1 : 2', '[1,2]', 'x.constructor']) {
      expect(formula(math, bad, ['x']).error, bad).toBeTruthy();
    }
  });

  it('samples a graph with gaps at asymptotes', () => {
    const spec = parseVisual('plot', '{"x":[-3,3],"y":[-5,5],"functions":[{"expr":"tan(x)"}]}').spec;
    const { lines } = samplePlot(math, spec, {}, 200);
    expect(lines[0].x).toHaveLength(201);
    expect(lines[0].y.some((y) => y === null)).toBe(true);
  });

  it('samples a surface with slider values', () => {
    const spec = parseVisual('plot3d', '{"x":[0,1],"y":[0,1],"z":"a*x*y","params":[{"name":"a","min":0,"max":4,"value":2}]}').spec;
    const s = sampleSurface(math, spec, { a: 3 }, 4);
    expect(s.z[4][4]).toBe(3);
    expect(sampleSurface(math, { ...spec, z: 'evaluate("x")' }, {}).error).toBeTruthy();
  });
});

describe('figures', () => {
  it('turns a cleaned SVG into an image that cannot load anything outside it', () => {
    const src = svgImage('<svg viewBox="0 0 10 10"><rect fill="url(https://evil.test/x)" width="5" height="5"/><path marker-end="url(#arrow)"/></svg>');
    const svg = decodeURIComponent(src.replace('data:image/svg+xml;charset=utf-8,', ''));
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).not.toContain('evil.test');
    expect(svg).toContain('url(#arrow)');
    expect(FIGURE_PURIFY.FORBID_TAGS).toEqual(expect.arrayContaining(['foreignObject', 'script', 'use', 'image', 'a']));
  });
});

describe('the vendored libraries', () => {
  it('are the pinned versions', () => {
    const read = (f) => fs.readFileSync(new URL(`../../vendor/${f}`, import.meta.url), 'utf8');
    expect(read('plotly/PROVENANCE.md')).toContain('`4.3.1`');
    expect(read('plotly/plotly-strict.min.js').slice(0, 400)).toContain('4.3.1');
    expect(require('../../vendor/mathjs/math.min.js').version).toBe('15.3.0');
    expect(read('mermaid/PROVENANCE.md')).toContain('`12.4.1`');
    expect(read('dompurify/purify.min.js').slice(0, 200)).toContain('3.5.1');
  });
});

// Regression (2-D normal distribution, 2026-12): sliders showed "sx", "sy" and "rho" instead of σx, σy and ρ.
describe('slider labels as maths symbols', () => {
  it('shows the symbol for a code name, and keeps words', () => {
    expect(['sx', 'sy', 'rho', 'sigma_x', 'mu2', 'theta', 'Omega'].map(mathLabel)).toEqual(['σx', 'σy', 'ρ', 'σx', 'μ₂', 'θ', 'Ω']);
    expect(['amplitude', 'a', 'Yearly return (%)', 'k'].map(mathLabel)).toEqual(['amplitude', 'a', 'Yearly return (%)', 'k']);
  });
});

describe('y-axis ticks', () => {
  it('shortens only large numbers, so 0.15 is never written as 150m', () => {
    expect(needsCompactTicks([0, 0.05, 0.167])).toBe(false);
    expect(needsCompactTicks([100000, 3823367])).toBe(true);
    expect(needsCompactTicks([NaN, -25000])).toBe(true);
  });
});

describe('chart colours and bars', () => {
  // Plotly's grouped bars: each band leaves bargap empty, splits the rest per series, and each bar leaves bargroupgap.
  const drawn = (plotWidth, groups, series, s) => {
    const sub = ((plotWidth / groups) * (1 - s.bargap)) / series;
    return { bar: sub * (1 - s.bargroupgap), gap: sub * s.bargroupgap };
  };

  it('has eight colours per theme in one fixed order, the first being the app accent', () => {
    for (const mode of ['light', 'dark']) {
      expect(CHART_COLORS[mode]).toHaveLength(8);
      for (const c of CHART_COLORS[mode]) expect(c).toMatch(/^#[0-9a-f]{6}$/);
      expect(new Set(CHART_COLORS[mode]).size).toBe(8);
    }
    expect(CHART_COLORS.light[0]).toBe('#6d28d9');
    expect(CHART_COLORS.dark[0]).toBe('#8b5cf6');
    expect(chartColors(false)).toBe(CHART_COLORS.light);
    expect(chartColors(true)).toBe(CHART_COLORS.dark);
  });

  it('keeps bars at most 24 px wide, 2 px apart, and no more than 70% of a band', () => {
    for (const [width, groups, series] of [[330, 6, 2], [660, 6, 2], [660, 3, 1], [330, 24, 3], [1200, 2, 8], [200, 40, 1]]) {
      const s = barSpacing(width, groups, series);
      const { bar, gap } = drawn(width, groups, series, s);
      expect(bar).toBeLessThanOrEqual(24.001);
      expect(bar).toBeGreaterThan(0);
      // 2 px apart; in a crowded chart where bars get thinner than that, the gap shrinks with them.
      if (series > 1) expect(gap).toBeCloseTo(Math.min(2, bar), 5);
      expect((series * bar) / (width / groups)).toBeLessThanOrEqual(0.7001);
    }
  });

  it('gives the bars the full 24 px when the band has room', () => {
    const s = barSpacing(660, 3, 1);
    expect(drawn(660, 3, 1, s).bar).toBeCloseTo(24, 5);
    expect(s.bargroupgap).toBe(0);
  });

  it('shows tooltip values with thousands separated and unrounded', () => {
    expect(HOVER_VALUE).toBe('%{y:,}');
  });
});

describe('charts coming in', () => {
  it('starts the marks one after another, and the last one no later than the spread', () => {
    expect(enterDelays(0)).toEqual([]);
    expect(enterDelays(1)).toEqual([0]);
    expect(enterDelays(6)).toEqual([0, 30, 60, 90, 120, 150]);
    const many = enterDelays(200);
    expect(many).toHaveLength(200);
    expect(many.at(-1)).toBeLessThanOrEqual(360);
    expect(enterDelays(4, { step: 70 })).toEqual([0, 70, 140, 210]);
  });

  it('comes in only on the first drawing, only with motion on, and leaves nothing behind', () => {
    const visual = fs.readFileSync(new URL('./Visual.jsx', import.meta.url), 'utf8');
    const enter = visual.slice(visual.indexOf('function enterMarks('), visual.indexOf('function Notice('));
    expect(enter).toContain("decorationMoves(document.documentElement.getAttribute('data-motion'), window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)");
    // Web Animations with no lasting fill (only "backwards", for the wait before a mark starts).
    expect(enter).not.toMatch(/fill: '(forwards|both)'/);
    expect(visual).toContain('const first = !entered.current;');
    expect(visual).toContain('if (live && first) enterMarks(node, made.enter);');
    // Bars below zero fade in instead: their baseline is not their bottom.
    expect(visual).toContain('enter: { grow: !values.some((v) => v < 0) }');
  });
});

describe('key numbers in replies', () => {
  it('reads one "Label | Value | Change | good or bad" line per number, the last two optional', () => {
    const r = parseVisual('stats', '| Visitors | 12 400 | +18 % | good |\n|---|---|---|---|\nConversion | 3.2 % | −0.4 pp | bad\n**Revenue** | 84 000 kr\nNo value here\nTime | 9 min | 40 s faster');
    expect(r).toMatchObject({ ok: true, lang: 'stats' });
    expect(r.spec.items).toEqual([
      { label: 'Visitors', value: '12 400', change: '+18 %', trend: 'up', tone: 'good' },
      { label: 'Conversion', value: '3.2 %', change: '−0.4 pp', trend: 'down', tone: 'bad' },
      { label: 'Revenue', value: '84 000 kr', change: null, trend: null, tone: null },
      { label: 'Time', value: '9 min', change: '40 s faster', trend: null, tone: null },
    ]);
    expect(isVisualLang('stats')).toBe(true);
  });

  it('shows at most six numbers, waits for a line still being written and says when nothing can be read', () => {
    const many = Array.from({ length: 9 }, (_, i) => `N${i} | ${i + 1}`).join('\n');
    expect(parseVisual('stats', many).spec.items).toHaveLength(6);
    expect(parseVisual('stats', 'A | 1\nB | 2', false).spec.items.map((s) => s.label)).toEqual(['A']);
    expect(parseVisual('stats', 'Just words\n---')).toMatchObject({ ok: false, why: 'No line had both a label and a value.' });
  });

  it('counts up to the one plain number in a value, written the way the value is', () => {
    const at = (v, t) => countText(countable(v), t);
    expect(at('12 400 kr', 0.5)).toBe('6 200 kr');
    expect(at('1,234.56', 0.5)).toBe('617.28');
    expect(at('1.234,56 €', 0.5)).toBe('617,28 €');
    expect(at('3,2 %', 0.5)).toBe('1,6 %');
    expect(at('−40 s', 0.5)).toBe('−20 s');
    for (const v of ['12 400 kr', '1,234,567', '$1.2M', '87 %', '12 400,5 kr']) expect(at(v, 1)).toBe(v);
  });

  it('does not count what is not one plain number', () => {
    for (const v of ['9 min 12 s', '2026-12-23', 'v1.2.0', '1.234', '3,422', '12 4', '0', 'none']) expect(countable(v), v).toBeNull();
  });

  it('draws the numbers as tiles that fade in and count up only while their reply is written', () => {
    const src = fs.readFileSync(new URL('./Visual.jsx', import.meta.url), 'utf8');
    expect(src).toContain("const born = useRef(live && decorationMoves(document.documentElement.getAttribute('data-motion'), window.matchMedia?.('(prefers-reduced-motion: reduce)').matches));");
    expect(src).toContain("const parsed = useMemo(() => (closed === false && kind !== 'stats' ? null : parseVisual(kind, text, closed)), [kind, text, closed]);");
    expect(src).toContain("if (kind === 'stats') return <StatsView spec={parsed.spec} live={live}/>;");
    const md = fs.readFileSync(new URL('./Markdown.jsx', import.meta.url), 'utf8');
    expect(md).toContain('<VisualBlock key={i} lang={b.lang} text={b.text} closed={b.closed} live={live}/>');
  });

  it('keeps the rows of tiles even in a narrow chat: four as two by two, never three and one', () => {
    const css = fs.readFileSync(new URL('./livechat.css', import.meta.url), 'utf8');
    expect(css).toContain('.vis-stats-wrap{container-type:inline-size;');
    expect(css).toContain('@container (max-width:589px){.vis-stats[data-count="4"]{--cols:2}}');
    expect(css).toContain('@container (max-width:439px){.vis-stats[data-count="3"]{--cols:1}');
  });
});

describe('minus signs in key numbers', () => {
  it('shows a minus before a number as the minus sign, and keeps hyphens in ranges and words', () => {
    expect(minusSign('-0,6 s')).toBe('\u22120,6 s');
    expect(minusSign('-12 %')).toBe('\u221212 %');
    expect(minusSign('from -3 to -1')).toBe('from \u22123 to \u22121');
    expect(minusSign('(-4)')).toBe('(\u22124)');
    expect(minusSign('1-2 days')).toBe('1-2 days');
    expect(minusSign('e-mail')).toBe('e-mail');
    expect(minusSign('+2')).toBe('+2');
    expect(minusSign(null)).toBe('');
  });

  it('is used for the value, while it counts, and for the change', () => {
    const src = fs.readFileSync(new URL('./Visual.jsx', import.meta.url), 'utf8');
    expect(src).toContain('el.textContent = minusSign(t < 1 ? countText(c, 1 - (1 - t) ** 3) : s.value);');
    expect(src).toContain('{minusSign(s.change)}');
  });
});

