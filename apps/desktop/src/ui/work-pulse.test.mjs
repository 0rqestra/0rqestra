import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_MOTION, DONE_FLASH_MS, ERROR_FLASH_MS, FAILED_KEEP_MS, MOTION_KEY, PALETTE,
  activeLinks, announcement, applyMotion, hashId, linkId, lingering, markFor, personColor, personPhase,
  phaseText, readMotion, teamColors, waitingFor, workAnimated, decorationMoves,
} from './work-pulse.mjs';

const memory = (entries = {}) => ({
  data: new Map(Object.entries(entries)),
  getItem(k) { return this.data.has(k) ? this.data.get(k) : null; },
  setItem(k, v) { this.data.set(k, v); },
});
const root = () => ({ attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } });

describe('a colour per person', () => {
  it('is stable: the same id gives the same colour every time and on every computer', () => {
    expect(hashId('user-1')).toBe(hashId('user-1'));
    expect(personColor('user-1')).toBe(personColor('user-1'));
    // FNV-1a of "user-1" is fixed, so a second computer computes the same index.
    expect(hashId('')).toBe(0x811c9dc5);
    expect(PALETTE).toContain(personColor('abc'));
  });
  it('gives teammates different colours whatever order each computer lists them in', () => {
    const ids = ['a1', 'b2', 'c3', 'd4', 'e5', 'f6'];
    const one = teamColors(ids);
    const two = teamColors([...ids].reverse());
    expect(one).toEqual(two);
    expect(new Set(Object.values(one).map((c) => c.name)).size).toBe(ids.length);
  });
  it('has a colour for both themes and keeps red and green for failed and done', () => {
    for (const c of PALETTE) { expect(c.light).toMatch(/^#[0-9a-f]{6}$/); expect(c.dark).toMatch(/^#[0-9a-f]{6}$/); }
    expect(PALETTE.map((c) => c.name)).not.toContain('red');
    expect(PALETTE.map((c) => c.name)).not.toContain('green');
  });
});

describe('active links', () => {
  const people = [{ userId: 'sea', phase: 'working' }, { userId: 'ly', phase: 'idle' }];
  it('runs from the person through their Manager to the agent that works', () => {
    const links = activeLinks({ people, agents: { sea: [{ id: 'lead:m>ai:claude' }, { id: 'work:ai:claude>builder' }] } });
    expect(links.map((l) => l.id)).toEqual([linkId.person('sea'), 'lead:m>ai:claude', 'work:ai:claude>builder']);
    expect(links.every((l) => l.owner === 'sea' && !l.paused)).toBe(true);
  });
  it('moves with the work: the old agent link leaves and the new one arrives', () => {
    const before = activeLinks({ people, agents: { sea: [{ id: 'work:ai:claude>manager-a' }] } });
    const after = activeLinks({ people, agents: { sea: [{ id: 'work:ai:codex>builder' }] } });
    expect(before.map((l) => l.id)).toContain('work:ai:claude>manager-a');
    expect(after.map((l) => l.id)).not.toContain('work:ai:claude>manager-a');
    const shown = lingering(before, after, 1000);
    const old = shown.find((l) => l.id === 'work:ai:claude>manager-a');
    expect(old.leaving).toBe(true);
    expect(shown.find((l) => l.id === 'work:ai:codex>builder').leaving).toBe(false);
    // After the fade it is gone.
    expect(lingering(shown, after, 1800).some((l) => l.id === 'work:ai:claude>manager-a')).toBe(false);
  });
  it('gives each person their own links, so two people working show two colours', () => {
    const links = activeLinks({
      people: [{ userId: 'a', phase: 'working' }, { userId: 'b', phase: 'working' }],
      agents: { a: [{ id: linkId.child('a', 'x') }], b: [{ id: linkId.child('b', 'y') }] },
    });
    expect(links.filter((l) => l.owner === 'a').length).toBe(2);
    expect(links.filter((l) => l.owner === 'b').length).toBe(2);
  });
  it('falls back to the Team Bridge when nothing says which agent works, and pauses when waiting', () => {
    const working = activeLinks({ people: [{ userId: 'a', phase: 'working' }] });
    expect(working.map((l) => l.id)).toEqual([linkId.person('a'), linkId.bridge('a')]);
    const waiting = activeLinks({ people: [{ userId: 'a', phase: 'waiting' }], agents: { a: [{ id: 'x' }] } });
    expect(waiting.every((l) => l.paused)).toBe(true);
    expect(activeLinks({ people: [{ userId: 'a', phase: 'failed' }] })).toEqual([]);
  });
});

describe('what a person is doing', () => {
  const now = 1_000_000;
  const brief = (status, ago = 0, extra = {}) => ({ authorId: 'u', runId: `r-${status}`, title: 'Fix login', status, updatedAt: now - ago, ...extra });
  it('works from the moment the run starts until it is done', () => {
    expect(personPhase({ briefs: [brief('in_progress')], userId: 'u', now }).phase).toBe('working');
    expect(personPhase({ briefs: [], userId: 'u', now, busy: { title: 'Hello' } })).toMatchObject({ phase: 'working', title: 'Hello' });
    expect(personPhase({ briefs: [brief('completed', 10)], userId: 'u', now }).phase).toBe('done');
    expect(personPhase({ briefs: [brief('completed', DONE_FLASH_MS + 1)], userId: 'u', now }).phase).toBe('idle');
  });
  it('waits for a teammate when blocked, and names who from the reserved files', () => {
    expect(personPhase({ briefs: [brief('blocked')], userId: 'u', now }).phase).toBe('waiting');
    const res = [{ userId: 'sam', name: 'sam', task: 'Login page', expiresAt: new Date(now + 60000).toISOString() }];
    expect(waitingFor({ userId: 'u', reservations: res, now })).toEqual({ who: 'sam', what: 'Login page' });
    expect(waitingFor({ userId: 'u', reservations: [], briefs: [{ authorId: 'sam', status: 'in_progress' }], names: { sam: 'Sam' } }).who).toBe('Sam');
    expect(waitingFor({ userId: 'u' }).who).toBe(null);
    expect(phaseText('waiting', { who: 'Sam', title: 'Fix login' })).toBe('Waits for Sam · Fix login');
  });
  it('shows a red flash when it fails, then a still failed status until it is opened', () => {
    expect(personPhase({ briefs: [brief('failed', 100)], userId: 'u', now }).phase).toBe('error');
    expect(personPhase({ briefs: [brief('failed', ERROR_FLASH_MS + 1)], userId: 'u', now }).phase).toBe('failed');
    expect(personPhase({ briefs: [brief('failed', ERROR_FLASH_MS + 1)], userId: 'u', now, acked: ['r-failed'] }).phase).toBe('idle');
    expect(personPhase({ briefs: [brief('failed', FAILED_KEEP_MS + 1)], userId: 'u', now }).phase).toBe('idle');
  });
  it('marks each state with text, a dot and a ring shape, in motion or still', () => {
    expect(markFor('working', true)).toMatchObject({ ring: 'pulse', pulses: true, dot: true, text: true, moves: true });
    expect(markFor('working', false)).toMatchObject({ ring: 'still', pulses: true, dot: true, text: true, moves: false });
    expect(markFor('waiting', true)).toMatchObject({ ring: 'breathe', lock: true, pulses: false });
    expect(markFor('error', true).ring).toBe('flash-red');
    expect(markFor('failed', true)).toMatchObject({ ring: 'still-red', moves: false });
    expect(markFor('done', true).ring).toBe('flash-green');
    expect(markFor('idle')).toMatchObject({ ring: 'none', text: false });
    for (const p of ['working', 'waiting', 'error', 'failed', 'done']) expect(markFor(p, false).text).toBe(true);
  });
  it('says in words that somebody started or stopped, not at every pulse', () => {
    const names = { u: 'seastick' };
    expect(announcement({ u: { phase: 'idle' } }, { u: { phase: 'working', title: 'Jerry' } }, names)).toBe('seastick is working on Jerry');
    expect(announcement({ u: { phase: 'working', title: 'Jerry' } }, { u: { phase: 'working', title: 'Jerry' } }, names)).toBe('');
    expect(announcement({ u: { phase: 'working' } }, { u: { phase: 'idle' } }, names)).toBe('seastick stopped working');
  });
});

describe('motion setting', () => {
  it('defaults to following Windows and only accepts known values', () => {
    expect(readMotion(memory())).toBe(DEFAULT_MOTION);
    expect(readMotion(memory({ [MOTION_KEY]: 'sideways' }))).toBe('system');
    expect(readMotion(memory({ [MOTION_KEY]: 'on' }))).toBe('on');
  });
  it('animates with Always on, never with Off, and follows Windows otherwise', () => {
    expect(workAnimated('system', false)).toBe(true);
    expect(workAnimated('system', true)).toBe(false);
    expect(workAnimated('on', true)).toBe(true);
    expect(workAnimated('off', false)).toBe(false);
    const r = root();
    const s = memory();
    applyMotion('on', r, s, true);
    expect(r.attrs).toEqual({ 'data-motion': 'on', 'data-work-motion': 'animated' });
    applyMotion('off', r, s, false);
    expect(r.attrs['data-work-motion']).toBe('static');
    expect(s.getItem(MOTION_KEY)).toBe('off');
    // Animated or still, the marks are all there.
    expect(markFor('working', workAnimated('off', false)).dot).toBe(true);
  });
  it('moves decoration unless Motion is off or the system asks for less motion, even with Always on', () => {
    expect(decorationMoves('system', false)).toBe(true);
    expect(decorationMoves('system', true)).toBe(false);
    expect(decorationMoves('on', true)).toBe(false);
    expect(decorationMoves('on', false)).toBe(true);
    expect(decorationMoves('off', false)).toBe(false);
  });
});

describe('the pulse never stops by itself', () => {
  const css = readFileSync(new URL('./work-pulse.css', import.meta.url), 'utf8');
  it('loops forever with no timer, and the phase only ends when the run does', () => {
    const loops = (css.match(/animation:[^;}]*/g) || []).filter((rule) => /work-loop-/.test(rule));
    expect(loops.length).toBeGreaterThan(3);
    for (const rule of loops) expect(rule).toMatch(/infinite/);
    // No JavaScript timer drives the pulses: the only timer in the hook ends a flash.
    const jsx = readFileSync(new URL('./WorkPulse.jsx', import.meta.url), 'utf8');
    expect(jsx).not.toMatch(/setInterval|requestAnimationFrame/);
    expect(jsx).toMatch(/if \(nextAt == null\) return undefined/);
    // A run that is still in progress is "working" however long ago it started.
    const old = { authorId: 'u', status: 'in_progress', title: 't', updatedAt: 1 };
    expect(personPhase({ briefs: [old], userId: 'u', now: 10 ** 12 }).phase).toBe('working');
    expect(personPhase({ briefs: [{ ...old, status: 'completed' }], userId: 'u', now: 10 ** 12 }).phase).toBe('idle');
  });
  it('keeps the work animations out of the global reduced-motion switch-off', () => {
    const app = readFileSync(new URL('./app.css', import.meta.url), 'utf8');
    expect(app).toMatch(/prefers-reduced-motion:reduce\)\{[^}]*:not\(\.work-anim\)/);
    expect(app).toMatch(/data-motion=off/);
  });
});

describe('the motion setting', () => {
  it('asks for reduced motion once, not on every render of the app', () => {
    const src = readFileSync(new URL('./WorkPulse.jsx', import.meta.url), 'utf8');
    const hook = src.slice(src.indexOf('export function useMotionSetting('), src.indexOf('\n}\n', src.indexOf('export function useMotionSetting(')));
    expect(hook).toContain("const [query] = useState(() => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null));");
    expect(hook.match(/matchMedia\(/g)).toHaveLength(1);
  });
});
