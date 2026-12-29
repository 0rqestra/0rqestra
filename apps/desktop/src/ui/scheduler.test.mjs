import { describe, expect, it } from 'vitest';
import { DEFAULT_ACTIVE_CHATS, MAX_ACTIVE_CHATS, activeLimit, nextToStart, waitReason } from './scheduler.mjs';

const project = { id: 'p', maxActiveChats: 2 };

describe('how many chats work at once', () => {
  it('uses the project’s own limit within the safe range', () => {
    expect(activeLimit({})).toBe(DEFAULT_ACTIVE_CHATS);
    expect(activeLimit({ maxActiveChats: 99 })).toBe(MAX_ACTIVE_CHATS);
    expect(activeLimit({ maxActiveChats: 0 })).toBe(DEFAULT_ACTIVE_CHATS);
  });

  it('says why a chat has to wait', () => {
    expect(waitReason({ project, chatId: 'c1', replying: { 'p:c0': 'r' } })).toBeNull();
    expect(waitReason({ project, chatId: 'c0', replying: { 'p:c0': 'r' } })).toMatch(/already/);
    expect(waitReason({ project, chatId: 'c2', replying: { 'p:c0': 'r', 'p:c1': 's' } })).toMatch(/limit/);
    expect(waitReason({ project, chatId: 'c1', replying: { 'p:c0': 'r' }, writes: true, writers: { 'p:c0': true } })).toMatch(/files/);
    expect(waitReason({ project, chatId: 'c1', replying: { 'other:c0': 'r', 'other:c1': 's' } })).toBeNull();
  });

  it('starts queued messages in order, keeping each chat’s own order', () => {
    const queue = [{ id: '1', projectId: 'p', chatId: 'c0' }, { id: '2', projectId: 'p', chatId: 'c0' }, { id: '3', projectId: 'p', chatId: 'c1' }];
    const run = (replying) => nextToStart(queue, { projects: [project], replying, writers: {} })?.id ?? null;
    expect(run({})).toBe('1');
    expect(run({ 'p:c0': 'r' })).toBe('3');
    expect(run({ 'p:c0': 'r', 'p:c2': 's' })).toBeNull();
  });
});
