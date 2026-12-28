import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { copyInviteNow, inviteCopyStatus, inviteCopyTarget, inviteLinkLine, linkOptions, LINK_USES, ago, briefsNotice, workLogLostNotice, unsyncedBriefs, bridgeLayout, bridgeSummary, displayName, errorText, inviteLine, linkedTeamProject, memberStatus, linkLine, localName, projectChoices, repoName, selectionMatches, signInTitle, friendGroups, onlineCount, incomingTeamInvites, invitableFriends, outgoingTeamInvites, waitingCount, friendLabel, candidateState, sendOutcomeText, togetherChoices, projectInvitesWith, incomingProjectInvites, projectsTogether, togetherStatus, bridgeBackend, checklistProgress, checklistItems, checklistRunState, planPrompt, claimText, initialsOf, friendsTabCounts, friendsLayout, friendStatus, shareOptions, visibleFriends, togglePin, lastActiveText, unreadItems, notesWith, unreadNotesFrom, emptyTeams, isTeamLimit, removeTeamQuestion, removeEmptyTeam } from './teams-ui.mjs';

describe('Teams page text', () => {
  it('says whether this computer has a linked checkout', () => {
    expect(linkLine(null)).toEqual({ text: 'Not linked on this computer', tone: 'muted' });
    expect(linkLine({ state: 'linked' })).toEqual({ text: 'Linked on this computer', tone: 'good' });
    expect(linkLine({ state: 'mismatch' }).tone).toBe('warn');
  });

  it('describes invites', () => {
    const now = Date.parse('2026-11-18T12:00:00Z');
    expect(inviteLine({ state: 'pending', expiresAt: '2026-11-21T12:00:00Z' }, now)).toBe('Waiting · expires in 3 days');
    expect(inviteLine({ state: 'pending', expiresAt: '2026-11-18T17:00:00Z' }, now)).toBe('Waiting · expires in 5 h');
    expect(inviteLine({ state: 'used' })).toBe('Accepted');
    expect(inviteLine({ state: 'revoked' })).toBe('Withdrawn');
  });

  it('offers only local projects not linked to another shared project', () => {
    const projects = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }];
    const teams = [{ projects: [{ id: 's1', link: { localProjectId: 'a' } }, { id: 's2', link: null }] }];
    expect(projectChoices(projects, teams).map((p) => p.id)).toEqual(['b', 'c']);
    expect(projectChoices(projects, teams, 's1').map((p) => p.id)).toEqual(['a', 'b', 'c']);
    expect(localName(projects, 'b')).toBe('B');
    expect(localName(projects, 'zz')).toMatch(/no longer/);
  });

  it('checks a chosen folder against the shared repository', () => {
    const selection = { remotes: [{ identity: { key: 'github.com/a/b' } }, { identity: null }] };
    expect(selectionMatches(selection, 'github.com/a/b')).toBe(true);
    expect(selectionMatches(selection, 'github.com/a/c')).toBe(false);
    expect(selectionMatches(null, 'github.com/a/b')).toBe(false);
    expect(repoName({ owner: 'a', name: 'b' })).toBe('a/b');
  });

  it('titles the sign-in state and cleans IPC errors', () => {
    expect(signInTitle({ status: 'signed_in', email: 'a@x.se' })).toBe('Signed in as a@x.se');
    expect(signInTitle({ status: 'unconfigured' })).toBe('Teams is not set up');
    expect(errorText(new Error("Error invoking remote method 'teams:x': Error: Nope"))).toBe('Nope');
  });
  // Philip's screenshot, 27 Dec: the plan card showed the raw IPC error under a plan that waited for files.
  it('shows a refused plan preview as a plain sentence', () => {
    const refused = new Error("Error invoking remote method 'team:preview': Error: The team is already working in this project. Stop it or wait.");
    expect(errorText(refused)).toBe('The team is already working in this project. Stop it or wait.');
    const card = readFileSync(new URL('./TeamRun.jsx', import.meta.url), 'utf8');
    expect(card).toContain("setRouting([{problem: errorText(e)}])");
    expect(card).not.toContain('setRouting([{problem: e.message}])');
  });
  // The same screenshot: a plan that waited for the person's own run sat in a red alert box, although it starts by itself.
  it('shows a wait for your own earlier run as a quiet queue, and a teammate\'s reservation as blocked', () => {
    const card = readFileSync(new URL('./TeamRun.jsx', import.meta.url), 'utf8');
    expect(card).toContain("const ownWait = r.kind === 'blocked' && (r.blocking || []).length > 0 && r.blocking.every((b) => b.yours);");
    expect(card).toContain("r.kind === 'blocked' && !ownWait ? 'plan-coord-blocked' : 'plan-coord-warn'");
    expect(card).toContain("role={ownWait ? 'status' : 'alert'}");
  });
});


describe('Team Bridge', () => {
  const team = { id: 't', name: 'T', members: [{ userId: 'me', email: 'me@x.se' }, { userId: 'ann', email: 'ann.k@x.se' }, { userId: 'bo', email: 'bo@x.se' }], projects: [{ id: 'p', link: { localProjectId: 'local', state: 'linked' } }] };
  const view = (presence) => ({ status: 'signed_in', userId: 'me', teams: [team], presence: { p: presence } });

  it('finds the linked shared project, and nothing for solo projects or signed out', () => {
    expect(linkedTeamProject(view({}), 'local')?.project.id).toBe('p');
    expect(linkedTeamProject(view({}), 'solo')).toBeNull();
    expect(linkedTeamProject({ ...view({}), status: 'signed_out' }, 'local')).toBeNull();
    const broken = { ...view({}), teams: [{ ...team, projects: [{ id: 'p', link: { localProjectId: 'local', state: 'missing' } }] }] };
    expect(linkedTeamProject(broken, 'local')).toBeNull();
  });

  it('shows online, offline and connection problems per person', () => {
    const live = view({ connection: 'live', online: ['ann', 'me'], publishing: true });
    expect(memberStatus(live, 'p', 'ann')).toBe('online');
    expect(memberStatus(live, 'p', 'bo')).toBe('offline');
    expect(memberStatus(live, 'p', 'me')).toBe('online');
    expect(memberStatus(view({ connection: 'live', online: [], publishing: false }), 'p', 'me')).toBe('away');
    expect(memberStatus(view({ connection: 'reconnecting', online: [], publishing: false }), 'p', 'ann')).toBe('reconnecting');
    expect(memberStatus(view({ connection: 'unavailable', online: [], publishing: false }), 'p', 'ann')).toBe('unavailable');
    expect(memberStatus({ ...view({}), presence: {} }, 'p', 'ann')).toBe('connecting');
    expect(bridgeSummary(live, team, team.projects[0])).toBe('1 of 2 teammates online');
    expect(bridgeSummary(view({ connection: 'reconnecting', online: [] }), team, team.projects[0])).toBe('Reconnecting…');
  });

  it('names teammates and lays out the bridge beside the Manager', () => {
    expect(displayName('ann.k@x.se')).toBe('ann.k');
    const layout = bridgeLayout({ x: 100, y: 50 }, 2);
    expect(layout.bridge).toEqual({ x: 414, y: 50 });
    expect(layout.teammates).toEqual([{ x: 728, y: 50 }, { x: 728, y: 239 }]);
    expect(bridgeLayout(null, 1)).toBeNull();
  });
});

