// The look the app takes at a project's hosted apps: what it claims, sends to the Manager, starts and leaves alone.
import { describe, expect, it } from 'vitest';
import { publishedCheck } from './verified-delivery.mjs';
import { lastRunCost, newMemory, repairNow, watchOnce } from './verified-delivery-watch.mjs';

const APP = { id: 'p1-0123456789abcdef', name: 'Lobby game', shared: { sharedProjectId: 'p1', key: '0123456789abcdef' }, root: 'game' };
const failed = (over = {}) => ({
  state: 'running', version: 1, versions: [1], lastError: 'Version 2 failed its checks.', log: ['--- checks of the started app ---', 'failed join-by-code: 409'],
  pending: { action: 'deploy', status: 'done', message: null, mine: true }, workspaceVersion: 3,
  verification: { attempt: 2, at: 5, state: 'failed', revision: 6, checks: [{ id: 'join-by-code', title: 'Two players meet', required: true, status: 'failed', detail: '409' }] },
  failure: { kind: 'checks', attempt: 2, at: 5, summary: 'Check failed.', action: 'Fix it.', file: null, revision: 6 }, ...over,
});
const passed = { state: 'running', version: 3, versions: [1, 3], lastError: null, log: [], pending: { action: 'deploy', status: 'done', message: null, mine: true }, failure: null, workspaceVersion: 7, verification: { attempt: 3, at: 9, state: 'passed', revision: 7, checks: [] } };

function setup(view, over = {}) {
  const calls = [];
  const sent = [];
  const api = {
    view: async () => (typeof view === 'function' ? view() : view),
    repairClaim: async (...a) => { calls.push(['claim', ...a]); return 'claim' in over ? over.claim : { claimed: true, recent: [{ attempt: a[2], signature: a[4] }] }; },
    repairReset: async (...a) => { calls.push(['reset', ...a]); },
    request: async (...a) => { calls.push(['request', ...a]); },
  };
  const ctx = { api, live: { view: async () => ({ sync: over.sync ?? { files: 4, pending: 0, conflicts: 0 } }) }, memory: newMemory(), autoRepair: true, startsItself: true, canEdit: true, paid: false, canSend: true, send: (text) => sent.push(text), ...over.ctx };
  return { ctx, calls, sent, look: () => watchOnce([APP], ctx) };
}

