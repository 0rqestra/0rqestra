import { describe, expect, it } from 'vitest';
import { INVITED_TEXT, LINK_BROKEN, PENDING_KEY, PENDING_MS, forgetJoin, joinError, joinFromAddress, newSharedProject, parseJoin, pendingJoin, rememberJoin } from './join-link.mjs';

const CODE = '1A2B3C-4D5E6F-7A8B9C-0D1E2F';
const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), has: (k) => m.has(k) }; };

describe('arriving from an invite link', () => {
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
    expect(joinError("Error invoking remote method 'teams:accept-invite': Error: Sign in to Teams first.")).toBe('Sign in to Teams first.');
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
