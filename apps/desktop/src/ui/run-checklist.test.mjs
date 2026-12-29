// The plan as a live checklist while the team works, like Claude's to-do list: done, in progress (and by whom), waiting.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHECKLIST_MAX, customerFinalCheck, customerRoute, runChecklist } from './calm-run.mjs';

const task = (id, status, more = {}) => ({ id, title: `Part ${id}`, role: 'Developer', status, agentId: null, files: [], ...more });
const names = { b1: 'Spelmotorbyggare', b2: 'Effektbyggare', r1: 'Speltestare' };
const nameOf = (id) => names[id] || 'an agent no longer in the tree';

describe('runChecklist', () => {
  it('marks every part done, in progress or waiting, in the plan\'s order', () => {
    const list = runChecklist({ tasks: [task('t1', 'done', { agentId: 'b1' }), task('t2', 'working', { agentId: 'b2', attempt: 1 }), task('t3', 'waiting')] }, nameOf);
    expect(list.rows).toEqual([
      { id: 't1', title: 'Part t1', state: 'done', who: null, note: '' },
      { id: 't2', title: 'Part t2', state: 'active', who: 'Effektbyggare', note: 'working' },
      { id: 't3', title: 'Part t3', state: 'waiting', who: null, note: '' },
    ]);
    expect(list).toMatchObject({ done: 1, total: 3, more: 0 });
  });

  it('says what an active part is doing: a fix, a review, a queue or a wait for context', () => {
    const rows = runChecklist({ tasks: [
      task('a', 'working', { agentId: 'b2', attempt: 2 }),
      task('b', 'reviewing', { agentId: 'r1' }),
      task('c', 'reviewing', { agentId: 'r1', note: 'Review queued: waiting for review to be free.' }),
      task('d', 'waiting_context', { agentId: 'b1' }),
    ] }, nameOf).rows;
    expect(rows.map((r) => `${r.who} · ${r.note}`)).toEqual(['Effektbyggare · fixing', 'Speltestare · in review', 'Speltestare · review queued', 'Spelmotorbyggare · waiting for context']);
  });

  it('never presents unverified work as plainly done, and names a part that did not pass', () => {
    const rows = runChecklist({ tasks: [task('a', 'unverified'), task('b', 'failed', { agentId: 'b2' }), task('c', 'blocked'), task('d', 'queued')] }, nameOf).rows;
    expect(rows.map((r) => [r.state, r.note])).toEqual([['done', 'not reviewed'], ['failed', 'did not pass'], ['blocked', 'blocked'], ['waiting', 'agent busy']]);
  });

  it('names the model and level of the attempt going on now, from its latest unfinished output', () => {
    const run = { tasks: [task('a', 'working', { agentId: 'b2', attempt: 2 }), task('b', 'reviewing', { agentId: 'r1' }), task('c', 'done', { agentId: 'b1' }), task('d', 'working', { agentId: 'b1' })],
      outputs: [
        { taskId: 'a', agentId: 'b2', kind: 'work', attempt: 1, model: 'claude-opus-5-5', effort: 'medium', done: true, at: 1 },
        { taskId: 'a', agentId: 'b2', kind: 'work', attempt: 2, model: 'claude-opus-5-5', effort: 'high', done: false, at: 5 },
        { taskId: 'b', agentId: 'r1', kind: 'review', attempt: 1, model: 'gpt-6.1-terra', effort: 'low', done: false, at: 4 },
        { taskId: 'c', agentId: 'b1', kind: 'work', attempt: 1, model: 'gpt-6.2-sol', effort: 'medium', done: false, at: 3 },
        { taskId: 'd', agentId: 'b1', kind: 'work', attempt: 1, model: null, effort: null, done: false, at: 6 }] };
    const rows = runChecklist(run, nameOf).rows;
    expect(rows.map((r) => [r.who, r.model, r.note])).toEqual([
      ['Effektbyggare', 'Claude Opus 5.5 · High', 'fixing'],
      ['Speltestare', 'GPT-6.1 Terra · Low', 'in review'],
      [null, undefined, ''],
      ['Spelmotorbyggare', undefined, 'working'],
    ]);
    const card = fs.readFileSync(new URL('./TeamRun.jsx', import.meta.url), 'utf8');
    expect(card).toContain("[r.who, r.model, r.note].filter(Boolean).join(' · ')");
  });

  it('leaves out a name the window does not know, and falls back to the name the run started with', () => {
    const rows = runChecklist({ tasks: [task('a', 'working', { agentId: 'gone' }), task('b', 'working', { agentId: 'gone', plannedAgentName: 'Designer' })] }, nameOf).rows;
    expect(rows.map((r) => r.who)).toEqual([null, 'Designer']);
  });

  it('shows at most eight parts and counts the rest', () => {
    const list = runChecklist({ tasks: Array.from({ length: 11 }, (_, i) => task(`t${i}`, i < 3 ? 'done' : 'waiting')) }, nameOf);
    expect(list.rows).toHaveLength(CHECKLIST_MAX);
    expect(list).toMatchObject({ more: 3, done: 3, total: 11 });
  });

  it('survives a run without tasks', () => {
    expect(runChecklist(null)).toEqual({ rows: [], more: 0, done: 0, total: 0 });
    expect(runChecklist({ tasks: 'broken' })).toMatchObject({ total: 0 });
  });
});