describe('a version that failed', () => {
  it('is claimed once and sent to the Manager once', async () => {
    const s = setup(failed());
    const first = await s.look();
    await s.look();
    expect(s.calls).toEqual([['claim', APP.id, APP.shared, 2, 6, 'checks:join-by-code']]);
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).toContain('repair attempt 1 of 3');
    expect(first[APP.id]).toMatchObject({ plan: { act: 'repair', attempt: 1 }, stage: { stage: 'repairing' } });
  });

  it('says the repair did not finish instead of going on saying it is repairing, and does not send it again by itself', async () => {
    const s = setup(failed());
    await s.look();
    s.ctx.stalled = true;
    const seen = await s.look();
    expect(seen[APP.id]).toMatchObject({ plan: { act: 'ask', why: 'stalled' }, stage: { stage: 'failed' } });
    expect(s.sent).toHaveLength(1);
    expect(s.calls.filter((c) => c[0] === 'claim')).toHaveLength(1);
  });

  it('is only offered for a version a person chose to run again', async () => {
    const s = setup(failed({ failure: { ...failed().failure, byHand: true } }));
    expect((await s.look())[APP.id].plan).toEqual({ act: 'ask', why: 'by_hand' });
    expect(s.calls).toEqual([]);
    await repairNow(APP, s.ctx);
    expect(s.sent).toHaveLength(1);
  });

  it('says a person chose it, not that it is repairing, when a version that was sent for repair is rolled back to', async () => {
    let view = failed();
    const s = setup(() => view);
    await s.look();
    const chosen = (at) => failed({ failure: { ...failed().failure, at, byHand: true } });
    view = chosen(20);
    const seen = await s.look();
    expect(seen[APP.id]).toMatchObject({ plan: { act: 'ask', why: 'by_hand' }, stage: { stage: 'failed' } });
    s.ctx.stalled = true;
    expect((await s.look())[APP.id].plan).toEqual({ act: 'ask', why: 'by_hand' });
    s.ctx.stalled = false;
    expect(s.sent).toHaveLength(1);
    expect(s.calls.filter((c) => c[0] === 'claim')).toHaveLength(1);
    // Asked for by the person, it says so for as long as that is the version they chose.
    s.ctx.canSend = true;
    await repairNow(APP, s.ctx);
    expect((await s.look())[APP.id].plan).toMatchObject({ act: 'repair' });
    expect(s.sent).toHaveLength(2);
    // Chosen again later: nothing has been sent since.
    view = chosen(30);
    expect((await s.look())[APP.id].plan).toEqual({ act: 'ask', why: 'by_hand' });
    expect(s.sent).toHaveLength(2);
  });

  it('stops at the number of attempts the project chose', async () => {
    const before = { claimed: true, recent: [{ attempt: 2, signature: 'checks:join-by-code' }, { attempt: 1, signature: 'build:other' }] };
    const one = setup(failed(), { claim: before, ctx: { maxRepairs: 1 } });
    expect((await one.look())[APP.id].plan).toEqual({ act: 'stop', why: 'attempts', of: 1 });
    expect(one.sent).toEqual([]);
    const five = setup(failed(), { claim: before, ctx: { maxRepairs: 5 } });
    await five.look();
    expect(five.sent[0]).toContain('repair attempt 2 of 5');
  });

  it('waits while the Manager is busy, and is left to the computer of whoever asked for it', async () => {
    const busy = setup(failed(), { ctx: { canSend: false } });
    expect((await busy.look())[APP.id].plan).toEqual({ act: 'wait', why: 'busy' });
    expect(busy.calls).toEqual([]);
    busy.ctx.canSend = true;
    await busy.look();
    expect(busy.sent).toHaveLength(1);
    const theirs = setup(failed({ pending: { action: 'deploy', status: 'done', message: null, mine: false } }));
    expect((await theirs.look())[APP.id].plan).toEqual({ act: 'wait', why: 'other' });
    expect(theirs.calls).toEqual([]);
  });

  it('is only offered when repair is off, when runs cost money, or when the machine is at fault', async () => {
    for (const [ctx, why] of [[{ autoRepair: false }, 'off'], [{ paid: true }, 'paid']]) {
      const s = setup(failed(), { ctx });
      expect((await s.look())[APP.id].plan).toEqual({ act: 'ask', why });
      expect(s.calls).toEqual([]);
      await repairNow(APP, s.ctx);
      expect(s.sent).toHaveLength(1);
    }
    const machine = setup(failed({ failure: { kind: 'start', attempt: 2, at: 5, summary: 'no room', action: '', file: null, revision: 6 } }));
    expect((await machine.look())[APP.id].plan).toEqual({ act: 'stop', why: 'machine' });
    expect(machine.calls).toEqual([]);
  });

  it('stays unsent when another computer took it, or the database cannot keep claims', async () => {
    const taken = setup(failed(), { claim: { claimed: false, recent: [] } });
    expect((await taken.look())[APP.id].plan).toEqual({ act: 'skip' });
    const none = setup(failed(), { claim: null });
    expect((await none.look())[APP.id].plan).toEqual({ act: 'stop', why: 'unavailable' });
    expect([...taken.sent, ...none.sent]).toEqual([]);
  });
});

describe('a version that passed, and a new app', () => {
  it('starts the count of attempts again, once', async () => {
    const s = setup(passed);
    await s.look();
    await s.look();
    expect(s.calls).toEqual([['reset', APP.id, APP.shared]]);
  });

  it('is deployed by itself once its files are synced, and only then', async () => {
    const fresh = { state: 'not_deployed', version: null, versions: [], lastError: null, log: [], pending: null, verification: null, failure: null };
    const waiting = setup(fresh, { sync: { files: 4, pending: 2, conflicts: 0 } });
    await waiting.look();
    expect(waiting.calls).toEqual([]);
    const ready = setup(fresh);
    await ready.look();
    await ready.look();
    expect(ready.calls).toEqual([['request', APP.id, 'deploy', { root: 'game' }, APP.shared, APP.name]]);
    const guest = setup(fresh, { ctx: { startsItself: false } });
    await guest.look();
    expect(guest.calls).toEqual([]);
  });
});

