import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { accessLevel, accessText, agentAccessOf, connectorCatalog, folderTest, formerAuthors, pluginImportText, providerOf, searchConnectors, searchSkills, skillRows } from './capabilities-ui.mjs';

const library = [
  { id: 's1', name: 'Code review', description: 'Checks pull requests' },
  { id: 's2', name: 'Testing', description: 'Writes unit tests for code' },
  { id: 's3', name: 'Docs', description: 'Writes documentation' },
];

describe('skills on an agent', () => {
  it('lists installed skills first, then project skills, with source and status in words', () => {
    const rows = skillRows(library, ['s1'], ['s1', 's2', 'gone'], ['s2']);
    expect(rows.map((r) => [r.id, r.source, r.status, r.sourceText, r.statusText])).toEqual([
      ['s1', 'agent', 'on', 'Installed on this agent', 'On'],
      ['s2', 'project', 'off', 'From this project', 'Off for this agent'],
      ['gone', 'project', 'missing', 'From this project', 'Not on this computer'],
    ]);
  });

  it('searches every word, names first, and marks what the agent already has', () => {
    expect(searchSkills(library, 'code', ['s1']).map((s) => [s.id, s.alreadyOn])).toEqual([['s1', true], ['s2', false]]);
    expect(searchSkills(library, 'writes tests', []).map((s) => s.id)).toEqual(['s2']);
    expect(searchSkills(library, '', []).map((s) => s.id)).toEqual(['s1', 's3', 's2']);
    expect(searchSkills(library, 'nothing here', [])).toEqual([]);
  });
});

describe('connectors for an agent', () => {
  const node = { agentKey: 'builder-1', name: 'Builder', agent: { tool: 'claude' } };
  const access = { folders: [{ id: 'f1', path: 'C:/code/app', available: true, write: true }], agents: {} };

  it('offers project folders as ready, and GitHub and MCP as unavailable with a reason', () => {
    const [folders, github, mcp] = connectorCatalog({ node, access, github: { signedIn: true, account: 'octo' }, projectName: 'Shop' });
    expect(folders).toMatchObject({ id: 'folders', state: 'ready', attached: false, next: { action: 'review' }, account: 'Your user account on this computer', resources: [{ label: 'C:/code/app', ok: true }] });
    expect(github).toMatchObject({ state: 'unavailable', next: null });
    expect(github.description).toContain('octo');
    expect(github.why).toMatch(/Claude Code runs without network/);
    expect(mcp).toMatchObject({ state: 'unavailable', next: { action: 'advanced' } });
  });

  it('says what is needed first: an AI tool, a folder, or a reachable folder', () => {
    expect(connectorCatalog({ node: { ...node, agent: null }, access })[0]).toMatchObject({ state: 'unavailable', next: { action: 'configure' } });
    expect(connectorCatalog({ node, access: { folders: [], agents: {} } })[0]).toMatchObject({ state: 'needs_setup', stateText: 'Needs a folder', next: { action: 'connect_folder' } });
    expect(connectorCatalog({ node, access: { folders: [{ path: 'X', available: false }], agents: {} } })[0]).toMatchObject({ state: 'needs_setup', stateText: 'Folder not found' });
    expect(connectorCatalog({ node, access, github: { signedIn: false } })[1].next).toMatchObject({ action: 'github_sign_in' });
  });

  it('shows an attached connection with what the agent may do, and finds connectors by search', () => {
    const withAccess = { ...access, agents: { 'builder-1': { read: true, write: true, commands: false } } };
    const [folders] = connectorCatalog({ node, access: withAccess });
    expect(folders).toMatchObject({ attached: true, actions: 'Read files, propose changes you review', next: { action: 'manage' } });
    expect(providerOf(node)).toEqual({ id: 'claude', name: 'Claude Code' });
    expect(searchConnectors(connectorCatalog({ node, access }), 'git').map((c) => c.id)).toEqual(['github']);
    expect(accessText({ read: true, write: true, commands: true })).toBe('Read files, propose changes you review, run approved checks');
  });

  it('tests the folder connection: reachable folders and the allowed actions', () => {
    const agents = { 'builder-1': { read: true, write: false, commands: false } };
    expect(folderTest({ ...access, agents }, 'builder-1')).toEqual({ ok: true, text: '1 of 1 folder reachable. Allowed: Read files.' });
    expect(folderTest({ folders: [{ path: 'C:/x', available: false }], agents }, 'builder-1')).toEqual({ ok: false, text: 'Cannot reach C:/x.' });
    expect(folderTest(access, 'builder-1').ok).toBe(false);
  });
});

