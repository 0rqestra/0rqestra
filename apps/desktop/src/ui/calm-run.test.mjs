import { describe, expect, it } from 'vitest';
import { addedFiles, creditsStopped, fixedAfterReview, refusedNote, restOfPlan, runEndMessage, runFiles, undoneText, unfinishedFiles, visualLine } from './calm-run.mjs';
import { applyTeamEvent, newTeamRun } from './live-chat.mjs';
import { readFileSync } from 'node:fs';

const task = (id, status, more = {}) => ({ id, title: `Part ${id}`, role: 'Developer', status, agentId: 'dev', files: [], ...more });
const run = (status, tasks, more = {}) => ({ id: 'r', status, goal: 'Padel', tasks, files: [], startedAt: 1, ...more });

describe('runEndMessage', () => {
  it('says done only when every part is done and checked', () => {
    expect(runEndMessage(run('done', [task('a', 'done'), task('b', 'done')]))).toEqual({ tone: 'done', text: 'Done. All 2 parts are written and reviewed.' });
  });
  it('never says Done for code whose published app still has to pass its checks', () => {
    const coded = run('done', [task('a', 'done', { files: [{ path: 'game/server.js' }] })]);
    // What was not tested stays said: a published app is no test of these files (G12).
    expect(runEndMessage(coded, { published: true })).toEqual({ tone: 'implemented', text: 'Implementation complete. The work is written and reviewed. Not tested: the project has no tests the app could run, so try it in the preview. Not verified yet: the published app has not been checked with these files.' });
    expect(runEndMessage(coded, { published: false }).tone).toBe('done');
    // A document changes nothing that is published.
    expect(runEndMessage(run('done', [task('a', 'done', { files: [{ path: 'notes/plan.md' }] })]), { published: true }).tone).toBe('done');
  });
  it('says when the app built the project, and never says Done when the build fails', () => {
    const coded = (verification) => run('done', [task('a', 'done', { files: [{ path: 'game/server.js' }] })], { verification });
    expect(runEndMessage(coded({ build: 'passed', tests: 'not_run' })).text).toContain('The project builds when the app runs it. Not tested:');
    const m = runEndMessage(coded({ build: 'failed', tests: 'not_run' }));
    expect(m.text).not.toMatch(/^Done/);
    expect(m.text).toContain("The project's build fails when the app runs it.");
    expect(m.text).toContain('it is not done');
  });
  it('never presents unverified work as finished', () => {
    const m = runEndMessage(run('done', [task('a', 'done'), task('b', 'unverified')], { autoReplan: { stopped: 'replans' } }));
    expect(m.tone).toBe('unverified');
    expect(m.text).toContain('could not be verified');
    expect(m.text).not.toMatch(/^Done/);
  });
  it('says why a start was refused when only the person can fix it', () => {
    const m = runEndMessage(run('failed', [task('a', 'waiting')], { needsPerson: true, summary: 'Tick the box under Files, then ask again.', autoReplan: { stopped: 'person' } }));
    expect(m.text).toContain('Tick the box under Files, then ask again.');
    expect(m.text).not.toContain('Ask me to continue');
  });
  it('points to Computer access and Retry when an agent may not read the folder', () => {
    const m = runEndMessage(run('failed', [task('a', 'blocked', { reason: { kind: 'access', title: 'Bo may not read your project folder.' } })], { autoReplan: { stopped: 'person' } }));
    expect(m.text).toContain('Computer access');
    expect(m.text).toContain('Retry');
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
  it('says on the card, not only under Details, which files are not in the folder and why', () => {
    const held = [{ path: 'a.js', why: 'No reviewer approved it.', needsTeam: true }];
    expect(unfinishedFiles({ pending: 1, held })).toEqual({ text: 'Not finished: 1 file is not in your folder.', files: held, needsTeam: true });
    expect(unfinishedFiles({ held: [...held, { path: 'b.js', why: 'x', needsTeam: false }] }).text).toBe('Not finished: 2 files are not in your folder.');
    expect(unfinishedFiles({ held: [{ path: 'b.js', why: 'x', needsTeam: false }] }).needsTeam).toBe(false);
    expect(unfinishedFiles({ pending: 2 })).toBeNull();
    expect(unfinishedFiles(undefined)).toBeNull();
    const card = readFileSync(new URL('./TeamRun.jsx', import.meta.url), 'utf8');
    const line = card.indexOf('<p>{unfinished.text}</p>');
    expect(line).toBeGreaterThan(0);
    expect(line).toBeLessThan(card.indexOf('className="chat-work-disclosure"', line));
  });
  it('has no Apply step: unfinished files offer to let the team finish', () => {
    const card = readFileSync(new URL('./TeamRun.jsx', import.meta.url), 'utf8');
    expect(card).toContain("{unfinished.needsTeam ? 'Let the team finish' : 'Save to folder'}");
    for (const file of ['./TeamRun.jsx', './App.jsx', './ComputerAccess.jsx']) {
      expect(readFileSync(new URL(file, import.meta.url), 'utf8')).not.toMatch(/Review changes|reviewFirst|Let me review/);
    }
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
    expect(readFileSync(new URL('./TeamRun.jsx', import.meta.url), 'utf8')).toContain("{run.status === 'stopped' && onReplan && !handled && !run.undone && <button type=\"button\" className=\"shell-button\" title=\"Ask the Manager to plan what is left\" onClick={onReplan}>Continue</button>}");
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
    expect(card).toContain('<RunDone run={run} rest={rest} published={published} />');
    expect(card).toContain("if (end?.tone === 'partial' || end?.tone === 'implemented') return <p className=\"chat-work-notice run-done run-partial\"");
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

describe('files in the person’s folder', () => {
  it('says how many are there, where the replaced ones are, and what Undo left', () => {
    expect(addedFiles({ pending: 1, current: 1 })).toBeNull();
    expect(addedFiles({ pending: 0, current: 0, applied: 1 })).toBe('1 file is in your folder.');
    expect(addedFiles({ applied: 2, saved: '/x/files' })).toBe('2 files are in your folder. The versions they replaced are saved for 30 days in /x/files.');
    expect(undoneText({ restored: ['a.js'], removed: [], kept: ['b.js'] })).toBe('Undone: 1 file is back as it was before this run. Not changed in your folder, because you may have edited it since: “b.js”.');
  });
});

// Philip's screenshot 31 Dec: one question stopped a chain of parts, and the card said "Retry that task first" on each.
describe('runEndMessage view', () => {
  const ask = { kind: 'user_input', title: 'Menydesigner asks you: How does game.js call it?', agentId: 'm', agentName: 'Menydesigner' };
  const dep = (after, title) => ({ kind: 'dependency', title: `Waiting for ${title} to pass. Retry that task first.`, after: [after] });
  const chain = run('failed', [
    task('a', 'done'),
    task('s', 'blocked', { title: 'Fix sound', reason: ask }),
    task('l', 'blocked', { title: 'Fix the game loop', dependsOn: ['s'], reason: dep('s', 'Fix sound') }),
    task('n', 'blocked', { title: 'Fix networking', dependsOn: ['l'], reason: dep('l', 'Fix the game loop') }),
  ], { autoReplan: { stopped: 'person' } });

  it('reads as waiting for an answer, with each part saying what it waits for', () => {
    const { view, text } = runEndMessage(chain);
    expect(view.lead).toBe('Waiting for your answer. 1 of 4 parts are done.');
    expect(view.asking).toBe(true);
    expect(view.rows.map((r) => [r.title, r.state, r.note])).toEqual([
      ['Part a', 'done', ''],
      ['Fix sound', 'question', 'Menydesigner asks you'],
      ['Fix the game loop', 'waiting', 'after “Fix sound”'],
      ['Fix networking', 'waiting', 'after “Fix the game loop”'],
    ]);
    expect(view.rows.some((r) => /Retry that task first/.test(r.note))).toBe(false);
    expect(view.action).toBe('Menydesigner needs an answer from you in this chat. Answer it and the work continues, including the 2 parts that wait for it.');
    expect(text).toContain(view.action);
    expect(text).not.toContain('(above)');
  });

  it('keeps a failed part red with its reason and caps the rows', () => {
    const many = run('failed', [task('a', 'failed', { note: 'Tests failed' }), ...Array.from({ length: 9 }, (_, i) => task(`w${i}`, 'waiting'))]);
    const { view } = runEndMessage(many);
    expect(view.lead).toBe('Not finished. 0 of 10 parts are done.');
    expect(view.rows[0]).toMatchObject({ state: 'failed', note: 'Tests failed' });
    expect(view.rows).toHaveLength(8);
    expect(view.more).toBe(2);
  });

  it('has no view when nothing is open', () => {
    expect(runEndMessage(run('done', [task('a', 'done')])).view).toBeUndefined();
  });
});

describe('the visual check on the run card', () => {
  const plan = { goal: 'Shop', tasks: [{ id: 'a', title: 'Page', role: 'Developer', deliverables: ['shop/index.html'], dependsOn: [] }] };
  const looked = (...events) => events.reduce((r, e) => applyTeamEvent(r, { type: 'visual', productId: 'shop', name: 'Plant shop', round: 0, fixed: 0, problems: [], ...e }, 0), newTeamRun('run-1', plan, 0));
  it('keeps the latest look per product', () => {
    const r = looked({ state: 'checking' }, { state: 'fixing', round: 1, fixed: 2, problems: ['Cut off'] }, { state: 'approved', round: 1, fixed: 2 });
    expect(r.visual.shop).toMatchObject({ name: 'Plant shop', state: 'approved', fixed: 2 });
  });
  it('says the finished product was looked at, and what was fixed or remains', () => {
    expect(visualLine(looked({ state: 'approved', fixed: 2 }))).toBe("Looked at the finished product in the app's preview: 2 problems fixed, then approved.");
    expect(visualLine(looked({ state: 'approved' }))).toBe("Checked visually in the app's preview: approved.");
    expect(visualLine(looked({ state: 'reported', round: 2, problems: ['The score is cut off'] }))).toBe("Checked visually in the app's preview: 1 problem remains in “Plant shop” after the last round of fixes.");
  });
  it('says when the product was not looked at, with the reason, and never says nothing (G10)', () => {
    expect(visualLine(looked({ state: 'skipped', note: 'it is a Node app with a dev server, which runs only when you start it in the preview.' }))).toBe('Not checked visually: it is a Node app with a dev server, which runs only when you start it in the preview.');
    expect(visualLine(looked({ state: 'skipped' }))).toBe('Not checked visually: no reason was given.');
    const two = { visual: { shop: { name: 'Plant shop', state: 'skipped', note: 'no reviewer in the team can look at pictures' }, admin: { name: 'Admin', state: 'approved', fixed: 0, problems: [] } } };
    expect(visualLine(two)).toBe("Checked visually in the app's preview: approved. Not checked visually: “Plant shop” (no reviewer in the team can look at pictures).");
    expect(visualLine(looked({ state: 'fixing', problems: ['Cut off'] }))).toBe('The visual check found problems in “Plant shop” that were not fixed before the run ended.');
    expect(visualLine(looked({ state: 'checking' }))).toBe('The visual check of “Plant shop” did not finish, so it was not approved.');
    // A state this version does not know is never read as approved.
    expect(visualLine(looked({ state: 'something-new' }))).toBe('The visual check of “Plant shop” did not finish, so it was not approved.');
  });
  it('names a product the run wrote that got no visual state at all', () => {
    const r = { products: [{ id: 'shop', name: 'Plant shop', folder: 'shop' }, { id: 'docs', name: 'Docs', folder: 'docs' }], files: [{ path: 'shop/index.html' }], tasks: [] };
    expect(visualLine(r)).toBe('Not checked visually: no visual check ran.');
    expect(visualLine({ ...r, files: [{ path: 'shop/index.html' }, { path: 'docs/guide.md' }] })).toBe('Not checked visually: “Plant shop” (no visual check ran); “Docs” (no visual check ran).');
    // A product whose folder the run did not touch is not part of this run.
    expect(visualLine({ ...r, files: [] })).toBe('');
    expect(visualLine(null)).toBe('');
  });
  it('adds it to the end message, and keeps the published app unverified', () => {
    const coded = { ...run('done', [task('a', 'done', { files: [{ path: 'shop/app.js' }] })]), visual: { shop: { name: 'Plant shop', state: 'approved', fixed: 1, problems: [] } } };
    expect(runEndMessage(coded).text).toContain("Looked at the finished product in the app's preview: 1 problem fixed, then approved.");
    expect(runEndMessage(coded, { published: true }).text).toContain('Not verified yet: the published app has not been checked with these files (the check above used the preview).');
  });
  it('says a refused or failed deploy instead of a check that will not come (G12)', () => {
    const coded = run('done', [task('a', 'done', { files: [{ path: 'game/index.html' }] })]);
    const refused = runEndMessage(coded, { published: { deploy: 'refused', reason: 'Nothing here says how to run it. Set the start command first.' } });
    expect(refused.tone).toBe('implemented');
    expect(refused.text).toBe('Implementation complete. The work is written and reviewed. Not tested: the project has no tests the app could run, so try it in the preview. Deploy refused: Nothing here says how to run it. Set the start command first. The hosted app does not have these files.');
    expect(refused.text).not.toContain('Not verified yet');
    expect(runEndMessage(coded, { published: { deploy: 'failed', reason: '' } }).text).toContain('Deploy failed: the server gave no reason. The hosted app is not verified with these files.');
  });
  it('keeps the untested line when new files are not connected yet', () => {
    const r = run('done', [task('a', 'done', { files: [{ path: 'game/extra.js' }] })], { connection: { checked: true, unconnected: ['game/extra.js'] } });
    expect(runEndMessage(r).text).toContain('Not tested: the project has no tests the app could run');
  });
});
