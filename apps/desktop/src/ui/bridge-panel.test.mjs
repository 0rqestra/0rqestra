import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { BRIDGE_PANEL_SECTIONS, memberRows } from './bridge-panel.mjs';

describe('the group chat panel', () => {
  it('lists only the people and the chat', () => {
    expect(BRIDGE_PANEL_SECTIONS).toEqual(['People', 'Team chat']);
    const src = readFileSync(new URL('./TeamBridge.jsx', import.meta.url), 'utf8');
    const panel = src.slice(src.indexOf('export function BridgePanel'), src.indexOf('// An informational Teams message'));
    for (const gone of ['Checklist', 'Live test', 'LiveTestSection', 'LiveWorkSection', 'Shared repository', 'Connected through', 'Shared playbook', 'Reserved files', 'Shared tasks', 'Task register', 'Active work']) expect(panel).not.toContain(gone);
    expect(panel).toContain('TeamChat');
    expect(panel).toContain('memberRows');
  });
  it('shows each member with an online status, and marks you', () => {
    const view = { userId: 'a', presence: { p: { connection: 'live', online: ['a', 'b'], away: [], publishing: true } } };
    const rows = memberRows(view, { members: [{ userId: 'a', name: 'sam' }, { userId: 'b', name: 'kim' }, { userId: 'c', name: 'lou' }] }, { id: 'p' });
    expect(rows.map((r) => [r.name, r.you, r.statusText])).toEqual([['sam', true, 'Online'], ['kim', false, 'Online'], ['lou', false, 'Offline']]);
  });
  it('names people as the tree does, with the username beside a display name', () => {
    const view = { userId: 'a', displayName: 'Philip', friends: [{ userId: 'b', displayName: 'Kim Berg' }], presence: {} };
    const rows = memberRows(view, { members: [{ userId: 'a', name: 'sam' }, { userId: 'b', name: 'kim' }, { userId: 'c', name: 'lou' }] }, { id: 'p' });
    expect(rows.map((r) => [r.label, r.handle])).toEqual([['Philip', '@sam'], ['Kim Berg', '@kim'], ['@lou', '']]);
    const src = readFileSync(new URL('./TeamBridge.jsx', import.meta.url), 'utf8');
    expect(src).toContain("<span>{r.label}{r.you ? ' (you)' : ''}{r.handle && <span className=\"team-handle\"> {r.handle}</span>}</span>");
  });
  it('styles the secondary buttons and fields of Areas like the rest of the app', () => {
    const css = readFileSync(new URL('./areas.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.secondary-button\{display:inline-flex;[^}]*border:1px solid var\(--shell-line\);[^}]*background:var\(--shell-card\)/);
    expect(css).toContain('.secondary-button:disabled{opacity:.5;cursor:default}');
    expect(css).toMatch(/\.area-editor textarea,\.area-editor input\[type=text\]\{[^}]*border-radius:8px/);
  });
});
