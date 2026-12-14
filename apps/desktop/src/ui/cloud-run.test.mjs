import { describe, expect, it } from 'vitest';
import { cloudBudget, cloudCostText, cloudGoal, mergeCloudView, newCloudRun, runsOn } from './cloud-run.mjs';

const view = (status, events = [], extra = {}) => ({ run: { id: 'r', status, attempt: 1, summary: null, stopRequested: false, files: [], previews: [], finishedAt: null, ...extra }, events, questions: [], cost: null });

describe('cloud run in the chat', () => {
  it('uses the project choice, else the app default (web: cloud, desktop: local)', () => {
    expect(runsOn({}, { runsOn: 'cloud' })).toBe('cloud');
    expect(runsOn({}, { runsOn: 'local' })).toBe('local');
    expect(runsOn({ runsOn: 'local' }, { runsOn: 'cloud' })).toBe('local');
    expect(runsOn({}, null)).toBe('local');
  });

  it('turns the plan into the run goal and keeps the budget within the chain', () => {
    expect(cloudGoal({ goal: 'A padel site', tasks: [{ title: 'Build', role: 'Developer', deliverables: ['index.html'] }] })).toBe('A padel site\n\nTasks:\n- Build (Developer): index.html');
    expect(cloudBudget(2_000_000, 500_000)).toBe(1_500_000);
    expect(cloudBudget(2_000_000, 3_000_000)).toBe(1);
  });

  it('adds new events once, keeps agents by id, and stops at the end', () => {
    let s = newCloudRun('r', 1);
    s = mergeCloudView(s, view('running', [{ id: 1, kind: 'status', data: { text: 'Started' } }, { id: 2, kind: 'agent', data: { id: 'a', name: 'Builder', status: 'working' } }]));
    s = mergeCloudView(s, view('running', [{ id: 2, kind: 'agent', data: { id: 'a', name: 'Builder', status: 'working' } }, { id: 3, kind: 'agent', data: { id: 'a', name: 'Builder', status: 'done' } }]));
    expect(s.after).toBe(3);
    expect(s.steps.map((x) => x.text)).toEqual(['Started']);
    expect(s.agents.a.status).toBe('done');
    s = mergeCloudView(s, view('done', [], { finishedAt: '2026-12-14T10:00:00Z' }));
    expect(s.endedAt).toBe(Date.parse('2026-12-14T10:00:00Z'));
  });

  it('shows the recorded cost split', () => {
    expect(cloudCostText(null)).toBeNull();
    expect(cloudCostText({ ai: 120_000, cpu: 3_000, memory: 2_000, storage: 0, network: 100, total: 125_100 })).toEqual({ total: '$0.13', parts: ['AI $0.12', 'compute <$0.01', 'storage $0', 'network <$0.01'] });
  });
});
