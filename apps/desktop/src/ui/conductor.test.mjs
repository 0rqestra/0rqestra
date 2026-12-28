// The conductor above a new chat's greeting: the eyes and baton follow the mouse, beats are found in the movement,
// typing makes it read its score, strike up and keep time, and it comes to rest by itself. Plus the guards in the
// component and the stylesheet: no touch, nothing moves for reduced motion, and the figure replaced the old animation.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AT_REST, BEAT_GAP, BEAT_LENGTH, EYE_X, EYE_Y, READ_Y, REST_AFTER, STILL_AFTER, STRIKE_AFTER, STRIKE_LENGTH,
  TYPING_HOLD, aim, beatCurve, boxFocus, ease, fresh, nextChange, score, settled, stillIn, strikeCurve, target, track,
  typed,
} from './conductor.mjs';

const EYES = { x: 500, y: 300 };

// A pointer path: [x, y, t] samples run through track, returning every state.
function run(points, start = null) {
  const out = [];
  let s = start;
  for (const [x, y, t] of points) out.push((s = track(s, x, y, t)));
  return out;
}
// A stroke from (x, y0) to (x, y1) over ms, sampled every 16 ms, starting at t0.
function stroke(x, y0, y1, ms, t0) {
  const n = Math.max(1, Math.round(ms / 16));
  return Array.from({ length: n }, (_, i) => [x, y0 + ((y1 - y0) * (i + 1)) / n, t0 + 16 * (i + 1)]);
}
// Keys at the given times, the message growing by one character each.
function keys(times, start = null) {
  let s = start;
  const out = [];
  times.forEach((t, i) => out.push((s = typed(s, t, i + 1))));
  return out;
}
// Ease toward a fixed goal for ms, in 16 ms frames.
function settle(now, goal, ms) {
  let n = now;
  for (let t = 0; t < ms; t += 16) n = ease(n, goal, 16);
  return n;
}

describe('following the mouse', () => {
  it('looks toward the pointer, a little at close range and fully from afar, never out of its head', () => {
    const right = aim(EYES, { x: 900, y: 300 });
    expect(right.eyeX).toBeCloseTo(EYE_X);
    expect(right.eyeY).toBe(0);
    expect(right.headX).toBeGreaterThan(0);
    const below = aim(EYES, { x: 500, y: 900 });
    expect(below.eyeY).toBeCloseTo(EYE_Y);
    const near = aim(EYES, { x: 536, y: 300 });
    expect(near.eyeX).toBeGreaterThan(0);
    expect(near.eyeX).toBeLessThan(EYE_X / 5);
    expect(aim(EYES, EYES)).toEqual(AT_REST);
    for (const [x, y] of [[0, 0], [2000, 0], [0, 2000], [2000, 2000], [-3000, 400]]) {
      const pose = aim(EYES, { x, y });
      expect(Math.hypot(pose.eyeX / EYE_X, pose.eyeY / EYE_Y)).toBeLessThanOrEqual(1.01); // rounded to 0.01
      expect(Math.abs(pose.baton)).toBeLessThanOrEqual(14);
      expect(Math.abs(pose.left)).toBeLessThanOrEqual(8);
    }
  });

  it('raises the baton toward a pointer above and lowers it toward one below', () => {
    expect(aim(EYES, { x: 500, y: -400 }).baton).toBeLessThan(0);
    expect(aim(EYES, { x: 500, y: 1000 }).baton).toBeGreaterThan(0);
  });

  it('looks back to the middle a while after the mouse stops', () => {
    const [s] = run([[900, 300, 1000]]);
    expect(target(s, EYES, 1000 + REST_AFTER).eyeX).toBeGreaterThan(0);
    expect(target(s, EYES, 1001 + REST_AFTER)).toEqual(AT_REST);
    expect(nextChange(s, 1000)).toBe(REST_AFTER);
  });

  it('finds a beat in a stroke down that turns up, and not in a slow one or one only down', () => {
    const quick = run([...stroke(400, 200, 320, 160, 0), ...stroke(400, 320, 220, 120, 160)]);
    expect(quick.filter((s) => s.beat)).toHaveLength(1);
    const slow = run([...stroke(400, 200, 230, 800, 0), ...stroke(400, 230, 200, 800, 800)]);
    expect(slow.some((s) => s.beat)).toBe(false);
    const down = run(stroke(400, 200, 600, 400, 0));
    expect(down.some((s) => s.beat)).toBe(false);
  });

  it('dips the baton on a beat and lets it come back up', () => {
    const states = run([...stroke(400, 200, 320, 160, 0), ...stroke(400, 320, 220, 120, 160)]);
    const beat = states.find((s) => s.beat);
    const during = target(beat, EYES, beat.t + 70);
    const plain = target({ ...beat, lastBeat: -Infinity }, EYES, beat.t + 70);
    expect(during.baton - plain.baton).toBeCloseTo(16, 0);
    expect(target(beat, EYES, beat.t + BEAT_LENGTH).baton).toBe(plain.baton);
  });
});

