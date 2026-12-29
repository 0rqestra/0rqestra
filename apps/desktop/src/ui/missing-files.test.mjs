import { describe, expect, it } from 'vitest';
import { missingLine, otherRuns, selectable } from './missing-files.mjs';

const m = (over) => ({ path: 'history.js', neededBy: ['server.js'], state: 'waiting', here: false, outdated: false, runId: 'r1', agent: 'Bob', reason: null, ...over });

describe('files the chosen ones need', () => {
  it('says where each one is', () => {
    expect(missingLine(m(), 'r2')).toBe('server.js needs history.js, which an earlier run made and nobody has applied (by Bob).');
    expect(missingLine(m({ here: true, neededBy: ['a.js', 'b.js'] }), 'r1')).toBe('a.js and b.js need history.js, which is not selected.');
    expect(missingLine(m({ state: 'blocked', reason: 'Its task did not pass: no' }), 'r2')).toContain('cannot be applied. Its task did not pass');
    expect(missingLine(m({ outdated: true }), 'r2')).toContain('newer version of it is waiting from another run');
    expect(missingLine(m({ state: 'nowhere', runId: null, agent: null }), 'r2')).toContain('not in the project');
  });
  it('offers what can be selected here, and names the other runs once', () => {
    const missing = [m({ here: true, path: 'a.js', runId: 'r2' }), m(), m({ path: 'b.js' }), m({ state: 'blocked', runId: 'r0' })];
    expect(selectable(missing)).toEqual(['a.js']);
    expect(otherRuns(missing, 'r2')).toEqual(['r1']);
  });
});
