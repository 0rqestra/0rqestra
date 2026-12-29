import { describe, expect, it } from 'vitest';
import { WITHHELD_TEXT } from '../main/live/live-filter.ts';
import { BRANCH_RULE, GITHUB_OR_CLOUD, LIMITS_TEXT, introText, NOTE_MAX, WITHHELD_WORDS, disabledReason, entryLine, newestShares, outcomeLines, planSummary, sendState, shown, gateSummary, VERIFIED_HELP } from './share-ui.mjs';

const project = { link: { localProjectId: 'p' }, workspace: { kind: 'managed', status: 'ready' } };
const team = { members: [{ isYou: true, role: 'member' }] };
const record = { key: 'characters', name: 'Characters', folders: ['characters/'] };
const plan = (o = {}) => ({ toSend: [{ path: 'characters/hero.png', size: 2048 }], toRemove: [], unchanged: 0, withheld: [], tooLarge: [], clashes: [], bytes: 2048, blocked: null, ...o });
const outcome = (o = {}) => ({ sent: [], removed: [], unchanged: 0, withheld: [], tooLarge: [], clashes: [], pending: false, ...o });

describe('why the Share button is off', () => {
  it('gives one line for each reason, and nothing when Share can be used', () => {
    expect(disabledReason({ project, team, record, running: false })).toBeNull();
    expect(disabledReason({ project: { ...project, workspace: { kind: 'remote', status: 'ready' } }, team, record })).toMatch(/Orqestra Cloud/);
    expect(disabledReason({ project: { ...project, workspace: { kind: 'managed', status: 'provisioning' } }, team, record })).toMatch(/Orqestra Cloud/);
    expect(disabledReason({ project: { ...project, workspace: null }, team, record })).toMatch(/Orqestra Cloud/);
    expect(disabledReason({ project: { workspace: project.workspace }, team, record })).toMatch(/no folder on this computer/);
    expect(disabledReason({ project, team: { members: [{ isYou: true, role: 'viewer' }] }, record })).toMatch(/view this project but not share/);
    expect(disabledReason({ project, team, record: { ...record, folders: [] } })).toMatch(/no folders yet/);
    expect(disabledReason({ project, team, record, running: true })).toBe('A Share is already running.');
  });
});

