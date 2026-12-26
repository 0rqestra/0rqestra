import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { ago, buildRows, defaultExpanded, fileLink, heading, localOnlyNote, noteStatusText, parseFileLink, queueSummary, statusInfo } from './live-ui.mjs';

const e = (path, status = 'same') => ({ path, status, unseen: status !== 'same' });

describe('live view text', () => {
  it('names who builds', () => {
    expect(heading({ you: { isBuilder: false }, builderName: 'Edwin' })).toBe('Edwin bygger · Live');
    expect(heading({ you: { isBuilder: true }, builderName: 'Edwin' })).toBe('Du bygger · Live');
  });
  it('shows folders first and opens the ones with changes', () => {
    const entries = [e('README.md'), e('server/index.js', 'changed'), e('server/util.js'), e('ui/page.js')];
    const open = defaultExpanded(entries);
    expect([...open]).toEqual(['server']);
    const rows = buildRows(entries, open);
    expect(rows.map((r) => `${r.kind}:${r.path}`)).toEqual(['dir:server', 'file:server/index.js', 'file:server/util.js', 'dir:ui', 'file:README.md']);
    expect(rows[0].changes).toBe(1);
  });
  it('marks status with a symbol and a word, not only a colour', () => {
    expect(statusInfo('new')).toEqual({ mark: '+', text: 'New' });
    expect(statusInfo('deleted').text).toBe('Removed');
  });
  it('says when', () => {
    expect(ago(1000, 1000)).toBe('just now');
    expect(ago(10_000, 100_000)).toBe('2 min ago');
  });
  it('round-trips a file link for the chat', () => {
    expect(fileLink('src/a b.js', 12)).toBe('orq://file/src/a%20b.js#L12');
    expect(parseFileLink('orq://file/src/a%20b.js#L12')).toEqual({ path: 'src/a b.js', line: 12 });
    expect(parseFileLink('https://example.com')).toBeNull();
  });
  it('says why an idea waits', () => {
    expect(noteStatusText({ status: 'blocked', reason: 'Collides with server/index.js (Edwin).' })).toBe('Collides: server/index.js (Edwin).');
    expect(queueSummary({ waiting: 1, blocked: 2 })).toBe('1 waiting · 2 collide');
  });
});

// A partner's copy is read-only while the live view is on. Without a word about it, "applied" changes look
// shared although they never leave the computer.
describe('changes that stay on this computer', () => {
  const view = (readOnly, role = 'member') => ({
    status: 'signed_in',
    sync: { sp: { readOnly } },
    teams: [{ members: [{ role: 'owner', name: 'Ann' }, { role, name: 'Bob', isYou: true }], projects: [{ id: 'sp', link: { localProjectId: 'shared-sp' } }] }],
  });

  it('says why, and who can change it', () => {
    expect(localOnlyNote(view(true), 'shared-sp')).toBe('The live view is on, so only Ann changes the shared files. Changes made on this computer stay here until Ann turns it off (Live, then Turn off).');
    expect(localOnlyNote(view(true, 'viewer'), 'shared-sp')).toBe('You can view this project but not change it. Changes made on this computer stay here.');
  });

  it('says nothing when changes do reach the shared project', () => {
    expect(localOnlyNote(view(false), 'shared-sp')).toBe(null);
    expect(localOnlyNote(view(true), 'another-project')).toBe(null);
    expect(localOnlyNote({ status: 'signed_out' }, 'shared-sp')).toBe(null);
    expect(localOnlyNote(null, 'shared-sp')).toBe(null);
  });

  it('is shown on the run card, outside its details, and in the review', () => {
    const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
    expect(read('./TeamRun.jsx')).toContain('{!running && localOnly && wroteFiles && <p className="team-integration check-blocked" role="status">{localOnly}</p>}');
    expect(read('./RunReview.jsx')).toContain('{localOnly && <div className="review-access" role="alert"><span>{localOnly}</span></div>}');
    const app = read('./App.jsx');
    expect(app).toContain('localOnly={localOnlyNote(teamsView,project.id)}');
    expect(app).toContain('localOnly={localOnlyNote(teamsView,dialog.projectId)}');
  });
});