describe('work briefs in the bridge', () => {
  const now = Date.parse('2026-11-18T12:00:00Z');
  it('tells how old an update is', () => {
    expect(ago(now - 20_000, now)).toBe('just now');
    expect(ago(now - 5 * 60_000, now)).toBe('5 min ago');
    expect(ago('2026-11-18T09:00:00Z', now)).toBe('3 h ago');
  });
  it('warns that briefs may be out of date when not live', () => {
    expect(briefsNotice({ presence: { p: { connection: 'live' } }, briefsAt: { p: now } }, 'p', now)).toBeNull();
    expect(briefsNotice({ presence: { p: { connection: 'reconnecting' } }, briefsAt: { p: now - 120_000 } }, 'p', now)).toBe('Shown as of 2 min ago. It may be out of date until the connection is back.');
    expect(briefsNotice({ presence: {}, briefsAt: {} }, 'p', now)).toMatch(/not been loaded/);
  });
  it('lists my briefs that have not synced', () => {
    const view = { localBriefs: { p: [{ runId: 'a', sync: 'synced' }, { runId: 'b', sync: 'failed' }, { runId: 'c', sync: 'pending' }] } };
    expect(unsyncedBriefs(view, 'p').map((b) => b.runId)).toEqual(['b', 'c']);
    expect(unsyncedBriefs({}, 'p')).toEqual([]);
  });
});

describe('friends and team invitations', () => {
  const view = {
    status: 'signed_in',
    friends: [
      { requestId: 'r1', userId: 'u1', username: 'zed', state: 'friend' },
      { requestId: 'r2', userId: 'u2', username: 'amy', state: 'friend' },
      { requestId: 'r3', userId: 'u3', username: 'kim', state: 'incoming' },
      { requestId: 'r4', userId: 'u4', username: 'lou', state: 'outgoing' },
    ],
    teamInvites: [
      { id: 'i1', teamId: 't1', teamName: 'Duo', userId: 'u1', username: 'zed', direction: 'outgoing' },
      { id: 'i2', teamId: 't9', teamName: 'Other', userId: 'u5', username: 'max', direction: 'incoming' },
    ],
  };
  it('groups friends, lists what can still be invited, and counts what waits for an answer', () => {
    expect(friendGroups(view).friends.map((f) => f.username)).toEqual(['amy', 'zed']);
    expect(friendGroups(view).incoming.map((f) => f.username)).toEqual(['kim']);
    const team = { id: 't1', members: [{ userId: 'me' }] };
    expect(invitableFriends(view, team).map((f) => f.username)).toEqual(['amy']);
    expect(outgoingTeamInvites(view, team).map((i) => i.username)).toEqual(['zed']);
    expect(incomingTeamInvites(view).map((i) => i.teamName)).toEqual(['Other']);
    expect(waitingCount(view)).toBe(2);
    expect(waitingCount({ status: 'signed_out', friends: view.friends })).toBe(0);
  });
});

describe('adding friends', () => {
  it('shows display names first and usernames only when they add something, never emails', () => {
    expect(friendLabel({ username: 'bob_user', displayName: 'Bob Builder' })).toEqual({ name: 'Bob Builder', handle: '@bob_user' });
    // A display name that only changes the case is still the name people chose: "Edwin", not "@edwin" beside "Kevin".
    expect(friendLabel({ username: 'edwin', displayName: 'Edwin' })).toEqual({ name: 'Edwin', handle: '' });
    expect(friendLabel({ username: 'bob_user', displayName: '  ' })).toEqual({ name: '@bob_user', handle: '' });
    expect(friendLabel({ username: 'bob_user', displayName: null })).toEqual({ name: '@bob_user', handle: '' });
  });

  it('lists friends who are here first, then idle or away, then offline, each by name, and counts who is online', () => {
    const friends = [
      { requestId: 'a', userId: 'u-zed', username: 'zed', state: 'friend' },
      { requestId: 'b', userId: 'u-amy', username: 'amy', state: 'friend' },
      { requestId: 'c', userId: 'u-kim', username: 'kim', displayName: 'Kim', state: 'friend' },
      { requestId: 'd', userId: 'u-bo', username: 'bo', state: 'friend' },
    ];
    const live = { status: 'signed_in', friends, friendsPresence: { connection: 'live', online: ['u-zed', 'u-kim'], statuses: { 'u-bo': 'away' } } };
    expect(friendGroups(live).friends.map((f) => f.username)).toEqual(['kim', 'zed', 'bo', 'amy']);
    expect(onlineCount(live)).toBe(2);
    // While presence loads nobody is ranked: the list is by name and nobody counts as online.
    const loading = { ...live, friendsPresence: { connection: 'reconnecting' } };
    expect(friendGroups(loading).friends.map((f) => f.username)).toEqual(['amy', 'bo', 'kim', 'zed']);
    expect(onlineCount(loading)).toBe(0);
  });

  it('offers the right action for a found person and words every send outcome', () => {
    expect(candidateState({ relation: 'none' }).action).toBe('send');
    expect(candidateState({ relation: 'incoming' })).toEqual({ text: 'They already sent you a friend request.', action: 'accept' });
    expect(candidateState({ relation: 'friend' })).toEqual({ text: 'You are already friends.', action: null });
    expect(candidateState({ relation: 'outgoing' }).action).toBe(null);
    expect(candidateState({ relation: 'self' }).action).toBe(null);
    expect(sendOutcomeText('sent', 'bob').text).toBe('Friend request sent to @bob.');
    expect(sendOutcomeText('already_pending', 'bob').text).toMatch(/already sent @bob a request/);
    expect(sendOutcomeText('already_friends', 'bob').text).toMatch(/already friends/);
    expect(sendOutcomeText('incoming_pending', 'bob').text).toMatch(/Accept it/);
    expect(sendOutcomeText('accepted', 'bob').tone).toBe('ok');
  });
});