describe('the plan, shown before anything is sent', () => {
  it('counts the files and the removals, lists the names as written, and says when there is nothing', () => {
    const s = planSummary(plan({ toSend: [{ path: 'Sprite Sheet.png', size: 1 }, { path: 'åäö/hatt & kappa.png', size: 1 }], toRemove: ['a/old.txt'], bytes: 3 * 1024 * 1024 }));
    expect(s.lines).toEqual(['2 files to share (3.0 MB).', '1 file you removed will be removed from the live copy.']);
    expect(s.files).toEqual(['Sprite Sheet.png', 'åäö/hatt & kappa.png']);
    expect(planSummary(plan({ toSend: [], bytes: 0 })).lines).toEqual(['Nothing to share: the live copy already has everything in this area.']);
  });

  it('lists what is held back with the reason, what is too large, and what someone else changed, and passes on a refusal', () => {
    const s = planSummary(plan({ withheld: [{ path: 'characters/.env', why: 'secret' }, { path: 'characters/notes-secret.json', why: 'looks-secret' }], tooLarge: [{ path: 'characters/huge.bin', size: 30 * 1024 * 1024 }], clashes: ['characters/doc.txt'], blocked: 'Too many files for one Share (60; the limit is 50).' }));
    expect(s.held).toEqual([{ path: 'characters/.env', why: 'A key or credential file.' }, { path: 'characters/notes-secret.json', why: 'The name looks like a secret.' }]);
    expect(s.tooLarge).toEqual([{ path: 'characters/huge.bin', why: '30 MB: files over 25 MB are never shared.' }]);
    expect(s.clashes).toEqual(['characters/doc.txt']);
    expect(s.blocked).toMatch(/Too many files/);
    expect(LIMITS_TEXT).toMatch(/50 files and 100 MB/);
    expect(LIMITS_TEXT).toMatch(/over 25 MB is never shared/);
  });

  it('shows Windows paths (backslashes) as the same path on every system', () => {
    expect(shown('characters\\sprites\\Sprite Sheet.png')).toBe('characters/sprites/Sprite Sheet.png');
    const s = planSummary(plan({ toSend: [{ path: 'characters\\hero.png', size: 1 }], withheld: [{ path: 'characters\\.env', why: 'secret' }], clashes: ['characters\\doc.txt'] }));
    expect(s.files).toEqual(['characters/hero.png']);
    expect(s.held[0].path).toBe('characters/.env');
    expect(s.clashes).toEqual(['characters/doc.txt']);
    expect(entryLine({ name: 'Edwin', areaKey: 'characters', files: ['a\\b.png'], removed: 0, unnamed: 0, held: 0, note: '', at: '' }).files).toEqual(['a/b.png']);
  });

  it('keeps the button off until there is a plan with something in it, and never sends a refused or too long note', () => {
    expect(sendState({ plan: null, note: '', busy: false }).disabled).toBe(true);
    expect(sendState({ plan: plan({ toSend: [] }), note: '', busy: false }).disabled).toBe(true);
    expect(sendState({ plan: plan({ blocked: 'full' }), note: '', busy: false }).disabled).toBe(true);
    expect(sendState({ plan: plan(), note: '', busy: true }).disabled).toBe(true);
    expect(sendState({ plan: plan(), note: 'x'.repeat(NOTE_MAX + 1), busy: false }).disabled).toBe(true);
    expect(sendState({ plan: plan(), note: 'added hat', busy: false })).toEqual({ disabled: false, label: 'Share 1 file' });
    expect(sendState({ plan: plan({ withheld: [{ path: 'a/.env', why: 'secret' }] }), note: '', busy: false }).label).toBe('Share the rest: 1 file');
    expect(sendState({ plan: plan({ toSend: [], toRemove: ['a/x'] }), note: '', busy: false })).toEqual({ disabled: false, label: 'Share the removals' });
  });
});

describe('after the click', () => {
  it('says the files were shared and the announcement is unavailable, without undoing the share', () => {
    const lines = outcomeLines(outcome({ sent: ['a/x.png', 'a/y.png'], announced: false, announceProblem: "Shared, but the announcement is unavailable: your team's database does not have it yet." }));
    expect(lines[0]).toBe('Shared 2 files.');
    expect(lines.at(-1)).toMatch(/Shared, but the announcement is unavailable/);
    expect(outcomeLines(outcome({ sent: ['a/x.png'], announced: false }))).toContain('Shared, but the announcement is unavailable.');
    expect(outcomeLines(outcome({ sent: ['a/x.png'], announced: true }))).toEqual(['Shared 1 file.']);
  });

  it('reports a lost connection, a refusal, files that are not confirmed yet, and files left alone', () => {
    expect(outcomeLines(outcome({ pending: true, failed: { kind: 'offline', message: 'Saved in your live copy, but not uploaded yet (down). It uploads when you are back online.' } }))).toEqual(['Saved in your live copy, but not uploaded yet (down). It uploads when you are back online.']);
    expect(outcomeLines(outcome({ failed: { kind: 'blocked', message: 'The live view is on, so the builder\'s changes are already shared.' } }))).toEqual(["The live view is on, so the builder's changes are already shared."]);
    expect(outcomeLines(outcome({ sent: ['a/x'], pending: true })).join(' ')).toMatch(/not confirmed as uploaded yet/);
    expect(outcomeLines(outcome({ sent: ['a/x'], clashes: ['a\\doc.txt'] })).join(' ')).toMatch(/left as they are: a\/doc\.txt/);
    expect(outcomeLines(outcome({ waitingRemovals: 25 }))).toEqual(["25 removals wait for your confirmation in the project's Workspace settings. Nothing is removed for your teammates until then."]);
    expect(outcomeLines(outcome())).toEqual(['Nothing was shared.']);
  });
});

