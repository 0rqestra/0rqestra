import { describe, expect, it } from 'vitest';
import { AGREED_ROLES } from './tree-rules.mjs';
import { managerSkillRefs, teamAgents, teamMembers } from './live-chat.mjs';
import { migrateProject } from './migrate-demo.mjs';
import { AGENT_ROLES, applyRoleChange, defaultRun, detachNode, linkManager, linkProfile, nodeFromProfile, placements, profileEdits, profileFromNode, profileSkillRows, roleChangeImpact, routeAfter, runsOnText, savedManagers, savedSpecialists, searchProfiles, unlinkProfile, withProfiles } from './agents-ui.mjs';

const claude = { tool: 'claude', model: 'opus', effort: null };
const codex = { tool: 'codex', model: 'gpt-5', effort: null };
const martin = { id: 'agent_martin', name: 'Martin', role: 'Manager', agent: claude, provider: 'Claude Code', model: 'Opus', instructions: 'Short answers.' };
const fresh = { id: 'agent_fresh', name: 'Fresh Eyes', role: 'Code Reviewer', agent: claude, provider: 'Claude Code', model: 'Opus', instructions: '' };
const front = { id: 'agent_front', name: 'Frontend Builder', role: 'Builder', agent: codex, provider: 'Codex', model: 'GPT-5', instructions: '' };
const profiles = [martin, fresh, front];

const manager = (extra = {}) => ({ id: 'manager', name: 'Manager', role: 'Manager', priority: 1, x: 0, y: 0, agent: null, agentKey: 'p:manager', ...extra });
function project(id, nodes, edges = []) { return { id, name: `Project ${id}`, messages: [], graph: { nodes, edges } }; }

describe('roles on the Agents page', () => {
  it('offers the Manager and every agreed role, taken from the tree rules', () => {
    expect(AGENT_ROLES).toEqual(['Manager', ...AGREED_ROLES]);
    for (const r of ['Planner', 'Builder', 'Code Reviewer', 'Debugger', 'Tester', 'Security Reviewer']) expect(AGENT_ROLES).toContain(r);
  });
});

describe('tree nodes that follow a saved agent', () => {
  const a = project('a', [manager({ agentKey: martin.id, profileId: martin.id }), { id: 'r1', ...nodeFromProfile(fresh), priority: 1, x: 10, y: 20, skillsOff: ['s1'] }]);
  const b = project('b', [manager(), { id: 'r2', ...nodeFromProfile(fresh), name: 'old copy', priority: 3, x: 99, y: 99 }]);

  it('show the profile’s name, role and AI; place, priority and project skill settings stay on the node', () => {
    const renamed = { ...fresh, name: 'Fresh Eyes 2', agent: codex, provider: 'Codex', model: 'GPT-5' };
    const [ra, rb] = withProfiles([a, b], [martin, renamed, front]);
    const r1 = ra.graph.nodes[1];
    expect(r1).toMatchObject({ name: 'Fresh Eyes 2', agent: codex, provider: 'Codex', x: 10, y: 20, priority: 1, skillsOff: ['s1'], agentKey: fresh.id });
    expect(rb.graph.nodes[1]).toMatchObject({ name: 'Fresh Eyes 2', priority: 3, x: 99 });
    expect(ra.graph.nodes[0]).toMatchObject({ name: 'Martin', role: 'Manager', agent: claude });
  });

  it('send the profile’s settings and key to the chat and to team runs', () => {
    const [ra] = withProfiles([a], profiles);
    expect(managerSkillRefs(ra.graph)).toEqual({ agentKey: martin.id });
    const statuses = [{ provider: 'claude', installed: true, subscription: true, models: [] }];
    expect(teamAgents(ra.graph, statuses)).toEqual([expect.objectContaining({ id: 'r1', name: 'Fresh Eyes', role: 'Code Reviewer', tool: 'claude', model: 'opus', agentKey: fresh.id })]);
    expect(teamMembers(ra.graph, statuses)[0]).toMatchObject({ name: 'Fresh Eyes', agentKey: fresh.id });
  });

  it('leave projects without linked nodes untouched (same object)', () => {
    const plain = project('c', [manager()]);
    expect(withProfiles([plain], profiles)[0]).toBe(plain);
    expect(withProfiles([plain], [])[0]).toBe(plain);
  });

  it('lists where a saved agent is used', () => {
    expect(placements([a, b], fresh.id).map((u) => u.projectId)).toEqual(['a', 'b']);
    expect(placements([a, b], front.id)).toEqual([]);
  });

  it('removing it from one project leaves the profile’s other placements', () => {
    const bWithout = { ...b, graph: { ...b.graph, nodes: b.graph.nodes.filter((n) => n.id !== 'r2') } };
    expect(placements([a, bWithout], fresh.id).map((u) => u.projectId)).toEqual(['a']);
  });

  it('stops following the profile in one project only, keeping its settings and key', () => {
    const g = detachNode(a.graph, 'r1', profiles);
    expect(g.nodes[1].profileId).toBeUndefined();
    expect(g.nodes[1]).toMatchObject({ name: 'Fresh Eyes', agentKey: fresh.id, priority: 1 });
    expect(placements([{ ...a, graph: g }, b], fresh.id).map((u) => u.projectId)).toEqual(['b']);
  });
});