import { MAX_WORK_SHOWN, personBoxes } from './teams-ui.mjs';
describe('People on the Team Bridge', () => {
  const linked = {
    team: { members: [{ userId: 'f', name: 'friend', role: 'member' }, { userId: 'me', name: 'seastick', role: 'owner' }, { userId: 'a', name: 'anna@example.com', role: 'member' }] },
    project: { id: 'p', briefs: [
      { id: 'b1', runId: 'r1', title: 'Fix login', status: 'in_progress', authorId: 'f', updatedAt: '2026-11-26T10:00:00Z' },
      { id: 'b2', runId: 'r2', title: 'Old work', status: 'completed', authorId: 'f', updatedAt: '2026-11-26T11:00:00Z' },
      { id: 'b3', runId: 'r3', title: 'Tests', status: 'blocked', authorId: 'f', updatedAt: '2026-11-26T12:00:00Z' },
      { id: 'b4', runId: 'r4', title: 'Docs', status: 'in_progress', authorId: 'f', updatedAt: '2026-11-26T09:00:00Z' },
      { id: 'b5', runId: 'r5', title: 'My synced run', status: 'in_progress', authorId: 'me', updatedAt: '2026-11-26T08:00:00Z' },
    ] },
  };
  const view = {
    userId: 'me',
    presence: { p: { connection: 'live', online: ['f'], publishing: true } },
    localBriefs: { p: [
      { runId: 'r5', title: 'My synced run', status: 'in_progress', updatedAt: 1, sync: 'synced' },
      { runId: 'r9', title: 'My new run', status: 'in_progress', updatedAt: Date.parse('2026-11-26T13:00:00Z'), sync: 'pending' },
      { runId: 'r8', title: 'Finished', status: 'completed', updatedAt: 2, sync: 'pending' },
    ] },
  };

  it('puts you first, then the others by name, with role and online status', () => {
    const people = personBoxes(view, linked);
    expect(people.map((p) => [p.name, p.you, p.owner, p.status])).toEqual([['seastick', true, true, 'online'], ['anna', false, false, 'offline'], ['friend', false, false, 'online']]);
  });

  it('shows each person only their active work, newest first, with how many more', () => {
    const [me, anna, friend] = personBoxes(view, linked);
    expect(friend.work.map((w) => w.title)).toEqual(['Tests', 'Fix login']);
    expect(friend.work).toHaveLength(MAX_WORK_SHOWN);
    expect(friend.more).toBe(1);
    expect(anna.work).toEqual([]);
    // Your own run that the server does not have yet shows from this computer, marked; a synced one once.
    expect(me.work).toEqual([{ id: 'local-r9', title: 'My new run', status: 'in_progress', unsynced: true }, { id: 'b5', title: 'My synced run', status: 'in_progress', unsynced: false }]);
  });

  it('shows nothing without a linked project', () => {
    expect(personBoxes(view, null)).toEqual([]);
    expect(personBoxes(null, linked)).toEqual([]);
  });
});

describe('starting a project together', () => {
  const me = 'me';
  const view = {
    status: 'signed_in', userId: me,
    teams: [
      { id: 't1', name: 'Solo', isOwner: true, members: [{ userId: me }], projects: [{ id: 'p1', name: 'Alpha', repo: { owner: 'o', name: 'alpha', key: 'k1' }, link: { state: 'linked' } }] },
      { id: 't2', name: 'Big', isOwner: true, members: [{ userId: me }], projects: [{ id: 'p2', name: 'Beta', repo: { owner: 'o', name: 'b' } }, { id: 'p3', name: 'Gamma', repo: { owner: 'o', name: 'g' } }] },
      { id: 't3', name: 'Theirs', isOwner: false, members: [{ userId: me }], projects: [{ id: 'p4', name: 'Delta', repo: { owner: 'o', name: 'd' } }] },
      { id: 't4', name: 'Duo', isOwner: true, members: [{ userId: me }, { userId: 'f' }], projects: [{ id: 'p5', name: 'Epsilon', repo: { owner: 'o', name: 'e' }, link: null }] },
      { id: 't5', name: 'Wait', isOwner: true, members: [{ userId: me }], projects: [{ id: 'p6', name: 'Zeta', repo: { owner: 'o', name: 'z' } }] },
    ],
    projectInvites: [
      { id: 'i1', projectId: 'p6', userId: 'f', direction: 'outgoing', projectName: 'Zeta' },
      { id: 'i2', projectId: 'p9', userId: 'g', direction: 'incoming', projectName: 'Other' },
    ],
    presence: { p5: { connection: 'live', online: ['f'] } },
  };

  it('offers only projects alone in a team I own, and says why the others cannot be offered', () => {
    const choices = togetherChoices(view, 'f');
    expect(choices.filter((c) => c.ok).map((c) => c.name)).toEqual(['Alpha']);
    expect(choices.find((c) => c.name === 'Beta').reason).toMatch(/other projects/);
    expect(choices.find((c) => c.name === 'Zeta').reason).toBe('Invitation pending');
    expect(choices.map((c) => c.name)).not.toContain('Delta');
    expect(choices.map((c) => c.name)).not.toContain('Epsilon');
  });

  it('lists pending invitations by friend and direction, and the projects we share', () => {
    expect(projectInvitesWith(view, 'f', 'outgoing').map((i) => i.id)).toEqual(['i1']);
    expect(incomingProjectInvites(view).map((i) => i.id)).toEqual(['i2']);
    expect(projectsTogether(view, 'f').map((x) => x.project.name)).toEqual(['Epsilon']);
    expect(incomingProjectInvites({ ...view, status: 'signed_out' })).toEqual([]);
  });

  it('keeps membership, presence and my checkout readiness apart', () => {
    const [{ project }] = projectsTogether(view, 'f');
    expect(togetherStatus(view, project, 'f')).toEqual({ presence: 'online', myCheckout: 'needs setup' });
    expect(togetherStatus(view, view.teams[0].projects[0], 'f')).toEqual({ presence: 'unknown', myCheckout: 'ready' });
  });
});

describe('bridge backend', () => {
  it('names Supabase by project ref and never shows more than the host', () => {
    expect(bridgeBackend('https://abcd.supabase.co')).toBe('Supabase (abcd)');
    expect(bridgeBackend('http://localhost:54321')).toBe('localhost:54321');
    expect(bridgeBackend(null)).toBe('No Orqestra server configured');
  });
});

