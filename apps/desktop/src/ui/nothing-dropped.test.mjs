// No list of files is cut on the way from a run to the next plan, or from a plan to what the person sees.
import { describe, expect, it } from 'vitest';
import { applyTeamEvent, heldRequirements, keepRequirements, newTeamRun, outstandingRequirements, planAssignments, replanMessage, resolveDependencies } from './live-chat.mjs';
import { cloudGoal } from './cloud-run.mjs';
import { planSizeNote, splitPlan } from './plan-parts.mjs';
import { checklistRunState } from './teams-ui.mjs';
import { parsePlan } from '../main/team/plan.ts';

const files = (n, dir = 'game') => Array.from({ length: n }, (_, i) => `${dir}/part${String(i + 1).padStart(3, '0')}.js`);
const graph = { nodes: [{ id: 'dev', name: 'Dev', role: 'Developer', provider: 'Claude Code', model: 'Opus', priority: 1, agent: { tool: 'claude' } }], edges: [] };

describe('files on the way to the next plan', () => {
  const run = { goal: 'Arena', status: 'failed', files: [], tasks: [{ id: 't1', title: 'Build', role: 'Developer', status: 'failed', deliverables: files(45), files: [] }] };

  it('keeps every file of an unfinished task', () => {
    expect(outstandingRequirements(run)[0].deliverables).toEqual(files(45));
    expect(replanMessage(run)).toContain('game/part045.js');
  });

  it('names every file that is not in the folder yet, and says how many more are there', () => {
    const held = files(40, 'held').map((path) => ({ path, why: 'Not applied.' }));
    const present = { ...run, files: files(70, 'made').map((path) => ({ path })) };
    const text = replanMessage(present, [], held);
    expect(text).toContain('held/part040.js');
    expect(text).toContain('made/part070.js');
  });

  it('hands a later task every file of the earlier one it depends on', () => {
    const earlier = [{ tasks: [{ id: 'a', title: 'Server', status: 'done', files: files(20).map((path) => ({ path })) }] }];
    const plan = { goal: 'g', tasks: [{ id: 't2', title: 'Page', role: 'Developer', goal: 'x', dependsOn: ['a'], deliverables: ['index.html'] }] };
    expect(resolveDependencies(plan, earlier).plan.tasks[0].handoff.references).toHaveLength(20);
  });

  it('gives a cloud run every deliverable', () => {
    expect(cloudGoal({ goal: 'Arena', tasks: Array.from({ length: 45 }, (_, i) => ({ title: `Task ${i}`, role: 'Developer', deliverables: files(30, `t${i}`) })) })).toContain('t44/part030.js');
  });
});

describe('a task with more files than one agent writes', () => {
  const plan = { goal: 'Arena', tasks: [
    { id: 't1', title: 'Build', role: 'Developer', goal: 'Build it.', dependsOn: [], deliverables: files(19) },
    { id: 't2', title: 'Check', role: 'Developer', goal: 'Check it.', dependsOn: ['t1'], deliverables: ['notes/t2.md', 'game/part001.js'] },
  ] };

  it('is shown as the parts that will run, the same ones the app makes, with no file under two', () => {
    const shown = planAssignments(splitPlan(plan), graph);
    const made = parsePlan(plan, ['Developer']).tasks;
    const slim = (t) => ({ id: t.id, title: t.title, dependsOn: t.dependsOn, deliverables: t.deliverables });
    expect(shown.map(slim)).toEqual(made.map(slim));
    const all = shown.flatMap((t) => t.deliverables);
    expect(new Set(all).size).toBe(all.length);
    expect(planSizeNote(shown)).toBe('Large tasks are split into parts of at most 8 files: 4 parts in all, so at least 4 agent requests before any review or fix.');
    expect(planSizeNote(planAssignments(splitPlan({ goal: 'g', tasks: [{ ...plan.tasks[1], dependsOn: [] }] }), graph))).toBeNull();
  });

  it('lists no file twice on the run card, also when the run starts with the parts', () => {
    const made = parsePlan(plan, ['Developer']).tasks;
    const start = { type: 'run-started', tasks: made.map((t) => ({ id: t.id, title: t.title, role: t.role, agentId: 'dev', agentName: 'Dev', deliverables: t.deliverables })) };
    // Also a card made from the unsplit plan (saved by an earlier version).
    const saved = { ...newTeamRun('r', { goal: 'g', tasks: [] }), tasks: plan.tasks.map((t) => ({ ...t, status: 'waiting', files: [] })) };
    for (const run of [newTeamRun('r', plan), saved]) {
      const after = applyTeamEvent(run, start);
      expect(after.tasks.map((t) => t.deliverables)).toEqual(made.map((t) => t.deliverables));
    }
  });
});

