import { describe, expect, it } from 'vitest';
import { INVITED_TEXT, LINK_BROKEN, PENDING_KEY, PENDING_MS, connectJoinedProject, forgetJoin, joinError, joinFromAddress, newSharedProject, parseJoin, pendingJoin, rememberJoin, takeJoinFromAddress } from './join-link.mjs';

const CODE = '1A2B3C-4D5E6F-7A8B9C-0D1E2F';
const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), has: (k) => m.has(k) }; };

describe('arriving from an invite link', () => {
  it('connects only the accepted target, reuses an existing local project and supports web repository projects', async () => {
    const calls = [];
    const target = { id: 'target', name: 'Target', repo: { key: 'repo' } };
    const view = { joinedProjectId: 'target', teams: [{ projects: [{ id: 'decoy' }, target] }] };
    await connectJoinedProject(view, { projects: () => [{ id: 'already-synced', sharedProjectId: 'target' }], web: true,
      link: async (...args) => { calls.push(['link', ...args]); return view; }, adopt: (...a) => calls.push(['adopt', ...a]),
      open: (...a) => calls.push(['open', ...a]), current: () => true });
    expect(calls[0]).toEqual(['link', 'target', 'already-synced']);
    expect(calls[1].slice(0, 5)).toEqual(['adopt', view, 'target', 'Target', 'already-synced']);
    expect(calls[2][1]).toBe('already-synced');
  });

  it('reuses delayed account sync and never opens an old confirmation after another invite arrives', async () => {
    const view = { joinedProjectId: 'target', teams: [{ projects: [{ id: 'target', name: 'Target' }] }] };
    let locals = [], current = true;
    const links = [], opens = [];
    await connectJoinedProject(view, { projects: () => locals, web: false,
      link: async (sp, lid) => { links.push(lid); locals = [{ id: 'late-sync', sharedProjectId: sp }]; return view; },
      adopt: () => {}, open: lid => opens.push(lid), current: () => current });
    expect(links).toEqual(['shared-target', 'late-sync']);
    expect(opens).toEqual(['late-sync']);
    await connectJoinedProject(view, { projects: () => [], web: true,
      link: async () => { current = false; return view; }, adopt: () => { throw new Error('stale adopt'); },
      open: () => { throw new Error('stale open'); }, current: () => current });
    expect(opens).toEqual(['late-sync']);
  });

  it('never guesses the target from an unrelated sync and never checks out a desktop repository', async () => {
    const calls = [];
    const opts = { projects: () => [], web: false, link: async () => { throw new Error('unexpected link'); },
      adopt: (...a) => calls.push(a), open: () => {}, current: () => true };
    await connectJoinedProject({ teams: [{ projects: [{ id: 'decoy' }] }] }, opts);
    expect(calls).toEqual([]);
    await connectJoinedProject({ joinedProjectId: 'target', teams: [{ projects: [{ id: 'target', repo: {} }] }] }, opts);
    expect(calls[0][1]).toBe('target');
  });
  it('consumes first-load and same-document invite fragments without changing query or history state', () => {
    const storage = memory();
    let url = new URL(`https://web.example.org/app/?view=chat#join=${CODE}`);
    const state = { keep: 'history state' };
    const win = { get location() { return url; }, history: { state, replaceState: (s, title, next) => { expect(s).toBe(state); url = new URL(next, url); } } };
    expect(takeJoinFromAddress(win, storage, 1000)).toBe(CODE);
    expect(url.href).toBe('https://web.example.org/app/?view=chat');
    expect(pendingJoin(storage, 1001)).toBe(CODE);
    const second = 'AAAAAA-BBBBBB-CCCCCC-DDDDDD';
    url.hash = `join=${second}`;
    expect(takeJoinFromAddress(win, storage, 2000)).toBe(second);
    expect(url.hash).toBe('');
    expect(pendingJoin(storage, 2001)).toBe(second);
  });

  it('clears malformed invite fragments and stale pending codes but leaves unrelated fragments alone', () => {
    const storage = memory();
    rememberJoin(storage, CODE, 1000);
    const changed = [];
    const win = { location: new URL('https://web.example.org/app/#join=%E0%A4%A'), history: { state: null, replaceState: (...a) => changed.push(a) } };
    expect(takeJoinFromAddress(win, storage, 1001)).toBeNull();
    expect(changed).toHaveLength(1);
    expect(pendingJoin(storage, 1001)).toBeNull();
    win.location.hash = 'preferences';
    expect(takeJoinFromAddress(win, storage, 1002)).toBeUndefined();
    expect(changed).toHaveLength(1);
  });

  it('still returns the current invite for explicit confirmation when session storage is unavailable', () => {
    const win = { location: new URL(`https://web.example.org/app/#join=${CODE}`), history: { state: null, replaceState() {} } };
    expect(takeJoinFromAddress(win, null, 1000)).toBe(CODE);
  });

  it('reads the code only from the part after #', () => {
    expect(joinFromAddress(`https://web.example.org/app/#join=${CODE}`)).toBe(CODE);
    expect(joinFromAddress(`https://web.example.org/app/#join=${CODE.toLowerCase()}`)).toBe(CODE);
    expect(joinFromAddress(`https://web.example.org/app/?join=${CODE}`)).toBeNull();
    expect(joinFromAddress(`https://web.example.org/${CODE}/app/`)).toBeNull();
    expect(joinFromAddress('https://web.example.org/app/#other=1')).toBeNull();
    expect(joinFromAddress('https://web.example.org/app/#join=not-a-code')).toBeNull();
    expect(joinFromAddress(undefined)).toBeNull();
  });

  it('reads a pasted link or code, and nothing else', () => {
    expect(parseJoin(`  https://web.example.org/app/#join=${CODE}\n`)).toBe(CODE);
    expect(parseJoin(CODE)).toBe(CODE);
    expect(parseJoin('hello')).toBeNull();
    expect(parseJoin('#join=%E0%A4%A')).toBeNull();
    expect(parseJoin(null)).toBeNull();
  });

  it('keeps the code for an hour, for this session, and forgets it', () => {
    const s = memory();
    expect(pendingJoin(s, 1000)).toBeNull();
    rememberJoin(s, CODE, 1000);
    expect(pendingJoin(s, 1000 + 59 * 60_000)).toBe(CODE);
    expect(pendingJoin(s, 1000 + PENDING_MS + 1)).toBeNull();
    expect(s.has(PENDING_KEY)).toBe(false);
    rememberJoin(s, CODE, 1000);
    forgetJoin(s);
    expect(pendingJoin(s, 1000)).toBeNull();
    // Storage that refuses writes or holds junk never breaks the page.
    expect(pendingJoin({ getItem: () => '{oops', removeItem: () => { throw new Error('no'); } })).toBeNull();
    expect(() => rememberJoin({ setItem: () => { throw new Error('no'); } }, CODE)).not.toThrow();
  });

  it('says one plain thing when the link does not work, whatever the reason', () => {
    for (const m of ['That invite code was not found. Check it, or ask the owner for a new one.', 'That invite was withdrawn by the team owner. Ask for a new one.', 'That invite has already been used. Ask the owner for a new one.', 'That invite has expired. Ask the owner for a new one.']) expect(joinError(m)).toBe(LINK_BROKEN);
    expect(joinError('That person is already in the team.')).toBe('You are already in this project.');
    expect(joinError("Error invoking remote method 'teams:accept-invite': Error: Sign in to Orqestra first.")).toBe('Sign in to Orqestra first.');
    expect(LINK_BROKEN).not.toMatch(/withdrawn|used|expired/);
    expect(INVITED_TEXT).toBe('You’re invited to a project on Orqestra. Create an account or sign in to join.');
  });

  it('finds the project that joining added', () => {
    const before = { teams: [{ projects: [{ id: 'p0', name: 'Mine' }] }] };
    const after = { teams: [{ projects: [{ id: 'p0', name: 'Mine' }] }, { projects: [{ id: 'p1', name: 'Padel booking' }] }] };
    expect(newSharedProject(before, after)).toEqual({ id: 'p1', name: 'Padel booking' });
    expect(newSharedProject(after, after)).toBeNull();
    expect(newSharedProject(null, { teams: [] })).toBeNull();
  });
});
