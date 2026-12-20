import { describe, expect, it } from 'vitest';
import { areaRows, canEditNotes, draftOf, marksFor, notesPatch } from './areas-ui.mjs';

const sara = { userId: 'u1', name: 'Sara', you: false, titles: ['Draw tiles'], since: null };
const me = { userId: 'me', name: 'Eva', you: true, titles: [], since: null };
const record = { key: 'map', name: 'Map', status: 'active', needsHelp: false, needsHelpReason: '', handoffText: 'Left it half done', interfaceText: '' };

describe('the words for a dot', () => {
  it('says who works here, with what, and that hand edits are not shown', () => {
    const [m] = marksFor({ working: [sara], planned: [] }, record);
    expect(m).toMatchObject({ kind: 'working', text: 'Sara is working here' });
    expect(m.title).toContain('Sara: Draw tiles');
    expect(m.title).toContain('Edits made by hand are not shown');
    expect(marksFor({ working: [sara, me], planned: [] }, record)[0].text).toBe('Sara and You are working here');
  });

  it('is hollow and says "<name> planned this" for a plan that has not started, and Free when nobody is there', () => {
    expect(marksFor({ working: [], planned: [sara] }, record)[0]).toMatchObject({ kind: 'planned', text: 'Sara planned this' });
    expect(marksFor({ working: [], planned: [me] }, record)[0].text).toBe('You planned this');
    expect(marksFor({ working: [], planned: [] }, record)).toEqual([expect.objectContaining({ kind: 'free', text: 'Free' })]);
  });

  it('adds needs help and "no owner, hand-off missing" as marks of their own, each with words', () => {
    const marks = marksFor({ working: [], planned: [], ownerless: true }, { ...record, needsHelp: true, needsHelpReason: 'Tiles are late' });
    expect(marks.map((m) => m.kind)).toEqual(['free', 'help', 'ownerless']);
    expect(marks[1].text).toBe('Needs help: Tiles are late');
    expect(marks[2].text).toBe('No owner, hand-off missing');
  });
});

describe('the list', () => {
  it('has no rows without areas, and adds Whole project and Other only when someone is there', () => {
    expect(areaRows({ areas: [] })).toEqual({ rows: [], whole: null, other: null });
    const project = { areas: [record], areaDots: { areas: [{ key: 'map', working: [sara], planned: [], needsHelp: false, ownerless: false }], whole: [sara], other: { working: [], planned: [] } } };
    const r = areaRows(project);
    expect(r.rows[0].marks[0].kind).toBe('working');
    expect(r.whole.marks[0].text).toBe('Sara is working here');
    expect(r.other).toBeNull();
  });

  it('lets every editor but not a viewer change notes', () => {
    expect(canEditNotes({ members: [{ isYou: true, role: 'member' }] })).toBe(true);
    expect(canEditNotes({ members: [{ isYou: true, role: 'owner' }] })).toBe(true);
    expect(canEditNotes({ members: [{ isYou: true, role: 'viewer' }] })).toBe(false);
  });

  it('builds a patch from what changed only', () => {
    expect(notesPatch(record, draftOf(record))).toBeNull();
    expect(notesPatch(record, { ...draftOf(record), status: 'paused', needsHelp: true, reason: 'Stuck', handoff: 'New note' })).toEqual({ status: 'paused', needsHelp: true, needsHelpReason: 'Stuck', handoffText: 'New note' });
  });
});