describe('a checklist item linked to a run on this computer', () => {
  const item = { id: 'x', runId: 'r' };
  const run = (over = {}) => ({ id: 'r', status: 'done', goal: 'Build', tasks: [{ id: 't1', status: 'done' }], ...over });

  it('is finished only when nothing necessary is left', () => {
    expect(checklistRunState(item, [run()])).toMatchObject({ label: 'Finished', finished: true });
    const left = [
      [run({ tasks: [{ id: 't1', status: 'unverified' }] }), {}, 'Not verified'],
      [run({ tasks: [{ id: 't1', status: 'failed' }] }), {}, 'Not finished'],
      [run(), { r: { held: [{ path: 'a.js', why: 'x' }], project: true } }, 'Not finished'],
      [run({ connection: { unconnected: ['a.js'] } }), {}, 'Not finished'],
      [run({ tests: { state: 'failed' } }), {}, 'Checks failed'],
      [run({ verification: { build: 'failed' } }), {}, 'Checks failed'],
      [run({ integration: { state: 'failed' } }), {}, 'Checks failed'],
      [run({ undone: true }), {}, 'Undone'],
    ];
    for (const [r, changes, label] of left) expect(checklistRunState(item, [r], changes)).toMatchObject({ label, finished: false });
  });
});

describe('the re-plan message of a very large run', () => {
  const long = (i) => `packages/application-frontend/src/features/booking-and-payments-${i % 40}/components/very-long-component-name-number-${i}.tsx`;
  const all = Array.from({ length: 512 }, (_, i) => long(i));
  const tasks = Array.from({ length: 64 }, (_, n) => ({
    id: `t${n}`, title: `Build the whole booking and payment front end with its tests (part ${n + 1} of 64)`, role: 'Developer',
    status: n < 2 ? 'done' : 'blocked', note: 'An earlier task it needs did not finish. '.repeat(5), deliverables: all.slice(n * 8, n * 8 + 8), files: [],
  }));
  const run = { goal: 'g'.repeat(1000), status: 'failed', summary: 's'.repeat(2000), files: all.slice(0, 16).map((path) => ({ path })), tasks,
    tests: { state: 'failed', note: 'n'.repeat(200), suites: Array.from({ length: 3 }, () => ({ state: 'failed', root: '', output: 'o'.repeat(1500) })) } };
  const held = all.slice(100, 400).map((path) => ({ path, why: 'Changed by someone else meanwhile.' }));

  it('stays under the message limit and keeps the instruction', () => {
    for (const text of [replanMessage(run, all, held), replanMessage(run, [], []), replanMessage(run, all, [])]) {
      expect(text.length).toBeLessThanOrEqual(20_000);
      expect(text).toContain('Make a new plan for what is left.');
      expect(text).toContain('booking-and-payments-');
    }
  });

  it('still puts every file into the new plan, also those the text only counts', () => {
    const plan = { goal: 'g', tasks: [{ id: 'a', title: 'Finish', role: 'Developer', deliverables: ['README.md'], dependsOn: [] }] };
    const requirements = [...outstandingRequirements(run), ...heldRequirements(run, all, held)];
    const kept = new Set(keepRequirements(plan, requirements).plan.tasks.flatMap((t) => t.deliverables));
    for (const path of [...all.slice(16), ...held.map((f) => f.path)]) expect(kept.has(path)).toBe(true);
    expect(heldRequirements(run, [], held.slice(0, 3))).toEqual([]);
  });
});