describe('shared checklist', () => {
  const item = (o) => ({ id: o.id, projectId: 'p', title: o.title || o.id, notes: o.notes || '', status: o.status || 'todo', assigneeId: o.assigneeId ?? null, archived: Boolean(o.archived), runId: o.runId ?? null, run: o.run ?? null, updatedAt: o.updatedAt || '2026-11-27T10:00:00Z' });
  const view = { userId: 'me', checklist: { p: { items: [
    item({ id: 'a', status: 'done' }),
    item({ id: 'b', status: 'blocked', assigneeId: 'me' }),
    item({ id: 'c', status: 'todo', updatedAt: '2026-11-27T09:00:00Z' }),
    item({ id: 'd', status: 'todo', updatedAt: '2026-11-27T11:00:00Z', assigneeId: 'f' }),
    item({ id: 'e', status: 'in_progress', assigneeId: 'me' }),
    item({ id: 'z', status: 'done', archived: true }),
  ] } } };

  it('counts progress over active items and orders blocked, in progress, to do, done', () => {
    expect(checklistProgress(view, 'p')).toEqual({ done: 1, total: 5 });
    expect(checklistItems(view, 'p').map((i) => i.id)).toEqual(['b', 'e', 'd', 'c', 'a']);
    expect(checklistItems(view, 'p', { mine: true }).map((i) => i.id)).toEqual(['b', 'e']);
    expect(checklistItems(view, 'p', { archived: true }).map((i) => i.id)).toEqual(['z']);
    expect(checklistProgress({}, 'p')).toEqual({ done: 0, total: 0 });
  });

  it('shows a linked run from this computer or from its brief, and offers Mark done only when it finished', () => {
    expect(checklistRunState(item({ id: 'x' }))).toBeNull();
    expect(checklistRunState(item({ id: 'x', runId: 'r1' }), [{ id: 'r1', status: 'done', goal: 'Build' }])).toMatchObject({ label: 'Finished', finished: true });
    expect(checklistRunState(item({ id: 'x', runId: 'r2', run: { status: 'failed', outcome: 'Tests failed', title: 'T' } }))).toMatchObject({ label: 'Failed', outcome: 'Tests failed', finished: false });
    expect(checklistRunState(item({ id: 'x', runId: 'r3', run: { status: 'completed', outcome: null, title: 'T' } })).finished).toBe(true);
    expect(checklistRunState(item({ id: 'x', runId: 'r4' })).label).toBe('Run not shared yet');
  });

  it('carries the title and notes into the Manager, and names who claimed first', () => {
    expect(planPrompt({ title: ' Login page ', notes: 'Use the design' })).toBe('Plan this task from our shared checklist: Login page\n\nNotes: Use the design');
    expect(planPrompt({ title: 'Docs', notes: '' })).toBe('Plan this task from our shared checklist: Docs');
    const nameOf = (id) => ({ f: 'friend' })[id];
    expect(claimText({ outcome: 'taken', assigneeId: 'f' }, nameOf)).toBe('friend claimed it first.');
    expect(claimText({ outcome: 'claimed' }, nameOf)).toBe('It is yours now.');
  });
});

describe('friends page layout', () => {
  it('makes initials from the display name or the username', () => {
    expect(initialsOf({ displayName: 'Bob Builder', username: 'bob' })).toBe('BB');
    expect(initialsOf({ username: 'anna_k' })).toBe('AK');
    expect(initialsOf({ username: 'zed' })).toBe('ZE');
    expect(initialsOf({})).toBe('?');
  });

  it('counts what needs an answer on each tab', () => {
    const view = { status: 'signed_in', friends: [{ requestId: 'r', userId: 'u', username: 'x', state: 'incoming' }, { requestId: 's', userId: 'v', username: 'y', state: 'outgoing' }], teamInvites: [{ id: 't', direction: 'incoming' }], projectInvites: [{ id: 'p', direction: 'incoming' }, { id: 'q', direction: 'outgoing' }] };
    expect(friendsTabCounts(view)).toEqual({ friends: 0, requests: 1, invites: 2 });
    expect(friendsTabCounts({ status: 'signed_out' })).toEqual({ friends: 0, requests: 0, invites: 0 });
  });

  it('switches to one column below the breakpoint', () => {
    expect(friendsLayout(1200)).toBe('two');
    expect(friendsLayout(759)).toBe('one');
  });
});

describe('friends status and sharing a project', () => {
  it('shows online, idle, away, offline, loading and unavailable in words', () => {
    const live = { friendsPresence: { connection: 'live', online: ['b', 'c', 'd'], statuses: { b: 'online', c: 'idle', d: 'away' } } };
    expect(friendStatus(live, 'b')).toEqual({ state: 'online', text: 'Online' });
    expect(friendStatus(live, 'c')).toEqual({ state: 'idle', text: 'Idle' });
    expect(friendStatus(live, 'd')).toEqual({ state: 'away', text: 'Away' });
    expect(friendStatus(live, 'e')).toEqual({ state: 'offline', text: 'Offline' });
    // Without statuses (an older main process): online list only.
    expect(friendStatus({ friendsPresence: { connection: 'live', online: ['b'] } }, 'b').state).toBe('online');
    // A connection problem never shows friends as Offline.
    expect(friendStatus({ friendsPresence: { connection: 'unavailable', online: [], statuses: {} } }, 'b').text).toBe('Status unavailable');
    expect(friendStatus({ friendsPresence: { connection: 'reconnecting', online: ['b'], statuses: {} } }, 'b')).toEqual({ state: 'checking', text: 'Reconnecting…' });
    expect(friendStatus({ friendsPresence: { connection: 'connecting', online: [], statuses: {} } }, 'b')).toEqual({ state: 'checking', text: 'Status loading…' });
    expect(friendStatus({}, 'b').state).toBe('checking');
  });

  const me = { userId: 'me', isYou: true, name: 'ann' };
  const base = {
    status: 'signed_in', userId: 'me',
    friends: [{ requestId: 'r1', userId: 'b', username: 'bob', state: 'friend' }, { requestId: 'r2', userId: 'c', username: 'cat', state: 'friend' }, { requestId: 'r3', userId: 'd', username: 'dan', state: 'friend' }],
    teams: [
      { id: 't1', name: 'Shop team', isOwner: true, members: [me, { userId: 'b', name: 'bob' }], projects: [{ id: 'p1', name: 'Shop', link: { localProjectId: 'local-shop' } }] },
      { id: 't2', name: 'Big', isOwner: true, members: [me, { userId: 'e', name: 'eve' }], projects: [{ id: 'p2', name: 'One' }, { id: 'p3', name: 'Two' }] },
      { id: 't3', name: 'Theirs', isOwner: false, members: [me], projects: [] },
    ],
    projectInvites: [{ id: 'i1', direction: 'outgoing', projectId: 'p1', userId: 'c' }],
  };

  it('shows who already has access, who is pending, and which teams it could be shared with', () => {
    const o = shareOptions(base, 'local-shop');
    expect(o.linked.team.name).toBe('Shop team');
    expect(o.friends.map((f) => [f.username, f.reason])).toEqual([['bob', 'Already has access'], ['cat', 'Pending'], ['dan', null]]);
    expect(o.teams.map((t) => [t.name, t.gaining.map((m) => m.name), t.otherProjects])).toEqual([['Big', ['eve'], ['One', 'Two']]]);
  });

  it('explains why friends cannot be invited to a project in a shared team, and offers every owned team for an unshared project', () => {
    const notOwner = { ...base, teams: [{ ...base.teams[0], isOwner: false }] };
    expect(shareOptions(notOwner, 'local-shop').friends.find((f) => f.username === 'dan').reason).toMatch(/Only the owner/);
    const unshared = shareOptions(base, 'local-new');
    expect(unshared.linked).toBeNull();
    expect(unshared.friends.every((f) => f.reason === null)).toBe(true);
    expect(unshared.teams.map((t) => t.name)).toEqual(['Shop team', 'Big']);
  });
});