describe('what teammates see', () => {
  const entry = { id: '1', areaKey: 'characters', name: 'Edwin', note: 'added hat, needs the sprite sheet', files: ['Sprite Sheet.png', 'åäö/hatt.png'], removed: 1, held: 2, unnamed: 3, at: '2026-12-20T10:00:00Z' };
  it('names who, when, which area, the note and the files as written, with the counts', () => {
    const e = entryLine(entry, 'Characters', (at) => `at ${at}`);
    expect(e).toMatchObject({ headline: 'Edwin shared Characters', when: 'at 2026-12-20T10:00:00Z', note: 'added hat, needs the sprite sheet', files: ['Sprite Sheet.png', 'åäö/hatt.png'] });
    expect(e.counts).toBe('2 files, 1 removed, 3 more not named, 2 held back');
    expect(entryLine({ ...entry, files: [], removed: 0, held: 0, unnamed: 0, note: '' }, undefined).headline).toBe('Edwin shared characters');
  });

  it('lists the newest first and at most ten', () => {
    const list = Array.from({ length: 12 }, (_, i) => ({ id: String(i), at: `2026-12-20T10:${String(i).padStart(2, '0')}:00Z` }));
    const n = newestShares(list.slice().reverse());
    expect(n).toHaveLength(10);
    expect(n[0].id).toBe('11');
    expect(newestShares(undefined)).toEqual([]);
  });
});

describe('the words match the main process', () => {
  it('uses the same held-back texts as the live filter', () => {
    expect(WITHHELD_WORDS).toEqual(WITHHELD_TEXT);
  });
});

describe('the warning about tasks that are not verified', () => {
  const gate = (...t) => ({ unverified: t.map(([key, title, state]) => ({ key, title, state })) });
  it('says nothing when every task here passed, or there are none', () => {
    expect(gateSummary(undefined)).toBeNull();
    expect(gateSummary(gate())).toBeNull();
    expect(sendState({ plan: plan(), note: '', busy: false, gate: gate() }).label).toBe('Share 1 file');
  });

  it('counts the tasks, names each with its state in words, and explains what verified means', () => {
    const one = gateSummary(gate(['a', 'Write chapter 4', 'working']));
    expect(one.line).toBe('1 task in this area is not verified.');
    expect(one.items).toEqual(['Write chapter 4 (still working)']);
    const many = gateSummary(gate(['a', 'A', 'failed'], ['b', 'B', 'blocked'], ['c', 'C', 'not_checked'], ['d', '', 'working'], ['e', 'E', 'working'], ['f', 'F', 'working']));
    expect(many.line).toBe('6 tasks in this area are not verified.');
    expect(many.items).toEqual(['A (failed)', 'B (blocked)', 'C (not checked yet)', 'd (still working)', 'E (still working)']);
    expect(many.more).toBe(1);
    expect(many.help).toBe(VERIFIED_HELP);
    expect(VERIFIED_HELP).toMatch(/reviewer approved/);
    expect(VERIFIED_HELP).toMatch(/delivery check passed/);
    expect(VERIFIED_HELP).toMatch(/always share anyway/);
  });

  it('turns the button into "Share anyway" but never turns it off, and keeps the note and plan rules', () => {
    const g = gate(['a', 'A', 'working']);
    const s = sendState({ plan: plan({ toSend: [{ path: 'map\\Kartor och skisser\\Östra delen.png', size: 1 }, { path: 'map/b.ts', size: 1 }] }), note: '', busy: false, gate: g });
    expect(s).toEqual({ disabled: false, label: 'Share anyway: 2 files' });
    expect(sendState({ plan: plan({ withheld: [{ path: '.env', why: 'secret' }] }), note: '', busy: false, gate: g }).label).toBe('Share anyway: 1 file');
    expect(sendState({ plan: plan(), note: 'x'.repeat(NOTE_MAX + 1), busy: false, gate: g }).disabled).toBe(true);
    expect(sendState({ plan: plan({ blocked: 'No room' }), note: '', busy: false, gate: g }).disabled).toBe(true);
    expect(sendState({ plan: plan({ toSend: [], toRemove: ['x'] }), note: '', busy: false, gate: g }).label).toBe('Share the removals');
  });
});

