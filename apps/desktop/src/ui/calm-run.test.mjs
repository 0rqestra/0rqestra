import { describe, expect, it } from 'vitest';
import { creditsStopped, finalChecksLeft, fixedAfterReview, hasChangeFolder, refusedNote, restOfPlan, runEndMessage, runFiles, runStages } from './calm-run.mjs';
import { readFileSync } from 'node:fs';
import { applyTeamEvent } from './live-chat.mjs';

const task = (id, status, more = {}) => ({ id, title: `Part ${id}`, role: 'Developer', status, agentId: 'dev', files: [], ...more });
const run = (status, tasks, more = {}) => ({ id: 'r', status, goal: 'Padel', tasks, files: [], startedAt: 1, ...more });

describe('runEndMessage', () => {
  it('says done only when every part is done and checked', () => {
    expect(runEndMessage(run('done', [task('a', 'done'), task('b', 'done')]))).toEqual({ tone: 'done', text: 'Done. All 2 parts are written and reviewed.' });
  });
  it('never says Done for code whose published app still has to pass its checks', () => {
    const coded = run('done', [task('a', 'done', { files: [{ path: 'game/server.js' }] })]);
    expect(runEndMessage(coded, { published: true })).toEqual({ tone: 'implemented', text: 'Implementation complete. The work is written and reviewed. Not verified yet: the published app has not been checked with these files.' });
    expect(runEndMessage(coded, { published: false }).tone).toBe('done');
    // A document changes nothing that is published.
    expect(runEndMessage(run('done', [task('a', 'done', { files: [{ path: 'notes/plan.md' }] })]), { published: true }).tone).toBe('done');
  });
  it('never says Done while its files wait to be applied, and says when they are in the folder', () => {
    const coded = run('done', [task('a', 'done', { files: [{ path: 'game/server.js' }] })]);
    const waiting = runEndMessage(coded, { changes: { pending: 3, current: 2, applied: 1 } });
    expect(waiting.tone).toBe('awaiting');
    expect(waiting.text).toMatch(/^Implementation finished\. The work is written and reviewed\. 2 files are not in your folder yet: press Review changes\./);
    // Files a later run replaced can never be applied from here, so they hold nothing up.
    expect(runEndMessage(coded, { changes: { pending: 1, current: 0, applied: 1 } })).toMatchObject({ tone: 'done' });
    expect(runEndMessage(coded, { changes: { pending: 0, current: 0, applied: 3 } }).text).toContain('The changes are in your folder.');
    // Published or not, waiting files come first: what runs there does not have them.
    expect(runEndMessage(coded, { published: true, changes: { pending: 1, current: 1, applied: 0 } }).tone).toBe('awaiting');
  });
  it('tells each stage apart: finished, in the folder, tested, published', () => {
    const coded = (more) => run('done', [task('a', 'done', { files: [{ path: 'server.js' }] })], more);
    const states = (...a) => Object.fromEntries(runStages(...a).map((s) => [s.stage, s.state]));
    expect(states(coded(), { changes: { pending: 1, current: 1, applied: 0 } })).toEqual({ implemented: 'done', applied: 'waiting', tested: 'unknown' });
    const passed = { tests: { state: 'passed', suites: [{}], note: '' } };
    expect(states(coded(passed), { changes: { pending: 0, current: 0, applied: 2 }, published: true })).toEqual({ implemented: 'done', applied: 'done', tested: 'done', deployed: 'waiting' });
    expect(states(coded({ tests: { state: 'failed', suites: [{}], note: '' } }), {})).toEqual({ implemented: 'done', tested: 'failed' });
    expect(states(run('done', [task('a', 'unverified')]), {}).implemented).toBe('waiting');
    expect(runStages(run('running', [task('a', 'working')]), {})).toEqual([]);
    // A partly tested project is not a tested one.
    expect(states(coded({ tests: { state: 'partial', suites: [{}], note: '' } }), {}).tested).toBe('unknown');
  });
  it('never presents unverified work as finished', () => {
    const m = runEndMessage(run('done', [task('a', 'done'), task('b', 'unverified')], { autoReplan: { stopped: 'replans' } }));
    expect(m.tone).toBe('unverified');
    expect(m.text).toContain('could not be verified');
    expect(m.text).not.toMatch(/^Done/);
  });
  it('reads as progress while another round is planned', () => {
    const m = runEndMessage(run('failed', [task('a', 'done'), task('b', 'failed')], { autoReplan: 'sent' }));
    expect(m).toEqual({ tone: 'working', text: '1 of 2 parts are finished. I am planning another round for “Part b”.' });
  });
  it('explains a final failure: what was finished, what was not and why, and what to do', () => {
    const m = runEndMessage(run('failed', [task('a', 'done'), task('b', 'blocked', { reason: { kind: 'signed_out', title: 'Codex is signed out' } })], { autoReplan: { stopped: 'person' } }));
    expect(m.tone).toBe('failed');
    expect(m.text).toContain('Not finished: 1 of 2 parts are done.');
    expect(m.text).toContain('Finished: “Part a”.');
    expect(m.text).toContain('“Part b” (Codex is signed out)');
    expect(m.text).toContain('Sign the tool in again');
  });
  it('says which parts never started, and what they waited for', () => {
    const m = runEndMessage(run('failed', [task('a', 'failed', { note: 'Tests failed' }), task('b', 'waiting', { dependsOn: ['a'] }), task('c', 'waiting')]));
    expect(m.text).toContain('“Part a” (Tests failed); “Part b” (waited for “Part a”); “Part c” (not started)');
  });
  it('says when the re-plans or the budget ran out', () => {
    expect(runEndMessage(run('failed', [task('a', 'failed')], { autoReplan: { stopped: 'replans' } })).text).toContain('two more rounds');
    expect(runEndMessage(run('failed', [task('a', 'failed')], { autoReplan: { stopped: 'budget' } })).text).toContain('budget');
  });
  it('says in Orqestra AI\u2019s own words when the AI company behind a model gave no answer', () => {
    // As recovery.ts providerReason leaves a task that Orqestra AI got no answer for (ai-gateway core.ts UPSTREAM).
    const noAnswer = { reason: { kind: 'unknown', provider: 'conn_orqestraai', agentName: 'Page builder', title: 'Orqestra AI got no answer for Page builder.', said: 'DeepSeek could not answer. Nothing was charged.' } };
    const m = runEndMessage(run('failed', [task('a', 'done'), task('b', 'failed', noAnswer)]));
    expect(m.text).toBe('Not finished: 1 of 2 parts are done. Finished: “Part a”. Not done: “Part b”. DeepSeek could not answer. Nothing was charged. Ask me to continue in a moment; what is finished stays in the project.');
    expect(m.text).not.toMatch(/provider error|AI connection/);
    expect(creditsStopped(run('failed', [task('b', 'failed', noAnswer)]))).toBe(false);
  });
  it('says in Orqestra AI\u2019s own words when its credits stopped the run, without backup agents or another model', () => {
    // As the runner leaves a task when the gateway refuses (runner.ts onUsageLimit, orqestra-ai.ts REFUSALS).
    const refused = (said) => ({ reason: { kind: 'usage_limit', provider: 'conn_orqestraai', agentName: 'Page builder', title: 'Orqestra AI reached its usage limit, and Page builder has no backup agents.', detail: `Page builder: ${said} No backup agents are set for this agent.`, said } });
    const usedUp = run('failed', [task('a', 'unverified'), task('b', 'failed', refused('Your Orqestra AI for this month is used up. It fills up again next month.'))]);
    const m = runEndMessage(usedUp);
    expect(m.text).toBe('Not finished: 1 of 2 parts are done. Written but not verified: “Part a”. Not done: “Part b”. Your Orqestra AI for this month is used up. It fills up again next month. Then ask me to continue; what is finished stays in the project.');
    expect(m.text).not.toMatch(/backup|another model|The tool/);
    expect(creditsStopped(usedUp)).toBe(true);
    // The limit for all free accounts together is used up too: the same way on.
    expect(creditsStopped(run('failed', [task('a', 'failed', refused('Free Orqestra AI is used up for this month. A paid plan still works.'))]))).toBe(true);
    // A budget is raised in usage settings or by the project's owner, and a busy minute passes: no Plan and usage.
    expect(creditsStopped(run('failed', [task('a', 'failed', refused('This project\'s shared AI budget is used up for this month. The team owner can raise it.'))]))).toBe(false);
    const busy = run('failed', [task('a', 'failed', refused('Too many requests in a minute. Wait a moment and try again.'))]);
    expect(creditsStopped(busy)).toBe(false);
    expect(runEndMessage(busy).text).toContain('Not done: “Part a”. Too many requests in a minute. Wait a moment and try again. Then ask me to continue');
    // Another tool's usage limit keeps the general help.
    const claude = run('failed', [task('a', 'failed', { reason: { kind: 'usage_limit', provider: 'claude', title: 'The usage limit of your Claude Code plan is reached', detail: 'limit' } })]);
    expect(runEndMessage(claude).text).toContain('“Part a” (The usage limit of your Claude Code plan is reached). The tool reached its usage limit.');
    expect(creditsStopped(claude)).toBe(false);
    // A run saved before the tool's own words were kept apart: the general text, as before.
    const older = run('failed', [task('a', 'failed', { reason: { ...refused('Your Orqestra AI for this month is used up. It fills up again next month.').reason, said: undefined } })]);
    expect(runEndMessage(older).text).toContain('(Orqestra AI reached its usage limit, and Page builder has no backup agents)');
    expect(creditsStopped(older)).toBe(false);
    expect(creditsStopped(run('done', [task('a', 'done')]))).toBe(false);
  });
  it('offers Plan and usage under the run in the customer app only', () => {
    const card = readFileSync(new URL('./TeamRun.jsx', import.meta.url), 'utf8');
    expect(card).toContain('{!running && onUsage && creditsStopped(run) && <button type="button" className="shell-button" onClick={onUsage}>Plan and usage</button>}');
    expect(readFileSync(new URL('./App.jsx', import.meta.url), 'utf8')).toContain("onUsage={flavor.commercial?()=>setPage('accounts'):null} onDetails=");
  });
  it('offers Review changes in the customer app only when the changes have a folder to land in', () => {
    // access:view (main/access/access-ipc.ts): the project's shared folders and its linked checkout.
    expect(hasChangeFolder({ folders: [], checkout: null })).toBe(false);
    expect(hasChangeFolder({ folders: [{ id: 'f1', path: '/home/a/site', write: false }], checkout: null })).toBe(true);
    expect(hasChangeFolder({ folders: [], checkout: '/home/a/repo' })).toBe(true);
    expect(hasChangeFolder(null)).toBe(false);
    const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
    expect(app).toContain('const changeFolder=useChangeFolder(project.id,Boolean(flavor.commercial));');
    expect(app).toContain('const reviewable=!flavor.commercial||changeFolder;');
    expect(app).toContain("changes={reviewable?runChanges[m.run.id]:undefined} recovery={recoveryFor(m)} onReview={reviewable?()=>setDialog({kind:'run-review',projectId:project.id,runId:m.run.id}):null}");
    // Read again when the project's folders change (a folder shared in Computer access shows the button at once).
    expect(readFileSync(new URL('./RunReview.jsx', import.meta.url), 'utf8')).toContain('const load = () => a.view(projectId).then((v) => { if (live) setHas(hasChangeFolder(v)); }).catch(() => {});');
  });
  it('says what the reviews found and that it was fixed', () => {
    const fixed = { ...task('a', 'done'), review: { approved: true, problems: [] }, caught: ['The date input has no label.'] };
    expect(fixedAfterReview(fixed)).toBe(true);
    expect(runEndMessage(run('done', [fixed, task('b', 'done')]))).toEqual({ tone: 'done', text: 'Done. All 2 parts are written and reviewed. The review found 1 problem along the way, and it was fixed.' });
    const two = { ...fixed, caught: ['No label.', 'No alt text.'] };
    expect(runEndMessage(run('done', [two, fixed])).text).toBe('Done. All 2 parts are written and reviewed. The reviews found 3 problems along the way, and they were fixed.');
    // A part whose last review still did not approve was not fixed: nothing is claimed.
    expect(fixedAfterReview({ ...fixed, review: { approved: false, problems: ['No label.'] } })).toBe(false);
    expect(fixedAfterReview({ ...fixed, status: 'unverified' })).toBe(false);
    expect(readFileSync(new URL('./TeamRun.jsx', import.meta.url), 'utf8')).toContain("{fixedAfterReview(t) && <small className=\"team-brief\">Fixed after review: {t.caught.slice(0, 3).join(' · ')}</small>}");
  });
  it('never calls a run verified that ended before its final checks, and offers to run them', () => {
    const closed = run('stopped', [task('a', 'done'), task('b', 'done')]);
    expect(finalChecksLeft(closed)).toBe(true);
    expect(runEndMessage(closed)).toEqual({ tone: 'stopped', text: 'Every part is finished, but the final checks of the whole result did not run before the work stopped, so it is not verified yet. Run the final checks to finish.' });
    for (const other of [run('stopped', [task('a', 'done'), task('b', 'stopped')]), run('done', [task('a', 'done')]), run('running', [task('a', 'done')]), run('stopped', []), run('stopped', [task('a', 'done')], { undone: { at: 1 } }), null]) expect(finalChecksLeft(other)).toBe(false);
    const card = readFileSync(new URL('./TeamRun.jsx', import.meta.url), 'utf8');
    expect(card).toMatch(/finalChecksLeft\(run\) && recovery\?\.onFinalChecks && <button[^]*?Run final checks</);
    expect(readFileSync(new URL('./App.jsx', import.meta.url), 'utf8')).toContain("onFinalChecks:()=>{retryTask(m.id,m.run,null,{checks:true})");
  });
  it('reports a stop with what was finished', () => {
    expect(runEndMessage(run('stopped', [task('a', 'done'), task('b', 'stopped')])).text).toBe('Stopped. 1 of 2 parts were finished before the stop. Files already written stay in the project folder.');
    // Written but still waiting for its review when the person stopped: the files stay all the same.
    expect(runEndMessage(run('stopped', [task('a', 'reviewing', { files: [{ path: 'padel/index.html' }] }), task('b', 'stopped')])).text).toBe('Stopped. 0 of 2 parts were finished before the stop. Files already written stay in the project folder.');
    expect(runEndMessage(run('stopped', [task('a', 'stopped'), task('b', 'stopped')])).text).toBe('Stopped. 0 of 2 parts were finished before the stop.');
    // The run card offers Continue after a stop (the Manager plans what is left), not after Undo or once it was used.
    // Like the automatic re-plan, the click sends one quiet line (autoStep), not the long instruction as the person's
    // own message, and marks the run so the button goes away.
    const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
    expect(app).toContain("autoReplan:'sent'}}:x),[],{team:true,codexOnly:m.run.codexOnly,requirements:outstandingRequirements(m.run),auto:'replan'});}");
    expect(app).not.toContain('sendLive(replanMessage(m.run),');
    expect(readFileSync(new URL('./TeamRun.jsx', import.meta.url), 'utf8')).toContain("{run.status === 'stopped' && onReplan && !handled && !run.undone && !finalChecksLeft(run) && <button type=\"button\" className=\"shell-button\" title=\"Ask the Manager to plan what is left\" onClick={onReplan}>Continue</button>}");
  });
});