describe('typing', () => {
  it('strikes up on the first key, then keeps time no faster than BEAT_GAP, however fast the keys come', () => {
    const states = keys(Array.from({ length: 40 }, (_, i) => 1000 + i * 60)); // 60 ms a key, about 200 words a minute
    expect(states[0].strikeAt).toBe(1000);
    expect(states[0].beat).toBe(false);
    const beats = states.filter((s) => s.beat).map((s) => s.typedAt);
    expect(beats[0]).toBeGreaterThanOrEqual(1000 + STRIKE_LENGTH);
    for (let i = 1; i < beats.length; i++) expect(beats[i] - beats[i - 1]).toBeGreaterThanOrEqual(BEAT_GAP);
    expect(beats.length).toBeGreaterThan(2);
    expect(states.at(-1).length).toBe(40);
  });

  it('strikes up again only after a pause', () => {
    const [, second] = keys([1000, 1000 + STRIKE_AFTER - 1]);
    expect(second.strikeAt).toBe(1000);
    const [, later] = keys([1000, 1000 + STRIKE_AFTER]);
    expect(later.strikeAt).toBe(1000 + STRIKE_AFTER);
  });

  it('looks down at its score while typing, and up again after TYPING_HOLD', () => {
    const [s] = run([[900, 100, 900]]);
    const typing = typed(s, 1000, 5);
    const reading = target(typing, EYES, 1000 + STRIKE_LENGTH);
    expect(reading).toMatchObject({ eyeX: 0, eyeY: READ_Y, headX: 0, headY: 3 });
    expect(READ_Y).toBeGreaterThan(EYE_Y);
    expect(target(typing, EYES, 1000 + TYPING_HOLD).eyeY).toBeLessThan(0); // back to the pointer, up and to the right
  });

  it('lifts the baton and strikes down past a beat, then settles', () => {
    expect(strikeCurve(-1)).toBe(0);
    expect(strikeCurve(180)).toBeCloseTo(-0.6);
    expect(strikeCurve(280)).toBeCloseTo(1.25);
    expect(strikeCurve(STRIKE_LENGTH)).toBe(0);
    expect(beatCurve(70)).toBeCloseTo(1);
    expect(beatCurve(BEAT_LENGTH)).toBe(0);
    const s = typed(null, 0, 1);
    expect(target(s, EYES, 180).baton).toBeLessThan(target(s, EYES, 280).baton);
  });

  it('lifts the baton, ready, while the message box is chosen', () => {
    const ready = boxFocus(fresh(), true);
    expect(target(ready, EYES, 0)).toMatchObject({ baton: -8, left: -5 });
    expect(target(boxFocus(ready, false), EYES, 0)).toEqual(AT_REST);
  });

  it('fills the notes on the stand as the message grows', () => {
    expect(score(0)).toBe(0);
    expect(score(45)).toBe(0.5);
    expect(score(500)).toBe(1);
    expect(score(-3)).toBe(0);
  });
});

describe('easing and rest', () => {
  it('moves smoothly toward the goal, the baton quicker than the eyes', () => {
    const goal = { ...AT_REST, eyeX: 3, baton: 10 };
    const next = ease(AT_REST, goal, 16);
    expect(next.baton / 10).toBeGreaterThan(next.eyeX / 3);
    expect(next.baton).toBeLessThan(10);
    expect(settled(settle(AT_REST, goal, 1200), goal)).toBe(true);
    expect(settled(next, goal)).toBe(false);
  });

  it('asks for frames only while something is due', () => {
    expect(nextChange(fresh(), 0)).toBe(Infinity);
    expect(nextChange(boxFocus(fresh(), true), 0)).toBe(Infinity);
    const s = typed(null, 1000, 1);
    expect(nextChange(s, 1100)).toBe(0); // the strike-up is under way
    expect(nextChange(s, 1000 + STRIKE_LENGTH)).toBe(TYPING_HOLD - STRIKE_LENGTH);
    expect(nextChange(s, 1000 + TYPING_HOLD)).toBe(Infinity);
  });
});