describe('Share through GitHub (no Cloud copy)', () => {
  const gh = { link: { localProjectId: 'p' }, workspace: null, share: { via: 'github', reason: null } };
  it('is offered without Cloud when the main process says GitHub, and says why when it is off', () => {
    expect(disabledReason({ project: gh, team, record })).toBeNull();
    expect(disabledReason({ project: { ...gh, share: { via: null, reason: 'GitHub is off for this project, so Share through GitHub is closed.' } }, team, record })).toMatch(/GitHub is off/);
    expect(disabledReason({ project: { ...gh, share: { via: null, reason: null } }, team, record })).toBe(GITHUB_OR_CLOUD);
    expect(disabledReason({ project: gh, team: { members: [{ isYou: true, role: 'viewer' }] }, record })).toMatch(/view this project but not share/);
    expect(disabledReason({ project: gh, team, record: { ...record, folders: [] } })).toMatch(/no folders yet/);
    expect(disabledReason({ project: gh, team, record, running: true })).toBe('A Share is already running.');
    expect(disabledReason({ project: { ...gh, link: null }, team, record })).toMatch(/no folder on this computer/);
  });

  it('says "arrives when shared", that main is never touched and that the person signs in themselves, before anything is sent', () => {
    const t = introText('manual');
    expect(t).toMatch(/It arrives when shared/);
    expect(t).toMatch(/removals are not brought in through GitHub/);
    expect(t).toMatch(/never main and never a pull request/);
    expect(t).toMatch(/your own GitHub sign-in/);
    expect(t).toMatch(/over 5 MB.*stays in the repository's history/);
    expect(introText('auto')).toMatch(/Cloud copy/);
    expect(introText('auto')).not.toMatch(/arrives when shared/);
  });

  it('speaks of the share branch, shows the warnings and the branch rule after sending', () => {
    const s = planSummary(plan({ toSend: [], toRemove: ['a/old.txt'], warnings: ['big.bin is 6.0 MB. It stays in the repository\'s history even if the branch is deleted.'] }), 'manual');
    expect(s.lines).toEqual(['1 file you removed will be removed from the share branch. Teammates do not get removals through GitHub: the files stay in their folders.']);
    expect(s.warnings).toHaveLength(1);
    expect(planSummary(plan({ toSend: [], toRemove: [] }), 'manual').lines).toEqual(['Nothing to share: the share branch already has everything in this area.']);
    expect(planSummary(plan({ toSend: [], toRemove: [] })).lines[0]).toMatch(/live copy/);
    const lines = outcomeLines(outcome({ sent: ['a.txt', 'b.txt'], ref: '0rqestra/share/characters/sara', commit: 'abcdef0123456789', announced: true }));
    expect(lines[0]).toBe('Shared 2 files to the branch 0rqestra/share/characters/sara (commit abcdef0). Your teammates bring them in from “What changed”.');
    expect(lines).toContain(BRANCH_RULE);
    expect(BRANCH_RULE).toMatch(/never deletes branches/);
    // A refused push is said in the push's own words, with nothing claimed as shared and no branch rule.
    expect(outcomeLines(outcome({ failed: { kind: 'rejected', message: 'GitHub refused the share branch. Nothing was changed, and nothing is forced.' } }))).toEqual(['GitHub refused the share branch. Nothing was changed, and nothing is forced.']);
    expect(outcomeLines(outcome({ failed: { kind: 'auth', message: 'Push once in a terminal to sign in.' } }))).toEqual(['Push once in a terminal to sign in.']);
  });

  it('shows a GitHub entry with its branch and when it arrives', () => {
    const e = entryLine({ name: 'Sara', files: ['a.txt'], removed: 0, unnamed: 0, held: 0, note: '', at: '', areaKey: 'characters', transport: 'github', ref: '0rqestra/share/characters/sara' }, 'Characters');
    // What a teammate gets is the branch as it is when they bring it in (the entry's commit is not used yet), and the sharer's removals do not arrive.
    expect(e.via).toBe('On GitHub, branch 0rqestra/share/characters/sara. It arrives when you bring it in, as the branch is then: that can be newer than this entry. Files the sharer removed are not removed for you.');
    expect(entryLine({ name: 'Sara', files: [], removed: 0, unnamed: 0, held: 0, note: '', at: '', areaKey: 'c', transport: 'cloud', ref: null }, 'C').via).toBe('');
  });
});