describe('what the last run cost', () => {
  it('is paid when anything in it or its chain was charged, and unknown counts as paid', () => {
    expect(lastRunCost([{ kind: 'team', run: { id: 'a', usageEntries: [{ costMicros: null }] } }])).toBe(false);
    expect(lastRunCost([{ kind: 'team', run: { id: 'a', usageEntries: [{ costMicros: 12 }] } }])).toBe(true);
    expect(lastRunCost([{ kind: 'team', run: { id: 'a', usageEntries: [], chain: { id: 'a', spentMicros: 5 } } }])).toBe(true);
    expect(lastRunCost([{ kind: 'user', text: 'hello' }])).toBe(true);
  });
});

describe('a version that lacked a file the project had', () => {
  const SHA = 'c'.repeat(64);
  const missing = () => failed({ failure: { kind: 'missing_file', attempt: 2, at: 5, summary: 'Missing required module: ./match.js', action: '', file: 'match.js', revision: 6 } });
  const files = (entries, restored, fail = false) => ({
    history: async () => entries,
    restore: async (...a) => { if (fail) throw new Error('gone'); restored.push(a); },
  });
  const deleted = [{ version: 4, kind: 'delete', path: 'game/match.js', from: null, base: SHA, sha256: null }];

  it('gets it back from the history, without the Manager, also when it is busy and runs cost money', async () => {
    const restored = [];
    const s = setup(missing(), { ctx: { files: files(deleted, restored), paid: true, canSend: false } });
    const seen = await s.look();
    expect(seen[APP.id]).toMatchObject({ plan: { act: 'restored', file: 'game/match.js' }, stage: { stage: 'repairing' } });
    await s.look();
    expect(restored).toEqual([['p1', 'game/match.js', SHA]]);
    expect(s.sent).toEqual([]);
    expect(s.calls.filter((c) => c[0] === 'claim')).toHaveLength(1);
  });

  it('asks the Manager when the history has no deletion of it, and a person when putting it back fails', async () => {
    const restored = [];
    const never = setup(missing(), { ctx: { files: files([], restored) } });
    await never.look();
    expect(never.sent).toHaveLength(1);
    expect(restored).toEqual([]);
    const gone = setup(missing(), { ctx: { files: files(deleted, restored, true) } });
    expect((await gone.look())[APP.id].plan).toEqual({ act: 'ask', why: 'restore' });
    expect(gone.sent).toEqual([]);
  });

  it('puts nothing back when repair is off', async () => {
    const restored = [];
    const off = setup(missing(), { ctx: { files: files(deleted, restored), autoRepair: false } });
    expect((await off.look())[APP.id].plan).toEqual({ act: 'ask', why: 'off' });
    expect(restored).toEqual([]);
  });
});

