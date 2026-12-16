import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { BRIDGE_PANEL_SECTIONS, memberRows } from './bridge-panel.mjs';
import { CARD_H, CARD_W, earlierCount, fitBoxes, layoutCards, pruneDone, readShowDone, saveShowDone, visibleCards } from './run-cards.mjs';

const memory = () => ({ d: new Map(), getItem(k) { return this.d.has(k) ? this.d.get(k) : null; }, setItem(k, v) { this.d.set(k, v); } });
const cards = [
  ...Array.from({ length: 20 }, (_, i) => ({ id: `d${i}`, agentId: `a${i % 3}`, state: 'done', at: 100 + i })),
  { id: 'w1', agentId: 'a0', state: 'working', at: 500 },
  { id: 'w2', agentId: 'a1', state: 'working', at: 501 },
  { id: 'q1', agentId: 'a0', state: 'waiting', at: 400 },
];
const anchors = { a0: { x: 0, y: 300 }, a1: { x: 100, y: 300 }, a2: { x: 200, y: 300 } };
const overlap = (a, b) => a.x < b.x + CARD_W && b.x < a.x + CARD_W && a.y < b.y + CARD_H && b.y < a.y + CARD_H;
const anyOverlap = (placed) => placed.some((a, i) => placed.slice(i + 1).some((b) => overlap(a, b)));

describe('run cards on the canvas', () => {
  it('never overlap, with 20 finished and 3 active cards, shown or hidden', () => {
    expect(anyOverlap(layoutCards(cards, anchors, { showDone: true }))).toBe(false);
    expect(anyOverlap(layoutCards(cards, anchors, { showDone: false }))).toBe(false);
  });
  it('keep the active cards on top of every stack, and show them when the finished ones are hidden', () => {
    const hidden = layoutCards(cards, anchors, { showDone: false });
    expect(hidden.map((c) => c.id).sort()).toEqual(['q1', 'w1', 'w2']);
    const all = layoutCards(cards, anchors, { showDone: true });
    for (const column of ['a0', 'a1', 'a2']) {
      const stack = all.filter((c) => c.agentId === column).sort((a, b) => a.y - b.y);
      const firstDone = stack.findIndex((c) => c.state === 'done');
      expect(stack.slice(0, firstDone < 0 ? stack.length : firstDone).every((c) => c.state !== 'done')).toBe(true);
      expect(stack.slice(firstDone < 0 ? stack.length : firstDone).every((c) => c.state === 'done')).toBe(true);
    }
    expect(all.find((c) => c.id === 'w1').z).toBeGreaterThan(all.find((c) => c.id === 'd0').z);
  });
  it('collapses finished cards to a count under their agent', () => {
    expect(earlierCount(cards, 'a0')).toBe(7);
    expect(visibleCards(cards, false).length).toBe(3);
    expect(visibleCards(cards, true).length).toBe(23);
  });
  it('remembers "Show finished" per project', () => {
    const s = memory();
    expect(readShowDone(s, 'p1')).toBe(false);
    saveShowDone(s, 'p1', true);
    expect(readShowDone(s, 'p1')).toBe(true);
    expect(readShowDone(s, 'p2')).toBe(false);
    saveShowDone(s, 'p1', false);
    expect(readShowDone(s, 'p1')).toBe(false);
  });
  it('lets Fit count only what is shown', () => {
    const agents = [{ x: 0, y: 0 }];
    expect(fitBoxes(agents, layoutCards(cards, anchors, { showDone: false })).length).toBe(1 + 3);
    expect(fitBoxes(agents, layoutCards(cards, anchors, { showDone: true })).length).toBe(1 + 23);
  });
  it('clears old finished cards, never one that waits or failed unopened', () => {
    const now = 10_000_000;
    const list = [{ id: 'old', agentId: 'a', state: 'done', at: 1 }, { id: 'wait', agentId: 'a', state: 'waiting', at: 1 }, { id: 'bad', agentId: 'a', state: 'failed', at: 1 }, { id: 'seen', agentId: 'a', state: 'failed', opened: true, at: 1 }];
    expect(pruneDone(list, { now }).map((c) => c.id)).toEqual(['wait', 'bad']);
    expect(pruneDone([{ id: 'fresh', agentId: 'a', state: 'done', at: now - 1000 }], { now, newRun: true })).toEqual([]);
  });
});

describe('the group chat panel', () => {
  it('lists only the people and the chat', () => {
    expect(BRIDGE_PANEL_SECTIONS).toEqual(['People', 'Team chat']);
    const src = readFileSync(new URL('./TeamBridge.jsx', import.meta.url), 'utf8');
    const panel = src.slice(src.indexOf('export function BridgePanel'), src.indexOf('// An informational Teams message'));
    for (const gone of ['Checklist', 'Live test', 'LiveTestSection', 'LiveWorkSection', 'Shared repository', 'Connected through', 'Shared playbook', 'Reserved files', 'Shared tasks', 'Task register', 'Active work']) expect(panel).not.toContain(gone);
    expect(panel).toContain('TeamChat');
    expect(panel).toContain('memberRows');
  });
  it('shows each member with an online status, and marks you', () => {
    const view = { userId: 'a', presence: { p: { connection: 'live', online: ['a', 'b'], away: [], publishing: true } } };
    const rows = memberRows(view, { members: [{ userId: 'a', name: 'sam' }, { userId: 'b', name: 'kim' }, { userId: 'c', name: 'lou' }] }, { id: 'p' });
    expect(rows.map((r) => [r.name, r.you, r.statusText])).toEqual([['sam', true, 'Online'], ['kim', false, 'Online'], ['lou', false, 'Offline']]);
  });
});
