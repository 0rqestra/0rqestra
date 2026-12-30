// PR 712 review, finding 4: a run's and each part's status, in the same words everywhere (live-chat.mjs runPhase,
// taskPhase, partGroups, runStatusText), never claiming more than the app saw.
import { describe, expect, it } from 'vitest';
import { applyTeamEvent, newTeamRun, partGroups, partsLine, PHASE_LABEL, runPhase, runStatusText, settleTeamRun, slowLine, slowText, taskPhase } from './live-chat.mjs';
import { runChecklist, runEndMessage } from './calm-run.mjs';
import { projectActivity } from './activity.mjs';

const task = (id, status, extra = {}) => ({ id, title: id, role: 'Builder', status, attempt: 1, files: [], ...extra });
const run = (status, tasks, extra = {}) => ({ id: 'r', status, goal: 'Build it', tasks, files: [], ...extra });
const activityOf = (r) => projectActivity({ id: 'p', chatId: 'c', messages: [{ id: 'u', kind: 'user', text: 'go' }, { id: 't', kind: 'team', run: r }] }).items[0];
const texts = (r) => { const a = activityOf(r); return [runEndMessage(r)?.text || '', a?.label || '', a?.detail || '', a?.progress || '', runStatusText(r).text].join(' | '); };

describe('the status of a run and of its parts', () => {
  it('says failed and budget reached apart when both are true', () => {
    const r = run('failed', [
      task('Login', 'failed', { reason: { kind: 'review_rejected', title: 'The review did not approve it' } }),
      task('Profile', 'blocked', { reason: { kind: 'limit', title: 'The budget is used up' } }),
      task('Settings', 'done'),
    ], { pause: { reason: 'budget', detail: '', resetsAt: null } });
    expect(runStatusText(r)).toMatchObject({ phase: 'failed', also: 'budget', text: 'Failed · Budget reached' });
    expect(partGroups(r).map((g) => [g.label, g.count])).toEqual([['Failed', 1], ['Budget reached', 1], ['Reviewed', 1]]);
    expect(partsLine(r)).toBe('1 failed · 1 budget reached · 1 reviewed');
    expect(activityOf(r)).toMatchObject({ status: 'failed', label: 'Failed · Budget reached', progress: '1 failed · 1 budget reached · 1 reviewed' });
    expect(texts(r)).not.toMatch(/Nothing failed/);
  });

  it('shows a usage pause as budget reached, with when it continues', () => {
    const resetsAt = 1_900_000_000;
    const r = run('paused', [task('API', 'blocked', { reason: { kind: 'usage_limit', title: 'Usage' } }), task('UI', 'done')], { pause: { reason: 'usage', detail: 'Out of usage: codex.', resetsAt } });
    const when = new Date(resetsAt * 1000).toLocaleString();
    expect(runPhase(r)).toBe('budget');
    expect(taskPhase(r.tasks[0], r)).toBe('budget');
    expect(runEndMessage(r).text).toContain(`It can continue after ${when}.`);
    expect(runEndMessage(r).text).toContain('Nothing failed because of this');
    expect(activityOf(r)).toMatchObject({ status: 'usage_limit', label: 'Budget reached' });
    expect(activityOf(r).detail).toContain(`It continues by itself after ${when}.`);
    // Without a reset time it says it continues when usage is back, and invents no time.
    const open = { ...r, pause: { ...r.pause, resetsAt: null } };
    expect(activityOf(open).detail).toContain('It continues when usage is available again.');
  });

  it('is ready to resume when the app stopped the run (the window closed), and the parts too', () => {
    const working = applyTeamEvent(applyTeamEvent(newTeamRun('r', { goal: 'g', tasks: [{ id: 'a', title: 'A', role: 'Builder' }, { id: 'b', title: 'B', role: 'Builder' }] }), { type: 'task', taskId: 'a', status: 'done', agentId: 'x', attempt: 1 }), { type: 'task', taskId: 'b', status: 'working', agentId: 'x', attempt: 1 });
    // After a restart (settleTeamRun) and when main reports it stopped the run by itself (run-finished interrupted).
    const settled = settleTeamRun(working);
    const reported = applyTeamEvent(working, { type: 'run-finished', status: 'stopped', interrupted: true, summary: 'Stopped.', files: [], calls: 1, usage: null });
    for (const r of [settled, reported]) {
      expect(runPhase(r)).toBe('ready_to_resume');
      expect(runStatusText(r).label).toBe('Ready to resume');
      expect(taskPhase(r.tasks.find((t) => t.id === 'b'), r)).toBe('ready_to_resume');
      expect(runEndMessage(r).text).toMatch(/^Ready to resume\. .*Resume continues the part that was not finished/);
      expect(activityOf(r)).toMatchObject({ status: 'interrupted', label: 'Ready to resume' });
    }
  });

  it('is not ready to resume after the person pressed Stop', () => {
    const r0 = applyTeamEvent(newTeamRun('r', { goal: 'g', tasks: [{ id: 'a', title: 'A', role: 'Builder' }] }), { type: 'task', taskId: 'a', status: 'working', agentId: 'x', attempt: 1 });
    const stopped = applyTeamEvent(applyTeamEvent(r0, { type: 'task', taskId: 'a', status: 'stopped', agentId: 'x', attempt: 1 }), { type: 'run-finished', status: 'stopped', summary: 'Stopped.', files: [], calls: 1, usage: null });
    expect(runPhase(stopped)).toBe('stopped');
    expect(taskPhase(stopped.tasks[0], stopped)).toBe('stopped');
    expect(runStatusText(stopped).text).toBe('Stopped');
    expect(runEndMessage(stopped).text).not.toMatch(/Ready to resume/);
    expect(activityOf(stopped)).toMatchObject({ status: 'cancelled', label: 'Stopped' });
    // A resume clears the mark: the run works again.
    const resumed = applyTeamEvent(settleTeamRun(r0), { type: 'run-resumed', taskIds: ['a'] });
    expect(runPhase(resumed)).not.toBe('ready_to_resume');
  });

  it('says verified only when the app built or tested the work, nothing failed and every part was reviewed', () => {
    const done = (verification, extra = {}) => run('done', [task('A', 'done'), task('B', 'done')], { verification, ...extra });
    expect(runPhase(done(undefined))).toBe('done');
    expect(PHASE_LABEL[runPhase(done(undefined))]).toBe('Done, not verified');
    expect(taskPhase(done(undefined).tasks[0], done(undefined))).toBe('reviewed');
    expect(runPhase(done({ build: 'not_run', tests: 'not_run', reviewed: 2, unreviewed: 0 }))).toBe('done');
    expect(runPhase(done({ build: 'passed', tests: 'not_run', reviewed: 2, unreviewed: 0 }))).toBe('verified');
    expect(runPhase(done({ build: 'not_run', tests: 'passed', reviewed: 2, unreviewed: 0 }))).toBe('verified');
    expect(taskPhase(done({ build: 'passed', tests: 'passed', reviewed: 2, unreviewed: 0 }).tasks[0], done({ build: 'passed', tests: 'passed', reviewed: 2, unreviewed: 0 }))).toBe('verified');
    expect(runPhase(done({ build: 'passed', tests: 'failed', reviewed: 2, unreviewed: 0 }))).toBe('done');
    expect(runPhase(done({ build: 'passed', tests: 'not_run', reviewed: 1, unreviewed: 1 }))).toBe('done');
    expect(runPhase(done({ build: 'passed', tests: 'passed', reviewed: 2, unreviewed: 0 }, { connection: { checked: true, unconnected: ['a.js'] } }))).toBe('done');
    const unreviewed = run('done', [task('A', 'unverified')], { verification: { build: 'passed', tests: 'passed', reviewed: 0, unreviewed: 1 } });
    expect(runPhase(unreviewed)).toBe('done');
    expect(PHASE_LABEL[taskPhase(unreviewed.tasks[0], unreviewed)]).toBe('Done, not reviewed');
    // A failed run is never verified, whatever its build said.
    expect(runPhase(run('failed', [task('A', 'failed')], { verification: { build: 'passed', tests: 'passed', reviewed: 0, unreviewed: 0 } }))).toBe('failed');
  });

  it('names what a running run does: planning, working, fixing, reviewing, waiting', () => {
    expect(runPhase(null, { planning: { status: 'running' } })).toBe('planning');
    expect(runPhase(run('running', [task('A', 'waiting')]))).toBe('working');
    expect(runPhase(run('running', [task('A', 'working')]))).toBe('working');
    expect(runPhase(run('running', [task('A', 'working', { attempt: 2 })]))).toBe('fixing');
    expect(runPhase(run('running', [task('A', 'reviewing'), task('B', 'done')]))).toBe('reviewing');
    expect(runPhase(run('running', [task('A', 'done'), task('B', 'waiting', { dependsOn: ['C'] }), task('C', 'blocked', { reason: { kind: 'access' } })]))).toBe('waiting_approval');
    const waits = run('running', [task('A', 'reviewing'), task('B', 'waiting', { dependsOn: ['A'] })]);
    expect(taskPhase(waits.tasks[1], waits)).toBe('waiting_dependency');
    expect(runPhase(run('running', [task('A', 'working')], { paused: true }))).toBe('paused');
    expect(runPhase(run('running', [], { coordination: { message: 'waiting' } }))).toBe('waiting_dependency');
    expect(PHASE_LABEL.fixing).toBe('Fixing an issue');
  });
});

