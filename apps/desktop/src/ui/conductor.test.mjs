// The conductor in a new chat: the mark's arms follow the mouse, beats are found in the movement, the ribbons play
// along, and it comes to rest by itself. Plus the guards in the component: no touch, nothing for reduced motion.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AT_REST, BEAT_GAP, BEAT_LENGTH, REST_AFTER, aim, atRest, ease, settled, swell, target, tempo, track } from './conductor.mjs';

const MARK = { x: 500, y: 300 };

// A pointer path: [x, y, t] samples run through track, returning every state.
function run(points) {
  const out = [];
  let s = null;
  for (const [x, y, t] of points) out.push((s = track(s, x, y, t)));
  return out;
}
// A stroke from (x, y0) to (x, y1) over ms, sampled every 16 ms, starting at t0.
function stroke(x, y0, y1, ms, t0) {
  const n = Math.max(1, Math.round(ms / 16));
  return Array.from({ length: n }, (_, i) => [x, y0 + ((y1 - y0) * (i + 1)) / n, t0 + 16 * (i + 1)]);
}

describe('aim', () => {
  it('raises the baton toward a pointer above and lowers it toward one below', () => {
    const up = aim(MARK, { x: 500, y: -200 });
    const down = aim(MARK, { x: 500, y: 800 });
    expect(up.baton).toBeGreaterThan(20);
    expect(up.left).toBeGreaterThan(8);
    expect(down.baton).toBeLessThan(-10);
    expect(down.left).toBeLessThan(-8);
  });

  it('leans the head toward the pointer, within its range', () => {
    expect(aim(MARK, { x: 2000, y: 300 }).head).toBe(12);
    expect(aim(MARK, { x: -2000, y: 300 }).head).toBe(-12);
  });

  it('makes a small gesture for a pointer close to the mark and none on it', () => {
    expect(aim(MARK, MARK)).toEqual({ head: 0, baton: 0, left: 0 });
    expect(Math.abs(aim(MARK, { x: 500, y: 260 }).baton)).toBeLessThan(Math.abs(aim(MARK, { x: 500, y: -200 }).baton) / 4);
  });

  it('keeps every angle inside the tile, wherever the pointer is', () => {
    for (const x of [-5000, -100, 500, 1100, 5000]) {
      for (const y of [-5000, -100, 300, 700, 5000]) {
        const a = aim(MARK, { x, y });
        expect(a.baton).toBeGreaterThanOrEqual(-16);
        expect(a.baton).toBeLessThanOrEqual(30);
        expect(a.left).toBeGreaterThanOrEqual(-10);
        expect(a.left).toBeLessThanOrEqual(16);
      }
    }
  });
});

describe('beats', () => {
  it('finds one beat when the pointer moves down and turns up, like a baton', () => {
    const states = run([[400, 200, 0], ...stroke(400, 200, 320, 160, 0), ...stroke(400, 320, 220, 160, 160)]);
    expect(states.filter((s) => s.beat)).toHaveLength(1);
  });

  it('finds no beat in slow movement, or in a movement that only goes down or only up', () => {
    expect(run([[400, 200, 0], ...stroke(400, 200, 260, 900, 0), ...stroke(400, 260, 200, 900, 900)]).some((s) => s.beat)).toBe(false);
    expect(run([[400, 200, 0], ...stroke(400, 200, 500, 300, 0)]).some((s) => s.beat)).toBe(false);
    expect(run([[400, 500, 0], ...stroke(400, 500, 200, 300, 0)]).some((s) => s.beat)).toBe(false);
  });

  it('does not count a quick shake as many beats', () => {
    const shake = [[400, 200, 0]];
    let t = 0;
    for (let i = 0; i < 6; i++) {
      shake.push(...stroke(400, 200, 240, 48, t), ...stroke(400, 240, 200, 48, t + 48));
      t += 96;
    }
    const beats = run(shake).filter((s) => s.beat).map((s) => s.t);
    expect(beats.length).toBeGreaterThan(0);
    for (let i = 1; i < beats.length; i++) expect(beats[i] - beats[i - 1]).toBeGreaterThanOrEqual(BEAT_GAP);
  });

  it('forgets the movement down when the pointer rests at the bottom', () => {
    const states = run([[400, 200, 0], ...stroke(400, 200, 320, 160, 0), [400, 320, 900], ...stroke(400, 320, 220, 160, 900)]);
    expect(states.some((s) => s.beat)).toBe(false);
  });
});

