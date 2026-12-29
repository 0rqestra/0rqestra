import { describe, expect, it } from 'vitest';
import { canBringIn, choicesToSend, diffLabel, initialPicks, summaryLines, visibleLines, writeCount } from './apply-ui.mjs';

const f = (path, state, extra = {}) => ({ path, state, ...extra });
const files = [f('a/new.txt', 'new'), f('a/upd.txt', 'changed'), f('a/same.txt', 'same'), f('a/mine.txt', 'conflict'), f('a/.env', 'refused', { why: 'A key or credential file.' })];

describe('what is picked to begin with', () => {
  it('picks new and updated files, makes a conflict Keep mine, and leaves the same and the refused alone', () => {
    expect(initialPicks(files)).toEqual({ 'a/new.txt': 'theirs', 'a/upd.txt': 'theirs', 'a/mine.txt': 'mine' });
  });

  it('never picks tool settings by itself', () => {
    const settings = [f('.claude/settings.json', 'new', { settings: true }), f('.mcp.json', 'changed', { settings: true }), f('.envrc', 'conflict', { settings: true })];
    expect(initialPicks(settings)).toEqual({ '.envrc': 'mine' });
    expect(choicesToSend(settings, { '.mcp.json': 'theirs' })).toEqual({ '.mcp.json': 'theirs' });
  });

  it('sends only what the person picked, only known choices, and never a refused or unchanged file', () => {
    const picks = { ...initialPicks(files), 'a/upd.txt': null, 'a/same.txt': 'theirs', 'a/.env': 'theirs', 'a/new.txt': 'delete' };
    expect(choicesToSend(files, picks)).toEqual({ 'a/mine.txt': 'mine' });
    expect(choicesToSend(files, { 'a/mine.txt': 'both', 'a/new.txt': 'theirs' })).toEqual({ 'a/mine.txt': 'both', 'a/new.txt': 'theirs' });
  });

  it('counts only the files that will be written: Keep mine writes nothing', () => {
    expect(writeCount(files, initialPicks(files))).toBe(2);
    expect(writeCount(files, { 'a/mine.txt': 'mine' })).toBe(0);
    expect(writeCount(files, { 'a/mine.txt': 'both', 'a/new.txt': 'theirs' })).toBe(2);
  });
});

describe('the difference', () => {
  const lines = (kinds) => kinds.map((kind, i) => ({ kind, text: `line ${i}`, oldLine: i, newLine: i }));
  it('shows the changed lines with a little context and a gap marker, and says binary files have no difference to show', () => {
    const diff = { lines: lines([...Array(10).fill('same'), 'del', 'add', ...Array(10).fill('same')]), added: 1, removed: 1, binary: false };
    const v = visibleLines(diff, 1);
    expect(v.map((l) => l.kind)).toEqual(['gap', 'same', 'del', 'add', 'same', 'gap']);
    expect(diffLabel({ diff })).toBe('+1 −1');
    expect(visibleLines({ binary: true, lines: [] })).toEqual([]);
    expect(diffLabel({ diff: { binary: true } })).toBe('binary file');
    expect(diffLabel({})).toBe('');
  });
});

describe('after applying', () => {
  it('says what was written, what was kept, the copies beside yours, and what was left', () => {
    const r = { applied: ['a/x.txt', 'a/y.txt'], keptMine: ['a/m.txt'], keptBoth: [{ path: 'a/h.txt', copy: 'a/h.shared.txt' }], stale: ['a/s.txt'], refused: [{ path: 'a/.env', why: 'key' }], backup: '/somewhere' };
    const text = summaryLines(r).join('\n');
    expect(text).toMatch(/Brought 2 files into your folder/);
    expect(text).toMatch(/Saved 1 copy next to yours: a\/h\.shared\.txt/);
    expect(text).toMatch(/changed on this computer after the difference was shown/);
    expect(text).toMatch(/not taken: a\/\.env/);
    expect(text).toMatch(/earlier versions were saved first, outside the project/);
    expect(text).not.toMatch(/somewhere/);
    expect(summaryLines({ applied: [], keptMine: [], keptBoth: [], stale: [], refused: [], backup: null })).toEqual(['Nothing was written.']);
  });
});

describe('when the button is offered', () => {
  const ready = { link: { localProjectId: 'p' }, workspace: { kind: 'managed', status: 'ready' } };
  it('needs Cloud, a folder on this computer and an area with folders', () => {
    expect(canBringIn(ready, { folders: ['a/'] })).toBe(true);
    expect(canBringIn(ready, { folders: [] })).toBe(false);
    expect(canBringIn({ ...ready, workspace: { kind: 'remote', status: 'ready' } }, { folders: ['a/'] })).toBe(false);
    expect(canBringIn({ ...ready, workspace: { kind: 'managed', status: 'provisioning' } }, { folders: ['a/'] })).toBe(false);
    expect(canBringIn({ workspace: ready.workspace }, { folders: ['a/'] })).toBe(false);
    // Without Cloud, a project whose Share goes through GitHub offers it too (the files come from the share branch).
    expect(canBringIn({ link: ready.link, workspace: null, share: { via: 'github', reason: null } }, { folders: ['a/'] })).toBe(true);
    expect(canBringIn({ link: ready.link, workspace: null, share: { via: null, reason: 'x' } }, { folders: ['a/'] })).toBe(false);
  });
});
