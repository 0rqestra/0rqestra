import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { moveStranded } from './live-chat.mjs';

const tool = (provider, extra = {}) => ({ provider, name: provider, installed: true, signedIn: true, subscription: true, models: [{ id: 'default' }, { id: `${provider}-big` }], ...extra });
const statuses = [tool('claude'), tool('codex')];
const agent = (id, name, role, extra = {}) => ({ id, name, role, priority: 1, agent: { tool: 'claude', model: 'claude-big', effort: null }, ...extra });
const graph = { nodes: [
  { id: 'm', name: 'Manager', role: 'Manager' },
  agent('reviewer', 'Fresh eyes', 'Code Reviewer'),
  agent('mine', 'My reviewer', 'Code Reviewer'),
], edges: [] };
const claudeOff = { claude: ['claude-big'] };
const toolOf = (g, id) => g.nodes.find((n) => n.id === id).agent.tool;

describe("the app's own agents on a tool that cannot work", () => {
  it('move to one that can when every model of theirs is switched off, and keep their own model off the list', () => {
    const { graph: next, moved } = moveStranded(graph, statuses, claudeOff);
    expect(toolOf(next, 'reviewer')).toBe('codex');
    expect(next.nodes.find((n) => n.id === 'reviewer').agent.model).toBe('codex-big');
    expect(moved).toEqual([{ id: 'reviewer', name: 'Fresh eyes', from: 'claude', to: 'codex' }]);
  });

  it('move when their tool is signed out, never to a paid one', () => {
    const list = [tool('claude', { signedIn: false, subscription: false }), tool('codex'), tool('gemini', { subscription: false })];
    expect(toolOf(moveStranded(graph, list, {}).graph, 'reviewer')).toBe('codex');
  });

  it("leave the person's own agents alone", () => {
    expect(toolOf(moveStranded(graph, statuses, claudeOff).graph, 'mine')).toBe('claude');
  });

  it('stay when the tool works, when it is only out of usage for now, or when nothing else can work', () => {
    expect(moveStranded(graph, statuses, {}).moved).toEqual([]);
    expect(moveStranded(graph, [tool('claude', { exhausted: true }), tool('codex')], {}).moved).toEqual([]);
    expect(moveStranded(graph, [tool('claude')], claudeOff).graph).toBe(graph);
    expect(moveStranded(graph, [], claudeOff).graph).toBe(graph);
  });

  it('is used for the plan preview, the run start and changes during a run', () => {
    const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
    expect(app.match(/moveStranded\(/g).length).toBeGreaterThanOrEqual(3);
  });
});