describe('friends list tools', () => {
  const view = {
    status: 'signed_in', userId: 'me',
    friends: [
      { requestId: 'r1', userId: 'a', username: 'anna', displayName: 'Anna K', state: 'friend' },
      { requestId: 'r2', userId: 'b', username: 'bob', displayName: 'Bobby', state: 'friend', lastActive: '2026-11-29T10:00:00Z' },
      { requestId: 'r3', userId: 'c', username: 'cat', state: 'friend' },
      { requestId: 'r4', userId: 'd', username: 'dan', state: 'incoming' },
    ],
    friendsPresence: { connection: 'live', online: ['c'], statuses: { c: 'idle' } },
    projectInvites: [{ id: 'p1', direction: 'incoming' }, { id: 'p2', direction: 'outgoing' }],
    teamInvites: [{ id: 't1', direction: 'incoming' }],
    notes: [
      { id: 'n1', senderId: 'b', recipientId: 'me', projectId: 'x', body: 'Review?', readAt: null },
      { id: 'n2', senderId: 'me', recipientId: 'b', projectId: 'x', body: 'Sure', readAt: null },
      { id: 'n3', senderId: 'a', recipientId: 'me', projectId: 'x', body: 'Hi', readAt: '2026-11-29T10:00:00Z' },
    ],
  };

  it('searches by username or display name, filters to live sessions, and puts pins first', () => {
    expect(visibleFriends(view).map((f) => f.username)).toEqual(['anna', 'bob', 'cat']);
    expect(visibleFriends(view, { query: '@BOBB' }).map((f) => f.username)).toEqual(['bob']);
    expect(visibleFriends(view, { onlineOnly: true }).map((f) => f.username)).toEqual(['cat']);
    expect(visibleFriends(view, { pins: ['c'] }).map((f) => f.username)).toEqual(['cat', 'anna', 'bob']);
    expect(togglePin(['a'], 'a')).toEqual([]);
    expect(togglePin([], 'a')).toEqual(['a']);
  });

  it('says how long ago an offline friend was active, coarsely', () => {
    const now = Date.parse('2026-11-29T10:21:00Z');
    expect(lastActiveText('2026-11-29T10:00:00Z', now)).toBe('Active 20 min ago');
    expect(lastActiveText('2026-11-29T10:20:00Z', now)).toBe('Active just now');
    expect(lastActiveText('2026-11-29T07:00:00Z', now)).toBe('Active 3 h ago');
    expect(lastActiveText('2026-11-28T09:00:00Z', now)).toBe('Active yesterday');
    expect(lastActiveText(null, now)).toBeNull();
  });

  it('counts unread requests and invitations until they are marked seen', () => {
    expect(unreadItems(view)).toEqual({ requests: ['r4'], invites: ['p1', 't1'] });
    expect(unreadItems(view, { requests: ['r4'], invites: ['p1'] })).toEqual({ requests: [], invites: ['t1'] });
  });

  it('shows notes between me and one friend, and the unread ones from them', () => {
    expect(notesWith(view, 'b').map((n) => n.id)).toEqual(['n1', 'n2']);
    expect(unreadNotesFrom(view, 'b').map((n) => n.id)).toEqual(['n1']);
    expect(unreadNotesFrom(view, 'a')).toEqual([]);
  });
});

import { arrangeAbove as arrangeAboveFn, bridgeLayout as bridgeLayoutFn, NODE_H as H, NODE_W as W, TEAM_GAP as GAP } from './teams-ui.mjs';
describe('team boxes above the Manager', () => {
  it('puts the bridge right above the Manager and everyone in a row above it, centred', () => {
    const manager = { x: 400, y: 40 + 2 * (H + GAP) };
    const saved = arrangeAboveFn(manager, ['a', 'b']);
    expect(saved.bridge).toEqual({ x: 400, y: manager.y - H - GAP });
    expect(saved.a.y).toBe(40);
    expect(saved.b.y).toBe(40);
    expect(saved.b.x - saved.a.x).toBe(W + 48);
    expect((saved.a.x + saved.b.x + W) / 2).toBe(manager.x + W / 2);
  });
  it('uses a moved box where it was left and the default beside the Manager for the rest', () => {
    const manager = { x: 0, y: 0 };
    const layout = bridgeLayoutFn(manager, 2, { bridge: { x: 5, y: 6 }, b: { x: 7, y: 8 } }, ['a', 'b']);
    expect(layout.bridge).toEqual({ x: 5, y: 6 });
    expect(layout.teammates[1]).toEqual({ x: 7, y: 8 });
    expect(layout.teammates[0]).toEqual({ x: 2 * (W + 90), y: 0 });
    expect(bridgeLayoutFn(manager, 1, { a: { x: NaN, y: 1 } }, ['a']).teammates[0].y).toBe(0);
  });
});