// Work package C (deep audit, 27 December 2026): in a shared project a plan is split when a teammate holds some files.
// The part that could start ran and finished; the rest waited. That run said "Done. All 2 parts are written and
// reviewed." although the goal was not finished.
describe('a plan split while a teammate holds files', () => {
  const queued = { plan: { goal: 'Duel', tasks: [{ id: 'c', title: 'Scoreboard' }] }, waitingFor: ['Anna'], runId: 'r-q' };
  const finished = run('done', [task('a', 'done'), task('b', 'done')]);
  it('says the run did its part and names what the plan still waits for, never Done', () => {
    const m = runEndMessage(finished, { rest: restOfPlan(queued) });
    expect(m).toEqual({ tone: 'partial', text: 'The 2 parts that could start are written and reviewed. The plan is not finished: “Scoreboard” waits for files that Anna holds, and starts by itself when they are free.' });
    expect(m.text).not.toMatch(/\bDone\b/);
  });
  it('says where the rest went once it started, and what to do when it could not start', () => {
    expect(runEndMessage(finished, { rest: restOfPlan({ ...queued, started: 'r-q' }) }).text).toBe('The 2 parts that could start are written and reviewed. The rest of the plan (“Scoreboard”) started when the files were free and runs below.');
    const many = { ...queued, tries: 3, waitingFor: ['Anna', 'Bo'], plan: { tasks: [{ title: 'Scoreboard' }, { title: 'Sounds' }] } };
    expect(runEndMessage(finished, { rest: restOfPlan(many) }).text).toBe('The 2 parts that could start are written and reviewed. The plan is not finished: “Scoreboard” and “Sounds” could not start. Ask the Manager to plan them again.');
    expect(runEndMessage(finished, { rest: restOfPlan({ ...many, tries: 0 }) }).text).toContain('“Scoreboard” and “Sounds” wait for files that Anna and Bo hold, and start by themselves when they are free.');
  });
  it('changes nothing when nothing of the plan waited, or when the run itself is not finished', () => {
    expect(restOfPlan(null)).toBeNull();
    expect(restOfPlan({ plan: { tasks: [] } })).toBeNull();
    expect(runEndMessage(finished, { rest: null }).text).toBe('Done. All 2 parts are written and reviewed.');
    expect(runEndMessage(run('done', [task('a', 'done'), task('b', 'failed')]), { rest: restOfPlan(queued) }).text).toMatch(/^Not finished: 1 of 2 parts are done\./);
  });
  it('gives each run card the waiting part of the plan that started it', () => {
    const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
    expect(app).toContain('rest={restOfPlan(project.messages.find(x=>x.planStarted===m.run.id)?.queued)}');
    const card = readFileSync(new URL('./TeamRun.jsx', import.meta.url), 'utf8');
    expect(card).toContain('<RunDone run={run} rest={rest} published={published} changes={changes} />');
    expect(card).toContain('<RunStages run={run} published={published} changes={changes} />');
    expect(card).toContain("if (['partial', 'implemented', 'awaiting'].includes(end?.tone)) return <p className=\"chat-work-notice run-done run-partial\"");
  });
});