describe('what the run says about the published app', () => {
  // The workspace view as this computer last synced it: long after the run ended, unless said otherwise.
  const files = (head, pending = 0, sync = {}) => ({ head, sync: { files: 4, pending, conflicts: 0, lastSyncAt: 1_000_000, version: head, ...sync } });
  const check = (view, live, run = { endedAt: 4 }) => publishedCheck({ a: { view, files: live } }, run);
  const broken = failed({ version: 2, versions: [1, 2] });

  it('reads the files of the workspace with every look', async () => {
    const s = setup(passed);
    expect((await s.look())[APP.id].files).toMatchObject({ sync: { pending: 0 } });
  });

  it('is failed, with the reason, when the checks ran after the run or on the files as they are', () => {
    // Built in a local project and moved to the cloud afterwards: the check is newer than the run.
    expect(check(broken, undefined)).toEqual({ state: 'failed', kind: 'checks', reason: 'Two players meet: 409', changed: false });
    expect(check(broken, files(6), { endedAt: 99 })).toMatchObject({ state: 'failed', changed: false });
    expect(check(broken, files(9))).toMatchObject({ state: 'failed', changed: true });
    // A sleeping app of an older worker reports no version.
    expect(check({ ...broken, version: null, asleep: true }, undefined)).toMatchObject({ state: 'failed' });
  });

  it('is not yet verified when the check is of other files than the run left', () => {
    expect(check(broken, files(9), { endedAt: 99 })).toEqual({ state: 'unverified' });
    expect(check(passed, files(8), { endedAt: 4 })).toEqual({ state: 'unverified' });
    expect(check(passed, files(7, 2), { endedAt: 99 })).toEqual({ state: 'unverified' });
  });

  it('never says passed before this computer has synced what the run wrote', () => {
    const run = { endedAt: 100_000 };
    const unsure = { state: 'unverified' };
    // The run just changed files: the view is from before it, and still shows the old version with nothing to send.
    expect(check(passed, files(7, 0, { lastSyncAt: 90_000 }), run)).toEqual(unsure);
    // A sync that ended right after the run may not have seen the last files.
    expect(check(passed, files(7, 0, { lastSyncAt: 105_000 }), run)).toEqual(unsure);
    expect(check(passed, files(7, 0, { lastSyncAt: 120_000 }), run)).toEqual({ state: 'passed' });
    // No view, no sync yet, files kept back or not sendable, or a run whose end is not known.
    expect(check(passed, undefined, run)).toEqual(unsure);
    expect(check(passed, files(7, 0, { lastSyncAt: null }), run)).toEqual(unsure);
    expect(check(passed, files(7, 0, { held: 1 }), run)).toEqual(unsure);
    expect(check(passed, files(7, 0, { readOnly: true }), run)).toEqual(unsure);
    expect(check(passed, { ...files(7), bridge: { withheld: [{ path: 'game/a.js' }], clashes: [] } }, run)).toEqual(unsure);
    expect(check(passed, files(7), {})).toEqual(unsure);
    // A check made after the run can still be of files from before it was all sent.
    expect(check({ ...passed, verification: { ...passed.verification, at: 200_000 } }, files(7, 0, { lastSyncAt: 90_000 }), run)).toEqual(unsure);
    // The same for a failure that is older than the run: it is not said of the new files from a view of before them.
    expect(check(failed({ version: 2, versions: [1, 2] }), files(6, 0, { lastSyncAt: 90_000 }), run)).toEqual(unsure);
  });

  it('knows the version from the sync also where the Live view reads no change list', () => {
    expect(check(passed, files(null, 0, { version: 7 }))).toEqual({ state: 'passed' });
    expect(check(passed, files(null))).toEqual({ state: 'unverified' });
    expect(check(passed, files(8, 0, { version: 7 }))).toEqual({ state: 'unverified' });
  });

  it('is passed, verifying or being published', () => {
    expect(check(passed, files(7), { endedAt: 99 })).toEqual({ state: 'passed' });
    expect(check({ ...passed, verification: { ...passed.verification, state: 'running' } }, files(7))).toEqual({ state: 'verifying' });
    expect(check({ ...passed, pending: { status: 'queued' } }, files(8))).toEqual({ state: 'publishing' });
    expect(publishedCheck({}, { endedAt: 4 })).toEqual({ state: 'unverified' });
  });
});

describe('a published app that waits for a person, and commands that publish nothing', () => {
  const files = { head: 7, sync: { files: 4, pending: 0, conflicts: 0, lastSyncAt: 1_000_000, version: 7 } };
  const check = (view) => publishedCheck({ a: { view, files } }, { endedAt: 4 });
  const row = (id, status, detail = '') => ({ id, title: id, required: true, status, detail });
  const waiting = (rows) => ({ ...passed, verification: { attempt: 3, at: 9, state: 'waiting', revision: 7, checks: rows } });
  const person = 'For a person to check.';

  it('says what is left for a person, and never that it passed', () => {
    expect(check(waiting([row('home', 'passed'), row('a', 'waiting', person), row('b', 'waiting', person)]))).toEqual({ state: 'manual', count: 2 });
    expect(check(waiting([row('a', 'waiting', person), row('b', 'waiting', 'There is no browser for checks on this server.')]))).toEqual({ state: 'waiting' });
    expect(check(waiting([]))).toEqual({ state: 'unverified' });
    // Of other files than the ones here now: nothing is claimed.
    expect(publishedCheck({ a: { view: waiting([row('a', 'waiting', person)]), files: { ...files, head: 9 } } }, { endedAt: 4 })).toEqual({ state: 'unverified' });
  });

  it('is not being published while it is stopped, started or restarted, and a stop changes nothing that was checked', () => {
    for (const action of ['stop', 'start', 'restart']) {
      expect(check({ ...passed, pending: { action, status: 'running' } })).toEqual({ state: 'passed' });
    }
    expect(check({ ...passed, state: 'stopped', version: null })).toEqual({ state: 'passed' });
    expect(check({ ...passed, state: 'stopped', version: null, pending: { action: 'stop', status: 'running' }, verification: null })).toEqual({ state: 'unverified' });
    expect(check({ ...passed, verification: null, pending: { action: 'deploy', status: 'running' } })).toEqual({ state: 'publishing' });
    expect(check({ ...passed, verification: null, state: 'building' })).toEqual({ state: 'publishing' });
  });
});