describe('unlinkedShared', () => {
  const team = (projects) => ({ name: 'Duo', projects });
  it('lists shared projects without a checkout on this computer', async () => {
    const { unlinkedShared } = await import('./teams-ui.mjs');
    const view = { status: 'signed_in', teams: [team([{ name: 'Orqestra', link: null }, { name: 'Other', link: { localProjectId: 'p1', state: 'linked' } }])] };
    expect(unlinkedShared(view).map((u) => u.project.name)).toEqual(['Orqestra']);
    expect(unlinkedShared({ status: 'signed_out', teams: [] })).toEqual([]);
    expect(unlinkedShared(null)).toEqual([]);
  });

  it('leaves out a project that is being joined (its join card shows it)', async () => {
    const { unlinkedShared } = await import('./teams-ui.mjs');
    const view = { status: 'signed_in', teams: [team([{ id: 'sp1', name: 'Joining', link: null }])], joins: [{ inviteId: 'i', sharedProjectId: 'sp1', state: 'failed' }] };
    expect(unlinkedShared(view)).toEqual([]);
  });
});

describe('logbookEntries', () => {
  it('groups work by day, newest first, with short summaries', async () => {
    const { logbookEntries } = await import('./teams-ui.mjs');
    const now = new Date(2026, 11, 1, 15, 0).getTime();
    const at = (d, h) => new Date(2026, 11, d, h, 30).toISOString();
    const days = logbookEntries([
      { id: 'a', title: 'Fix the login page', status: 'completed', outcome: 'Login works again.\n\nTwo files changed.', updatedAt: at(1, 9), finishedAt: at(1, 10) },
      { id: 'b', title: 'Write the report', status: 'in_progress', outcome: null, updatedAt: at(1, 13), finishedAt: null },
      { id: 'c', title: 'Old run', status: 'failed', outcome: 'x'.repeat(300), updatedAt: new Date(2026, 10, 15, 8, 30).toISOString(), finishedAt: null },
      { id: 'd', title: 'Yesterday run', status: 'stopped', outcome: null, updatedAt: at(0, 17), finishedAt: null },
    ], now);
    expect(days.map((d) => d.label)[0]).toBe('Today');
    expect(days[0].entries.map((e) => e.id)).toEqual(['b', 'a']);
    expect(days[0].entries[1]).toMatchObject({ statusText: 'Finished', summary: 'Login works again. Two files changed.' });
    expect(days[0].entries[0]).toMatchObject({ statusText: 'Working on', summary: '' });
    expect(days.length).toBe(3);
    expect(days[2].entries[0].summary.length).toBeLessThanOrEqual(200);
    expect(logbookEntries(null)).toEqual([]);
  });
});

describe('bridgeCoordination (phase 8.8)', () => {
  const project = (tasks, id = 'p1') => ({ id, sharedTasks: { tasks } });
  const live = { presence: { p1: { connection: 'live', online: [], away: [] } } };
  it('counts work across teams from the shared registry and says when it is not live', async () => {
    const { bridgeCoordination } = await import('./teams-ui.mjs');
    const tasks = [
      { key: 'api', status: 'claimed', mine: false, blockedBy: [], verification: 'not_run' },
      { key: 'ui', status: 'open', mine: true, blockedBy: [{ key: 'api' }], verification: 'not_run' },
      { key: 'db', status: 'claimed', mine: false, blockedBy: [], verification: 'blocked', blockers: ['needs schema decision'] },
      { key: 'docs', status: 'done', mine: true, blockedBy: [], verification: 'passed' },
      { key: 'css', status: 'done', mine: false, blockedBy: [], verification: 'not_run' },
    ];
    const c = bridgeCoordination(live, project(tasks));
    expect(c).toMatchObject({ working: 1, waitingOnOthers: 1, blocked: 1, done: 2, verified: 1, stale: false });
    expect(c.line).toBe('1 working · 1 waiting for another team · 1 blocked · 2 done (1 verified)');
    const off = bridgeCoordination({ presence: { p1: { connection: 'reconnecting' } } }, project(tasks));
    expect(off.stale).toBe(true);
    expect(off.line).toMatch(/last known, not live$/);
    expect(bridgeCoordination(live, project([])).line).toBe('No shared tasks right now');
  });
});

describe('workLogLostNotice', () => {
  it('says nothing normally and tells the user when finished-work updates had to be given up', () => {
    expect(workLogLostNotice({}, 'p')).toBeNull();
    expect(workLogLostNotice({ workLogLost: { p: 0 } }, 'p')).toBeNull();
    expect(workLogLostNotice({ workLogLost: { p: 1 } }, 'p')).toMatch(/^1 update .* was not shared/);
    expect(workLogLostNotice({ workLogLost: { p: 5 } }, 'p')).toMatch(/^5 updates .* were not shared/);
  });
});