describe('Add skill in the web app', () => {
  // The web app's file dialogs always answer cancelled, so its own dialog would do nothing there.
  const picker = readFileSync(new URL('./Capabilities.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  it('opens the browser\'s file chooser for a SKILL.md and reads it as a dropped file is read', () => {
    expect(picker).toContain("onClick={() => (web ? skillFile.current?.click() : run(async () => stage(await api.chooseSkill('file'))))}>Choose SKILL.md</button>");
    expect(picker).toContain('{web && <input ref={skillFile} type="file" accept=".md,text/markdown" hidden onChange={(e) => { const file = e.target.files?.[0]; e.target.value = \'\'; readFile(file); }}/>}');
    expect(picker).toContain('void run(async () => stage(await api.previewText(file.name, await file.text())));');
    expect(picker).toContain("readFile([...(e.dataTransfer?.files || [])][0]);");
  });
  it('offers no skill folder and does not say "on this computer" there', () => {
    expect(picker).toContain("{!web && <button type=\"button\" className=\"cap-secondary\" disabled={busy} onClick={() => run(async () => stage(await api.chooseSkill('folder')))}>Choose skill folder</button>}");
    expect(picker).toContain("web ? 'No skills are imported yet.' : 'No skills are imported on this computer yet.'");
    expect(picker).toContain("meta: web ? 'Imported earlier' : 'Imported on this computer'");
  });
});

describe('access an agent has without ticks of its own', () => {
  const node = { agentKey: 'builder-1', name: 'Builder', agent: { tool: 'claude' } };
  const full = { read: true, write: true, commands: true };
  const none = { read: false, write: false, commands: false };
  const access = { folders: [{ id: 'f1', path: 'C:/mirror', available: true, write: true }], agents: {}, defaultAccess: full };

  it('is the default of the project’s own workspace, and ticks of its own win, also none', () => {
    expect(agentAccessOf(access, 'builder-1')).toEqual(full);
    expect(agentAccessOf({ ...access, agents: { 'builder-1': none } }, 'builder-1')).toEqual(none);
    expect(agentAccessOf({ folders: [], agents: {} }, 'builder-1')).toBeNull();
    expect(agentAccessOf(access, undefined)).toBeNull();
  });

  it('is what the agent editor, its test and the Environment panel show', () => {
    expect(connectorCatalog({ node, access })[0]).toMatchObject({ attached: true, next: { action: 'manage' } });
    expect(folderTest(access, 'builder-1')).toMatchObject({ ok: true });
    expect(accessLevel(access)).toBe('Can propose changes');
    expect(accessLevel({ agents: { a: { read: true, write: false, commands: false } } })).toBe('Read only');
    expect(accessLevel({ agents: { a: none } })).toBe('No agent has access yet');
    expect(accessLevel(null)).toBe('No agent has access yet');
  });

  it('is used by both screens with tick boxes', () => {
    for (const file of ['./ComputerAccess.jsx', './Capabilities.jsx']) {
      expect(readFileSync(new URL(file, import.meta.url), 'utf8')).toContain('agentAccessOf(');
    }
  });
});

describe('authors of waiting files who have left the team', () => {
  const team = [{ agentKey: 'p:one', name: 'Code builder' }];
  const pending = [
    { path: 'server.js', agent: 'Code builder', agentKey: 'p:one' },
    { path: 'app.js', agent: 'Interface builder', agentKey: 'p:two' },
    { path: 'index.html', agent: 'Interface builder', agentKey: 'p:two' },
  ];

  it('lists each one once, so their access can still be allowed', () => {
    expect(formerAuthors({ pending }, team)).toEqual([{ agentKey: 'p:two', name: 'Interface builder', files: 2 }]);
  });

  it('lists nobody when every author is still in the team or nothing waits', () => {
    expect(formerAuthors({ pending: pending.slice(0, 1) }, team)).toEqual([]);
    expect(formerAuthors({}, team)).toEqual([]);
  });

  it('gets the author of each waiting file from the app and shows a row for it', () => {
    expect(readFileSync(new URL('../main/access/access-ipc.ts', import.meta.url), 'utf8')).toContain('agentKey: f.agentKey');
    expect(readFileSync(new URL('./ComputerAccess.jsx', import.meta.url), 'utf8')).toContain('formerAuthors(view, agents)');
  });
});

describe('skills from a plugin in the picker', () => {
  const plugin = { name: 'superpowers', left: ['commands', 'hooks', 'MCP servers'], skills: [{ selectionId: 'a' }, { selectionId: 'b' }] };
  it('says what is left out and counts the ticked skills', () => {
    expect(pluginImportText(plugin, new Set(['a', 'b']), 'Builder')).toEqual({
      note: 'Only the skills are imported. Its commands, hooks and MCP servers are left out, so nothing in the plugin runs.',
      add: 'Add 2 skills to Builder', count: 2,
    });
    expect(pluginImportText(plugin, new Set(['a']), 'Builder').add).toBe('Add 1 skill to Builder');
    expect(pluginImportText(plugin, new Set(), 'Builder')).toMatchObject({ add: 'Choose at least one skill', count: 0 });
    expect(pluginImportText({ ...plugin, left: [] }, new Set(['a']), 'B').note).toBe('Only the skills are imported. Skills are text, so nothing in the plugin runs.');
  });
});