describe('the run card shows it while the team works', () => {
  const jsx = fs.readFileSync(new URL('./TeamRun.jsx', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('./livechat.css', import.meta.url), 'utf8');

  it('only while the run is running, and only for a plan of two parts or more', () => {
    expect(jsx).toContain('{running && <RunChecklist run={run} nameOf={nameOf} />}');
    expect(jsx).toContain('if (list.total < 2) return null;');
  });

  it('says each state in words for a screen reader, not only with a mark', () => {
    expect(jsx).toContain('aria-label={`Plan: ${list.done} of ${list.total} parts done`}');
    expect(jsx).toContain('<span className="rc-sr">{CHECK_WORD[r.state]}</span>');
    expect(css).toMatch(/\.rc-sr\{position:absolute;width:1px;height:1px/);
  });

  it('ends a run where everything was finished and checked with a clear done line', () => {
    expect(jsx).toContain("{!running && !attention && !run.direct && !run.undone && run.status === 'done' && <RunDone run={run} rest={rest} published={published} changes={changes} />}");
    expect(jsx).toContain("if (end?.tone !== 'done') return null;");
    expect(css).toContain('.run-done{display:flex;align-items:center;gap:8px}');
  });

  it('keeps long titles on one line and spins only the part in progress', () => {
    expect(css).toMatch(/\.rc-title\{[^}]*text-overflow:ellipsis;white-space:nowrap\}/);
    expect(css).toMatch(/\.rc-spin\{[^}]*animation:rc-spin/);
  });
});

// The plan card before Start in the customer app: who does each task, on which model, and who checks it. No retries,
// alternates, billing or pool of tools, and no "Codex only" (the customer app offers no Codex).
describe('the plan card in the customer app', () => {
  const row = {
    id: 't1', assigned: 'Page builder', worker: { tool: 'conn_orqestraai', model: 'gpt-6.2-sol' },
    reviewers: [{ name: 'Fresh eyes', label: 'Code review', tool: 'conn_orqestraai', model: 'gpt-6.2-sol' }],
    notes: ['One final review if the changes need it'],
    routes: ['Developer · Page builder · Prefers Orqestra AI / gpt-6.2-sol · Orqestra AI · Can run on Orqestra AI', 'Retry Developer · Backup · Prefers Orqestra AI / default · Orqestra AI · Can run on Orqestra AI', 'One final review if the changes need it', 'Code review · Fresh eyes · Prefers Orqestra AI / gpt-6.2-sol · Orqestra AI · Can run on Orqestra AI'],
    problem: '',
  };

  it('names the agent with the model, without the route details', () => {
    const shown = customerRoute(row);
    expect(shown).toEqual({ who: 'Page builder · GPT-6.2 Sol', lines: [] });
    expect(JSON.stringify(shown)).not.toMatch(/Retry|Prefers|Can run on|Orqestra AI|gpt-6\.2-sol/);
  });

  // One builder: the whole job is reviewed once, at the end (runner.ts finalReview), so the card names the reviewer once,
  // under the parts. It used to say "Checked by Fresh eyes" and "A final review if the changes need it" on every part.
  it('names the reviewer of a solo plan once, under the parts', () => {
    const second = { ...row, id: 't2' };
    expect(customerFinalCheck([row, second])).toBe('Fresh eyes · GPT-6.2 Sol checks the result at the end, if the changes need it.');
    expect(customerFinalCheck([row, { ...second, reviewers: [{ name: 'Second look', model: 'claude-opus-5-5' }] }]))
      .toBe('Fresh eyes · GPT-6.2 Sol and Second look · Claude Opus 5.5 check the result at the end, if the changes need it.');
    // A team reviews each part (if the changes need it), and a plan without routing yet has no line.
    const team = { ...row, notes: ['Review depends on the files delivered'] };
    expect(customerRoute(team).lines).toEqual(['Checked by Fresh eyes · GPT-6.2 Sol, if the changes need it']);
    for (const none of [[team], [], null, undefined, [null, 'x']]) expect(customerFinalCheck(none)).toBeNull();
    // A solo part with nobody to review it says so on the part itself, and nothing promises a final review.
    const alone = { ...row, reviewers: [], notes: ['One final review if the changes need it', 'No independent reviewer · work will be unverified'] };
    expect(customerRoute(alone).lines).toEqual(['Not checked by a second AI']);
    expect(customerFinalCheck([alone])).toBeNull();
  });

  it('leaves out a model the AI picks itself, and says plainly when no second AI checks the work', () => {
    expect(customerRoute({ assigned: 'Solo', worker: { tool: 'conn_orqestraai', model: null }, reviewers: [], notes: ['No independent reviewer · work will be unverified'] }))
      .toEqual({ who: 'Solo', lines: ['Not checked by a second AI'] });
    expect(customerRoute({ assigned: 'Solo', worker: { model: 'default' }, reviewers: [{ name: 'Check', model: 'auto' }], notes: ['Review depends on the files delivered', 'Something new'] }))
      .toEqual({ who: 'Solo', lines: ['Checked by Check, if the changes need it'] });
    for (const bad of [undefined, null, 'x', { problem: 'No agent' }]) expect(customerRoute(bad)).toEqual({ who: null, lines: [] });
  });

  it('is what the card shows in the customer app, which has no Codex only choice', () => {
    const card = fs.readFileSync(new URL('./TeamRun.jsx', import.meta.url), 'utf8');
    expect(card).toMatch(/const shown = customer \? customerRoute\(row\) : \{ who: row\?\.assigned, lines: row\?\.routes \}/);
    expect(card.replace(/\r\n/g, '\n')).toMatch(/<\/ol>\n\s*\{customer && customerFinalCheck\(routing\) && <p className="plan-final-check">\{customerFinalCheck\(routing\)\}<\/p>\}/);
    expect(card).toMatch(/\{!startedRunId && onCodexOnly && <label[^>]*>.*Codex only<\/label>\}/);
    const app = fs.readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
    expect(app).toMatch(/\.\.\.\(flavor\.commercial\?\{customer:true\}:codexOnly\|\|readyProviders\(forTeam\(chatProviders,aiSettings\)\)\.some\(s=>s\.provider==="codex"\)\?\{onCodexOnly:/);
    expect(app).toContain('const codexOnlyOf=m=>!flavor.commercial&&Boolean(m?.codexOnly);');
    expect(app).not.toMatch(/Boolean\((msg|source\?)\.codexOnly\)|\?\.codexOnly\)\{setToast/);
  });
});
