import { describe, expect, it } from 'vitest';
import { canLeave, consequences, deletable, deletionLine, incomingOffers, missingShared, nameMatches, offerFor, ownsProject, possibleOwners, roleIn, shownDeletions, withoutProjects } from './project-lifecycle.mjs';

const team = (over = {}) => ({ id: 't1', isOwner: true, members: [{ userId: 'me', name: 'ada', role: 'owner', isYou: true }, { userId: 'b', name: 'ben', role: 'member' }, { userId: 'c', name: 'cyd', role: 'viewer' }], projects: [{ id: 's1', name: 'Game' }], ...over });
const owner = { team: team(), project: { id: 's1', name: 'Game' } };
const as = (role) => ({ team: team({ isOwner: false, members: [{ userId: 'me', name: 'ada', role, isYou: true }] }), project: owner.project });

describe('who may leave and who may delete', () => {
  it('gives the owner deletion and never leaving, and everyone else leaving and never deletion', () => {
    expect([ownsProject(owner), canLeave(owner), deletable({ id: 'l1' }, owner)]).toEqual([true, false, { kind: 'shared', project: 's1' }]);
    for (const role of ['member', 'viewer']) expect([ownsProject(as(role)), canLeave(as(role)), deletable({ id: 'l1' }, as(role)), roleIn(as(role))]).toEqual([false, true, null, role]);
  });
  it('lets a project of one’s own be deleted, but not one that names a shared project without a link, nor a loose chat', () => {
    expect(deletable({ id: 'l1', name: 'Mine' }, null)).toEqual({ kind: 'solo', project: 'l1', name: 'Mine' });
    expect(deletable({ id: 'l1', name: 'x', sharedProjectId: 's9' }, null)).toBeNull();
    expect(deletable({ id: 'l1', name: 'x', standaloneChat: true }, null)).toBeNull();
  });
  it('offers ownership to editors only', () => {
    expect(possibleOwners(owner).map((m) => m.userId)).toEqual(['b']);
    expect(possibleOwners(as('member'))).toEqual([]);
    const view = { status: 'signed_in', ownershipOffers: [{ teamId: 't1', direction: 'outgoing' }, { teamId: 't2', direction: 'incoming' }] };
    expect(offerFor(view, owner, 'outgoing')).toBeTruthy();
    expect(offerFor(view, owner, 'incoming')).toBeNull();
    expect(incomingOffers(view)).toHaveLength(1);
  });
});

describe('the confirmation', () => {
  it('names all that goes', () => {
    const list = consequences({ members: 3, files: 2, bytes: 2048, hosted: 1, secrets: 1 }, true);
    expect(list.map(([k]) => k)).toEqual(['Hosting', 'Cloud files', 'Project history', 'Agent tree', 'Secrets', 'Deployment history', 'Shared resources']);
    expect(list[1][1]).toMatch(/2 files \(2 KB\)/);
  });
  it('takes only the exact name', () => {
    expect(nameMatches('Game', 'Game')).toBe(true);
    for (const wrong of ['game', 'Game ', '', undefined]) expect(nameMatches(wrong, 'Game')).toBe(false);
    expect(nameMatches('', '')).toBe(false);
  });
});

describe('following a deletion', () => {
  it('says each state in words', () => {
    const line = (o) => { const t = deletionLine({ state: 'deleting', stage: 'data', hostingLeft: 0, filesLeft: 0, ...o }); return `${t.title}|${t.line}`; };
    expect(line({ stage: 'hosting' })).toBe('Deleting project|Stopping hosting…');
    expect(line({ stage: 'files' })).toMatch(/Cleaning cloud files/);
    expect(line({})).toMatch(/Removing project data/);
    expect(line({ state: 'cleanup_pending', hostingLeft: 1 })).toMatch(/^Cleanup pending\|.*hosting/);
    expect(line({ state: 'cleanup_failed' })).toMatch(/^Cleanup failed/);
    expect(line({ state: 'deleted' })).toMatch(/^Project deleted/);
  });
  it('shows a finished one only when it finished here, and none that was hidden', () => {
    const view = { status: 'signed_in', deletions: [{ id: '1', state: 'deleting' }, { id: '2', state: 'deleted' }, { id: '3', state: 'deleted' }] };
    expect(shownDeletions(view, new Set(['3']), new Set()).map((d) => d.id)).toEqual(['1', '3']);
    expect(shownDeletions(view, new Set(['3']), new Set(['1:deleting'])).map((d) => d.id)).toEqual(['3']);
    expect(shownDeletions({ status: 'signed_out' }, new Set(), new Set())).toEqual([]);
  });
  it('asks only about shared projects that are no longer in the list, and never while the list could not be read', () => {
    const projects = [{ id: 'a', sharedProjectId: 's1' }, { id: 'b', sharedProjectId: 's2' }, { id: 'c' }];
    const view = { status: 'signed_in', loadProblem: null, teams: [team()] };
    expect(missingShared(projects, view)).toEqual(['s2']);
    expect(missingShared(projects, { ...view, loadProblem: 'offline' })).toEqual([]);
    expect(missingShared(projects, { ...view, status: 'signed_out' })).toEqual([]);
  });
  it('takes the projects off the list and moves away from an open one', () => {
    const ps = [{ id: 'a' }, { id: 'b' }];
    expect(withoutProjects(ps, ['a'], 'a', 'g')).toEqual({ projects: [{ id: 'b' }], activeId: 'g' });
    expect(withoutProjects(ps, ['a'], 'b', 'g').activeId).toBe('b');
  });
});
