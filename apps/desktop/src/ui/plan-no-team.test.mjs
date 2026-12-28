import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { teamAgents, teamForPlan } from './live-chat.mjs';
import { forTeam, readAISettings } from './ai-settings.mjs';

// A plan with no agent for its work (only API keys, or nothing set up): it used to start by itself, fail in the main
// process with "Invalid team." and send the work back to the Manager, which planned again on the person's API key.
const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const plan = { goal: 'A small padel booking page', tasks: [{ id: 't1', title: 'Build the booking page', role: 'Developer', goal: 'A page.' }, { id: 't2', title: 'Check that booking works', role: 'Tester', goal: 'Book a court.', dependsOn: ['t1'] }] };
const graph = { nodes: [{ id: 'manager', role: 'Manager', name: 'Manager', x: 0, y: 0 }], edges: [] };
const settings = readAISettings({ getItem: () => null });

describe('a plan that no agent can do', () => {
  it('has no agent when the only AI is an API key, and has one with a subscription on this computer', () => {
    const keyOnly = [{ provider: 'conn_0123456789abcdef', installed: true, subscription: false, models: [{ id: 'fake-model' }] }];
    const shaped = teamForPlan(graph, plan, forTeam(keyOnly, settings), (i) => `p${i}`);
    expect(teamAgents(shaped.graph, keyOnly)).toEqual([]);
    const claude = [{ provider: 'claude', installed: true, subscription: true, models: [{ id: 'claude-sonnet-5-5' }] }];
    const ready = teamForPlan(graph, plan, forTeam(claude, settings), (i) => `p${i}`);
    expect(teamAgents(ready.graph, claude).length).toBeGreaterThan(0);
  });

  it('does not start by itself, and a start by hand says why instead of leaving a failed run behind', () => {
    const app = read('./App.jsx');
    expect(app).toContain('noTeam:agents.length===0&&!(flavor.commercial&&runsOn(project,cloudDefaults)===\'cloud\'&&window.orqestra?.cloud),');
    expect(app).toContain('if(!linkedTeam){autoStarted.current.add(m.id);if(!planControls(m,plan).noTeam)startPlan(m.id,plan);return;}');
    // The guard comes before the run's message is made, so the automatic re-plan never sees a failed run.
    const start = app.slice(app.indexOf('function startPlan('));
    expect(start.indexOf('if(planControls(source||{id:assistantId},plan).noTeam){setToast(noTeamText(flavor.commercial,codexOnlyOf(source)));return;}')).toBeGreaterThan(0);
    expect(start.indexOf('noTeamText(flavor.commercial,')).toBeLessThan(start.indexOf("kind:'team',runId"));
  });

  it('says on the plan card what the team needs, with a way to AI accounts, and asks the main process nothing', () => {
    const card = read('./TeamRun.jsx');
    expect(card).toContain('if (startedRunId || noTeam || !window.orqestra?.team?.preview) return;');
    expect(card).toContain('<strong>No AI for the team yet</strong><p className="plan-coord-advice">{noTeamText(customer, codexOnly)}</p>');
    expect(card).toContain("{customer ? 'Open Plan and usage' : 'Open AI accounts'}");
    expect(card).toContain('disabled={busy || noTeam || !routing');
    expect(card).toContain('{!startedRunId && !noTeam && missing.length > 0 &&');
  });

  it('names Codex only when that is what leaves the team without an AI, and offers it only where Codex can work', () => {
    const card = read('./TeamRun.jsx');
    const text = card.slice(card.indexOf('export const noTeamText'), card.indexOf('export function PlanCard'));
    expect(text).toContain("Codex only is on, and Codex cannot work on this computer right now.");
    expect(text.indexOf('codexOnly\n')).toBeGreaterThan(text.indexOf('customer\n'));
    const app = read('./App.jsx');
    expect(app).toContain('codexOnly||readyProviders(forTeam(chatProviders,aiSettings)).some(s=>s.provider==="codex")?{onCodexOnly:');
  });
});
