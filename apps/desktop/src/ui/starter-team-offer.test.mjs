import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readyProviders, starterTeam, teamTools } from './live-chat.mjs';

const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const graph = { nodes: [{ id: 'manager', role: 'Manager', name: 'Manager', x: 0, y: 0 }], edges: [] };
const server = { provider: 'conn_0123456789abcdef', name: 'My server', installed: true, signedIn: true, subscription: true, billing: 'local', models: [{ id: 'fake-model', label: 'fake-model', efforts: [], isDefault: true }] };
const codex = { provider: 'codex', name: 'Codex', installed: true, signedIn: true, subscription: true, models: [{ id: 'default', label: 'Default', efforts: ['high'], isDefault: true }] };

describe('New project offers a starting team only when one can be made', () => {
  it('with only your own server or an API key: the server answers, but no starting team is made', () => {
    expect(readyProviders([server])).toHaveLength(1);
    expect(teamTools([server])).toHaveLength(0);
    expect(starterTeam(graph, [server]).changed).toEqual([]);
    expect(starterTeam(graph, [server, codex]).changed.length).toBeGreaterThan(0);
  });

  it('decides "A starting team" by the same rule that makes it', () => {
    // newProjectTeam makes the team with starterTeam(p.graph, chatProviders), which uses teamTools.
    expect(app).toContain('const {graph:next}=starterTeam(p.graph,chatProviders);');
    expect(app).toContain('teamReady={teamTools(chatProviders).length>0}');
    expect(app).not.toContain('teamReady={readyProviders(chatProviders).length>0}');
  });
});