describe('the component and the stylesheet', () => {
  const ui = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');

  it('ignores touch, stays still for reduced motion, listens passively and cleans up after itself', () => {
    const src = ui('ConductorFigure.jsx');
    expect(src).toContain("matchMedia?.('(prefers-reduced-motion: reduce)').matches) return undefined");
    expect(src).toContain("if (e.pointerType === 'touch') return;");
    expect(src).toContain("addEventListener('pointermove', onMove, { passive: true })");
    for (const [kind, handler] of [['pointermove', 'onMove'], ['input', 'onInput'], ['focusin', 'onFocus'], ['focusout', 'onFocus'], ['resize', 'onMoved'], ['scroll', 'onMoved']]) {
      expect(src).toMatch(new RegExp(`removeEventListener\\('${kind}', ${handler}`));
    }
    expect(src).toContain('cancelAnimationFrame(frame)');
    expect(src).toContain('window.clearTimeout(timer)');
    expect(src).toContain('aria-hidden="true" focusable="false"');
    // It reads only the message box, not every field that takes text.
    expect(src).toContain("el.closest('.composer-wrap')");
  });

  it('stands above the greeting of an empty chat, where the old mark and ribbons were', () => {
    const app = ui('App.jsx');
    expect(app).toContain('<div className="welcome welcome-hello"><ConductorFigure/><h2>');
    expect(app).not.toMatch(/ChatAura|hello-mark/);
    expect(fs.existsSync(path.join(__dirname, 'ChatAura.jsx'))).toBe(false);
    expect(ui('livechat.css')).not.toMatch(/chat-aura|hello-mark/);
  });

  it('animates only for people who have not asked for less motion', () => {
    const css = ui('livechat.css');
    const start = css.indexOf('/* The conductor above a new');
    const block = css.slice(start, css.indexOf('@keyframes cf-blink', start));
    const motion = block.indexOf('@media (prefers-reduced-motion:no-preference){');
    expect(motion).toBeGreaterThan(0);
    const outside = block.slice(0, motion);
    expect(outside).not.toMatch(/animation:|transition:/);
    expect(block.slice(motion)).toMatch(/cf-breathe[\s\S]*cf-blink[\s\S]*transition:transform/);
    for (const name of ['cf-breathe', 'cf-blink']) expect(css).toContain(`@keyframes ${name}{`);
  });

  // Breathing and blinking are the only things that cost CPU in an open window where nothing happens (about 2 % of a
  // core, measured in the app), so they stop while nobody uses the window and start again at the next movement.
  it('stops breathing and blinking while nobody uses the window, and starts again at the next movement', () => {
    expect(STILL_AFTER).toBeGreaterThanOrEqual(10000);
    expect(stillIn(5000, 5000)).toBe(STILL_AFTER);
    expect(stillIn(5000, 5000 + STILL_AFTER - 1)).toBe(1);
    expect(stillIn(5000, 5000 + STILL_AFTER)).toBe(0);
    expect(stillIn(0, 10 * STILL_AFTER)).toBe(0);

    const src = ui('ConductorFigure.jsx').replace(/\r\n/g, '\n');
    // Any movement wakes it, touch too; a key anywhere, and the window coming back to the front.
    expect(src).toMatch(/const onMove = \(e\) => \{\n\s*stir\(\);\n\s*if \(e\.pointerType === 'touch'\) return;/);
    for (const [target, kind, handler] of [['window', 'pointerdown', 'stir'], ['document', 'keydown', 'stir'], ['window', 'focus', 'stir'], ['window', 'blur', 'onLeave']]) {
      expect(src).toMatch(new RegExp(`${target}\\.addEventListener\\('${kind}', ${handler}`));
      expect(src).toMatch(new RegExp(`${target}\\.removeEventListener\\('${kind}', ${handler}`));
    }
    // It rests at once when the window loses focus, or when it opens behind another window.
    expect(src).toMatch(/const onLeave = \(\) => \{[^}]*svg\.setAttribute\('data-still', ''\);/);
    expect(src).toContain("if (document.hasFocus?.() === false) onLeave(); else stir();");
    expect(src).toContain('window.clearTimeout(stillTimer)');

    const css = ui('livechat.css').replace(/\r\n/g, '\n');
    const motion = css.indexOf('@media (prefers-reduced-motion:no-preference){', css.indexOf('/* The conductor above a new'));
    const block = css.slice(motion, css.indexOf('}\n@keyframes cf-breathe', motion));
    expect(block).toContain('.conductor-figure[data-still] :is(.cf-body,.cf-eyes circle){animation:none}');
  });

  it('draws in the theme’s colours, with the accent for the baton’s tip, the bow tie and the notes', () => {
    const css = ui('livechat.css');
    expect(css).toMatch(/\.conductor-figure\{[^}]*--cf-fill:var\(--shell-card\)[^}]*--cf-accent:var\(--orq-accent\)/);
    expect(css).toContain('.conductor-figure :is(.cf-tip,.cf-tie){fill:var(--cf-accent)}');
    expect(css).toMatch(/\.conductor-figure :is\(\.cf-notes,\.cf-notes-on\)\{[^}]*stroke:var\(--cf-accent\)/);
  });
});