describe('saving an existing project agent to Agents (migration)', () => {
  it('keeps its permanent key and settings, and links every placement of that agent', () => {
    // An agent from before: key from migrate-demo, a skill on that key, reused in a second project.
    const old = migrateProject(project('p1', [manager(), { id: 'n7', name: 'Reviewer', role: 'Code Reviewer', priority: 1, x: 0, y: 0, agent: claude, provider: 'Claude Code', model: 'Opus' }]));
    const key = old.graph.nodes[1].agentKey;
    expect(key).toBe('p1:n7');
    const reused = project('p2', [manager(), { ...old.graph.nodes[1], id: 'n9', priority: 2 }]);
    const profile = profileFromNode(old.graph.nodes[1]);
    expect(profile).toMatchObject({ id: key, name: 'Reviewer', role: 'Code Reviewer', agent: claude });
    const linked = linkProfile([old, reused], profile);
    expect(placements(linked, key).map((u) => u.projectId)).toEqual(['p1', 'p2']);
    expect(linked[1].graph.nodes[1]).toMatchObject({ id: 'n9', priority: 2, agentKey: key, profileId: key });
  });

  it('deleting the profile leaves its placements working with its last settings', () => {
    const p = project('a', [manager(), { id: 'r1', ...nodeFromProfile(fresh), name: 'stale', priority: 1, x: 0, y: 0 }]);
    const [after] = unlinkProfile([p], { ...fresh, name: 'Fresh Eyes (final)' });
    expect(after.graph.nodes[1]).toMatchObject({ name: 'Fresh Eyes (final)', agentKey: fresh.id, agent: claude });
    expect(after.graph.nodes[1].profileId).toBeUndefined();
  });
});

describe('a saved Manager in a project', () => {
  it('replaces the identity of the project’s one Manager, keeping its place and the tree', () => {
    const g = { nodes: [manager({ x: 400 }), { id: 'b1', name: 'Bob', role: 'Builder', priority: 1, agentKey: 'k-bob' }], edges: [{ id: 'e', from: 'manager', to: 'b1' }] };
    const next = linkManager(g, martin);
    expect(next.nodes.filter((n) => n.role === 'Manager')).toHaveLength(1);
    expect(next.nodes[0]).toMatchObject({ id: 'manager', x: 400, agentKey: martin.id, profileId: martin.id, name: 'Martin', agent: claude });
    expect(next.edges).toEqual(g.edges);
    expect(linkManager(g, fresh)).toBe(g);
  });
});

describe('a role change on a saved agent', () => {
  const p1 = project('a', [manager(), { id: 'r1', ...nodeFromProfile(fresh), priority: 1, backups: ['r3'] }, { id: 'r3', name: 'Other reviewer', role: 'Code Reviewer', priority: 2, backups: ['r1'] }, { id: 'd1', name: 'Dee', role: 'Debugger', priority: 1 }]);
  const p2 = project('b', [manager(), { id: 'r2', ...nodeFromProfile(fresh), priority: 1 }]);

  it('lists each affected project and what changes there before applying it', () => {
    const impact = roleChangeImpact([p1, p2], fresh, 'Debugger');
    expect(impact.blocked).toBeNull();
    expect(impact.affected.map((x) => x.projectName)).toEqual(['Project a', 'Project b']);
    expect(impact.affected[0].problems.join(' ')).toMatch(/becomes a Debugger with priority 2.*backup agents.*stops being a backup for Other reviewer/);
    expect(impact.affected[1].problems.join(' ')).toMatch(/no Code Reviewer left/);
    expect(roleChangeImpact([p1, p2], fresh, 'Code Reviewer').affected).toEqual([]);
  });

  it('refuses a change between Manager and specialist while it is placed', () => {
    expect(roleChangeImpact([p1], fresh, 'Manager').blocked).toMatch(/exactly one Manager/);
    const withMartin = project('m', [manager({ agentKey: martin.id, profileId: martin.id })]);
    expect(roleChangeImpact([withMartin], martin, 'Builder').blocked).toMatch(/needs its Manager/);
    expect(roleChangeImpact([], fresh, 'Manager').blocked).toBeNull();
  });

  it('applies it with a free priority and without backups of the old role', () => {
    const [a, b] = applyRoleChange([p1, p2], fresh.id, 'Debugger');
    expect(a.graph.nodes.find((n) => n.id === 'r1')).toMatchObject({ role: 'Debugger', priority: 2, backups: [] });
    expect(a.graph.nodes.find((n) => n.id === 'r3').backups).toEqual([]);
    expect(b.graph.nodes.find((n) => n.id === 'r2')).toMatchObject({ role: 'Debugger', priority: 1 });
  });
});

