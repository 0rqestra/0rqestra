import { describe, expect, it } from 'vitest';
import { deltaBatcher, saveBatcher, workIsLive } from './stream-batch.mjs';
import { applyChatEvent } from './live-chat.mjs';

// A frame the test runs by hand.
function frames() {
  const queue = [];
  return { schedule: (fn) => queue.push(fn), run: () => queue.splice(0).forEach((fn) => fn()), get size() { return queue.length; } };
}

describe('the words of a reply are shown together once a frame', () => {
  it('joins the pieces of one reply into one event per frame', () => {
    const f = frames();
    const seen = [];
    const words = deltaBatcher((id, e) => seen.push([id, e]), f.schedule);
    for (const t of ['Hel', 'lo', ' wor', 'ld']) words.push('r1', { type: 'delta', text: t });
    expect(seen).toEqual([]);
    expect(f.size).toBe(1);
    f.run();
    expect(seen).toEqual([['r1', { type: 'delta', text: 'Hello world' }]]);
  });

  it('keeps the order: the words before any other event are shown first', () => {
    const f = frames();
    const seen = [];
    const words = deltaBatcher((id, e) => seen.push(e.type === 'delta' ? `delta:${e.text}` : e.type), f.schedule);
    words.push('r1', { type: 'delta', text: 'Thinking ' });
    words.push('r1', { type: 'delta', text: 'about it' });
    words.push('r1', { type: 'routed', restart: true });
    words.push('r1', { type: 'delta', text: 'Fresh start' });
    words.push('r1', { type: 'completed', text: 'Fresh start.' });
    expect(seen).toEqual(['delta:Thinking about it', 'routed', 'delta:Fresh start', 'completed']);
    // The frame comes later and finds nothing left to show.
    f.run();
    expect(seen).toHaveLength(4);
  });

  it('gives the reply the same text as one event per piece did', () => {
    const f = frames();
    const pieces = ['# Plan', '\n\n1. ', '**Hero**', ' first', '\n2. Menu'];
    let joined = { text: '', status: 'streaming' };
    const words = deltaBatcher((id, e) => { joined = applyChatEvent(joined, e); }, f.schedule);
    let oneByOne = { text: '', status: 'streaming' };
    for (const t of pieces) {
      words.push('r1', { type: 'delta', text: t });
      oneByOne = applyChatEvent(oneByOne, { type: 'delta', text: t });
    }
    f.run();
    expect(joined.text).toBe(oneByOne.text);
  });

  it('keeps two replies apart', () => {
    const f = frames();
    const seen = [];
    const words = deltaBatcher((id, e) => seen.push([id, e.text ?? e.type]), f.schedule);
    words.push('a', { type: 'delta', text: 'one ' });
    words.push('b', { type: 'delta', text: 'two ' });
    words.push('a', { type: 'delta', text: 'three' });
    words.push('b', { type: 'failed' });
    f.run();
    expect(seen).toEqual([['b', 'two '], ['b', 'failed'], ['a', 'one three']]);
  });

  it('draws a fast reply a few times instead of once per piece', () => {
    const f = frames();
    let draws = 0;
    const words = deltaBatcher(() => { draws += 1; }, f.schedule);
    // 300 pieces over five frames (about 60 a frame, a fast model).
    for (let frame = 0; frame < 5; frame += 1) {
      for (let i = 0; i < 60; i += 1) words.push('r1', { type: 'delta', text: 'x' });
      f.run();
    }
    expect(draws).toBe(5);
  });
});

describe('saving waits while work is live', () => {
  const clock = () => {
    let now = 0;
    const timers = [];
    return {
      schedule: (fn, ms) => { const t = { at: now + ms, fn }; timers.push(t); return t; },
      cancel: (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
      advance(ms) {
        now += ms;
        for (const t of [...timers].sort((a, b) => a.at - b.at)) if (t.at <= now && timers.includes(t)) { timers.splice(timers.indexOf(t), 1); t.fn(); }
      },
    };
  };

  it('saves each change at once at rest', () => {
    const writes = [];
    const saver = saveBatcher((v) => writes.push(v), clock());
    saver.save('a');
    saver.save('b');
    expect(writes).toEqual(['a', 'b']);
    expect(saver.pending()).toBe(false);
  });

  it('saves the newest projects about once a second while a reply is written', () => {
    const c = clock();
    const writes = [];
    const saver = saveBatcher((v) => writes.push(v), { wait: 1000, ...c });
    // 300 changes in three seconds, one every 10 ms.
    for (let i = 1; i <= 300; i += 1) {
      saver.save(i, true);
      c.advance(10);
    }
    expect(writes).toEqual([100, 200, 300]);
  });

  it('saves at once when the work ends, and whatever waits when the window closes', () => {
    const c = clock();
    const writes = [];
    const saver = saveBatcher((v) => writes.push(v), { wait: 1000, ...c });
    saver.save('streaming 1', true);
    saver.save('streaming 2', true);
    expect(writes).toEqual([]);
    saver.save('done', false);
    expect(writes).toEqual(['done']);
    c.advance(2000);
    expect(writes).toEqual(['done']);
    saver.save('typing again', true);
    expect(saver.pending()).toBe(true);
    saver.flush();
    expect(writes).toEqual(['done', 'typing again']);
    saver.flush();
    expect(writes).toHaveLength(2);
  });

  it('knows when work is live', () => {
    expect(workIsLive([])).toBe(false);
    expect(workIsLive([{ messages: [{ status: 'done' }, { kind: 'user' }] }])).toBe(false);
    expect(workIsLive([{ messages: [] }, { messages: [{ status: 'streaming' }] }])).toBe(true);
    expect(workIsLive([{ messages: [{ planning: { status: 'running' } }] }])).toBe(true);
    expect(workIsLive([{ messages: [{ kind: 'team', run: { status: 'running' } }] }])).toBe(true);
    expect(workIsLive([{ messages: [{ kind: 'team', run: { status: 'completed' } }] }])).toBe(false);
    expect(workIsLive(null)).toBe(false);
  });
});