describe('invite links in Add a teammate', () => {
  const team = (over = {}) => ({ id: 't1', name: 'Padel', isOwner: true, projects: [{ id: 'p1', link: { localProjectId: 'local-1' } }], invites: [], ...over });
  const view = (t) => ({ status: 'signed_in', teams: [t] });

  it('lets the owner make a link, also for a project that is not shared yet', () => {
    expect(linkOptions(view(team()), 'local-1')).toEqual({ canMake: true, reason: null, active: [] });
    expect(linkOptions({ status: 'signed_in', teams: [] }, 'local-1')).toEqual({ canMake: true, reason: null, active: [] });
    expect(linkOptions({ status: 'signed_out' }, 'local-1')).toBeNull();
  });

  it('explains why not: not the owner, or a team with other projects', () => {
    expect(linkOptions(view(team({ isOwner: false })), 'local-1').reason).toMatch(/Only the owner of Padel/);
    expect(linkOptions(view(team({ projects: [{ id: 'p1', link: { localProjectId: 'local-1' } }, { id: 'p2' }] })), 'local-1').reason).toMatch(/other projects too/);
  });

  it('lists only the links that still work for this project', () => {
    const invites = [
      { id: 'a', kind: 'link', projectId: 'p1', state: 'pending', uses: 1, maxUses: 3, expiresAt: '2026-12-22T12:00:00Z' },
      { id: 'b', kind: 'link', projectId: 'p1', state: 'revoked', uses: 0, maxUses: 1, expiresAt: '2026-12-22T12:00:00Z' },
      { id: 'c', kind: 'email', projectId: null, state: 'pending', uses: 0, maxUses: 1, expiresAt: '2026-12-22T12:00:00Z' },
      { id: 'd', kind: 'link', projectId: 'other', state: 'pending', uses: 0, maxUses: 1, expiresAt: '2026-12-22T12:00:00Z' },
    ];
    expect(linkOptions(view(team({ invites })), 'local-1').active.map((i) => i.id)).toEqual(['a']);
    expect(inviteLinkLine(invites[0], 'en-GB')).toMatch(/^1 of 3 used, until /);
    expect(LINK_USES).toEqual([1, 2, 3, 5, 10]);
  });

  it('shows the created link or code and confirms copying only when clipboard access succeeded', async () => {
    const linkInvite = { id: 'inv-1', link: 'https://web.example.org/app/#join=SYNTHETIC', code: null, maxUses: 3 };
    const codeInvite = { id: 'inv-2', link: null, code: 'ABCDEF-123456-ABCDEF-123456', maxUses: 1 };
    expect(inviteCopyTarget(linkInvite)).toEqual({ id: 'inv-1', kind: 'link', label: 'Invite link', value: linkInvite.link, maxUses: 3 });
    expect(inviteCopyTarget(codeInvite)).toEqual({ id: 'inv-2', kind: 'code', label: 'Invite code', value: codeInvite.code, maxUses: 1 });
    expect(inviteCopyTarget(null)).toBeNull();

    const calls = [];
    expect(await copyInviteNow({ copyInvite: async (id) => { calls.push(id); return false; } }, 'inv-1')).toBe(false);
    expect(await copyInviteNow({ copyInvite: async (id) => { calls.push(id); throw new Error('NotAllowedError'); } }, 'inv-1')).toBe(false);
    expect(await copyInviteNow({ copyInvite: async (id) => { calls.push(id); return true; } }, 'inv-1')).toBe(true);
    expect(calls).toEqual(['inv-1', 'inv-1', 'inv-1']);

    const deniedOnCreate = inviteCopyStatus(linkInvite, false);
    expect(deniedOnCreate.tone).toBe('info');
    expect(deniedOnCreate.text).not.toMatch(/copied/i);
    expect(deniedOnCreate.text).not.toContain('SYNTHETIC');
    expect(deniedOnCreate.text).toMatch(/automatic copy was blocked.*3 people/);

    const deniedOnRetry = inviteCopyStatus(linkInvite, false, { retry: true });
    expect(deniedOnRetry.tone).toBe('error');
    expect(deniedOnRetry.text).not.toMatch(/copied/i);
    expect(deniedOnRetry.text).not.toContain('SYNTHETIC');

    const okLink = inviteCopyStatus(linkInvite, true, { retry: true });
    expect(okLink).toEqual({ tone: 'ok', text: 'Invite link copied. It works for 3 people for 72 hours.' });

    const okCode = inviteCopyStatus(codeInvite, true);
    expect(okCode).toEqual({ tone: 'ok', text: 'Invite code copied. It works for one person for 72 hours. Send them the code: they choose “Join with an invite link” and enter it.' });
  });
});

describe('the window says when a server cannot be reached', () => {
  it('says offline first, then the Orqestra server, then a long live reconnect', async () => {
    const { connectionNotice } = await import('./teams-ui.mjs');
    const signedIn = (extra) => ({ status: 'signed_in', serverProblem: null, friendsPresence: { connection: 'live' }, ...extra });
    expect(connectionNotice({ online: true, view: signedIn() })).toBeNull();
    expect(connectionNotice({ online: false, view: signedIn({ serverProblem: 'x' }) }).level).toBe('offline');
    expect(connectionNotice({ view: signedIn({ serverProblem: 'fetch failed' }) })).toMatchObject({ level: 'warn', title: 'The Orqestra server cannot be reached' });
    expect(connectionNotice({ view: signedIn({ serverProblem: 'x' }), online: true }).text).toMatch(/\(x\)$/);
    // Signed out: a server problem shows on the sign-in page instead.
    expect(connectionNotice({ view: { status: 'signed_out', serverProblem: 'x' } })).toBeNull();
  });
  it('tells the web app what is true there: nothing is kept on the computer, and Try again sends the message', async () => {
    const { connectionNotice } = await import('./teams-ui.mjs');
    expect(connectionNotice({ online: false }).text).toContain('stay on this computer');
    const web = connectionNotice({ online: false, web: true });
    expect(web).toMatchObject({ level: 'offline', title: 'You are offline' });
    expect(web.text).not.toMatch(/computer|files/);
    expect(web.text).toContain('Try again sends your message');
    expect(connectionNotice({ online: true, web: true })).toBeNull();
  });
  it('waits before showing a live reconnect, so a short drop is not an alarm', async () => {
    const { connectionNotice } = await import('./teams-ui.mjs');
    const view = { status: 'signed_in', friendsPresence: { connection: 'reconnecting' }, friends: [{ userId: 'f1' }] };
    expect(connectionNotice({ view, liveSince: 1000, now: 5000 })).toBeNull();
    expect(connectionNotice({ view, liveSince: 1000, now: 30_000 }).title).toBe('Live updates are reconnecting');
    expect(connectionNotice({ view, liveSince: null, now: 30_000 })).toBeNull();
  });
  it('says nothing about live updates to someone with no friends and nothing shared', async () => {
    const { connectionNotice } = await import('./teams-ui.mjs');
    const alone = { status: 'signed_in', friendsPresence: { connection: 'reconnecting' }, friends: [], teams: [{ members: [{ userId: 'me' }], projects: [] }] };
    expect(connectionNotice({ view: alone, liveSince: 1000, now: 30_000 })).toBeNull();
    // A shared project, or a team with someone else in it, is something to wait for.
    expect(connectionNotice({ view: { ...alone, teams: [{ members: [{ userId: 'me' }], projects: [{ id: 'p1' }] }] }, liveSince: 1000, now: 30_000 }).title).toBe('Live updates are reconnecting');
    expect(connectionNotice({ view: { ...alone, teams: [{ members: [{ userId: 'me' }, { userId: 'f1' }], projects: [] }] }, liveSince: 1000, now: 30_000 }).title).toBe('Live updates are reconnecting');
    // Offline and a server that cannot be reached are said to everyone.
    expect(connectionNotice({ online: false, view: alone }).level).toBe('offline');
  });
});

import nodeFs from 'node:fs';
import { projectPeople } from './teams-ui.mjs';

