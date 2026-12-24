// A project made in one place (the web app, or another computer) and synced through the account keeps its Group chat,
// Checklist and Live on the account's other devices (teams-ui.mjs sharedIdsToRecord, sharedProjectsToConnect).
import { describe, expect, it } from 'vitest';
import { disconnectKey, linkedTeamProject, sharedIdsToRecord, sharedProjectsToConnect } from './teams-ui.mjs';
import { WEB_REPO_NOTE, repoChoices, stepProblem, storageChoices, NEW_STATE } from './new-project.mjs';

const SP = '10000000-0000-4000-8000-000000000001';
const SP_REPO = '10000000-0000-4000-8000-000000000002';
const view = (links = {}) => ({
  status: 'signed_in',
  userId: 'u1',
  teams: [{ id: 't1', name: 'Team', projects: [
    { id: SP, name: 'Cloud project', repo: null, link: links[SP] ?? null },
    { id: SP_REPO, name: 'App', repo: { owner: 'acme', name: 'app', key: 'acme/app' }, link: links[SP_REPO] ?? null },
  ] }],
});
const linked = (localProjectId) => ({ localProjectId, state: 'linked' });

describe('links travel with the account', () => {
  it('names the shared project on a project linked on this device, once', () => {
    const v = view({ [SP]: linked('web-1') });
    expect(sharedIdsToRecord([{ id: 'web-1', name: 'Cloud project' }, { id: 'solo', name: 'Solo' }], v)).toEqual([{ localProjectId: 'web-1', sharedProjectId: SP }]);
    expect(sharedIdsToRecord([{ id: 'web-1', name: 'Cloud project', sharedProjectId: SP }], v)).toEqual([]);
    expect(sharedIdsToRecord([{ id: 'web-1' }], { status: 'signed_out' })).toEqual([]);
  });

  it('links a synced project without a repository by itself on the other device', () => {
    const desktop = view();
    const synced = [{ id: 'web-1', name: 'Cloud project', sharedProjectId: SP }];
    expect(linkedTeamProject(desktop, 'web-1')).toBeNull();
    expect(sharedProjectsToConnect(synced, desktop)).toEqual([{ localProjectId: 'web-1', sharedProjectId: SP }]);
    // Once linked (Group chat, Checklist and Live show), nothing more is asked.
    expect(sharedProjectsToConnect(synced, view({ [SP]: linked('web-1') }))).toEqual([]);
  });

  it('keeps a deliberate disconnect local to the device and account after reload', () => {
    const projects = [{ id: 'a', sharedProjectId: SP }];
    const keys = new Map([[disconnectKey('u1', SP), '1']]);
    const device = { getItem: (key) => keys.get(key) };
    expect(sharedProjectsToConnect(projects, view(), device)).toEqual([]);
    expect(sharedProjectsToConnect(projects, { ...view(), userId: 'u2' }, device).length).toBe(1);
    expect(sharedProjectsToConnect(projects, view(), { getItem: () => null }).length).toBe(1);
  });

  it('leaves a project with a repository to the person (its checkout), and links each shared project once', () => {
    expect(sharedProjectsToConnect([{ id: 'p', sharedProjectId: SP_REPO }], view())).toEqual([]);
    expect(sharedProjectsToConnect([{ id: 'a', sharedProjectId: SP }, { id: 'b', sharedProjectId: SP }], view())).toEqual([{ localProjectId: 'a', sharedProjectId: SP }]);
    // A local project already linked to another shared project is not moved.
    expect(sharedProjectsToConnect([{ id: 'x', sharedProjectId: SP }], view({ [SP_REPO]: linked('x') }))).toEqual([]);
    expect(sharedProjectsToConnect([{ id: 'x', sharedProjectId: 'unknown' }], view())).toEqual([]);
  });
});

describe('new project in the web app', () => {
  it('offers only what works in a browser at the repository step', () => {
    const web = repoChoices({ github: { installed: false, signedIn: false }, storage: 'cloud', web: true });
    expect(web.map((c) => c.id)).toEqual(['none']);
    expect(web[0].detail).toBe(WEB_REPO_NOTE);
    // It does not send a customer to the desktop app, which only testers have for now.
    expect(WEB_REPO_NOTE).not.toMatch(/desktop app/i);
    expect(web.some((c) => c.fix)).toBe(false);
    expect(stepProblem('repo', { ...NEW_STATE, storage: 'cloud', repo: 'none' }, { web: true })).toBeNull();
    expect(stepProblem('repo', { ...NEW_STATE, storage: 'cloud', repo: 'local-git' }, { web: true })).toBe('That choice is not available.');
    expect(repoChoices({ github: { installed: true, signedIn: true } }).map((c) => c.id)).toEqual(['new-github', 'existing', 'local-git', 'none']);
  });

  it('calls local storage what it is in a browser', () => {
    expect(storageChoices({ teams: 'signed_in', web: true })[0]).toMatchObject({ id: 'local', label: 'Your account' });
    expect(storageChoices({ teams: 'signed_in' })[0]).toMatchObject({ id: 'local', label: 'This computer' });
    expect(stepProblem('storage', { ...NEW_STATE, storage: 'cloud' }, { teams: 'signed_in', web: true })).toBeNull();
  });
});