describe('pickers, search and edits', () => {
  it('the "+" picker offers saved specialists not in this tree; Managers go to the Manager setup', () => {
    const g = { nodes: [manager(), { id: 'x', agentKey: front.id, profileId: front.id, role: 'Builder' }] };
    expect(savedSpecialists(profiles, g).map((p) => p.name)).toEqual(['Fresh Eyes']);
    expect(savedManagers(profiles).map((p) => p.name)).toEqual(['Martin']);
  });

  it('searches names, roles and tools, with a role filter', () => {
    expect(searchProfiles(profiles, 'fresh').map((p) => p.id)).toEqual([fresh.id]);
    expect(searchProfiles(profiles, 'codex').map((p) => p.id)).toEqual([front.id]);
    expect(searchProfiles(profiles, '', 'Manager').map((p) => p.id)).toEqual([martin.id]);
    expect(searchProfiles(profiles, 'nothing')).toEqual([]);
  });

  it('a tool change made in the tree on a linked node goes to its profile', () => {
    const before = { nodes: [{ id: 'r1', ...nodeFromProfile(fresh) }] };
    const after = { nodes: [{ ...before.nodes[0], agent: codex, provider: 'Codex', model: 'GPT-5' }] };
    expect(profileEdits(before, after, profiles)).toEqual([{ ...fresh, agent: codex, provider: 'Codex', model: 'GPT-5' }]);
    expect(profileEdits(before, before, profiles)).toEqual([]);
  });

  it('names the model as the chat menu does, and says Orqestra AI once (the customer app)', () => {
    const on = (model) => ({ agent: { tool: 'orqestraai', model }, provider: 'Orqestra AI', model });
    expect(runsOnText(on('gpt-6.2-sol'))).toBe('Orqestra AI · GPT-6.2 Sol');
    expect(runsOnText(on('deepseek-flash'))).toBe('Orqestra AI · DeepSeek V4.1 Flash');
    expect(routeAfter('Orqestra AI', 'Orqestra AI')).toBe('');
    expect(routeAfter('Orqestra AI', 'Orqestra AI · Out of usage')).toBe(' · Out of usage');
    expect(routeAfter('Claude Code', 'Included subscription')).toBe(' · Included subscription');
    expect(routeAfter('Codex', '')).toBe('');
    const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const runtime = read('./AgentRuntime.jsx');
    expect(runtime).toContain('value={t.provider}>{t.name}{routeAfter(t.name, routeLabel(t))}</option>');
    expect(runtime).toContain('value={m.id}>{modelLabel(m.id) || m.label}');
    // After "Try": "GPT-6.2 Sol · 1215 in · 1 out tokens".
    expect(runtime).toContain("{[modelLabel(state.model) || state.model, usageLine(state)].filter(Boolean).join(' · ')}");
    // Effort levels as the label under a reply writes them: "Medium", "X-high".
    expect(runtime).toContain('<option key={e} value={e}>{effortLabel(e) || e}</option>');
    expect(read('./LiveChat.jsx')).toContain("onClick={() => onChange({ ...target, effort: e })}>{effortLabel(e) || e}");
    expect(read('./AgentsPage.jsx')).toContain('<small>{p.role} · {runsOnText(p)}{status && routeAfter(p.provider, routeLabel(status,p.agent.model))}</small>');
  });

  it('describes what an agent runs on, and its skills (on and off)', () => {
    expect(runsOnText(front)).toBe('Codex · GPT-5');
    expect(runsOnText({ agent: null })).toBe('No AI chosen yet');
    const lib = [{ id: 's1', name: 'A11y', description: 'Accessibility' }, { id: 's2', name: 'Graphify', description: '' }];
    expect(profileSkillRows(lib, ['s1'], ['s2', 'gone']).map((r) => [r.name, r.on])).toEqual([['A11y', true], ['Graphify', false]]);
  });
});