describe('runFiles', () => {
  it('lists each written file once', () => {
    expect(runFiles(run('done', [task('a', 'done', { files: [{ path: 'a.js' }, { path: 'b.js' }] })], { files: [{ path: 'a.js' }] }))).toEqual(['a.js', 'b.js']);
  });
});

describe("the project's tests in the end message", () => {
  const suite = (state, passed, failed) => ({ root: 'padel', kind: 'python', state, passed, failed, note: '', output: '' });
  it('says how many tests passed when the app ran them', () => {
    const m = runEndMessage(run('done', [task('a', 'done')], { tests: { running: false, state: 'passed', note: 'padel: 14 tests passed', suites: [suite('passed', 14, 0)] } }));
    expect(m).toEqual({ tone: 'done', text: "Done. The work is written and reviewed. The project's tests pass when the app runs them (14 passed)." });
  });
  it('never says done while the tests fail', () => {
    const m = runEndMessage(run('failed', [task('a', 'done')], { tests: { running: false, state: 'failed', note: 'padel: 1 test failed, 13 passed', suites: [suite('failed', 13, 1)] } }));
    expect(m.tone).not.toBe('done');
    expect(m.text).toMatch(/The project's tests fail when the app runs them \(1 failed, 13 passed\)/);
  });
  it('never says that the tests pass when only some of them were run', () => {
    const tests = applyTeamEvent(run('running', []), { type: 'tests', result: { state: 'partial', note: 'padel: 14 tests passed; not run: 1 more (api)', suites: [suite('passed', 14, 0)] } }).tests;
    const m = runEndMessage(run('done', [task('a', 'done')], { tests }));
    expect(m.text).toBe("Done. The work is written and reviewed. Only some of the project's tests were run (padel: 14 tests passed; not run: 1 more (api)).");
  });
  it('says plainly when the tests were not run', () => {
    const m = runEndMessage(run('done', [task('a', 'done')], { tests: { running: false, state: 'not_run', note: 'The tests were not run: they run in a locked Docker container, and Docker is not available on this computer.', suites: [suite('not_run', 0, 0)] } }));
    expect(m.text).toMatch(/The project's tests were not run: they run in a locked Docker container/);
  });
});

describe('a plan whose start was refused', () => {
  it('keeps the reason on the card, with what happens to the plan', () => {
    const off = 'The cloud is switched off right now, so building and previews are paused. You can keep chatting and planning, and try the build again later.';
    expect(refusedNote(off)).toBe(`${off} The plan is kept.`);
    expect(refusedNote('Failed to fetch')).toBe('Failed to fetch. The plan is kept.');
    expect(refusedNote('You have reached today\'s limit for cloud work. Try again tomorrow. (Nothing was started.)')).toBe('You have reached today\'s limit for cloud work. Try again tomorrow. The plan is kept.');
    expect(refusedNote('')).toBeNull();
    expect(refusedNote(null)).toBeNull();
  });

  it('is kept on the plan message instead of a toast, cleared by the next start, and turns Start into Try again', () => {
    const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
    const cloud = app.slice(app.indexOf('function startCloudPlan('), app.indexOf('function startPlan('));
    expect(cloud).toContain('{...m,planStarted:messageId,startRefused:undefined}');
    expect(cloud).toContain('{...m,planStarted:undefined,startRefused:said}');
    expect(cloud).not.toContain('setToast(`${String(error');
    expect(app).toContain('refused:msg.startRefused||null,');
    const card = readFileSync(new URL('./TeamRun.jsx', import.meta.url), 'utf8');
    expect(card).toContain('<strong>Not started</strong><p className="plan-coord-advice">{refusedNote(refused)}</p>');
    expect(card).toContain("refusedNote(refused) ? 'Try again' : 'Start'");
  });
});
