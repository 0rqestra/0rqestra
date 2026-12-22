import { describe, expect, it } from 'vitest';
import { HOST_LABEL, HOST_STATES, hostAddress, hostControls, hostLine, hostLogLines, shareChoices } from './hosting-ui.mjs';

const status = (state, extra = {}) => ({ state, version: null, url: null, owned: true, pending: null, lastError: null, versions: [], ...extra });
const URL = 'https://padel-12345678.sites.test/';
const on = (c) => Object.entries(c).filter(([, v]) => v).map(([k]) => k).sort();

describe('hosted project controls', () => {
  it('has a label for every state the backend can report', () => {
    for (const s of HOST_STATES) expect(HOST_LABEL[s]).toBeTruthy();
    expect(hostLine({})).toBe('Not deployed');
    expect(hostLine({ state: 'made-up' })).toBe('Not deployed');
  });

  it('offers only Deploy for a project that is not deployed', () => {
    expect(on(hostControls(status('not_deployed')))).toEqual(['deploy']);
  });

  it('waits while something is going on', () => {
    for (const s of ['queued', 'building', 'starting']) expect(on(hostControls(status(s, { versions: [1] })))).toEqual([]);
  });

  it('lets a running project be stopped, restarted, shared, opened, redeployed and rolled back', () => {
    expect(on(hostControls(status('running', { version: 2, url: URL, versions: [1, 2] })))).toEqual(['copyLink', 'deploy', 'open', 'restart', 'rollback', 'share', 'stop']);
    expect(on(hostControls(status('running', { version: 1, url: URL, versions: [1] })))).not.toContain('rollback');
  });

  it('keeps the address usable while an update is built, because the old version still serves', () => {
    expect(on(hostControls(status('updating', { version: 1, url: URL, versions: [1] })))).toEqual(['copyLink', 'open', 'share']);
    expect(on(hostControls(status('updating', { version: null, url: URL, versions: [] })))).toEqual([]);
  });

  it('can run a stopped project that has a version, and restart or redeploy a failed one', () => {
    expect(on(hostControls(status('stopped', { versions: [1] })))).toEqual(['deploy', 'run']);
    expect(on(hostControls(status('stopped')))).toEqual(['deploy']);
    expect(on(hostControls(status('failed', { versions: [1] })))).toEqual(['deploy', 'restart', 'run']);
  });

  it('turns every hosting control off when the project is shown as running on this computer', () => {
    expect(on(hostControls(status('running', { version: 1, url: URL, versions: [1] }), { where: 'local' }))).toEqual([]);
  });

  it('lets a member of a shared project open it and, as an editor, control it, but never share or make links; a viewer can only open it', () => {
    const member = status('running', { version: 1, url: URL, versions: [1, 2], owned: false, access: 'shared' });
    expect(on(hostControls(member))).toEqual(['deploy', 'open', 'restart', 'rollback', 'stop']);
    expect(on(hostControls(member, { canEdit: false }))).toEqual(['open']);
    // Someone else's private project is not theirs to control.
    expect(on(hostControls(status('running', { version: 1, url: URL, versions: [1], owned: false, access: 'private' })))).toEqual(['open']);
    expect(on(hostControls(status('running', { version: 1, url: URL, versions: [1], pending: { action: 'deploy', status: 'queued' } })))).toEqual(['copyLink', 'open', 'share']);
    expect(on(hostControls(status('stopped', { versions: [1], owned: false, access: 'shared' })))).toEqual(['deploy', 'run']);
    expect(on(hostControls(status('running', { version: 1, url: null, versions: [1] })))).toEqual(['deploy', 'restart', 'stop']);
  });
});

describe('what is shown', () => {
  it('says why a project failed, and shows the version of a running one', () => {
    expect(hostLine(status('failed', { lastError: 'npm run build failed (exit 1).' }))).toBe('Failed: npm run build failed (exit 1).');
    expect(hostLine(status('running', { version: 3 }))).toBe('Running · version 3');
    expect(hostLine(status('running', { version: 3, lastError: 'The new version did not answer.' }))).toBe('Running: The new version did not answer.');
    expect(hostLine(status('failed', { lastError: 'x'.repeat(1000) })).length).toBeLessThan(260);
  });

  it('shows an address only while it works and only a plain https one', () => {
    const live = status('running', { version: 1 });
    expect(hostAddress(live, 'https://padel-12345678.sites.test/')).toBe('https://padel-12345678.sites.test/');
    expect(hostAddress(status('stopped'), 'https://padel-12345678.sites.test/')).toBeNull();
    for (const bad of ['http://x.test/', 'javascript:alert(1)', 'https://user:pw@x.test/', 'not a url', null, 5]) expect(hostAddress(live, bad)).toBeNull();
  });

  it('asks for confirmation before anything becomes public', () => {
    const c = shareChoices('private');
    expect(c.map((x) => x.id)).toEqual(['private', 'shared', 'public']);
    expect(c.find((x) => x.current).id).toBe('private');
    expect(c.filter((x) => x.confirm).map((x) => x.id)).toEqual(['public']);
  });

  it('cleans the log lines it shows', () => {
    expect(hostLogLines(['ok', 'a\u001b[31mred\u0000', 'x'.repeat(900)]).map((l) => l.length)).toEqual([2, 8, 400]);
    expect(hostLogLines(null)).toEqual([]);
    expect(hostLogLines(Array.from({ length: 500 }, (_, i) => `l${i}`), 50)).toHaveLength(50);
  });
});
