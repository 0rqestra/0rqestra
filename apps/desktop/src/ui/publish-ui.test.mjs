import { describe, expect, it } from 'vitest';
import { publishAction, publishAddress, publishIntro, publishMenu, publishState, publishVisibility, securityLine } from './publish-ui.mjs';

const view = (over = {}) => ({ state: 'not_deployed', version: null, versions: [], lastError: null, url: null, inApp: false, access: null, owned: true, pending: null, ...over });
const live = (over = {}) => view({ state: 'running', version: 2, versions: [2, 1], url: 'https://padel-3f2a.orqestra-sites.se/', ...over });

describe('the Publish box', () => {
  it('says where the product stands in one word, and why when it failed', () => {
    expect(publishState(view())).toEqual({ tone: 'off', label: 'Not published' });
    expect(publishState(view({ pending: { action: 'deploy', status: 'queued' } }))).toEqual({ tone: 'busy', label: 'Publishing…' });
    expect(publishState(live({ state: 'updating' }))).toEqual({ tone: 'busy', label: 'Updating…' });
    expect(publishState(live())).toEqual({ tone: 'live', label: 'Published' });
    expect(publishState(live({ state: 'stopped' }))).toEqual({ tone: 'off', label: 'Unpublished' });
    expect(publishState(view({ state: 'failed', lastError: 'npm run build exited with 1' }))).toEqual({ tone: 'error', label: 'Could not publish', detail: 'npm run build exited with 1' });
    // A new try is under way: no old error.
    expect(publishState(view({ state: 'failed', lastError: 'x', pending: { action: 'deploy', status: 'running' } })).tone).toBe('busy');
  });

  it('offers Publish, then Update, and waits while hosting works', () => {
    expect(publishAction(view())).toEqual({ label: 'Publish', disabled: false });
    expect(publishAction(live())).toEqual({ label: 'Update', disabled: false });
    expect(publishAction(view({ state: 'failed' }))).toEqual({ label: 'Try again', disabled: false });
    expect(publishAction(view({ state: 'building' }))).toEqual({ label: 'Publishing…', disabled: true });
    // Someone who may only look at the project cannot put it out.
    expect(publishAction(view(), { canEdit: false })).toMatchObject({ label: 'Publish', disabled: true, why: 'You can view this project but not change it.' });
    // On this computer only: the files must be in Orqestra Cloud first (a Publish would only fail).
    expect(publishAction(view(), { inCloud: false })).toMatchObject({ label: 'Publish', disabled: true, cloudFirst: true, why: 'This project is saved on your computer only. Keep its files in Orqestra Cloud first.' });
    expect(publishAction(live(), { inCloud: false })).toEqual({ label: 'Update', disabled: false });
  });

  it('shows the address once it works, with the name apart from the domain', () => {
    expect(publishAddress(live())).toEqual({ kind: 'url', url: 'https://padel-3f2a.orqestra-sites.se/', name: 'padel-3f2a', suffix: '.orqestra-sites.se' });
    expect(publishAddress(view())).toEqual({ kind: 'none', text: 'It gets its own address when you publish it.' });
    // Not an address while it is not running, and never one that is not https.
    expect(publishAddress(live({ state: 'stopped' })).kind).toBe('none');
    expect(publishAddress(live({ url: 'http://padel.example.com/' })).kind).toBe('none');
    expect(publishAddress(view({ state: 'running', inApp: true }))).toEqual({ kind: 'none', text: 'No web address: it opens inside Orqestra.' });
  });

  it('says who can open it, and lets the owner of a published site choose', () => {
    expect(publishVisibility(view())).toEqual({ current: 'private', label: 'Only you can open it', choices: [] });
    const site = publishVisibility(live({ access: 'public' }));
    expect(site.label).toBe('Anyone with the link can open it');
    expect(site.choices).toEqual([
      { id: 'private', label: 'Only you', current: false, confirm: false },
      { id: 'public', label: 'Anyone with the link', current: true, confirm: true },
    ]);
    expect(publishVisibility(live({ owned: false })).choices).toEqual([]);
    // Seen inside the app (Orqestra Dev): the project's members, and nothing to choose.
    expect(publishVisibility(view({ state: 'running', inApp: true }), { shared: true })).toEqual({ current: 'shared', label: 'Everyone in the project can open it', choices: [] });
  });

  it('reports keys in the files by file and kind, and hides the row when nothing could be checked', () => {
    expect(securityLine(null)).toBeNull();
    expect(securityLine({ checked: 0, findings: [] })).toBeNull();
    expect(securityLine({ error: true })).toBeNull();
    expect(securityLine({ loading: true }).tone).toBe('busy');
    expect(securityLine({ checked: 4, findings: [] })).toEqual({ tone: 'ok', text: 'No keys or passwords in the files' });
    expect(securityLine({ checked: 4, findings: [{ file: 'js/app.js', kind: 'a Stripe key' }] })).toEqual({
      tone: 'warn', files: ['js/app.js'], text: 'A key in js/app.js',
      detail: 'A Stripe key. Anyone who can open it can read that file. Keep keys in Secrets instead.',
    });
    expect(securityLine({ checked: 4, findings: [{ file: 'a.js', kind: 'a GitHub token' }, { file: 'b.js', kind: 'a GitHub token' }] }).text).toBe('Keys in 2 files');
  });

  it('explains publishing in the words of the place it goes to', () => {
    expect(publishIntro(view(), 'Padel').text).toBe('Publishing gives Padel its own web address. Visitors see what you published, not the changes you make afterwards, until you publish again.');
    expect(publishIntro(view({ inApp: true }), 'Padel', { shared: true }).text).toMatch(/^Publishing puts Padel on Orqestra's servers, so everyone in the project can open it\./);
  });

  it('keeps Open, a link and Unpublish for when they work', () => {
    expect(publishMenu(view())).toEqual([]);
    expect(publishMenu(live()).map((i) => i.id)).toEqual(['open', 'link', 'unpublish']);
    expect(publishMenu(view({ state: 'running', inApp: true })).map((i) => i.label)).toEqual(['Open it', 'Unpublish']);
    expect(publishMenu(live(), { canEdit: false }).map((i) => i.id)).toEqual(['open', 'link']);
  });
});

describe('a check that could not read everything', () => {
  it('stops publishing and says why, also beside keys it found', () => {
    expect(securityLine({ checked: 0, findings: [], incomplete: 'More than 20000 files.' })).toEqual({ tone: 'warn', blocked: true, text: 'Not every file could be checked for keys', detail: 'More than 20000 files. Publishing is stopped until every file can be checked.' });
    expect(securityLine({ checked: 5, findings: [{ file: 'a.js', kind: 'a GitHub token' }], incomplete: 'x could not be read.' })).toMatchObject({ blocked: true, files: ['a.js'] });
  });
});

describe('a file that could not be read', () => {
  it('is said, and the person decides', () => {
    const line = securityLine({ checked: 3, findings: [], unread: 'The folder locked could not be read.' });
    expect(line).toEqual({ tone: 'warn', text: 'Not every file could be checked for keys', detail: 'The folder locked could not be read. What cannot be read is not sent from this computer.' });
  });
});