describe('a new agent', () => {
  it('starts on the first AI included in a plan, never on one billed per use', () => {
    const claude = { provider: 'claude', billing: 'subscription', models: [{ id: 'claude-opus-5-5' }, { id: 'claude-sonnet-5-5', isDefault: true }] };
    const api = { provider: 'conn_x', billing: 'api', models: [{ id: 'm1', isDefault: true }] };
    expect(defaultRun([claude])).toEqual({ provider: 'claude', model: 'claude-sonnet-5-5', effort: null });
    expect(defaultRun([api, claude])).toEqual({ provider: 'claude', model: 'claude-sonnet-5-5', effort: null });
    expect(defaultRun([api])).toEqual({ provider: 'none', model: null, effort: null });
    expect(defaultRun([{ ...claude, exhausted: true }])).toEqual({ provider: 'none', model: null, effort: null });
    expect(defaultRun([])).toEqual({ provider: 'none', model: null, effort: null });
  });
});

import { agentEdited } from './agents-ui.mjs';
import { readFileSync } from 'node:fs';

describe('Save changes on a saved agent', () => {
  const profile = { id: 'p1', name: 'Frontend Builder', role: 'Builder', instructions: '', agent: { tool: 'claude', model: 'claude-sonnet-5-5', effort: null } };
  const same = { name: 'Frontend Builder', role: 'Builder', instructions: '', run: { provider: 'claude', model: 'claude-sonnet-5-5', effort: null } };

  it('is off until something differs from the saved agent', () => {
    expect(agentEdited(profile, same)).toBe(false);
    expect(agentEdited(profile, { ...same, name: '  Frontend Builder ' })).toBe(false);
    expect(agentEdited({ ...profile, instructions: undefined }, same)).toBe(false);
  });

  it('turns on for a new name, role, instructions, AI, model or level', () => {
    expect(agentEdited(profile, { ...same, name: 'Builder 2' })).toBe(true);
    expect(agentEdited(profile, { ...same, role: 'Reviewer' })).toBe(true);
    expect(agentEdited(profile, { ...same, instructions: 'Use plain CSS.' })).toBe(true);
    expect(agentEdited(profile, { ...same, run: { provider: 'codex', model: null, effort: null } })).toBe(true);
    expect(agentEdited(profile, { ...same, run: { ...same.run, model: 'claude-opus-5-5' } })).toBe(true);
    expect(agentEdited(profile, { ...same, run: { ...same.run, effort: 'high' } })).toBe(true);
  });

  it('is always on for a new agent, and compares an agent without an AI with no AI', () => {
    expect(agentEdited({ name: '', role: 'Builder' }, same)).toBe(true);
    const bare = { id: 'p2', name: 'Notes', role: 'Builder', instructions: '' };
    expect(agentEdited(bare, { name: 'Notes', role: 'Builder', instructions: '', run: { provider: 'none', model: null, effort: null } })).toBe(false);
  });

  it('gates the Save button, and a field that cannot be changed looks off', () => {
    const page = readFileSync(new URL('./AgentsPage.jsx', import.meta.url), 'utf8');
    expect(page).toContain('const edited = agentEdited(profile, { name, role, instructions, run });');
    expect(page).toContain('disabled={busy || !name.trim() || !edited}');
    expect(readFileSync(new URL('./agents.css', import.meta.url), 'utf8')).toContain('.agents-fields select:disabled,.agents-fields input:disabled{background:var(--shell-hover);color:var(--shell-muted);cursor:not-allowed}');
  });
});

describe('the heading of the Agents page', () => {
  const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  it("is Friends' and AI accounts' heading, so the title and Back do not move between the pages", () => {
    const page = read('./AgentsPage.jsx');
    expect(page).toContain('<div className="accounts-heading agents-heading">\n      <div><div className="eyebrow">AGENTS</div><h1>Your agents</h1></div>');
    // The intro is under the row, not in it, so Back stays centred on the title as on Friends.
    expect(page).toContain('<p className="agents-intro">Name and set up an agent once');
    expect(read('./agents.css')).not.toMatch(/\.agents-heading h1\{/);
  });
});