describe('a slow request, as the watchdog reports it', () => {
  const base = { taskId: 'a', agentId: 'x', agentName: 'Ada', tool: 'codex', model: 'gpt-5', kind: 'work', started: true };
  it('keeps checking, quietMs and activity, and says them in plain words', () => {
    const r0 = applyTeamEvent(newTeamRun('r', { goal: 'g', tasks: [{ id: 'a', title: 'A', role: 'Builder' }] }), { type: 'task', taskId: 'a', status: 'working', agentId: 'x', attempt: 1 });
    const checking = applyTeamEvent(r0, { type: 'slow', ...base, afterMs: 9 * 60_000, checking: true, quietMs: 6 * 60_000, activity: 'thinking' });
    expect(checking.slow[0]).toMatchObject({ checking: true, quietMs: 360_000, activity: 'thinking' });
    expect(slowText(checking.slow[0])).toBe('Ada (Codex, gpt-5): No sign of life for 6 minutes, checking before it is stopped.');
    expect(slowLine({ ...base, afterMs: 9 * 60_000, activity: 'thinking' })).toBe('Thinking for 9 minutes');
    expect(slowLine({ ...base, afterMs: 3 * 60_000, activity: 'tool' })).toMatch(/^Running a tool/);
    expect(slowLine({ ...base, afterMs: 75_000 })).toBe('Working on it for 75 seconds, still busy');
    expect(slowLine({ ...base, afterMs: 60_000, started: false })).toBe('Waiting for the AI to start, for 60 seconds');
    // An unknown activity from an older or newer main is left out, not shown raw.
    expect(applyTeamEvent(r0, { type: 'slow', ...base, afterMs: 1, activity: 'dreaming' }).slow[0].activity).toBeUndefined();
    // The checklist row shows it while the part works, so it does not look stuck.
    expect(runChecklist({ ...checking, tasks: [...checking.tasks, { id: 'b', title: 'B', status: 'waiting' }] }).rows[0]).toMatchObject({ state: 'active', note: 'No sign of life for 6 minutes, checking before it is stopped', slow: true });
    expect(activityOf(checking).detail).toBe('Working on A: No sign of life for 6 minutes, checking before it is stopped');
    // A sign of life (output) or the part moving on ends the line.
    expect(applyTeamEvent(checking, { type: 'output', taskId: 'a', agentId: 'x', kind: 'work', attempt: 1, text: 'hi', done: false }).slow).toEqual([]);
    expect(applyTeamEvent(checking, { type: 'task', taskId: 'a', status: 'reviewing', agentId: 'y', attempt: 1 }).slow).toEqual([]);
    // A review's output does not end the work request's line.
    expect(applyTeamEvent(checking, { type: 'output', taskId: 'a', agentId: 'y', kind: 'review', attempt: 1, text: 'hi', done: false }).slow).toHaveLength(1);
  });
});

describe('"Nothing failed" is never said when something failed', () => {
  const STATUSES = ['done', 'unverified', 'failed', 'blocked', 'stopped', 'waiting'];
  const REASONS = [undefined, { kind: 'limit' }, { kind: 'usage_limit' }, { kind: 'dependency' }, { kind: 'review_rejected' }, { kind: 'unknown' }];
  it('in the end message, the Activity Center and the status line, for every mix of parts', () => {
    for (const runStatus of ['paused', 'failed', 'stopped', 'done']) {
      for (const pause of [null, { reason: 'budget', detail: '', resetsAt: null }, { reason: 'usage', detail: '', resetsAt: 1_900_000_000 }]) {
        for (const a of STATUSES) for (const b of STATUSES) for (const reason of REASONS) {
          const r = run(runStatus, [task('A', a, reason && ['failed', 'blocked'].includes(a) ? { reason } : {}), task('B', b)], pause ? { pause } : {});
          const failed = r.tasks.some((t) => ['failed', 'blocked'].includes(t.status) && !['limit', 'usage_limit', 'dependency'].includes(t.reason?.kind));
          if (failed) expect(texts(r), JSON.stringify(r)).not.toMatch(/Nothing failed/);
        }
      }
    }
  });
});
