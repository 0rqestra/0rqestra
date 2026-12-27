import { describe, expect, it } from 'vitest';
import { runEndMessage } from './calm-run.mjs';
import { applyTeamEvent, autoRecovery, connectionOf, keepRequirements, outstandingRequirements, replanMessage } from './live-chat.mjs';

// Philip, 27 December 2026: a 3D renderer was built and approved, the chat said "Done. All parts are finished and
// checked.", and the game still showed in 2D, because nothing loaded the new file. The engine knew (runner.ts connect);
// the chat did not. "Done" now says what was checked, and files nothing uses stay open until they are connected.
const task = (id, status, more = {}) => ({ id, title: `Part ${id}`, role: 'Developer', status, agentId: 'dev', files: [], deliverables: [], ...more });
const run = (status, tasks, more = {}) => ({ id: 'r', status, goal: '3D duel', tasks, files: [], startedAt: 1, calls: 4, ...more });
const unconnected = { checked: true, unconnected: ['render3d.js'], entries: ['index.html'] };

describe('the end message says what was checked', () => {
  it('says connected only when the engine checked that the product uses the new files', () => {
    expect(runEndMessage(run('done', [task('a', 'done'), task('b', 'done')], { connection: { checked: true, unconnected: [], entries: [] } })).text)
      .toBe('Done. All 2 parts are written, reviewed and connected to the product.');
    expect(runEndMessage(run('done', [task('a', 'done')])).text).toBe('Done. The work is written and reviewed.');
  });

  it('says code with no tests the app could run is not tested', () => {
    const m = runEndMessage(run('done', [task('a', 'done', { files: [{ path: 'render3d.js', bytes: 10 }] })]));
    expect(m.tone).toBe('done');
    expect(m.text).toContain('Not tested: the project has no tests the app could run, so try it in the preview.');
    // A document is not code: no line about tests.
    expect(runEndMessage(run('done', [task('a', 'done', { files: [{ path: 'notes/plan.md', bytes: 10 }] })])).text).not.toContain('Not tested');
  });

  it('never says done while a new file is not used by the product', () => {
    const m = runEndMessage(run('done', [task('a', 'done'), task('b', 'done')], { connection: unconnected }));
    expect(m.tone).toBe('unverified');
    expect(m.text).not.toMatch(/^Done/);
    expect(m.text).toBe('All 2 parts are written and reviewed, but nothing in the product uses render3d.js yet, so you will not see it in the product. Ask me to connect it.');
    expect(runEndMessage(run('done', [task('a', 'done')], { connection: unconnected, autoReplan: 'sent' }))).toEqual({ tone: 'working', text: 'The work is written and reviewed, but nothing in the product uses render3d.js yet, so you will not see it in the product. I am planning another round to connect it.' });
    expect(runEndMessage(run('done', [task('a', 'done')], { connection: unconnected, autoReplan: { stopped: 'replans' } })).text).toContain('I planned two more rounds without connecting it');
  });
});

describe('files nothing uses stay open until they are connected', () => {
  it('keeps the check from the end of the run, cleaned', () => {
    const ended = applyTeamEvent(run('running', [task('a', 'done')]), { type: 'run-finished', status: 'done', summary: 's', files: [], calls: 1, usage: null, connection: { checked: true, unconnected: ['render3d.js', 7, ''], entries: ['index.html', 'app.js', 'a', 'b'] } });
    expect(ended.connection).toEqual({ checked: true, unconnected: ['render3d.js'], entries: ['index.html', 'app.js', 'a'] });
    expect(connectionOf(null)).toEqual({ checked: false, unconnected: [], entries: [] });
  });

  it('is an open requirement, so another round connects it from the files the product starts from', () => {
    // The page's maker takes it on, in a role the tree has; the 3D task's role is not used for someone else's page.
    const page = task('a', 'done', { role: 'Builder', deliverables: ['index.html'] });
    const renderer = task('b', 'done', { role: '3D Developer', deliverables: ['render3d.js'] });
    const done = run('done', [page, renderer], { connection: unconnected });
    expect(outstandingRequirements(done)).toEqual([{ title: 'Connect render3d.js to the product', role: 'Builder', deliverables: ['index.html'], anyOf: ['index.html'], goal: expect.stringContaining('Nothing in the product uses render3d.js yet') }]);
    expect(outstandingRequirements(done)[0].goal).toContain('from the files the product starts from (index.html)');
    expect(autoRecovery(done)).toMatchObject({ replan: true });
    expect(autoRecovery(run('done', [task('a', 'done')], { connection: { checked: true, unconnected: [], entries: [] } }))).toEqual({ replan: false, why: 'done' });
    expect(replanMessage(done)).toMatch(/^The team run "3D duel" finished its parts, but not everything it made is used by the product yet\./);
    expect(replanMessage(done)).toContain('- Connect render3d.js to the product: index.html');
  });

  it('is added back when the next plan changes no start file, and not when it changes any of them', () => {
    const two = { checked: true, unconnected: ['render3d.js'], entries: ['index.html', 'main.js'] };
    const requirements = outstandingRequirements(run('done', [task('a', 'done', { role: 'Builder', deliverables: ['main.js'] })], { connection: two }));
    const plan = (deliverables) => ({ goal: '3D duel', tasks: [{ id: 't1', title: 'Weapon view', role: 'Builder', goal: 'g', deliverables, dependsOn: [] }] });
    const kept = keepRequirements(plan(['weapon.js']), requirements);
    expect(kept.added).toEqual(['Connect render3d.js to the product']);
    // The added task has a file to deliver and the role of the task that made the start file, so the plan is valid.
    expect(kept.plan.tasks[1]).toMatchObject({ role: 'Builder', deliverables: ['index.html'] });
    expect(keepRequirements(plan(['weapon.js', 'main.js']), requirements).added).toEqual([]);
    // Without start files (never from the engine), the feature itself is the file, so a task is never without one.
    expect(outstandingRequirements(run('done', [task('a', 'done')], { connection: { checked: true, unconnected: ['x.js'], entries: [] } }))[0]).toMatchObject({ deliverables: ['x.js'], role: 'Developer' });
  });
});