describe('the faces in a shared project header', () => {
  const member = (userId, name, displayName) => ({ userId, name, displayName });
  const team = { members: [{ userId: 'me', name: 'seastick', isYou: true }, member('u-kevin', 'kchengus', 'Kevin'), member('u-edwin', 'edwin', 'Edwin'), member('u-sara', 'sara', 'Sara'), member('u-ali', 'ali', null)] };
  const view = (presence) => ({ status: 'signed_in', userId: 'me', presence: { sp1: presence } });

  it('puts the people who are here first, then away, then offline, each by name, and leaves you out', () => {
    const people = projectPeople(view({ connection: 'live', online: ['me', 'u-kevin', 'u-sara'], away: ['u-sara'] }), team, 'sp1', 5);
    expect(people.shown.map((p) => [p.name, p.status])).toEqual([['Kevin', 'online'], ['Sara', 'away'], ['@ali', 'offline'], ['Edwin', 'offline']]);
    expect(people.shown.map((p) => p.initials)).toEqual(['KE', 'SA', 'AL', 'ED']);
    expect(people.label).toBe('Kevin is here');
  });

  it('shows at most three faces and counts the rest', () => {
    const people = projectPeople(view({ connection: 'live', online: ['u-edwin', 'u-kevin'], away: [] }), team, 'sp1');
    expect(people.shown.map((p) => p.name)).toEqual(['Edwin', 'Kevin', '@ali']);
    expect(people.more).toBe(1);
    expect(people.label).toBe('Edwin and Kevin are here');
  });

  it('says who it is shared with when nobody else is here, and waits while presence connects', () => {
    expect(projectPeople(view({ connection: 'live', online: ['me'], away: [] }), team, 'sp1').label).toBe('Shared with @ali, Edwin and 2 others');
    const connecting = projectPeople(view({ connection: 'connecting', online: [], away: [] }), team, 'sp1');
    expect(new Set(connecting.shown.map((p) => p.status))).toEqual(new Set(['checking']));
    expect(projectPeople(view(undefined), { members: [{ userId: 'me', isYou: true }] }, 'sp1')).toEqual({ shown: [], more: 0, label: '' });
  });

  it('is a button in the header that opens Access', () => {
    const app = nodeFs.readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
    expect(app).toContain("{linkedTeam&&<ProjectPeople people={projectPeople(teamsView,linkedTeam.team,linkedTeam.project.id)} onOpen={()=>projectAction('share',project)}/>}");
    const avatars = nodeFs.readFileSync(new URL('./Avatars.jsx', import.meta.url), 'utf8');
    expect(avatars).toContain('aria-label={`${people.label}. Manage access`}');
    // The first face lies on top, so every presence dot shows over the next face.
    expect(avatars).toContain('style={{ zIndex: people.shown.length - i }}');
  });
});

import { sharedMark } from './teams-ui.mjs';

describe('the shared mark in the sidebar', () => {
  const team = { members: [{ userId: 'me', name: 'seastick', isYou: true }, { userId: 'u-edwin', name: 'edwin', displayName: 'Edwin' }, { userId: 'u-kevin', name: 'kchengus', displayName: 'Kevin' }] };
  const view = (presence) => ({ status: 'signed_in', userId: 'me', presence: { sp1: presence } });

  it('lights while someone else is in the project, and says who is there', () => {
    expect(sharedMark(view({ connection: 'live', online: ['me', 'u-edwin'], away: [] }), team, 'sp1')).toEqual({ live: true, label: 'Edwin is here' });
  });

  it('stays gray when only you, or only someone away, is there, and says who it is shared with', () => {
    expect(sharedMark(view({ connection: 'live', online: ['me'], away: [] }), team, 'sp1')).toEqual({ live: false, label: 'Shared with Edwin and Kevin' });
    expect(sharedMark(view({ connection: 'live', online: ['u-kevin'], away: ['u-kevin'] }), team, 'sp1').live).toBe(false);
    expect(sharedMark(view({ connection: 'connecting', online: [], away: [] }), team, 'sp1').live).toBe(false);
    expect(sharedMark(view(undefined), { members: [{ userId: 'me', isYou: true }] }, 'sp1')).toEqual({ live: false, label: 'Shared with friends' });
  });

  it('is drawn after the project name with a green dot and the label as its title', () => {
    const app = nodeFs.readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
    expect(app).toContain('{isShared(p)&&<SharedMark {...sharedMarkFor(p)}/>}');
    expect(app).toContain("aria-label={label}><title>{label}</title>");
    expect(app).toContain('{live && <circle className="shared-live"');
  });
});

describe('the 20-team limit', () => {
  const me = { userId: 'me', name: 'ada@x.test', isYou: true };
  const view = { teams: [
    { id: 't1', name: 'Old', isOwner: true, members: [me], invites: [], projects: [] },
    { id: 't2', name: 'With Ben', isOwner: true, members: [me, { userId: 'b', name: 'ben@x.test', isYou: false }], invites: [{ state: 'pending' }, { state: 'revoked' }], projects: [] },
    { id: 't3', name: 'Has a project', isOwner: true, members: [me], invites: [], projects: [{ id: 'p' }] },
    { id: 't4', name: 'Not mine', isOwner: false, members: [me], invites: [], projects: [] },
  ] };

  it('offers only your own teams that have no project', () => {
    expect(emptyTeams(view)).toEqual([
      { id: 't1', name: 'Old', others: [], invites: 0 },
      { id: 't2', name: 'With Ben', others: [{ userId: 'b', name: 'ben' }], invites: 1 },
    ]);
    expect(emptyTeams(null)).toEqual([]);
  });

  it('says before removing a team who loses membership', () => {
    const [alone, shared] = emptyTeams(view);
    expect(removeTeamQuestion(alone)).toBe('Remove the team “Old”?\n\nIt has no projects, so no files are deleted.');
    expect(removeTeamQuestion(shared)).toBe('Remove the team “With Ben”?\n\nIt has no projects, so no files are deleted. ben loses their membership. Invitations still waiting are withdrawn.');
    expect(removeTeamQuestion({ ...shared, invites: 0, others: [...shared.others, { userId: 'c', name: 'cyd' }] }))
      .toBe('Remove the team “With Ben”?\n\nIt has no projects, so no files are deleted. ben and cyd lose their membership.');
  });

  it('knows the refusal that removing a team answers', () => {
    expect(isTeamLimit('You already have 20 teams, the most one account can own.')).toBe(true);
    expect(isTeamLimit('That name is already used.')).toBe(false);
    expect(isTeamLimit(undefined)).toBe(false);
  });

  it('takes out nobody the question did not name, and leaves a team that is already gone alone', async () => {
    const shared = emptyTeams(view)[1];
    const calls = [];
    const api = (teams) => ({
      status: async () => ({ teams }),
      removeMember: async (team, user) => { calls.push(`remove ${user}`); return { teams }; },
      deleteTeam: async () => { calls.push('delete'); return { teams: [] }; },
    });
    const joined = { ...view.teams[1], members: [...view.teams[1].members, { userId: 'c', name: 'cyd@x.test', isYou: false }] };
    await expect(removeEmptyTeam(api([joined]), shared, () => {})).rejects.toThrow(/joined this team/);
    await removeEmptyTeam(api([]), shared, () => {});
    expect(calls).toEqual([]);
  });
});