describe('the music', () => {
  it('plays faster and swells with speed, within limits, and calms down when the pointer stops', () => {
    expect(tempo(0)).toBe(1);
    expect(tempo(650)).toBe(2);
    expect(tempo(100000)).toBe(2.6);
    expect(swell(0)).toBe(1);
    expect(swell(100000)).toBe(1.35);
    const s = { ...track(null, 0, 0, 0), speed: 1000, t: 0 };
    expect(settled(s, 0)).toBe(1000);
    expect(settled(s, 1200)).toBeLessThan(40);
    expect(settled(null, 0)).toBe(0);
  });
});

describe('target, ease and rest', () => {
  const moving = { ...track(null, 500, -200, 1000), speed: 400 };

  it('follows the pointer while it moves and lowers the arms when it has been still', () => {
    const goal = target(moving, MARK, MARK.y, 1000);
    expect(goal.baton).toBeGreaterThan(20);
    expect(goal.lean).toBe(-14);
    expect(goal.tempo).toBeGreaterThan(1);
    const later = target(moving, MARK, MARK.y, 1000 + REST_AFTER + 1);
    expect(later).toEqual({ ...AT_REST });
    expect(target(null, MARK, MARK.y, 0)).toEqual({ ...AT_REST });
    expect(target(moving, null, null, 1000)).toEqual({ ...AT_REST, tempo: tempo(400) });
  });

  it('flicks the baton and swells the ribbons for the length of a beat', () => {
    const beat = { ...moving, lastBeat: 1000 };
    const during = target(beat, MARK, MARK.y, 1000 + BEAT_LENGTH - 1);
    const after = target(beat, MARK, MARK.y, 1000 + BEAT_LENGTH + 1);
    expect(during.baton - after.baton).toBe(12);
    expect(during.swell).toBeGreaterThan(after.swell + 0.1);
  });

  it('eases toward the goal without overshooting, and comes to rest', () => {
    const goal = { head: 10, baton: 30, left: 12, lean: 8, tempo: 2, swell: 1.2 };
    let now = { ...AT_REST };
    expect(ease(now, goal, 0)).toEqual({ ...AT_REST, tempo: 2 });
    for (let i = 0; i < 3; i++) now = ease(now, goal, 16);
    expect(now.baton).toBeGreaterThan(5);
    expect(now.baton).toBeLessThan(30);
    expect(atRest(now, goal)).toBe(false);
    for (let i = 0; i < 200; i++) now = ease(now, AT_REST, 16);
    expect(atRest(now, AT_REST)).toBe(true);
  });
});

describe('the component and the mark', () => {
  const ui = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');

  it('ignores touch, stays still for reduced motion, and cleans up after itself', () => {
    const src = ui('ChatAura.jsx');
    expect(src).toContain("matchMedia?.('(prefers-reduced-motion: reduce)').matches) return undefined");
    expect(src).toContain("if (e.pointerType === 'touch') return;");
    expect(src).toContain("addEventListener('pointermove', onMove, { passive: true })");
    expect(src).toContain("removeEventListener('pointermove', onMove)");
    expect(src).toContain('cancelAnimationFrame(frame)');
  });

  it('draws the mark with the head and each arm as its own part, in both sizes', () => {
    const app = ui('App.jsx');
    const mark = app.slice(app.indexOf('function AppMark('), app.indexOf('function SharedMark('));
    for (const part of ['am-head', 'am-left', 'am-right']) expect(mark.split(`className="${part}"`)).toHaveLength(3);
  });

  it('moves only the mark beside the greeting', () => {
    const css = ui('livechat.css');
    const rules = css.split('}').filter((r) => /--cd-(head|baton|left)/.test(r));
    expect(rules.length).toBe(3);
    for (const r of rules) expect(r.trim()).toMatch(/^(\/\*[\s\S]*?\*\/\s*)?\.hello-mark svg \.am-/);
  });
});
