import { describe, expect, it } from 'vitest';
import { cleanTabName, tabMenuItems } from './chat-tabs.mjs';

describe('tabMenuItems', () => {
  it('offers rename, close and new chat', () => {
    expect(tabMenuItems(2).map((i) => i.id)).toEqual(['rename', 'close', 'new']);
  });
  it('leaves out close when it is the only tab', () => {
    expect(tabMenuItems(1).map((i) => i.id)).toEqual(['rename', 'new']);
  });
});

describe('cleanTabName', () => {
  it('trims and folds spaces', () => {
    expect(cleanTabName('  Race   game \n')).toBe('Race game');
  });
  it('keeps the old name when nothing is left', () => {
    expect(cleanTabName('   ')).toBeNull();
    expect(cleanTabName(undefined)).toBeNull();
  });
  it('cuts long names to 50 characters', () => {
    expect(cleanTabName('x'.repeat(80))).toHaveLength(50);
  });
});
