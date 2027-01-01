import { describe, expect, it } from 'vitest';
import { routeLabel, applyChatEvent, NO_TOOL, routeInfo, TOOL_NAMES, autoCanAnswer, effectiveTarget, historyFor, newAssistant, readTarget, readyProviders, saveTarget, settleInterrupted, TARGET_KEY, usageLine } from './live-chat.mjs';

const memory = (entries = {}) => ({ data: new Map(Object.entries(entries)), getItem(k) { return this.data.has(k) ? this.data.get(k) : null; }, setItem(k, v) { this.data.set(k, v); } });
const claude = { provider: 'claude', name: 'Claude Code', installed: true, subscription: true, models: [{ id: 'default', label: 'Default', efforts: [], isDefault: true }, { id: 'opus', label: 'Opus', efforts: [], isDefault: false }] };
const codex = { provider: 'codex', name: 'Codex', installed: true, subscription: true, models: [{ id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', efforts: ['low', 'high'], isDefault: true }, { id: 'gpt-6-luna', label: 'Luna', efforts: ['low'], isDefault: false }] };

describe('chat target', () => {
  it('only offers tools that are installed and signed in with a subscription', () => {
    expect(readyProviders([claude, { ...codex, subscription: false }, null])).toEqual([claude]);
    expect(readyProviders(undefined)).toEqual([]);
  });

  it('has no tool (never a simulated answer) when the chosen tool is not ready', () => {
    expect(effectiveTarget({ provider: 'codex', model: 'gpt-6.1-sol' }, [claude])).toBe(NO_TOOL);
    expect(effectiveTarget({ provider: 'demo' }, [])).toBe(NO_TOOL);
  });

  it('uses a connected tool, with Auto, when none was chosen (or the old Demo was)', () => {
    // Both connected: Auto picks the chatbot per message. One connected: that one, with Auto for its level.
    expect(effectiveTarget({ provider: 'none' }, [codex, claude])).toMatchObject({ provider: 'auto', model: 'auto', name: 'Auto' });
    expect(effectiveTarget({ provider: 'none' }, [claude])).toMatchObject({ provider: 'claude', model: 'auto' });
    expect(effectiveTarget({ provider: 'auto' }, [])).toBe(NO_TOOL);
    expect(effectiveTarget({ provider: 'demo' }, [codex])).toMatchObject({ provider: 'codex', model: 'auto' });
  });

  it('starts on the first AI, not on Auto, when only API keys are connected, since Auto never spends a key', () => {
    const key = (provider, name) => ({ provider, name, installed: true, subscription: true, billing: 'api', models: [{ id: 'fake-model', label: 'Fake Model', efforts: [], isDefault: true }] });
    const [a, b] = [key('conn_aaaaaaaaaa', 'Key A'), key('conn_bbbbbbbbbb', 'Key B')];
    expect(autoCanAnswer([a, b])).toBe(false);
    expect(effectiveTarget({ provider: 'none' }, [a, b])).toMatchObject({ provider: 'conn_aaaaaaaaaa', model: 'auto', name: 'Key A' });
    // With a plan, or Orqestra AI, Auto has an AI it may pick, and the start stays Auto.
    expect(autoCanAnswer([a, claude])).toBe(true);
    expect(effectiveTarget({ provider: 'none' }, [a, claude])).toMatchObject({ provider: 'auto' });
    expect(autoCanAnswer([a, { provider: 'conn_orqestraai', name: 'Orqestra AI', installed: true, subscription: true, billing: 'orqestra', models: [] }])).toBe(true);
    // A plan that ran out still counts (its limit resets): Auto stays, and a key is not spent unasked.
    expect(effectiveTarget({ provider: 'none' }, [a, b, { ...claude, exhausted: true }])).toMatchObject({ provider: 'auto' });
    // Auto that the person chose stays theirs; it is not swapped for a key.
    expect(effectiveTarget({ provider: 'auto' }, [a, b])).toMatchObject({ provider: 'auto' });
    expect(autoCanAnswer(undefined)).toBe(false);
  });

  it('keeps a model and effort that exist, and replaces ones that do not', () => {
    expect(effectiveTarget({ provider: 'codex', model: 'gpt-6-luna', effort: 'low' }, [codex])).toMatchObject({ model: 'gpt-6-luna', effort: 'low', name: 'Codex' });
    expect(effectiveTarget({ provider: 'codex', model: 'gpt-6-luna', effort: 'high' }, [codex])).toMatchObject({ model: 'gpt-6-luna', effort: null });
    expect(effectiveTarget({ provider: 'codex', model: 'gone', effort: 'high' }, [codex])).toMatchObject({ model: 'gpt-6.1-sol', effort: 'high' });
    expect(effectiveTarget({ provider: 'claude', model: 'opus' }, [claude])).toMatchObject({ model: 'opus', modelLabel: 'Opus' });
  });

  it('remembers the choice and survives bad storage', () => {
    const storage = memory();
    saveTarget(storage, { provider: 'codex', model: 'gpt-6-luna', effort: 'low', name: 'x' });
    expect(readTarget(storage)).toEqual({ provider: 'codex', model: 'gpt-6-luna', effort: 'low' });
    expect(readTarget(memory({ [TARGET_KEY]: '{"provider":"bash"}' }))).toEqual({ provider: 'none', model: null, effort: null });
    expect(readTarget(memory({ [TARGET_KEY]: '{"provider":"demo"}' })).provider).toBe('none');
    expect(readTarget(memory({ [TARGET_KEY]: 'not json' })).provider).toBe('none');
  });
});

describe('chat messages', () => {
  it('sends the user turns and finished real replies, not old preview replies', () => {
    const messages = [
      { kind: 'user', text: 'q1' }, { kind: 'manager', text: 'demo reply' },
      { kind: 'assistant', status: 'done', text: 'a1' }, { kind: 'assistant', status: 'failed', text: 'partial' }, { kind: 'user', text: 'q2' },
    ];
    expect(historyFor(messages)).toEqual([{ role: 'user', text: 'q1' }, { role: 'assistant', text: 'a1' }, { role: 'user', text: 'q2' }]);
    expect(historyFor(Array(50).fill({ kind: 'user', text: 'x' })).length).toBe(40);
  });

  it('builds the reply from streamed events', () => {
    let m = newAssistant('m1', { provider: 'codex', name: 'Codex', model: 'gpt-6.1-sol', effort: 'high' });
    expect(m).toMatchObject({ kind: 'assistant', status: 'streaming', text: '', providerName: 'Codex' });
    m = applyChatEvent(m, { type: 'started', model: 'gpt-6.1-sol-2026' });
    m = applyChatEvent(m, { type: 'delta', text: 'Hel' });
    m = applyChatEvent(m, { type: 'delta', text: 'lo' });
    expect(m.text).toBe('Hello');
    const done = applyChatEvent(m, { type: 'completed', text: 'Hello', usage: { inputTokens: 10, outputTokens: 2 }, limits: [{ label: '5-hour limit', usedPercent: 18.6 }] });
    expect(done).toMatchObject({ status: 'done', model: 'gpt-6.1-sol-2026' });
    expect(usageLine(done)).toBe('10 in · 2 out tokens · 5-hour limit 19% used');
    expect(applyChatEvent(m, { type: 'cancelled', text: '' })).toMatchObject({ status: 'stopped', text: 'Hello' });
    expect(applyChatEvent(m, { type: 'failed', reason: 'usage_limit', message: 'limit', text: '' })).toMatchObject({ status: 'failed', reason: 'usage_limit', error: 'limit' });
    expect(applyChatEvent(m, { type: 'unknown' })).toBe(m);
  });

  it('marks a reply that was interrupted by closing the app as stopped', () => {
    expect(settleInterrupted([{ kind: 'assistant', status: 'streaming' }, { kind: 'user' }])).toEqual([{ kind: 'assistant', status: 'stopped', interrupted: true }, { kind: 'user' }]);
  });
});

import { agentBadge, agentTarget, isRealAgent, isTerminal, nodeFieldsFor, testState } from './live-chat.mjs';

describe('agents in the tree', () => {
  const real = { provider: 'Codex', model: 'GPT-6.1 Sol', agent: { tool: 'codex', model: 'gpt-6.1-sol', effort: 'high' } };

  it('tells agents with a tool from agents without one', () => {
    expect(isRealAgent(real)).toBe(true);
    expect(isRealAgent({ provider: 'OpenAI', model: 'Codex (demo)' })).toBe(false);
    expect(isRealAgent({ agent: { tool: 'bash' } })).toBe(false);
    expect(isRealAgent(null)).toBe(false);
    expect(agentTarget(real)).toEqual({ provider: 'codex', model: 'gpt-6.1-sol', effort: 'high' });
    expect(agentTarget({})).toBeNull();
  });

  it('builds the node fields for a chosen tool, model and effort', () => {
    expect(nodeFieldsFor({ provider: 'codex', model: 'gpt-6.1-sol', effort: 'high' }, codex)).toEqual({
      agent: { tool: 'codex', model: 'gpt-6.1-sol', effort: 'high' }, provider: 'Codex', model: 'GPT-6.1 Sol',
    });
    expect(nodeFieldsFor({ provider: 'claude', model: 'default', effort: null }, claude)).toMatchObject({ model: 'Default', agent: { tool: 'claude', effort: null } });
    expect(nodeFieldsFor({ provider: 'none' }, null)).toEqual({ agent: null, provider: undefined, model: undefined });
    expect(nodeFieldsFor({ provider: 'codex', model: 'x' }, undefined)).toEqual({ agent: null });
  });

  it('shows what a real agent runs on', () => {
    expect(agentBadge(real)).toBe('Codex · GPT-6.1 Sol · high');
    expect(agentBadge({ provider: 'OpenAI' })).toBeNull();
  });

  it('follows a test run from streamed events', () => {
    let s = { status: 'running', text: '', model: null };
    s = testState(s, { type: 'started', model: 'gpt-6.1-sol' });
    s = testState(s, { type: 'delta', text: 'I am ' });
    s = testState(s, { type: 'delta', text: 'a model.' });
    expect(s).toMatchObject({ status: 'running', text: 'I am a model.', model: 'gpt-6.1-sol' });
    s = testState(s, { type: 'completed', text: 'I am a model.', usage: { inputTokens: 9, outputTokens: 4 }, limits: [] });
    expect(s).toMatchObject({ status: 'done', usage: { inputTokens: 9, outputTokens: 4 } });
    expect(testState({ status: 'running', text: '', model: null }, { type: 'failed', reason: 'usage_limit', message: 'limit', text: '' })).toMatchObject({ status: 'failed', reason: 'usage_limit', error: 'limit' });
    expect(isTerminal({ type: 'delta' })).toBe(false);
    expect(isTerminal({ type: 'cancelled' })).toBe(true);
    expect(isTerminal(undefined)).toBe(false);
  });
});

import { answerFor, parseQuestion, visibleText } from './live-chat.mjs';

describe('questions from the Manager', () => {
  const block = (json) => `Kul! Ett val först.\n<orqestra-question>\n${json}\n</orqestra-question>\n`;
  const good = JSON.stringify({ question: 'Vad ska appen främst hjälpa dig med?', options: [
    { label: 'Logga gympass', description: 'Övningar, set, reps och vikt.' }, { label: 'Träningsprogram', description: 'Färdiga scheman.' }, { label: 'Löpning' },
  ], recommended: 0 });

  it('reads a question at the end of a reply and keeps the text before it', () => {
    const { body, question } = parseQuestion(block(good));
    expect(body).toBe('Kul! Ett val först.');
    expect(question).toEqual({ question: 'Vad ska appen främst hjälpa dig med?', recommended: 0, options: [
      { label: 'Logga gympass', description: 'Övningar, set, reps och vikt.' }, { label: 'Träningsprogram', description: 'Färdiga scheman.' }, { label: 'Löpning', description: null },
    ] });
  });

  it('shows the reply as plain text when the question is malformed', () => {
    for (const bad of ['not json', '{"question":"x","options":[{"label":"only one"}]}', '{"question":"","options":[{"label":"a"},{"label":"b"}]}',
      '{"question":"x","options":[{"label":"a"},{}]}', JSON.stringify({ question: 'x', options: Array(7).fill({ label: 'a' }) })]) {
      expect(parseQuestion(block(bad)).question, bad).toBeNull();
    }
    expect(parseQuestion('Just an answer.')).toEqual({ body: 'Just an answer.', question: null, questions: [] });
    expect(parseQuestion(`${block(good)} and more text after`).question).toBeNull();
  });

  it('drops a recommendation that does not point at an option', () => {
    expect(parseQuestion(block(JSON.stringify({ question: 'q', options: [{ label: 'a' }, { label: 'b' }], recommended: 5 }))).question.recommended).toBeNull();
  });

  it('hides the question markup while the reply is being written', () => {
    expect(visibleText('Kul! <orqestra-question>{"quest')).toBe('Kul!');
    expect(visibleText('Kul! <orqes')).toBe('Kul! ');
    expect(visibleText('a < b')).toBe('a < b');
  });

  it('turns the choice into the next message', () => {
    const { question } = parseQuestion(block(good));
    expect(answerFor(question, { kind: 'option', index: 0 })).toBe('Logga gympass (Övningar, set, reps och vikt.)');
    expect(answerFor(question, { kind: 'option', index: 2 })).toBe('Löpning');
    expect(answerFor(question, { kind: 'own', text: '  Yoga  ' })).toBe('Yoga');
    expect(answerFor(question, { kind: 'skip' })).toMatch(/Decide yourself/);
  });
});

import { autoRecovery } from './live-chat.mjs';
import { runEndMessage } from './calm-run.mjs';
import { applyTeamEvent, newTeamRun, nodeStates, parsePlan, planAssignments, requestsText, resolveDependencies, settleTeamRun, teamAgents, teamMembers, usageResumeAt } from './live-chat.mjs';

describe('plans and team runs', () => {
  const planJson = { goal: 'A workout log', tasks: [
    { id: 't1', title: 'Page', role: 'Builder', goal: 'Write it', dependsOn: [], deliverables: ['index.html'] },
    { id: 't2', title: 'Style', role: 'Builder', goal: 'Style it', dependsOn: ['t1'], deliverables: ['style.css'] },
  ] };
  const reply = `Here is the plan.\n<orqestra-plan>\n${JSON.stringify(planJson)}\n</orqestra-plan>`;
  const graph = { nodes: [
    { id: 'm', name: 'Manager', role: 'Manager', agent: { tool: 'claude', model: 'opus' } },
    { id: 'b2', name: 'Backup builder', role: 'Builder', priority: 2, provider: 'Claude Code', model: 'Opus', agent: { tool: 'claude', model: 'opus', effort: null } },
    { id: 'b1', name: 'Code builder', role: 'Builder', priority: 1, provider: 'Codex', model: 'Sol', agent: { tool: 'codex', model: 'gpt-6.1-sol', effort: 'high' } },
    { id: 'r1', name: 'Reviewer', role: 'Code Reviewer', priority: 1, provider: 'Google', model: 'Gemini (demo)' },
  ] };

  it('reads a plan and hides its markup while it is written', () => {
    const { body, plan } = parsePlan(reply);
    expect(body).toBe('Here is the plan.');
    expect(plan.tasks.map((t) => t.id)).toEqual(['t1', 't2']);
    expect(parsePlan('<orqestra-plan>{"goal":"x","tasks":[]}</orqestra-plan>').plan).toBeNull();
    expect(parsePlan('<orqestra-plan>nope</orqestra-plan>').plan).toBeNull();
    // A dependency on a task of an earlier round is kept for resolveDependencies to check; one on itself is dropped.
    const replan = parsePlan('<orqestra-plan>{"goal":"g","tasks":[{"id":"t2","title":"Web","role":"Developer","goal":"Build it.","dependsOn":["t1","t2"],"deliverables":["a.html"]}]}</orqestra-plan>');
    expect(replan.plan.tasks[0].dependsOn).toEqual(['t1']);
    // A remember note after the plan does not hide it (it stopped auto-start in the Commercial padel test).
    const remembered = parsePlan(`${reply}\n\n<orqestra-remember>The project uses FastAPI.</orqestra-remember>`);
    expect(remembered.plan.tasks.map((t) => t.id)).toEqual(['t1', 't2']);
    expect(remembered.body).toBe('Here is the plan.');
    // A decision's answer without a goal still becomes a plan, headed by its first task.
    const noGoal = parsePlan('Changed.\n<orqestra-plan> {"tasks":[{"id":"t1","title":"Write the module","role":"Developer","goal":"Write it."}]} </orqestra-plan>');
    expect(noGoal.body).toBe('Changed.');
    expect(noGoal.plan.goal).toBe('Write the module');
    expect(parsePlan('<orqestra-plan>{"tasks":[{"id":"t1","role":"Developer","goal":"x"}]}</orqestra-plan>').plan).toBeNull();
    expect(visibleText('Plan coming <orqestra-plan>{"goal"')).toBe('Plan coming');
  });

  it('lists the team for the Manager and the working agents for a run', () => {
    // Phase 3: each member carries its priority, so the main process chooses by the team's configured order.
    expect(teamMembers(graph)).toEqual([{ name: 'Backup builder', role: 'Builder', ready: true, tool: 'claude', model: 'opus', priority: 2 }, { name: 'Code builder', role: 'Builder', ready: true, tool: 'codex', model: 'gpt-6.1-sol', priority: 1 }, { name: 'Reviewer', role: 'Code Reviewer', ready: false, priority: 1 }]);
    expect(teamAgents(graph).map((a) => [a.id, a.tool, a.model])).toEqual([['b2', 'claude', 'opus'], ['b1', 'codex', 'gpt-6.1-sol']]);
    // The person's own agents with a chosen model keep it in a run; an agent the app made may switch.
    expect(teamAgents(graph).map((a) => a.modelPinned === true)).toEqual([true, true]);
    const made = { ...graph, nodes: graph.nodes.map((n) => (n.id === 'b2' ? { ...n, auto: true } : n)) };
    expect(teamAgents(made).find((a) => a.id === 'b2').modelPinned).toBeUndefined();
    expect(planAssignments(parsePlan(reply).plan, graph).map((t) => t.agent?.id)).toEqual(['b1', 'b1']);
  });

  // Philip, 30 December 2026: a follow-up ran on one builder and looked like a team working one at a time.
  it('keeps why the run has one builder or a team, for the run card', () => {
    let run = newTeamRun('run-1', parsePlan(reply).plan);
    run = applyTeamEvent(run, { type: 'mode', mode: 'solo', why: 'Small, connected job: one builder.', source: 'auto', shape: {} });
    expect(run.mode).toEqual({ mode: 'solo', why: 'Small, connected job: one builder.' });
    run = applyTeamEvent(run, { type: 'mode', mode: 'odd', why: 'x'.repeat(500) });
    expect(run.mode.mode).toBe('team');
    expect(run.mode.why).toHaveLength(200);
  });

  it('follows a run and shows it in the tree', () => {
    let run = newTeamRun('run-1', parsePlan(reply).plan);
    run = applyTeamEvent(run, { type: 'run-started', tasks: [{ id: 't1', agentId: 'b1', agentName: 'Code builder' }, { id: 't2', agentId: 'b1', agentName: 'Code builder' }] });
    run = applyTeamEvent(run, { type: 'task', taskId: 't1', status: 'working', agentId: 'b1', attempt: 1 });
    expect(nodeStates(run)).toEqual({ b1: 'working' });
    run = applyTeamEvent(run, { type: 'files', taskId: 't1', files: [{ path: 'index.html', bytes: 10 }] });
    run = applyTeamEvent(run, { type: 'task', taskId: 't1', status: 'reviewing', agentId: 'r9', attempt: 1 });
    run = applyTeamEvent(run, { type: 'review', taskId: 't1', reviewerId: 'r9', approved: true, problems: [] });
    expect(nodeStates(run)).toEqual({ r9: 'reviewing', b1: 'queued' });
    run = applyTeamEvent(run, { type: 'task', taskId: 't1', status: 'done', agentId: 'b1', attempt: 1, note: 'Approved' });
    run = applyTeamEvent(run, { type: 'run-finished', status: 'done', summary: '2 of 2', files: [{ path: 'index.html', bytes: 10 }], calls: 4, usage: { inputTokens: 1, outputTokens: 2 }, verification: { build: 'passed', tests: 'unknown', reviewed: 2, unreviewed: -1 } });
    expect(run).toMatchObject({ status: 'done', calls: 4, verification: { build: 'passed', tests: 'not_run', reviewed: 2, unreviewed: 0 }, tasks: [{ status: 'done', review: { approved: true }, files: [{ path: 'index.html' }] }, { status: 'waiting' }] });
    expect(settleTeamRun(run)).toBe(run);
    expect(settleTeamRun({ ...run, status: 'running' })).toMatchObject({ status: 'stopped', tasks: [{ status: 'done' }, { status: 'stopped' }] });
  });

  it('lets a run paused for usage resume at the reported time, and nothing else', () => {
    const paused = (pause) => ({ kind: 'team', run: { id: 'r', status: 'paused', pause } });
    expect(usageResumeAt(paused({ reason: 'usage', resetsAt: 1_900_000_000 }))).toBe(1_900_000_000_000);
    expect(usageResumeAt(paused({ reason: 'usage', resetsAt: null }))).toBeNull();
    expect(usageResumeAt(paused({ reason: 'budget', resetsAt: 1_900_000_000 }))).toBeNull();
    // PR 712 review: parts usage holds beside parts that failed continue too; the failed ones wait for the person.
    expect(usageResumeAt({ kind: 'team', run: { id: 'r', status: 'failed', pause: { reason: 'usage', resetsAt: 1 } } })).toBe(1000);
    expect(usageResumeAt({ kind: 'team', run: { id: 'r', status: 'failed', pause: null } })).toBeNull();
    expect(usageResumeAt({ kind: 'team', run: { id: 'r', status: 'stopped', pause: { reason: 'usage', resetsAt: 1 } } })).toBeNull();
    expect(usageResumeAt({ kind: 'user' })).toBeNull();
  });

  it('says both when some parts failed and others wait for the budget, and plans nothing new before the resume', () => {
    const run = { id: 'r', status: 'failed', pause: { reason: 'budget', detail: '', resetsAt: null }, tasks: [
      { id: 'a', title: 'Login', status: 'failed', reason: { kind: 'review_rejected', title: 'The review did not approve it' } },
      { id: 'b', title: 'Profile page', status: 'blocked', reason: { kind: 'limit', title: 'The budget is used up' } },
      { id: 'c', title: 'Settings', status: 'done' },
    ] };
    const end = runEndMessage(run);
    expect(end.tone).toBe('failed');
    expect(end.text).not.toMatch(/Nothing failed/);
    expect(end.text).toMatch(/Login/);
    expect(end.text).toMatch(/“Profile page” waits for more budget: Resume continues it\./);
    expect(autoRecovery(run)).toMatchObject({ replan: false, why: 'paused' });
    expect(autoRecovery({ ...run, pause: null })).not.toMatchObject({ why: 'paused' });
  });

  it('never resumes an undone run by itself, and a run the person resumes is no longer undone', () => {
    const undone = { id: 'r', status: 'paused', pause: { reason: 'usage', resetsAt: 1_900_000_000 }, undone: { restored: ['a'], removed: [] }, tasks: [] };
    expect(usageResumeAt({ kind: 'team', run: undone })).toBeNull();
    const resumed = applyTeamEvent(undone, { type: 'run-resumed', taskIds: [] });
    expect(resumed).toMatchObject({ status: 'running' });
    expect(resumed.undone).toBeUndefined();
  });

  it('keeps what a review asked to change after a later review approves', () => {
    let run = newTeamRun('run-1', parsePlan(reply).plan);
    run = applyTeamEvent(run, { type: 'review', taskId: 't1', reviewerId: 'r9', approved: false, problems: ['No label on the date field.', ''] });
    expect(run.tasks[0]).toMatchObject({ review: { approved: false }, caught: ['No label on the date field.'] });
    run = applyTeamEvent(run, { type: 'review', taskId: 't1', reviewerId: 'r9', approved: false, problems: ['No label on the date field.', 'x'.repeat(300)] });
    expect(run.tasks[0].caught).toEqual(['No label on the date field.', 'x'.repeat(200)]);
    run = applyTeamEvent(run, { type: 'review', taskId: 't1', reviewerId: 'r9', approved: true, problems: [] });
    expect(run.tasks[0]).toMatchObject({ review: { approved: true, problems: [] }, caught: ['No label on the date field.', 'x'.repeat(200)] });
    // A task no review turned down has no caught list.
    expect(applyTeamEvent(newTeamRun('run-2', parsePlan(reply).plan), { type: 'review', taskId: 't1', reviewerId: 'r9', approved: true, problems: [] }).tasks[0].caught).toBeUndefined();
  });
});

import { autoTeam, teamNeedsSetup } from './live-chat.mjs';

describe('setting up the team', () => {
  const demoGraph = { nodes: [
    { id: 'm', name: 'Project manager', role: 'Manager', provider: 'OpenAI', model: 'Codex (demo)' },
    { id: 'p', name: 'The architect', role: 'Planner', provider: 'Anthropic', model: 'Claude (demo)' },
    { id: 'b', name: 'Code builder', role: 'Builder', provider: 'OpenAI', model: 'Codex (demo)' },
    { id: 'r', name: 'A fresh pair of eyes', role: 'Code Reviewer', provider: 'Google', model: 'Gemini (demo)' },
  ], edges: [] };

  it('gives each role the tool that suits it: planning and reviews on Claude, building on Codex', () => {
    const { graph, changed } = autoTeam(demoGraph, [claude, codex]);
    const tool = (id) => graph.nodes.find((n) => n.id === id).agent.tool;
    expect([tool('m'), tool('p'), tool('b'), tool('r')]).toEqual(['claude', 'claude', 'codex', 'claude']);
    expect(graph.nodes.find((n) => n.id === 'b')).toMatchObject({ provider: 'Codex', model: 'GPT-6.1 Sol', agent: { model: 'gpt-6.1-sol', effort: null } });
    expect(changed.map((c) => c.id)).toEqual(['m', 'p', 'b', 'r']);
  });

  it('uses the one tool for everyone when only one is connected', () => {
    const { graph } = autoTeam(demoGraph, [codex]);
    expect(graph.nodes.every((n) => n.agent.tool === 'codex')).toBe(true);
  });

  it('gives the team Orqestra AI in the customer app, but never a per-use API connection on its own', () => {
    const builtIn = { provider: 'conn_orqestraai', name: 'Orqestra AI', installed: true, subscription: true, signedIn: true, billing: 'orqestra', models: [{ id: 'claude-x', label: 'claude-x', efforts: [], isDefault: true }], connection: { id: 'conn_orqestraai', vendor: 'orqestra', method: 'orqestra-ai', roles: ['chat'] } };
    const own = { provider: 'conn_abcdefghij', name: 'My OpenAI', installed: true, subscription: true, signedIn: true, billing: 'api', models: [{ id: 'gpt-x', label: 'gpt-x', efforts: [], isDefault: true }] };
    const { graph } = autoTeam(demoGraph, [own, builtIn]);
    expect(graph.nodes.every((n) => n.agent.tool === 'conn_orqestraai' && n.agent.model === 'claude-x')).toBe(true);
    expect(autoTeam(demoGraph, [own]).changed).toEqual([]);
    // Subscription tools still come first where they exist (Orqestra Dev).
    expect(autoTeam(demoGraph, [builtIn, codex]).graph.nodes.find((n) => n.id === 'b').agent.tool).toBe('codex');
    // ...also when Orqestra AI is listed first: it is never ranked ahead of a subscription tool.
    expect(autoTeam(demoGraph, [builtIn, claude]).graph.nodes.find((n) => n.id === 'b').agent.tool).toBe('claude');
  });

  it('keeps agents the user already set, and does nothing without a connected tool', () => {
    const custom = { ...demoGraph, nodes: demoGraph.nodes.map((n) => (n.id === 'b' ? { ...n, provider: 'Claude Code', model: 'Opus', agent: { tool: 'claude', model: 'opus', effort: null } } : n)) };
    const { graph, changed } = autoTeam(custom, [claude, codex]);
    expect(graph.nodes.find((n) => n.id === 'b').agent).toEqual({ tool: 'claude', model: 'opus', effort: null });
    expect(changed.map((c) => c.id)).not.toContain('b');
    expect(autoTeam(demoGraph, [])).toEqual({ graph: demoGraph, changed: [] });
  });

  it('asks for setup only when tools are connected and no agent can work', () => {
    expect(teamNeedsSetup(demoGraph, [codex])).toBe(true);
    expect(teamNeedsSetup(demoGraph, [])).toBe(false);
    expect(teamNeedsSetup(autoTeam(demoGraph, [codex]).graph, [codex])).toBe(false);
  });
});

import { parsePlanRequest, plannerOf, replanMessage } from './live-chat.mjs';

describe('the Planner and re-planning', () => {
  it('reads the brief for the Planner and hides it while it is written', () => {
    expect(parsePlanRequest('Jag ber planeraren.\n<orqestra-plan-request>\n{"brief": "En träningslogg"}\n</orqestra-plan-request>')).toEqual({ body: 'Jag ber planeraren.', brief: 'En träningslogg' });
    expect(parsePlanRequest('<orqestra-plan-request>{"brief": ""}</orqestra-plan-request>').brief).toBeNull();
    expect(parsePlanRequest('<orqestra-plan-request>nope</orqestra-plan-request>').brief).toBeNull();
    expect(visibleText('Jag ber planeraren. <orqestra-plan-req')).toBe('Jag ber planeraren. ');
    expect(visibleText('Jag ber planeraren. <orqestra-plan-request>{"br')).toBe('Jag ber planeraren.');
  });

  it('picks the highest priority working Planner', () => {
    const graph = { nodes: [
      { id: 'p2', name: 'Second', role: 'Planner', priority: 2, agent: { tool: 'codex', model: 'x' } },
      { id: 'p1', name: 'First', role: 'Planner', priority: 1, agent: { tool: 'claude', model: 'opus' } },
      { id: 'p0', name: 'Demo', role: 'Planner', priority: 0 },
    ] };
    expect(plannerOf(graph).id).toBe('p1');
    expect(plannerOf({ nodes: [{ id: 'p0', role: 'Planner', priority: 1 }] })).toBeNull();
  });

  it('describes a failed run so the Manager can plan what is left', () => {
    const text = replanMessage({ goal: 'Log', summary: '1 of 2 tasks finished.', files: [{ path: 'index.html' }], tasks: [
      { title: 'Page', role: 'Builder', status: 'done', note: 'Approved', files: [{ path: 'index.html' }] },
      { title: 'Script', role: 'Builder', status: 'failed', note: 'Not approved', review: { approved: false, problems: ['Saving does not work'] }, files: [] },
    ] });
    expect(text).toContain('did not finish. 1 of 2 tasks finished.');
    expect(text).toContain('- Script (Builder): failed — Not approved; review: Saving does not work');
    expect(text).toContain('Files already in the project folder: index.html.');
    expect(text).toContain('handoff references as {"file": "<path>", "full": true}');
    // A run that wrote nothing still names what earlier runs wrote (the padel re-plan said "none").
    const later = replanMessage({ goal: 'Log', summary: '', files: [], tasks: [{ title: 'Page', role: 'Builder', status: 'failed', files: [] }] }, ['padel/app/main.py', 'README.md']);
    expect(later).toContain('Files already in the project folder: padel/app/main.py, README.md.');
  });

  it('gives the Manager what an unfinished task had done, and the product brief to keep', () => {
    const brief = { summary: 'Not finished (Codex reached its usage limit). Done so far: Delivered race.js.', decisions: ['Fixed 60 Hz physics'], findings: [{ id: 't2.open1', title: 'Collisions are ignored' }], evidence: ['race.js'], unresolved: ['HUD lap counter'], given: false };
    const text = replanMessage({ goal: 'Racer', status: 'paused', summary: '', files: [{ path: 'race.js' }], plan: { goal: 'Racer', brief: { vision: 'A fast arcade racer.', quality: ['Cars grip the road'], notAsked: ['Online play'] } }, tasks: [
      { title: 'Race flow', role: 'Builder', status: 'blocked', note: 'Codex reached its usage limit.', brief, files: [] },
    ] });
    expect(text).toContain('- Race flow (Builder): blocked — Codex reached its usage limit.; Not finished (Codex reached its usage limit). Done so far: Delivered race.js.; decisions: Fixed 60 Hz physics; still to fix: Collisions are ignored; unresolved: HUD lap counter');
    expect(text).toContain('Product brief of this work (keep it as the new plan\'s "brief"): A fast arcade racer. | quality: Cars grip the road | not asked for: Online play');
  });

  it('asks for the files that never reached the folder, and does not count them as there', () => {
    const run = { goal: 'Log', status: 'done', summary: '', files: [{ path: 'index.html' }, { path: 'app.js' }], tasks: [{ title: 'Page', role: 'Builder', status: 'done', files: [] }] };
    const text = replanMessage(run, [], [{ path: 'app.js', why: 'No reviewer approved it.', needsTeam: true }]);
    expect(text).toContain('finished, but not every file is in my folder yet.');
    expect(text).toContain('Files already in the project folder: index.html.');
    expect(text).toContain('- app.js: No reviewer approved it.');
  });
});

import { madeByLine, placeProducts, previewUrl, productLinks } from './live-chat.mjs';

describe('products in the tree', () => {
  const graph = { nodes: [{ id: 'm', x: 300, y: 0 }, { id: 'b', x: 100, y: 230 }, { id: 'r', x: 500, y: 230 }, { id: 'p', x: 300, y: 230 }] };
  const run = (status, tasks) => ({ kind: 'team', run: { status, tasks } });
  const web = { id: 'web', folder: 'web', entry: 'web/index.html', name: 'Web', files: ['web/index.html', 'web/app.js'] };
  const root = { id: 'root', folder: '', entry: 'index.html', name: 'Site', files: ['index.html'] };

  it('links a product to the agents that wrote or reviewed its files', () => {
    const messages = [
      run('done', [{ deliverables: ['web/index.html'], agentId: 'b', review: { reviewerId: 'r' }, status: 'done' }, { deliverables: ['notes.md'], agentId: 'p', status: 'done' }]),
      run('running', [{ deliverables: ['web/new.css'], plannedAgentId: 'p', status: 'working' }]),
      { kind: 'user', text: 'hi' },
    ];
    expect(productLinks(web, messages, graph)).toEqual({ agents: ['b', 'r', 'p'], building: true, builders: ['b', 'p'], reviewers: ['r'], gone: [] });
    expect(productLinks(root, messages, graph)).toEqual({ agents: [], building: false, builders: [], reviewers: [], gone: [] });
  });

  it('ignores agents that are no longer in the tree and finished runs', () => {
    expect(productLinks(web, [run('running', [{ deliverables: ['web/app.js'], agentId: 'gone', status: 'done' }])], graph)).toEqual({ agents: [], building: false, builders: [], reviewers: [], gone: [] });
  });

  it('says who built a product and who only checked it', () => {
    const names = { b: 'Page builder', r: 'Fresh eyes', p: 'Stylist' };
    const nameOf = (id) => names[id];
    const messages = [
      run('done', [
        { deliverables: ['web/index.html'], agentId: 'b', review: { reviewerId: 'r' }, status: 'done' },
        // A part that failed before it wrote anything built nothing.
        { deliverables: ['web/extra.js'], agentId: 'p', status: 'failed' },
        // Taken out of the tree by a later plan: keeps the name the plan gave it.
        { deliverables: ['web/app.js'], plannedAgentId: 'old', plannedAgentName: 'Script writer', status: 'done' },
      ]),
    ];
    const links = productLinks(web, messages, graph);
    expect(links).toMatchObject({ builders: ['b'], reviewers: ['r'], gone: ['Script writer'] });
    expect(madeByLine({ ...web, ...links }, nameOf)).toBe('Built by Page builder, Script writer · checked by Fresh eyes');
    // Someone who checked one part and built another is named once, as a builder.
    const both = productLinks(web, [run('done', [{ deliverables: ['web/index.html'], agentId: 'b', review: { reviewerId: 'r' }, status: 'done' }, { deliverables: ['web/app.js'], agentId: 'r', files: [{ path: 'web/app.js' }], status: 'blocked' }])], graph);
    expect(madeByLine({ ...web, ...both }, nameOf)).toBe('Built by Page builder, Fresh eyes');
    expect(madeByLine({ ...web, ...productLinks(web, [], graph) }, nameOf)).toBe(null);
    // An older product without builders names all its agents, as before.
    expect(madeByLine({ ...web, agents: ['b', 'r'] }, nameOf, 'Written')).toBe('Written by Page builder, Fresh eyes');
  });

  it('places a product under its agents, and never on top of another node', () => {
    const messages = [run('done', [{ deliverables: ['web/index.html'], agentId: 'b', status: 'done' }])];
    const [a, b] = placeProducts([web, { ...web, id: 'web2' }], messages, graph);
    expect(a).toMatchObject({ id: 'web', x: 100, y: 445, agents: ['b'], building: false });
    expect(b.y).toBe(445);
    expect(b.x).toBeGreaterThanOrEqual(100 + 224);
    const [alone] = placeProducts([root], [], graph);
    expect(alone.y).toBe(445);
    expect(placeProducts([], [], graph)).toEqual([]);
  });

  it('places a product under the lowest of its agents', () => {
    const tree = { nodes: [{ id: 'm', x: 300, y: 0 }, { id: 'b', x: 100, y: 230 }, { id: 'r', x: 300, y: 460 }] };
    const messages = [run('done', [{ deliverables: ['web/index.html'], agentId: 'b', review: { reviewerId: 'r' }, status: 'done' }])];
    expect(placeProducts([web], messages, tree)[0]).toMatchObject({ x: 300, y: 460 + 159 + 56 });
  });

  it('builds the preview address with the entry page and a version', () => {
    expect(previewUrl('pabc', web, 3)).toBe('orqestra-preview://pabc/web/index.html?v=3');
    expect(previewUrl('pabc', { ...root, entry: 'my page.html' })).toBe('orqestra-preview://pabc/my%20page.html?v=0');
    expect(previewUrl(null, web)).toBeNull();
  });
});

describe('plans with handoffs', () => {
  it('keeps the handoff fields and project rules for the main process to validate', () => {
    const handoff = { deliverable: 'A page', decisions: ['Use localStorage'], rules: [], findings: [], references: [{ file: 'notes.md', why: 'list', full: true }], acceptance: ['Sets show'], verify: 'Read it' };
    const raw = `Plan.\n<orqestra-plan>${JSON.stringify({ goal: 'g', rules: ['Swedish text'], tasks: [{ id: 't1', title: 'T', role: 'Builder', goal: 'Do', dependsOn: [], deliverables: ['index.html'], handoff }] })}</orqestra-plan>`;
    const { plan } = parsePlan(raw);
    expect(plan.rules).toEqual(['Swedish text']);
    expect(plan.tasks[0].handoff).toEqual(handoff);
    // Older plans still parse without handoffs or declared products.
    const old = parsePlan(`x\n<orqestra-plan>{"goal":"g","tasks":[{"id":"t1","title":"T","role":"Builder","goal":"Do","dependsOn":[],"deliverables":["a.txt"]}]}</orqestra-plan>`).plan;
    expect(old).toEqual({ goal: 'g', products: [], tasks: [{ id: 't1', title: 'T', role: 'Builder', goal: 'Do', dependsOn: [], deliverables: ['a.txt'] }] });
  });
});

describe('return briefs in the window', () => {
  it('keeps each task brief and gives the Manager a short account of it in the next turn', async () => {
    const { teamRunText, historyFor } = await import('./live-chat.mjs');
    let run = newTeamRun('run-1', { goal: 'Log', tasks: [{ id: 'b1', title: 'Build', role: 'Builder', deliverables: ['index.html'] }] });
    run = applyTeamEvent(run, { type: 'task', taskId: 'b1', status: 'waiting_context', agentId: 'bu', attempt: 0, note: 'Waiting for context: r1.f3' });
    expect(nodeStates(run)).toEqual({ bu: 'working' });
    run = applyTeamEvent(run, { type: 'brief', taskId: 'b1', brief: { taskId: 'b1', summary: 'Built the page.', decisions: ['No frameworks'], findings: [], evidence: ['index.html'], verified: [{ text: 'Delivered index.html', source: 'runner' }, { text: 'All tests passed', source: 'agent-reported' }], unresolved: ['Pounds?'], given: true } });
    run = applyTeamEvent(run, { type: 'run-finished', status: 'done', summary: '1 of 1 tasks finished.', files: [{ path: 'index.html', bytes: 9 }], calls: 2, usage: null });
    const text = teamRunText(run);
    expect(text).toContain('- b1 Build (Builder, waiting_context): Built the page.');
    expect(text).toContain('Verified: Delivered index.html [checked by the app]; All tests passed [agent-reported]');
    expect(text).toContain('Unresolved: Pounds?');
    expect(historyFor([{ id: 'x', kind: 'team', run }])[0].text).toBe(text);
  });
});

describe('usage in the run details', () => {
  it('shows planning and each agent, marks missing usage Unavailable and totals Partial', async () => {
    const { runUsage, planningUsage } = await import('./live-chat.mjs');
    const entry = (seq, agentId, kind, inputTokens, outputTokens, cachedInputTokens = 0) => ({ seq, taskId: 't1', agentId, agentName: agentId === 'bu' ? 'Bob' : 'Vera', role: agentId === 'bu' ? 'Builder' : 'Code Reviewer', tool: 'x', model: null, kind, attempt: 1, outcome: 'completed', inputTokens, cachedInputTokens, outputTokens });
    let run = newTeamRun('r', { goal: 'g', tasks: [{ id: 't1', title: 'T', role: 'Builder', deliverables: ['a'] }] }, 1000, null, planningUsage({ providerName: 'Claude Code', usage: { inputTokens: 5000, cachedInputTokens: 4000, outputTokens: 300 } }));
    run = applyTeamEvent(run, { type: 'usage', entry: entry(1, 'bu', 'worker', 1000, 50, 600) });
    run = applyTeamEvent(run, { type: 'usage', entry: entry(1, 'bu', 'worker', 1000, 50, 600) }); // the same request again
    run = applyTeamEvent(run, { type: 'usage', entry: entry(2, 'rv', 'review', null, null) });
    run = applyTeamEvent(run, { type: 'run-finished', status: 'done', summary: 's', files: [], calls: 2, usage: { inputTokens: 1000, outputTokens: 50 }, totals: { retries: 0, contextRequests: 0 } });
    const u = runUsage(run);
    expect(u.calls).toBe(3);
    expect(u.rows).toEqual([
      { label: 'Planning · Claude Code (Manager)', calls: 1, text: '5,000 in (4,000 cached) · 300 out' },
      { label: 'Bob (Builder)', calls: 1, kinds: '1 work', text: '1,000 in (600 cached) · 50 out' },
      { label: 'Vera (Code Reviewer)', calls: 1, kinds: '1 review', text: 'Unavailable' },
    ]);
    expect(u.total).toBe('6,000 in (4,600 cached) · 350 out · Partial');
    expect(planningUsage({ planning: { status: 'done', plannerName: 'Pia', usage: null } })).toEqual({ by: 'Planner', name: 'Pia', usage: null, tool: null, model: null, effort: null, elapsedMs: null });
    // The Planner's model, level and time come along, for the run's details.
    expect(planningUsage({ planning: { status: 'done', plannerName: 'Pia', usage: null, tool: 'conn_orqestraai', model: 'claude-sonnet-5-5', effort: 'high', elapsedMs: 4100 } })).toMatchObject({ tool: 'conn_orqestraai', model: 'claude-sonnet-5-5', effort: 'high', elapsedMs: 4100 });
  });
});

import { addProblem, fixMessage, MAX_PROBLEMS, problemLine, problemsFor, readProblem } from './live-chat.mjs';

describe('preview problems', () => {
  const web = { id: 'web', folder: 'web', entry: 'web/index.html', name: 'Web', files: ['web/index.html', 'web/app.js'] };
  const root = { id: 'root', folder: '', entry: 'index.html', name: 'Site', files: ['index.html'] };
  const err = readProblem({ projectId: 'p1', kind: 'error', message: 'Uncaught ReferenceError: x is not defined', page: 'web/index.html', source: 'web/app.js', line: 4 });

  it('reads only well-formed problems', () => {
    expect(err).toEqual({ kind: 'error', message: 'Uncaught ReferenceError: x is not defined', page: 'web/index.html', source: 'web/app.js', line: 4 });
    expect(readProblem({ kind: 'evil', message: 'x' })).toBeNull();
    expect(readProblem({ kind: 'error', message: '  ' })).toBeNull();
    expect(readProblem(null)).toBeNull();
    expect(readProblem({ kind: 'missing', message: 'm', line: -2, page: 5 })).toEqual({ kind: 'missing', message: 'm', page: null, source: null, line: null });
  });

  it('keeps each problem once and only the latest ones', () => {
    let list = addProblem([], err);
    expect(addProblem(list, { ...err })).toBe(list);
    for (let i = 0; i < 30; i++) list = addProblem(list, { ...err, message: `m${i}` });
    expect(list).toHaveLength(MAX_PROBLEMS);
    expect(list.at(-1).message).toBe('m29');
    expect(addProblem(list, null)).toBe(list);
  });

  it('finds the problems of a product by its page or file', () => {
    const missing = { kind: 'missing', message: 'gone', page: null, source: 'web/style.css', line: null };
    const other = { ...err, page: 'landing/index.html', source: 'landing/a.js' };
    expect(problemsFor(web, [err, missing, other])).toEqual([err, missing]);
    expect(problemsFor(root, [err, other])).toHaveLength(2);
    expect(problemsFor(null, [err])).toEqual([]);
  });

  it('writes a fix request for the Manager', () => {
    expect(problemLine(err)).toBe('Script error: Uncaught ReferenceError: x is not defined (web/app.js, line 4)');
    const text = fixMessage(web, [err]);
    expect(text).toContain('The preview of "Web" (web/index.html) shows this problem:');
    expect(text).toContain('- Script error: Uncaught ReferenceError');
    expect(text).toContain('Files of this product: web/index.html, web/app.js.');
  });

  it('places a product where the user moved it', () => {
    const [p] = placeProducts([web], [], { nodes: [{ id: 'm', x: 0, y: 0 }] }, { web: { x: 900, y: 40 } });
    expect(p).toMatchObject({ x: 900, y: 40 });
  });
});

import { mergeProducts, planProducts } from './live-chat.mjs';

describe('products named in the plan', () => {
  const planText = (extra) => `Plan.\n<orqestra-plan>\n${JSON.stringify({ goal: 'Log', tasks: [{ id: 't1', title: 'Page', role: 'Builder', goal: 'Write it', deliverables: ['web/index.html'], product: 'Log' }], ...extra })}\n</orqestra-plan>`;

  it('reads products and the product of each task', () => {
    const { plan } = parsePlan(planText({ products: [{ id: 'Log', name: 'Workout log', folder: 'web/' }, { id: 'bad id', name: 'x' }, { id: 'n', name: '' }] }));
    expect(plan.products).toEqual([{ id: 'log', name: 'Workout log', folder: 'web' }]);
    expect(plan.tasks[0].product).toBe('log');
    expect(parsePlan(planText({})).plan.products).toEqual([]);
    expect(planProducts('x')).toEqual([]);
  });

  it('keeps them on the run', () => {
    const { plan } = parsePlan(planText({ products: [{ id: 'log', name: 'Workout log', folder: 'web' }] }));
    const run = newTeamRun('r1', plan);
    expect(run.products).toEqual([{ id: 'log', name: 'Workout log', folder: 'web' }]);
    expect(run.tasks[0].product).toBe('log');
  });

  const graph = { nodes: [{ id: 'm', x: 300, y: 0 }, { id: 'b', x: 100, y: 230 }] };
  const team = (status, products, tasks) => ({ kind: 'team', run: { status, products, tasks } });

  it('shows a planned product before it has files, linked to the agent building it', () => {
    const messages = [team('running', [{ id: 'log', name: 'Workout log', folder: 'web' }], [{ deliverables: ['web/index.html'], product: 'log', plannedAgentId: 'b', status: 'working' }])];
    const [p] = mergeProducts([], messages);
    expect(p).toMatchObject({ id: 'web', folder: 'web', entry: 'web/index.html', name: 'Workout log', files: [], planned: true, plannedIds: ['log'] });
    expect(productLinks(p, messages, graph)).toEqual({ agents: ['b'], building: true, builders: ['b'], reviewers: [], gone: [] });
  });

  it('gives a found product the name from the plan, and keeps its id', () => {
    const found = [{ id: 'web', folder: 'web', entry: 'web/index.html', name: 'Page title', files: ['web/index.html'], updatedAt: 5 }];
    const messages = [team('done', [{ id: 'log', name: 'Workout log', folder: 'web' }], [{ deliverables: ['web/x.js'], product: 'log', agentId: 'b', status: 'done' }])];
    const [p, ...rest] = mergeProducts(found, messages);
    expect(rest).toEqual([]);
    expect(p).toMatchObject({ id: 'web', name: 'Workout log', files: ['web/index.html'], plannedIds: ['log'] });
    expect(p.planned).toBeUndefined();
  });

  it('forgets planned products of earlier runs that never got files', () => {
    const messages = [team('failed', [{ id: 'old', name: 'Old', folder: 'old' }], []), team('running', [{ id: 'new', name: 'New', folder: 'new' }], [])];
    expect(mergeProducts([], messages).map((p) => p.id)).toEqual(['new']);
    expect(mergeProducts([], [])).toEqual([]);
  });
});

import { answersFor } from './live-chat.mjs';

describe('a form of questions', () => {
  const q = (question, recommended = 0) => ({ question, options: [{ label: 'A', description: 'first' }, { label: 'B' }], recommended });
  const block = (value) => `Några frågor först.\n<orqestra-question>\n${JSON.stringify(value)}\n</orqestra-question>`;

  it('reads up to four questions', () => {
    const { body, question, questions } = parseQuestion(block({ questions: [q('Vem?'), q('Hur?', 1)] }));
    expect(body).toBe('Några frågor först.');
    expect(questions.map((x) => x.question)).toEqual(['Vem?', 'Hur?']);
    expect(question.question).toBe('Vem?');
    expect(questions[1].recommended).toBe(1);
  });

  it('refuses a form with a broken question or too many', () => {
    expect(parseQuestion(block({ questions: [q('Vem?'), { question: 'x', options: [] }] })).question).toBeNull();
    expect(parseQuestion(block({ questions: [q('1'), q('2'), q('3'), q('4'), q('5')] })).question).toBeNull();
    expect(parseQuestion(block({ questions: [] })).question).toBeNull();
  });

  it('still reads one question', () => {
    expect(parseQuestion(block(q('Vem?'))).questions).toHaveLength(1);
  });

  it('writes the answers as one message', () => {
    const questions = [q('Vem?'), q('Hur?')];
    expect(answersFor(questions, [{ kind: 'option', index: 0 }, { kind: 'own', text: 'Snabbt' }])).toBe('1. Vem?\n   A (first)\n2. Hur?\n   Snabbt');
    expect(answersFor(questions, [{ kind: 'skip' }, { kind: 'option', index: 1 }])).toBe('1. Vem?\n   You decide.\n2. Hur?\n   B');
    expect(answersFor(questions, [{ kind: 'skip' }, { kind: 'skip' }])).toMatch(/^I skip these questions/);
    expect(answersFor([questions[0]], [{ kind: 'option', index: 1 }])).toBe('B');
  });
});

import { editMessage, pickedLabel, readPicked } from './live-chat.mjs';

describe('selecting a part of the preview', () => {
  const picked = readPicked({ type: 'orqestra-picked', tag: 'H1', path: 'body > h1', text: '  Träningslogg\n idag ', html: '<h1>Träningslogg</h1>' });
  it('reads what the page says was clicked, cut short', () => {
    expect(picked).toEqual({ tag: 'h1', path: 'body > h1', text: 'Träningslogg idag', html: '<h1>Träningslogg</h1>' });
    expect(readPicked({ type: 'other', tag: 'h1' })).toBeNull();
    expect(readPicked({ type: 'orqestra-picked', tag: '<script>' })).toBeNull();
    expect(readPicked(null)).toBeNull();
    expect(readPicked({ type: 'orqestra-picked', tag: 'p', text: 'x'.repeat(500), html: 'y'.repeat(900) })).toMatchObject({ text: 'x'.repeat(200), html: 'y'.repeat(600) });
  });
  it('labels it and writes the change request for the Manager', () => {
    expect(pickedLabel(picked)).toBe('<h1> “Träningslogg idag”');
    const text = editMessage({ name: 'Logg', entry: 'web/index.html', files: ['web/index.html'] }, picked, ' Gör rubriken större ');
    expect(text).toContain('Change one part of "Logg" (web/index.html).');
    expect(text).toContain('the <h1> element at body > h1, with the text "Träningslogg idag".');
    expect(text).toContain('What I want: Gör rubriken större');
  });
});

import { elapsed, logLine, usageRows } from './live-chat.mjs';

describe('the team activity log', () => {
  const plan = { goal: 'Logg', tasks: [{ id: 't1', title: 'Bygg sidan', role: 'Builder', goal: 'g', dependsOn: [], deliverables: ['index.html'] }] };
  const names = { b: 'Code builder', r: 'A fresh pair of eyes' };
  const nameOf = (id) => names[id] || 'someone';
  it('records each step with its time and writes it as a line', () => {
    let run = newTeamRun('r1', plan, 1000);
    run = applyTeamEvent(run, { type: 'run-started', tasks: [{ id: 't1', agentId: 'b' }] }, 1000);
    run = applyTeamEvent(run, { type: 'task', taskId: 't1', status: 'waiting', agentId: null, attempt: 0 }, 1100);
    run = applyTeamEvent(run, { type: 'task', taskId: 't1', status: 'working', agentId: 'b', attempt: 1 }, 1200);
    run = applyTeamEvent(run, { type: 'files', taskId: 't1', files: [{ path: 'index.html', bytes: 2150 }] }, 5000);
    run = applyTeamEvent(run, { type: 'task', taskId: 't1', status: 'reviewing', agentId: 'r', attempt: 1 }, 5100);
    run = applyTeamEvent(run, { type: 'review', taskId: 't1', reviewerId: 'r', approved: false, problems: ['No title'] }, 9000);
    run = applyTeamEvent(run, { type: 'task', taskId: 't1', status: 'working', agentId: 'b', attempt: 2, note: 'Fixing: No title' }, 9100);
    run = applyTeamEvent(run, { type: 'run-finished', status: 'done', summary: 'ok', files: [], calls: 4, usage: null }, 20000);
    expect(run.startedAt).toBe(1000);
    expect(run.endedAt).toBe(20000);
    expect(run.log.map((e) => e.at)).toEqual([1000, 1100, 1200, 5000, 5100, 9000, 9100, 20000]);
    expect(run.log.map((e) => logLine(e, run, nameOf)).filter(Boolean).map((l) => l.text)).toEqual([
      'The team started 1 task',
      'Code builder started “Bygg sidan”',
      'Code builder wrote index.html (2.1 kB)',
      'A fresh pair of eyes is reviewing “Bygg sidan”',
      'A fresh pair of eyes asked for changes to “Bygg sidan”: No title',
      'Code builder tries “Bygg sidan” again (attempt 2) — Fixing: No title',
      'The team finished',
    ]);
  });
  it('keeps the log short', () => {
    let run = newTeamRun('r1', plan, 0);
    for (let i = 0; i < 250; i++) run = applyTeamEvent(run, { type: 'task', taskId: 't1', status: 'working', agentId: 'b', attempt: 1 }, i);
    expect(run.log).toHaveLength(200);
    expect(run.log[0].at).toBe(50);
  });
  it('writes how long something took', () => {
    expect([elapsed(4200), elapsed(65_000), elapsed(3_725_000), elapsed(-5)]).toEqual(['4s', '1m 05s', '1h 02m', '0s']);
  });
});

describe('usage left', () => {
  it('shows what is left of each window, the 5 hours first, for subscribed tools only', () => {
    const now = 1_000_000_000_000;
    const rows = usageRows([
      { provider: 'claude', name: 'Claude Code', installed: true, signedIn: true, subscription: true, limitsAt: now - 60_000, limits: [{ label: '7-day limit', usedPercent: 40, windowMinutes: 10080 }, { label: '5-hour limit', usedPercent: 31.4, windowMinutes: 300, resetsAt: now / 1000 + 3600 }] },
      { provider: 'codex', name: 'Codex', installed: true, signedIn: true, subscription: true, limits: [{ label: '5-hour limit', usedPercent: 120, windowMinutes: 300, resetsAt: 5 }] },
      { provider: 'gemini', name: 'Gemini', installed: true, signedIn: true, subscription: true, limits: [{ label: '5-hour limit', usedPercent: 120, windowMinutes: 300 }] },
      { provider: 'claude', name: 'x', installed: true, signedIn: false, subscription: false, limits: [] },
    ], now);
    expect(rows).toEqual([
      { provider: 'claude', name: 'Claude', at: now - 60_000, windows: [{ name: '5 hours', left: 69, resets: now + 3_600_000 }, { name: 'Week', left: 60, resets: null }] },
      // Its reset time has passed: the window started over, so all of it is left.
      { provider: 'codex', name: 'ChatGPT', at: null, windows: [{ name: '5 hours', left: 100, resets: null }] },
      { provider: 'gemini', name: 'Gemini', at: null, windows: [{ name: '5 hours', left: 0, resets: null }] },
    ]);
  });
});

import { addOutput, agentWork, MAX_OUTPUTS, textParts } from './live-chat.mjs';

describe("an agent's work", () => {
  const plan = { goal: 'Logg', tasks: [{ id: 't1', title: 'Bygg sidan', role: 'Builder', goal: 'g', dependsOn: [], deliverables: ['index.html'] }] };
  it('keeps what an agent writes, live and when done, without filling the activity log', () => {
    let run = newTeamRun('r1', plan, 0);
    run = applyTeamEvent(run, { type: 'task', taskId: 't1', status: 'working', agentId: 'b', attempt: 1 }, 1);
    run = applyTeamEvent(run, { type: 'output', taskId: 't1', agentId: 'b', kind: 'work', attempt: 1, text: 'Jag bygger', done: false }, 2);
    let work = agentWork([{ kind: 'team', run }], 'b');
    expect(work.live).toMatchObject({ text: 'Jag bygger', taskTitle: 'Bygg sidan', startedAt: 2 });
    run = applyTeamEvent(run, { type: 'output', taskId: 't1', agentId: 'b', kind: 'work', attempt: 1, text: 'Jag byggde sidan.', done: true }, 5);
    run = applyTeamEvent(run, { type: 'files', taskId: 't1', files: [{ path: 'index.html', bytes: 9 }] }, 6);
    run = applyTeamEvent(run, { type: 'output', taskId: 't1', agentId: 'r', kind: 'review', attempt: 1, text: 'x', done: true, failed: 'Overloaded' }, 7);
    expect(run.outputs).toHaveLength(2);
    expect(run.log.some((e) => e.type === 'output')).toBe(false);
    work = agentWork([{ kind: 'team', run }], 'b');
    expect(work.live).toBeNull();
    expect(work.history).toMatchObject([{ text: 'Jag byggde sidan.', done: true, startedAt: 2, at: 5 }]);
    expect(work.files).toEqual([{ path: 'index.html', bytes: 9 }]);
    expect(agentWork([{ kind: 'team', run }], 'r').history[0]).toMatchObject({ kind: 'review', failed: 'Overloaded' });
    expect(agentWork([], 'b')).toEqual({ live: null, history: [], files: [] });
  });
  it('keeps a bounded number of answers, dropping the oldest finished ones', () => {
    let list = [];
    for (let i = 0; i < 20; i++) list = addOutput(list, { taskId: `t${i}`, agentId: 'b', kind: 'work', attempt: 1, text: 'x'.repeat(9000), done: true }, i);
    expect(list).toHaveLength(MAX_OUTPUTS);
    expect(list[0].taskId).toBe('t4');
    expect(list[0].text).toHaveLength(6000);
  });
  it('marks unfinished writing as stopped when the app closed', () => {
    let run = newTeamRun('r1', plan, 0);
    run = applyTeamEvent(run, { type: 'output', taskId: 't1', agentId: 'b', kind: 'work', attempt: 1, text: 'hal', done: false }, 1);
    expect(settleTeamRun(run).outputs[0]).toMatchObject({ done: true, failed: 'The app closed while this agent was writing.' });
  });
  it('splits an answer into text, files and a verdict, also mid-file', () => {
    expect(textParts('Klart.\n<orqestra-file path="index.html">\n<h1>a</h1>\n<p>b</p>\n</orqestra-file>\nSlut.')).toEqual([
      { type: 'text', text: 'Klart.' }, { type: 'file', path: 'index.html', lines: 2, done: true }, { type: 'text', text: 'Slut.' }]);
    expect(textParts('Bygger\n<orqestra-file path="a.js">\nconst x')).toEqual([{ type: 'text', text: 'Bygger' }, { type: 'file', path: 'a.js', lines: 1, done: false }]);
    expect(textParts('Bra.\n<orqestra-review>{"approved": false, "problems": ["Ingen rubrik"]}</orqestra-review>')).toEqual([
      { type: 'text', text: 'Bra.' }, { type: 'review', approved: false, problems: ['Ingen rubrik'] }]);
    expect(textParts('')).toEqual([]);
  });
});

import { directPlanFor, directReply } from './live-chat.mjs';

describe('asking one agent directly', () => {
  it('makes the same one-task plan as the main process, and finds the reply', () => {
    const plan = directPlanFor('  Gör   rubriken större ', { id: 'b', role: 'Builder' });
    expect(plan).toEqual({ goal: 'Gör rubriken större', products: [], tasks: [{ id: 't1', title: 'Gör rubriken större', role: 'Builder', goal: 'Gör   rubriken större', dependsOn: [], deliverables: [], open: true, agentId: 'b' }] });
    let run = newTeamRun('d1', plan, 0, { agentId: 'b', name: 'Code builder' });
    expect(directReply(run)).toBeNull();
    run = applyTeamEvent(run, { type: 'output', taskId: 't1', agentId: 'b', kind: 'work', attempt: 1, text: 'Klart, större nu.', done: true }, 1);
    expect(directReply(run)).toBe('Klart, större nu.');
    expect(directReply(newTeamRun('x', plan, 0))).toBeNull();
  });
});

describe('the Manager sees direct requests for what they are', () => {
  it('marks them in its history', () => {
    const run = { status: 'done', summary: 'Klart.', files: [{ path: 'index.html' }], direct: { agentId: 'b', name: 'Code builder' } };
    expect(historyFor([{ kind: 'user', text: 'Gör rubriken större', to: 'Code builder' }, { kind: 'team', run }])).toEqual([
      { role: 'user', text: '(To Code builder, not to you) Gör rubriken större' },
      { role: 'assistant', text: 'Code builder (asked directly) (done): Klart. Files: index.html.' },
    ]);
  });
});

import { quickFixMessage } from './live-chat.mjs';

describe('quick fixes', () => {
  it('are only for a new message the person typed, without files or access asked for', () => {
    expect(quickFixMessage()).toBe(true);
    for (const opts of [{ quickChecked: true }, { team: true }, { chain: { id: 'c' } }, { auto: 'decision' }, { requirements: ['r'] }, { permissionChecked: true }, { approvedAccess: { commands: true } }, { target: { provider: 'codex', model: 'auto', effort: null } }]) {
      expect(quickFixMessage(opts, []), JSON.stringify(opts)).toBe(false);
    }
    expect(quickFixMessage({}, [{ id: 'a' }])).toBe(false);
  });

  it('tell the Manager that the work had no plan and no AI review', () => {
    const run = { status: 'done', summary: 'Klart.', files: [{ path: 'index.html' }], direct: { agentId: 'b', name: 'Sidbyggare', quick: true } };
    expect(historyFor([{ kind: 'user', text: 'Gör rubriken större', to: 'Sidbyggare' }, { kind: 'team', run }])[1]).toEqual({ role: 'assistant', text: 'Sidbyggare (quick fix, no plan or AI review) (done): Klart. Files: index.html.' });
  });
});

import { undoableRunId } from './live-chat.mjs';

describe('undo', () => {
  const team = (id, extra = {}) => ({ kind: 'team', run: { id, status: 'done', files: [], tasks: [{ files: [{ path: 'a', bytes: 1 }] }], ...extra } });
  it('offers undo only on the newest run that wrote files, then the one before', () => {
    expect(undoableRunId([team('r1'), team('r2'), team('r3', { tasks: [{ files: [] }] })])).toBe('r2');
    expect(undoableRunId([team('r1'), team('r2', { undone: { restored: ['a'], removed: [] } })])).toBe('r1');
    expect(undoableRunId([team('r1'), team('r2', { status: 'running' })])).toBeNull();
    expect(undoableRunId([{ kind: 'user', text: 'x' }])).toBeNull();
  });
  it('tells the Manager when changes were undone', () => {
    expect(historyFor([team('r1', { summary: 'Klart.', undone: { restored: [], removed: [] } })])[0].text).toContain('(done, then the user undid its changes)');
  });
});

import { mixTeam, planTools, usesOneTool } from './live-chat.mjs';

describe('Claude and ChatGPT work together', () => {
  const claude = { provider: 'claude', name: 'Claude Code', installed: true, signedIn: true, subscription: true, models: [{ id: 'opus', label: 'Opus', isDefault: true }] };
  const codex = { provider: 'codex', name: 'Codex', installed: true, signedIn: true, subscription: true, models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', isDefault: true }] };
  const on = (tool, model) => ({ agent: { tool, model, effort: null } });
  const allClaude = { nodes: [
    { id: 'm', name: 'Manager', role: 'Manager', priority: 1, ...on('claude', 'opus') },
    { id: 'p', name: 'Architect', role: 'Planner', priority: 1, ...on('claude', 'opus') },
    { id: 'b', name: 'Builder one', role: 'Builder', priority: 1, ...on('claude', 'opus') },
    { id: 'b2', name: 'Builder two', role: 'Builder', priority: 2, ...on('claude', 'opus') },
    { id: 'r', name: 'Eyes', role: 'Code Reviewer', priority: 1, ...on('claude', 'opus') },
  ], edges: [] };

  it('notices a team on one tool while both are connected, and moves the builders to Codex', () => {
    expect(usesOneTool(allClaude, [claude, codex])).toBe(true);
    expect(usesOneTool(allClaude, [claude])).toBe(false);
    const { graph, changed } = mixTeam(allClaude, [claude, codex]);
    // Two builders: one on each tool, so the Manager can choose per task.
    expect(changed.map((c) => c.id)).toEqual(['b']);
    expect(graph.nodes.map((n) => n.agent.tool)).toEqual(['claude', 'claude', 'codex', 'claude', 'claude']);
    expect(usesOneTool(graph, [claude, codex])).toBe(false);
    expect(mixTeam(allClaude, [claude]).changed).toEqual([]);
  });

  it('uses the agent the Manager named for a task, and says which tools the plan uses', () => {
    const graph = { nodes: [...allClaude.nodes.slice(0, 2), { ...allClaude.nodes[2], ...on('codex', 'gpt-6.2-sol') }, allClaude.nodes[3], allClaude.nodes[4]], edges: [] };
    const plan = { goal: 'g', tasks: [
      { id: 't1', title: 'Logic', role: 'Builder', goal: 'g', dependsOn: [], deliverables: ['a.js'], agent: 'builder ONE', why: 'Logic and data' },
      { id: 't2', title: 'Look', role: 'Builder', goal: 'g', dependsOn: [], deliverables: ['a.css'], agent: 'Builder two', why: 'Design' },
      { id: 't3', title: 'Other', role: 'Builder', goal: 'g', dependsOn: [], deliverables: ['b.js'], agent: 'Eyes' },
    ] };
    const a = planAssignments(plan, graph);
    expect(a.map((t) => [t.agent.id, t.chosen])).toEqual([['b', true], ['b2', true], ['b', false]]);
    expect(planTools(a)).toEqual(['ChatGPT', 'Claude']);
  });

  it('reads the chosen agent and why from the plan', () => {
    const text = `Plan.\n<orqestra-plan>\n${JSON.stringify({ goal: 'g', tasks: [{ id: 't1', title: 'T', role: 'Builder', goal: 'x', deliverables: ['a.js'], agent: 'Builder one', why: 'Fast at logic' }] })}\n</orqestra-plan>`;
    expect(parsePlan(text).plan.tasks[0]).toMatchObject({ agent: 'Builder one', why: 'Fast at logic' });
  });
});

describe('the model for each task', () => {
  it('shows the model the Manager chose when the agent can use it, else the agent\'s own', () => {
    const statuses = [{ provider: 'codex', models: [{ id: 'gpt-6.2-sol' }, { id: 'gpt-6.2-mini' }] }];
    const graph = { nodes: [{ id: 'b', name: 'B', role: 'Builder', priority: 1, agent: { tool: 'codex', model: 'gpt-6.2-sol', effort: null } }] };
    const plan = { goal: 'g', tasks: [
      { id: 't1', title: 'a', role: 'Builder', goal: 'g', dependsOn: [], deliverables: ['a'], model: 'gpt-6.2-mini' },
      { id: 't2', title: 'b', role: 'Builder', goal: 'g', dependsOn: [], deliverables: ['b'], model: 'opus' },
    ] };
    expect(planAssignments(plan, graph, statuses).map((t) => [t.runsOn, t.modelChosen])).toEqual([['gpt-6.2-mini', true], ['gpt-6.2-sol', false]]);
    expect(teamAgents(graph, statuses)[0].models).toEqual(['gpt-6.2-sol', 'gpt-6.2-mini']);
    expect(teamMembers(graph, statuses)[0]).toMatchObject({ tool: 'codex', models: ['gpt-6.2-sol', 'gpt-6.2-mini'] });
  });
});

import { addMemory, parseRemember } from './live-chat.mjs';

describe('project memory', () => {
  it('reads the facts the Manager saved and hides the tags', () => {
    expect(parseRemember('Klart!\n<orqestra-remember>Appen heter Lyftlogg.</orqestra-remember>\n<orqestra-remember>  Mörkt tema  </orqestra-remember>')).toEqual({ text: 'Klart!', facts: ['Appen heter Lyftlogg.', 'Mörkt tema'] });
    expect(parseRemember('Inget att spara.')).toEqual({ text: 'Inget att spara.', facts: [] });
    expect(visibleText('Svar <orqestra-reme')).toBe('Svar ');
  });
  it('keeps each fact once and the newest when full', () => {
    let m = addMemory([], ['A', 'B'], 1);
    m = addMemory(m, ['a', 'C'], 2);
    expect(m.map((x) => x.text)).toEqual(['A', 'B', 'C']);
    for (let i = 0; i < 50; i++) m = addMemory(m, [`F${i}`], 3 + i);
    expect(m).toHaveLength(40);
    expect(m.at(-1).text).toBe('F49');
  });
  it('does not repeat the tags to the Manager', () => {
    expect(historyFor([{ kind: 'assistant', status: 'done', text: 'Ok.\n<orqestra-remember>X</orqestra-remember>' }])[0].text).toBe('Ok.');
  });
});

import { onlyManager, starterTeam } from './live-chat.mjs';

describe('a starting team for a project with only its Manager', () => {
  const claude = { provider: 'claude', name: 'Claude Code', installed: true, signedIn: true, subscription: true, models: [{ id: 'sonnet', label: 'Sonnet', isDefault: true }] };
  const codex = { provider: 'codex', name: 'Codex', installed: true, signedIn: true, subscription: true, models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', isDefault: true }] };
  const lone = { nodes: [{ id: 'manager', name: 'Manager', role: 'Manager', priority: 1, x: 410, y: 75, agent: null }], edges: [] };
  it('adds a Planner, two Builders on both tools and a reviewer, connected to the Manager', () => {
    expect(onlyManager(lone)).toBe(true);
    const { graph, changed } = starterTeam(lone, [claude, codex]);
    expect(changed).toEqual(['planner', 'builder', 'builder-2', 'reviewer']);
    const tool = (id) => graph.nodes.find((n) => n.id === id).agent.tool;
    expect(['planner', 'builder', 'builder-2', 'reviewer'].map(tool)).toEqual(['claude', 'codex', 'claude', 'claude']);
    expect(graph.nodes.find((n) => n.id === 'manager').agent).toBeNull();
    expect(graph.edges.map((e) => `${e.from}>${e.to}`)).toEqual(['manager>planner', 'manager>builder', 'manager>builder-2', 'manager>reviewer']);
    expect(onlyManager(graph)).toBe(false);
  });
  it('does nothing without a connected tool or when the project already has agents', () => {
    expect(starterTeam(lone, []).changed).toEqual([]);
    const { graph } = starterTeam(lone, [claude]);
    expect(starterTeam(graph, [claude]).changed).toEqual([]);
  });
});

describe('Auto picks the chatbot', () => {
  it('shows which chatbot and level answered', () => {
    let m = newAssistant('a1', { provider: 'auto', model: 'auto', name: 'Auto' });
    m = applyChatEvent(m, { type: 'routed', provider: 'codex', model: 'gpt-6.2-mini', reason: 'code' });
    expect(m).toMatchObject({ routed: true, provider: 'codex', providerName: 'Codex', model: 'gpt-6.2-mini', routedReason: 'code' });
    expect(readTarget({ getItem: () => JSON.stringify({ provider: 'auto', model: 'auto' }) })).toMatchObject({ provider: 'auto' });
  });
});

describe('The Manager can be set to Auto', () => {
  const manager = { role: 'Manager', ...nodeFieldsFor({ provider: 'auto' }, null, 'Manager') };
  it('is Auto only for the Manager', () => {
    expect(manager.agent).toEqual({ tool: 'auto', model: 'auto', effort: null });
    expect(agentTarget(manager)).toEqual({ provider: 'auto', model: 'auto', effort: null });
    expect(isRealAgent(manager)).toBe(true);
    expect(nodeFieldsFor({ provider: 'auto' }, null, 'Builder').agent).toBeNull();
    expect(isRealAgent({ role: 'Builder', agent: { tool: 'auto' } })).toBe(false);
  });
});

import { greeting } from './live-chat.mjs';
describe('The greeting on an empty chat', () => {
  it('follows the time of day and uses a real first name only', () => {
    expect(greeting('Philip Sjöqvist', 20)).toBe('Good evening, Philip');
    expect(greeting('My workspace', 9)).toBe('Good morning');
    expect(greeting('', 14)).toBe('Good afternoon');
    expect(greeting(null, 2)).toBe('Up late');
  });
});

import { teamTools } from './live-chat.mjs';
describe('Gemini as the third tool', () => {
  const status = (provider, name) => ({ provider, name, installed: true, signedIn: true, subscription: true, models: [{ id: 'default', label: 'Default', isDefault: true, efforts: [] }, { id: 'flash', label: 'Flash', isDefault: false, efforts: [] }], limits: [] });
  const all = [status('claude', 'Claude Code'), status('codex', 'Codex'), status('gemini', 'Gemini CLI')];
  const graph = { nodes: [{ id: 'm', role: 'Manager', name: 'Manager', priority: 1 }, { id: 'b1', role: 'Builder', name: 'B1', priority: 1 }, { id: 'b2', role: 'Builder', name: 'B2', priority: 2 }, { id: 'b3', role: 'Builder', name: 'B3', priority: 3 }, { id: 'b4', role: 'Builder', name: 'B4', priority: 4 }, { id: 'r', role: 'Code Reviewer', name: 'R', priority: 1 }], edges: [] };

  it('is a real tool for an agent and for Auto, with a readable name', () => {
    expect(isRealAgent({ role: 'Builder', agent: { tool: 'gemini', model: 'pro' } })).toBe(true);
    expect(agentBadge({ role: 'Builder', provider: 'Gemini CLI', model: 'Pro', agent: { tool: 'gemini', model: 'pro' } })).toBe('Gemini CLI · Pro');
    expect(effectiveTarget({ provider: 'gemini', model: 'flash', effort: null }, all)).toMatchObject({ provider: 'gemini', model: 'flash', name: 'Gemini CLI' });
    let m = newAssistant('a1', { provider: 'auto', model: 'auto', name: 'Auto' });
    m = applyChatEvent(m, { type: 'routed', provider: 'gemini', model: 'flash', reason: 'a quick question' });
    expect(m).toMatchObject({ provider: 'gemini', providerName: 'Gemini', model: 'flash' });
  });

  it('becomes an extra agent after Claude Code and Codex, and runs every agent when it is the only tool', () => {
    expect(teamTools(all).map((s) => s.provider)).toEqual(['claude', 'codex', 'gemini']);
    const { graph: team } = autoTeam(graph, all);
    const tool = (id) => team.nodes.find((n) => n.id === id).agent?.tool;
    // Builders: the first on Codex, the second on Claude, the third on Gemini, then round again.
    expect(['b1', 'b2', 'b3', 'b4'].map(tool)).toEqual(['codex', 'claude', 'gemini', 'codex']);
    expect(tool('r')).toBe('claude');
    expect(usesOneTool({ nodes: team.nodes.map((n) => ({ ...n, agent: { tool: 'claude', model: null } })) }, all)).toBe(true);
    const alone = autoTeam(graph, [status('gemini', 'Gemini CLI')]).graph;
    expect(alone.nodes.every((n) => n.agent?.tool === 'gemini')).toBe(true);
    // Copilot and Kimi the same way, after Gemini; Add AI connections are never given out automatically.
    expect(teamTools([status('kimi', 'Kimi'), status('copilot', 'Copilot'), status('claude', 'Claude Code')]).map((s) => s.provider)).toEqual(['claude', 'kimi', 'copilot']);
  });

  it('shows Gemini in the usage list without made-up numbers', () => {
    const rows = usageRows(all);
    expect(rows.map((r) => r.name)).toEqual(['Claude', 'ChatGPT', 'Gemini']);
    expect(rows.find((r) => r.provider === 'gemini').windows).toEqual([]);
  });
});

import { managerSkillRefs } from './live-chat.mjs';
describe("the Manager's own skill references (Capabilities)", () => {
  it('sends the Manager key and its project skills, without its opt-outs, also when the Manager is alone', () => {
    const graph = { skills: ['graphify', 'swedish-copy'], nodes: [{ id: 'm', role: 'Manager', name: 'Martin', agentKey: 'p1:manager', skillsOff: ['swedish-copy'] }] };
    expect(managerSkillRefs(graph)).toEqual({ agentKey: 'p1:manager', projectSkills: ['graphify'] });
    expect(managerSkillRefs({ nodes: [{ id: 'm', role: 'Manager', name: 'Martin', agentKey: 'p1:manager', skillsOff: [] }] })).toEqual({ agentKey: 'p1:manager' });
    expect(managerSkillRefs({ nodes: [] })).toEqual({});
  });
});

describe('Live Sync phase 3: a start waiting for coordination', () => {
  it('shows the waiting message on the run card until the server confirms, and clears it when the run starts', () => {
    let run = newTeamRun('plan-1', { goal: 'Login', tasks: [{ id: 't1', title: 'Form', role: 'Builder', deliverables: ['src/a.ts'] }] }, 0);
    run = applyTeamEvent(run, { type: 'coordination', state: 'waiting', message: 'Waiting for your team\'s server to confirm the files are yours.' });
    expect(run.coordination).toEqual({ message: 'Waiting for your team\'s server to confirm the files are yours.' });
    expect(run.status).toBe('running');
    run = applyTeamEvent(run, { type: 'coordination', state: 'confirmed', message: 'ok' });
    expect(run.coordination).toBeNull();
    run = applyTeamEvent(run, { type: 'coordination', state: 'waiting', message: 'again' });
    run = applyTeamEvent(run, { type: 'run-started', tasks: [{ id: 't1', agentId: 'b1', agentName: 'Builder' }] });
    expect(run.coordination).toBeNull();
  });
});

import { planTeam, productProgress, progressPercent, progressText, splitForCoordination, teamForPlan } from './live-chat.mjs';

describe('the team fits the task', () => {
  const manager = { id: 'm', name: 'Manager', role: 'Manager' };
  const tools = [{ ...claude, signedIn: true, status: 'ready' }];
  const plan = (team, tasks) => ({ goal: 'g', team, tasks });

  it('keeps only known roles and valid names in the plan team', () => {
    expect(planTeam([{ role: 'Builder', name: 'Sidbyggaren' }, { role: 'Wizard', name: 'X' }, { role: 'Tester' }])).toEqual([{ role: 'Builder', name: 'Sidbyggaren' }]);
    expect(planTeam('nej')).toEqual([]);
  });

  it('creates the agents the plan asks for and adds a reviewer', () => {
    const p = plan([{ role: 'Builder', name: 'Sidbyggaren' }, { role: 'Builder', name: 'Logikbyggaren' }], [{ id: 't1', role: 'Builder', agent: 'Sidbyggaren' }]);
    let i = 0;
    const out = teamForPlan({ nodes: [manager], edges: [] }, p, tools, () => `n${i++}`);
    const names = out.graph.nodes.map((n) => `${n.role}:${n.name}`);
    expect(names).toEqual(expect.arrayContaining(['Builder:Sidbyggaren', 'Builder:Logikbyggaren', 'Code Reviewer:Reviewer']));
    expect(out.added).toHaveLength(3);
    expect(out.graph.edges.filter((e) => e.from === 'm')).toHaveLength(3);
  });

  it('removes app-made agents the task does not need, but keeps the user’s own and uses its name', () => {
    const graph = { nodes: [manager, { id: 'a', name: 'Old', role: 'Debugger', auto: true }, { id: 'b', name: 'Min byggare', role: 'Builder' }], edges: [{ id: 'e', from: 'm', to: 'a' }] };
    const p = plan([{ role: 'Builder', name: 'Sidbyggaren' }, { role: 'Tester', name: 'Testaren' }], [{ id: 't1', role: 'Builder', agent: 'Sidbyggaren' }]);
    const out = teamForPlan(graph, p, tools, (k) => `n${k}`);
    expect(out.removed).toEqual(['a']);
    expect(out.graph.nodes.some((n) => n.id === 'b')).toBe(true);
    expect(out.graph.edges.some((e) => e.to === 'a')).toBe(false);
    expect(out.plan.tasks[0].agent).toBe('Min byggare');
    expect(out.graph.nodes.filter((n) => n.role === 'Builder')).toHaveLength(1);
  });

  it('leaves the Manager on the chat’s own choice: Auto, or a model picked by hand', () => {
    const p = plan([{ role: 'Builder', name: 'Page builder' }], [{ id: 't1', role: 'Builder', agent: 'Page builder' }]);
    // A Manager without an AI of its own follows the box under the chat (Auto in the customer app).
    let out = teamForPlan({ nodes: [{ ...manager, agent: null }], edges: [] }, p, tools, (k) => `n${k}`);
    expect(out.graph.nodes.find((n) => n.role === 'Manager')).toEqual({ ...manager, agent: null });
    expect(out.graph.nodes.find((n) => n.name === 'Page builder').agent.tool).toBe('claude');
    // The Auto Manager and one picked by hand stay as they are.
    for (const agent of [{ tool: 'auto', model: 'auto', effort: null }, { tool: 'claude', model: 'claude-opus-5-5', effort: 'high' }]) {
      out = teamForPlan({ nodes: [{ ...manager, agent }], edges: [] }, p, tools, (k) => `n${k}`);
      expect(out.graph.nodes.find((n) => n.role === 'Manager').agent).toEqual(agent);
    }
  });

  it('leaves the team alone when the plan names none and the roles are covered', () => {
    const graph = { nodes: [manager, { id: 'b', name: 'B', role: 'Builder' }, { id: 'r', name: 'R', role: 'Code Reviewer' }], edges: [] };
    const out = teamForPlan(graph, plan(undefined, [{ id: 't1', role: 'Builder' }]), tools);
    expect(out.added).toEqual([]);
    expect(out.removed).toEqual([]);
  });
});

describe('how far a product has come', () => {
  const product = { plannedIds: ['p1'], files: [] };
  const run = (status, tasks) => ({ kind: 'team', run: { status, tasks } });

  it('is null before any run worked on it', () => {
    expect(productProgress(product, [])).toBeNull();
    expect(productProgress(product, [run('working', [{ product: 'other', status: 'done' }])])).toBeNull();
  });

  it('counts only what can be checked: done, in review and working tasks of the latest run', () => {
    const tasks = [{ product: 'p1', status: 'done' }, { product: 'p1', status: 'working' }, { product: 'p1', status: 'waiting' }, { product: 'p1', status: 'reviewing' }];
    expect(productProgress(product, [run('working', tasks)])).toEqual({ done: 1, review: 1, working: 1, total: 4, finished: false });
    expect(progressText(productProgress(product, [run('working', tasks)]))).toBe('1 of 4 tasks done · 1 in review');
    expect(progressText(productProgress(product, [run('working', tasks)]), { short: true })).toBe('1 of 4 tasks done');
    expect(productProgress(product, [run('done', tasks.map((t) => ({ ...t, status: 'done' })))])).toMatchObject({ done: 4, total: 4, finished: true });
    expect(progressText(null)).toBeNull();
  });

  it('says how many percent of its tasks are done, rounded, and nothing before a run', () => {
    expect(progressPercent({ done: 2, total: 4 })).toBe(50);
    expect(progressPercent({ done: 1, total: 3 })).toBe(33);
    expect(progressPercent({ done: 0, total: 5 })).toBe(0);
    expect(progressPercent({ done: 4, total: 4 })).toBe(100);
    expect(progressPercent({ done: 6, total: 4 })).toBe(100);
    expect([null, undefined, { done: 0, total: 0 }].map(progressPercent)).toEqual([null, null, null]);
  });
});

import { wantsDocument } from './live-chat.mjs';
describe('wantsDocument', () => {
  it('sends requests for a report or essay to the whole team', () => {
    expect(wantsDocument('Skriv rapporten för KU2 om skruvförband')).toBe(true);
    expect(wantsDocument('Can you write a lab report on this?')).toBe(true);
    expect(wantsDocument('gör en uppsats om vindkraft')).toBe(true);
    expect(wantsDocument('fixa knappen i menyn')).toBe(false);
    expect(wantsDocument('vad står det i rapporten?')).toBe(false);
  });
});

import { isNotice } from './live-chat.mjs';
describe('isNotice', () => {
  it('tells a request or a failure from a confirmation', () => {
    expect(isNotice('Connect Claude Code, Codex, Gemini, Copilot or Kimi in AI accounts. Nothing was sent.')).toBe(true);
    expect(isNotice('Wait until the reply is done, then start a new chat.')).toBe(true);
    expect(isNotice('Could not open the file.')).toBe(true);
    expect(isNotice('Command copied.')).toBe(false);
    expect(isNotice('Saved to Documents.')).toBe(false);
  });
});

import { parallelWidth } from './live-chat.mjs';
describe('several AIs work at the same time', () => {
  const manager = { id: 'm', name: 'Manager', role: 'Manager' };
  const ready = (provider) => ({ provider, name: provider, installed: true, subscription: true, signedIn: true, status: 'ready', models: [] });
  const t = (id, role, dependsOn = []) => ({ id, title: id, role, goal: 'g', dependsOn, deliverables: [`${id}.md`] });

  it('counts the tasks of a role that can run side by side', () => {
    const tasks = [t('a', 'Builder'), t('b', 'Builder'), t('c', 'Builder'), t('d', 'Builder', ['a', 'b', 'c'])];
    expect(parallelWidth(tasks, 'Builder')).toBe(3);
    expect(parallelWidth([t('a', 'Builder'), t('b', 'Builder', ['a'])], 'Builder')).toBe(1);
    expect(parallelWidth(tasks, 'Tester')).toBe(0);
  });

  it('adds a builder on the other AI when two builder tasks can run at once', () => {
    const plan = { goal: 'g', team: [{ role: 'Builder', name: 'Skribent' }], tasks: [t('a', 'Builder'), t('b', 'Builder'), t('c', 'Builder', ['a', 'b'])] };
    let i = 0;
    const out = teamForPlan({ nodes: [manager], edges: [] }, plan, [ready('claude'), ready('codex')], () => `n${i++}`);
    const builders = out.graph.nodes.filter((n) => n.role === 'Builder');
    expect(builders.map((n) => n.name)).toEqual(['Skribent', 'Skribent 2']);
    expect(new Set(builders.map((n) => n.agent?.tool)).size).toBe(2);
    // The Manager named Skribent for both side-by-side tasks: the second one is spread, so Skribent 2 can take it.
    const named = teamForPlan({ nodes: [manager], edges: [] }, { ...plan, tasks: plan.tasks.map((x) => ({ ...x, agent: 'Skribent' })) }, [ready('claude'), ready('codex')], () => `y${i++}`);
    expect(named.plan.tasks.map((x) => x.agent ?? null)).toEqual(['Skribent', null, 'Skribent']);
    // Three side-by-side tasks with Kimi connected too: Kimi becomes the third builder.
    const three = { ...plan, tasks: [t('a', 'Builder'), t('b', 'Builder'), t('c', 'Builder')] };
    const withKimi = teamForPlan({ nodes: [manager], edges: [] }, three, [ready('claude'), ready('codex'), ready('kimi')], () => `k${i++}`);
    expect(withKimi.graph.nodes.filter((n) => n.role === 'Builder').map((n) => n.agent?.tool).sort()).toEqual(['claude', 'codex', 'kimi']);
    // With one AI connected, one builder is enough: it can do the tasks itself.
    const one = teamForPlan({ nodes: [manager], edges: [] }, plan, [ready('claude')], () => `x${i++}`);
    expect(one.graph.nodes.filter((n) => n.role === 'Builder')).toHaveLength(1);
  });

  it('spreads the tasks of a role over its agents and their AIs in the plan card', () => {
    const graph = { nodes: [manager,
      { id: 'b1', name: 'Kod', role: 'Builder', priority: 1, agent: { tool: 'claude', model: null } },
      { id: 'b2', name: 'Gränssnitt', role: 'Builder', priority: 2, agent: { tool: 'codex', model: null } }], edges: [] };
    const plan = { goal: 'g', tasks: [t('a', 'Builder'), t('b', 'Builder'), { ...t('c', 'Builder'), agent: 'Kod' }, t('d', 'Builder', ['a', 'b', 'c'])] };
    const who = planAssignments(plan, graph, [ready('claude'), ready('codex')]).map((a) => a.agent?.id);
    // a, b and c start together in plan order: a takes Kod (priority 1), b the free Gränssnitt, c is named for Kod.
    // d runs after them, when Kod is free again.
    expect(who).toEqual(['b1', 'b2', 'b1', 'b1']);
  });
});

import { workingNow } from './live-chat.mjs';
describe('the run card says how many AIs work at once', () => {
  it('counts the agents and AIs that are working, waiting for context or in review', () => {
    const run = { tasks: [{ agentId: 'a', status: 'working' }, { agentId: 'b', status: 'reviewing' }, { agentId: 'c', status: 'done' }, { agentId: 'a', status: 'waiting_context' }, { agentId: null, status: 'waiting' }] };
    expect(workingNow(run, (id) => ({ a: 'claude', b: 'codex' })[id])).toEqual({ agents: 2, tools: 2 });
    expect(workingNow(run, () => 'claude')).toEqual({ agents: 2, tools: 1 });
    expect(workingNow(null)).toEqual({ agents: 0, tools: 0 });
  });
});

import { wantsTeam } from './live-chat.mjs';
describe('wantsTeam', () => {
  it('sends requests that ask for the team or several AIs to the team', () => {
    expect(wantsTeam('Låt teamet bygga inloggningen')).toBe(true);
    expect(wantsTeam('använd flera AI samtidigt för det här')).toBe(true);
    expect(wantsTeam('Alla AI:er ska granska koden')).toBe(true);
    expect(wantsTeam('Have the whole team build the settings page')).toBe(true);
    expect(wantsTeam('Skriv rapporten om vindkraft')).toBe(true);
    expect(wantsTeam('fixa knappen i menyn')).toBe(false);
    expect(wantsTeam('teamets färg ska vara lila')).toBe(false);
    expect(wantsTeam('kör testerna')).toBe(false);
  });
});

import { teamChangeText } from './live-chat.mjs';
describe('the chat says how the team changed for this work, and why', () => {
  it('lists who joined with the reason and the AI, and who left', () => {
    const before = { nodes: [{ id: 'm', role: 'Manager', name: 'Manager' }, { id: 'p', role: 'Planner', name: 'The architect' }, { id: 'b', role: 'Builder', name: 'Code builder', agent: { tool: 'codex' } }] };
    const after = { nodes: [before.nodes[0], before.nodes[2], { id: 't', role: 'Tester', name: 'Testaren', agent: { tool: 'claude' } }] };
    const plan = { team: [{ role: 'Tester', name: 'Testaren', why: 'Appen räknar poäng' }] };
    expect(teamChangeText(before, after, plan)).toBe('The team for this work:\n+ Testaren (Tester, Claude Code): Appen räknar poäng\n− The architect (Planner): not needed for this work');
    expect(teamChangeText(before, before, plan)).toBeNull();
  });

  it('keeps the reason for each agent in the plan team, and up to 8 agents', () => {
    const team = planTeam(Array.from({ length: 10 }, (_, i) => ({ role: 'Builder', name: `Byggare ${i + 1}`, why: `Del ${i + 1}` })));
    expect(team).toHaveLength(8);
    expect(team[0]).toEqual({ role: 'Builder', name: 'Byggare 1', why: 'Del 1' });
  });
});

import fs from 'node:fs';
import { nodeActivity } from './live-chat.mjs';
describe('each agent in the tree shows what it is doing', () => {
  it('gives the task and the latest line per working agent, and "Writing <file>" inside a file', () => {
    const run = { status: 'running', tasks: [
      { id: 't1', title: 'Sidan', status: 'working', agentId: 'b1' },
      { id: 't2', title: 'Logiken', status: 'reviewing', agentId: 'b2' },
      { id: 't3', title: 'Klar', status: 'done', agentId: 'b3' },
      { id: 't4', title: 'Väntar', status: 'waiting', agentId: null }],
    outputs: [
      { taskId: 't1', agentId: 'b1', kind: 'work', text: 'Jag bygger sidan.\n<orqestra-file path="index.html">\n<h1>', done: false, at: 2 },
      { taskId: 't2', agentId: 'r1', kind: 'review', text: '**Kollar** formuläret\n- saknar etikett', done: false, at: 3 },
      { taskId: 't3', agentId: 'b3', kind: 'work', text: 'klart', done: true, at: 1 }] };
    expect(nodeActivity(run)).toEqual({
      b1: { task: 'Sidan', kind: 'work', line: 'Writing index.html', at: 2 },
      b2: { task: 'Logiken', kind: 'in-review', line: '' },
      r1: { task: 'Logiken', kind: 'review', line: 'saknar etikett', at: 3 },
    });
    expect(nodeActivity({ ...run, status: 'done' })).toEqual({});
  });

  it('carries the AI, model and level of the attempt, so the box can show what runs now', () => {
    const run = { status: 'running', tasks: [{ id: 't1', title: 'Sidan', status: 'working', agentId: 'b1', attempt: 2 }],
      outputs: [{ taskId: 't1', agentId: 'b1', kind: 'work', attempt: 2, tool: 'claude', model: 'claude-opus-5-5', effort: 'high', text: 'Jag rättar rubriken.', done: false, at: 4 }] };
    expect(nodeActivity(run).b1).toEqual({ task: 'Sidan', kind: 'work', line: 'Jag rättar rubriken.', at: 4, tool: 'claude', model: 'claude-opus-5-5', effort: 'high' });
    const app = fs.readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
    expect(app).toContain('const live=liveModel(liveActivity?.[n.id]);');
    expect(app).toContain(':live?<LiveModel node={n} live={live}/>:');
  });
});


it('rensar kvotfelet när Auto fortsätter på en annan AI', () => {
  const result = applyChatEvent({ text: 'Claude quota', status: 'failed', error: 'limit' }, { type: 'routed', provider: 'codex', model: 'gpt', reason: 'available', restart: true });
  expect(result).toMatchObject({ provider: 'codex', text: '', status: 'streaming', error: null });
  expect(applyChatEvent({ model: 'opus', text: 'quota' }, { type: 'routed', provider: 'codex', model: null, restart: true }).model).toBeNull();
});

describe('how a reply was made (behind "Orqestra AI")', () => {
  const route = { provider: 'conn_orqestraai', model: 'claude-sonnet-5-5', modelName: 'Claude Sonnet 5.5', effort: 'medium', complexity: 4, taskType: 'analysis', reasons: ['multi-step reasoning'], why: 'Claude Sonnet 5.5 is the cheapest model good enough for this.', estimatedCostMicros: 3000, check: { level: 4, why: 'a derivation', model: 'claude-haiku-5-5', costMicros: 150 } };

  it('shows model, level, complexity, reason, real cost, tokens and time from the events', () => {
    let m = newAssistant('a1', { provider: 'conn_orqestraai', name: 'Orqestra AI', model: 'auto', effort: null });
    m = applyChatEvent(m, { type: 'route', route });
    m = applyChatEvent(m, { type: 'completed', text: 'Svar', usage: { inputTokens: 1200, outputTokens: 2271, chargedMicros: 41_230 }, limits: [], elapsedMs: 18_420 });
    expect(Object.fromEntries(routeInfo(m).map((r) => [r.label, r.value]))).toEqual({
      Model: 'Claude Sonnet 5.5',
      'Reasoning level': 'medium',
      'Estimated complexity': '4/5 · Hard',
      'Why this model': 'Claude Sonnet 5.5 is the cheapest model good enough for this. A quick check rated the task 4/5: a derivation.',
      'Actual cost': '$0.0412 (the quick check $0.00015)',
      Tokens: '3,471 (1,200 in, 2,271 out)',
      'Response time': '18.4 s',
    });
  });

  it('shows nothing it does not know, and nothing without a route', () => {
    expect(routeInfo(newAssistant('a2', { provider: 'claude', name: 'Claude Code', model: 'opus', effort: null }))).toEqual([]);
    const m = applyChatEvent(newAssistant('a1', { provider: 'conn_orqestraai', name: 'Orqestra AI', model: 'auto', effort: null }), { type: 'route', route: { ...route, effort: null, complexity: null, check: null } });
    const rows = Object.fromEntries(routeInfo(m).map((r) => [r.label, r.value]));
    expect(rows['Reasoning level']).toBe('Not used by this model');
    expect(rows).not.toHaveProperty('Estimated complexity');
    expect(rows).not.toHaveProperty('Actual cost');
    expect(rows).not.toHaveProperty('Response time');
    expect(applyChatEvent(m, { type: 'completed', text: 'x', usage: null, limits: [], elapsedMs: -5 })).not.toHaveProperty('elapsedMs');
  });

  it('names Orqestra AI calls as Orqestra AI, not as an own connection', () => {
    expect(TOOL_NAMES.conn_orqestraai).toBe('Orqestra AI');
  });
});

describe('the project keeps its Lead (Orqestra owns it, not a model)', () => {
  const route = (change, model, from = null) => ({ type: 'route', route: { provider: 'conn_orqestraai', model, lead: { change, lead: { provider: 'conn_orqestraai', model, effort: 'medium', taskType: 'analysis', since: 50 }, from, why: `${model} ${change}` } } });
  it('records who leads and every handover, and only updates the level when the Lead is kept', async () => {
    const { withLead } = await import('./live-chat.mjs');
    const p0 = { id: 'p', messages: [] };
    const p1 = withLead(p0, route('chosen', 'claude-sonnet-5-5'), 10);
    expect(p1.lead).toMatchObject({ model: 'claude-sonnet-5-5' });
    expect(p1.leadLog).toEqual([{ at: 10, change: 'chosen', provider: 'conn_orqestraai', model: 'claude-sonnet-5-5', from: null, why: 'claude-sonnet-5-5 chosen', taskType: 'analysis' }]);
    const p2 = withLead(p1, route('handover', 'gpt-6.2-sol', { provider: 'conn_orqestraai', model: 'claude-sonnet-5-5', modelName: 'Claude Sonnet 5.5' }), 20);
    expect(p2.leadLog.map((e) => [e.change, e.model, e.from?.model ?? null])).toEqual([['chosen', 'claude-sonnet-5-5', null], ['handover', 'gpt-6.2-sol', 'claude-sonnet-5-5']]);
    const p3 = withLead(p2, route('kept', 'gpt-6.2-sol'), 30);
    expect(p3.leadLog).toHaveLength(2);
    expect(p3.lead.model).toBe('gpt-6.2-sol');
    // Messages, memory and everything else in the project stay as they were.
    expect(withLead({ ...p3, memory: [{ text: 'x' }] }, route('handover', 'claude-sonnet-5-5'), 40).memory).toEqual([{ text: 'x' }]);
    expect(withLead(p3, { type: 'delta', text: 'x' }, 50)).toBe(p3);
    expect(withLead(p3, { type: 'route', route: { model: 'x' } }, 50)).toBe(p3);
  });
});

import { quotaNotice } from './live-chat.mjs';
describe('the card for a refused reply', () => {
  it('says a budget is the limit, in Orqestra AI’s own words, not that the AI reached its usage limit', () => {
    const error = 'What is left of your own monthly AI budget is not enough for this request. Raise the budget in Settings → Usage, or ask something shorter.';
    expect(quotaNotice({ status: 'failed', reason: 'usage_limit', error, providerName: 'Orqestra AI' })).toEqual({ title: 'Budget limit reached', detail: error, resetsAt: null, service: false, upgrade: false });
  });
  it('calls an API key’s rate limit a rate limit, with the time it ends', () => {
    const card = quotaNotice({ status: 'failed', reason: 'usage_limit', error: 'Rate limit reached. Please try again in 20s.', providerName: 'My key', resetsAt: 1798430420 });
    expect(card).toMatchObject({ title: 'Rate limit reached', resetsAt: 1798430420000 });
    expect(card.detail).toMatch(/^Resets /);
  });
  it('keeps the usage limit card for an AI’s own limit', () => {
    expect(quotaNotice({ status: 'failed', reason: 'usage_limit', error: 'limit', providerName: 'Claude Code' })).toMatchObject({ title: 'Usage limit reached', detail: 'Claude Code has reached its usage limit. You can try another AI.' });
  });
});

describe('Tool Engine agents in a reply (project view phase 3)', () => {
  const ev = (agent) => ({ type: 'agent', agent });
  const lead = { id: 'a1', parentId: null, depth: 0, name: 'Lead', role: 'Lead', kind: 'lead', model: 'claude-sonnet-5-5', task: null, status: 'working' };
  const writer = { id: 'a2', parentId: 'a1', depth: 1, name: 'Writer 1', role: 'Writer', kind: 'worker', model: 'gpt-6.1-sol', task: 'Draft the report', status: 'working' };
  const sub = { id: 'a3', parentId: 'a2', depth: 2, name: 'Researcher 1.1', role: 'Researcher', kind: 'worker', model: 'gemini-3.8-flash', task: 'Find sources', status: 'working' };

  it('records each agent once, with the agent that started it, and updates its status in place', () => {
    let m = newAssistant('m1', { provider: 'claude', name: 'Claude Code', model: 'default' });
    for (const a of [lead, writer, sub]) m = applyChatEvent(m, ev(a));
    m = applyChatEvent(m, ev({ ...sub, status: 'done' }));
    expect(m.agents.map((a) => [a.id, a.parentId, a.depth, a.status])).toEqual([['a1', null, 0, 'working'], ['a2', 'a1', 1, 'working'], ['a3', 'a2', 2, 'done']]);
    expect(m.agents[0].lead).toBe(true);
  });

  it('ignores malformed agent events', () => {
    const m = newAssistant('m1', { provider: 'claude', name: 'Claude Code', model: 'default' });
    expect(applyChatEvent(m, ev({ ...lead, status: 'dancing' })).agents).toEqual([]);
    expect(applyChatEvent(m, ev(null)).agents).toEqual([]);
  });
});

 describe('Orqestra gateway limits',()=>{
  it('does not present an upstream busy error as the account running out',()=>{
    const error='The AI company is busy. Try again in a moment. Nothing was charged.';
    expect(quotaNotice({status:'failed',reason:'usage_limit',providerName:'Orqestra AI',error})).toMatchObject({title:'AI temporarily unavailable',detail:error});
    expect(quotaNotice({status:'failed',reason:'provider_error',providerName:'Orqestra AI',error})).toBeNull();
  });
  it('shows the actual reason for a gateway-wide limit',()=>{
    const error='Too many requests at the same time for your plan. Wait for one to finish.';
    expect(quotaNotice({status:'failed',reason:'usage_limit',providerName:'Orqestra AI',error})).toMatchObject({title:'Request limit reached',detail:error});
  });
});

describe('resolveDependencies', () => {
  const web = (dependsOn) => ({ goal: 'Padel', tasks: [{ id: 't2', title: 'Web page', role: 'Developer', goal: 'Build it.', dependsOn, deliverables: ['padel/static/index.html'] }] });
  const earlier = (status, files = []) => [{ id: 'r1', tasks: [{ id: 't1', title: 'Booking API', status, deliverables: ['padel/app/main.py'], files: files.map((path) => ({ path, bytes: 10 })) }] }];
  it('turns a dependency on a finished earlier task into references to its files', () => {
    const r = resolveDependencies(web(['t1']), earlier('done', ['padel/app/main.py']));
    expect(r.plan.tasks[0].dependsOn).toEqual([]);
    expect(r.plan.tasks[0].handoff.references).toEqual([{ file: 'padel/app/main.py', why: 'Made by "Booking API" in an earlier round.', full: true }]);
    expect(r.met).toHaveLength(1);
  });
  it('waits for the task of this plan that makes an unfinished earlier task\'s files', () => {
    const plan = web(['t1']);
    plan.tasks.push({ id: 'api', title: 'API again', role: 'Developer', goal: 'Fix it.', dependsOn: [], deliverables: ['padel/app/main.py'] });
    const r = resolveDependencies(plan, earlier('failed'));
    expect(r.plan.tasks[0].dependsOn).toEqual(['api']);
    expect(r.moved).toEqual([{ task: 't2', dependsOn: 't1', to: 'api' }]);
  });
  it('keeps a dependency it cannot verify, so the start is refused with the reason', () => {
    expect(resolveDependencies(web(['t1']), earlier('failed')).plan.tasks[0].dependsOn).toEqual(['t1']);
    expect(resolveDependencies(web(['t1']), earlier('done')).open[0].why).toMatch(/finished without files/);
    expect(resolveDependencies(web(['zz']), earlier('done', ['padel/app/main.py'])).open).toEqual([{ task: 't2', dependsOn: 'zz', why: 'no task has that id in this plan or an earlier round' }]);
  });
  it('leaves a plan without outside dependencies as it is', () => {
    const plan = web([]);
    expect(resolveDependencies(plan, earlier('done')).plan).toBe(plan);
  });
});

import { failureView } from './live-chat.mjs';

describe('failureView: a calm card when a reply does not finish', () => {
  it('says the connection was lost when the AI could not be reached, and keeps the code small', () => {
    const v = failureView({ error: 'The AI could not be reached (net::ERR_NAME_NOT_RESOLVED)' });
    expect(v.kind).toBe('offline');
    expect(v.title).toBe('No connection');
    expect(v.detail).toBe('net::ERR_NAME_NOT_RESOLVED');
  });
  it('says the connection broke, not that the AI could not be reached, when part of the answer had arrived', () => {
    const v = failureView({ error: 'The AI could not be reached (net::ERR_INCOMPLETE_CHUNKED_ENCODING)', text: 'A short answer from' });
    expect(v).toMatchObject({ kind: 'offline', title: 'Connection lost', detail: 'net::ERR_INCOMPLETE_CHUNKED_ENCODING' });
    expect(v.text).toContain('stopped before it was finished');
    // Only spaces arrived: nothing to keep, so it is the usual card.
    expect(failureView({ error: 'fetch failed', text: '  ' }).title).toBe('No connection');
  });
  it('shows any other error as it is', () => {
    const v = failureView({ error: 'The model refused the request.' });
    expect(v).toMatchObject({ kind: 'error', title: 'The reply did not finish', text: 'The model refused the request.' });
  });
});

describe('quotaNotice: Orqestra AI service safeguard', () => {
  it('says the service is paused, not the person, and offers no usage settings', () => {
    const error = 'Orqestra AI is temporarily unavailable because a service spending safeguard is active. Contact support.';
    expect(quotaNotice({ status: 'failed', reason: 'usage_limit', error, provider: 'conn_orqestraai' })).toMatchObject({ title: 'Service temporarily paused', detail: error, service: true });
    // Answers saved by 0.2.7 and earlier keep their old text.
    expect(quotaNotice({ status: 'failed', reason: 'usage_limit', error: 'Orqestra AI has reached its limit for this month. It is not your plan; try again later.', providerName: 'Orqestra AI' }).service).toBe(true);
  });
  it('names the free allowance, which a paid plan does not share', () => {
    expect(quotaNotice({ status: 'failed', reason: 'usage_limit', error: 'Free Orqestra AI is used up for this month. A paid plan still works.', providerName: 'Orqestra AI' })).toMatchObject({ title: 'Free use used up', service: false });
    // The newer text (orqestra-ai.ts): the same card, with a paid plan offered only when one can be bought.
    expect(quotaNotice({ status: 'failed', reason: 'usage_limit', error: 'Free Orqestra AI is used up for this month, for all free accounts together. It fills up again next month.', providerName: 'Orqestra AI' })).toMatchObject({ title: 'Free use used up', service: false, upgrade: true });
  });
});

describe('the model menu', async () => {
  const { companyOf, pickerGroups, readTarget, saveTarget, effectiveTarget } = await import('./live-chat.mjs');
  it('groups Orqestra AI models per company and keeps other tools as their own row', () => {
    const groups = pickerGroups([
      { provider: 'conn_orqestraai', name: 'Orqestra AI', billing: 'orqestra', models: [{ id: 'claude-sonnet-5-5' }, { id: 'claude-opus-5-5' }, { id: 'gpt-6.2-sol' }, { id: 'kimi-k3' }, { id: 'mystery-1' }] },
      { provider: 'codex', name: 'Codex', models: [{ id: 'gpt-6.2-sol' }] },
    ]);
    expect(groups.map((g) => [g.name, g.family, g.models.length])).toEqual([['Claude', 'anthropic', 2], ['ChatGPT', 'openai', 1], ['Kimi', 'kimi', 1], ['Other models', null, 1], ['Codex', null, 1]]);
    expect(companyOf('deepseek-v4-pro')).toBe('deepseek');
    expect(companyOf('mystery-1')).toBe(null);
  });
  it('remembers "Claude → Auto" and keeps it only while Claude has models', () => {
    const store = new Map(); const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
    saveTarget(storage, { provider: 'conn_orqestraai', model: 'auto', effort: null, family: 'anthropic' });
    const t = readTarget(storage);
    expect(t.family).toBe('anthropic');
    const status = (models) => [{ provider: 'conn_orqestraai', name: 'Orqestra AI', installed: true, signedIn: true, subscription: true, billing: 'orqestra', models: models.map((id) => ({ id, efforts: [] })) }];
    expect(effectiveTarget(t, status(['claude-sonnet-5-5', 'gpt-6.2-sol'])).family).toBe('anthropic');
    expect(effectiveTarget(t, status(['gpt-6.2-sol'])).family).toBeUndefined();
  });
});

describe('web search card on a waiting reply', () => {
  const ask = { type: 'permission', need: 'web', reason: 'Needs current facts.', sends: ['Enity Holding Q3', 42], to: 'Orqestra web search' };
  it('keeps why, what is sent and where, as plain text', () => {
    const m = applyChatEvent(newAssistant('a1', { provider: 'auto', model: 'auto', effort: null }), ask);
    expect(m.permission).toEqual({ need: 'web', reason: 'Needs current facts.', sends: ['Enity Holding Q3'], to: 'Orqestra web search' });
  });
  it('closes the card as soon as the reply moves on, or when the app closed while it waited', () => {
    const waiting = applyChatEvent(newAssistant('a1', { provider: 'auto', model: 'auto', effort: null }), ask);
    expect(applyChatEvent(waiting, { type: 'working', activity: 'searching', provider: 'x', model: null, effort: null }).permission).toBeNull();
    expect(applyChatEvent(waiting, { type: 'cancelled', text: '' })).toMatchObject({ permission: null, status: 'stopped' });
    expect(settleInterrupted([{ ...waiting, kind: 'assistant' }])[0].permission).toBeNull();
  });
  it('ignores a question about anything but web search', () => {
    expect(applyChatEvent(newAssistant('a1', { provider: 'auto', model: 'auto', effort: null }), { ...ask, need: 'files' }).permission).toBeNull();
  });
});

it('displays the affected model and excludes exhausted subscriptions and disabled API connections', () => {
  const full = { ...claude, exhausted: {reset: 1800000000} };
  const api = { ...codex, billing:'api', provider:'conn_abcdefghijk', meteredDisabled:true };
  expect(readyProviders([full,api,codex])).toEqual([codex]);
  expect(routeLabel(full)).toContain('Out of usage · Resets');
  expect(routeLabel(api)).toContain('Metered API · Off');
  const scoped = {...claude,models:[{id:'opus',exhausted:{reset:null}},{id:'sonnet'}]};
  expect(routeLabel(scoped,'opus')).toContain('Out of usage');
  expect(routeLabel(scoped,'sonnet')).toBe('Included subscription');
});

describe('splitForCoordination', () => {
  const plan = { goal: 'g', tasks: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B', dependsOn: ['a'] }, { id: 'c', title: 'C' }, { id: 'd', title: 'D', dependsOn: ['c'] }] };
  it('starts the whole plan when nothing holds its files, also on a possible overlap', () => {
    for (const kind of ['clear', 'solo', 'unavailable', 'warn']) expect(splitForCoordination(plan, { kind }).now).toBe(plan);
    expect(splitForCoordination(plan, { kind: 'not_allowed' }).now).toBeNull();
  });
  it('starts the free tasks now and queues the held ones with everything that depends on them', () => {
    const r = splitForCoordination(plan, { kind: 'blocked', blocking: [{ name: 'Edwin', tasks: [{ id: 'c', title: 'C' }] }] });
    expect(r.now.tasks.map((t) => t.id)).toEqual(['a', 'b']);
    expect(r.later.tasks.map((t) => t.id)).toEqual(['c', 'd']);
    expect(r.waitingFor).toEqual(['Edwin']);
  });
  it('drops a dependency on a task that runs in the other part', () => {
    const p = { tasks: [{ id: 'a' }, { id: 'b', dependsOn: ['a', 'x'] }, { id: 'x' }] };
    const r = splitForCoordination(p, { kind: 'blocked', blocking: [{ name: 'E', tasks: [{ id: 'a' }] }] });
    expect(r.now.tasks).toEqual([{ id: 'x' }]);
    expect(r.later.tasks.find((t) => t.id === 'b').dependsOn).toEqual(['a']);
  });
  it('waits for your earlier run, not for yourself by name', () => {
    const r = splitForCoordination(plan, { kind: 'blocked', blocking: [{ name: 'ann', yours: true, tasks: [] }] });
    expect(r.waitingFor).toEqual(['your earlier run']);
  });
  it('waits with the whole plan when the register names no task', () => {
    const r = splitForCoordination(plan, { kind: 'blocked', blocking: [{ name: 'E', tasks: [] }] });
    expect(r).toEqual({ now: null, later: plan, waitingFor: ['E'] });
  });
});

describe('a specialist question once answered', () => {
  it('names the chosen option, who got it and what happened', async () => {
    const { agentAnswerView } = await import('./live-chat.mjs');
    const askers = [{ agentName: 'Builder', taskId: 't1' }, { agentName: 'Builder', taskId: 't2' }, { agentId: 'tester', taskId: 't3' }];
    expect(agentAnswerView({ options: ['A', 'B'] })).toBeNull();
    expect(agentAnswerView({ options: ['Postgres', 'SQLite'], askers, answered: { text: 'SQLite', note: 'The tasks continue.' } }))
      .toEqual({ chosen: 1, headline: 'You chose “SQLite” (option 2 of 2).', detail: 'Sent to Builder, tester. The tasks continue.' });
    expect(agentAnswerView({ options: ['A'], answered: { text: 'Something else' } })).toMatchObject({ chosen: -1, headline: 'You answered: “Something else”.', detail: 'Sent to the specialist.' });
    expect(agentAnswerView({ answered: { text: 'x' }, revoked: true }).headline).toBe('You took this decision back.');
  });
  it('picks an option with the number keys', async () => {
    const { optionForKey } = await import('./live-chat.mjs');
    expect(optionForKey('2', ['a', 'b'])).toBe('b');
    expect(optionForKey('3', ['a', 'b'])).toBeNull();
    expect(optionForKey('0', ['a'])).toBeNull();
    expect(optionForKey('Enter', ['a'])).toBeNull();
  });
});

// The Manager may give each task a reasoning level. The window keeps it for the main process, which reads it strictly
// (main/team/plan.ts), and tells the Manager about levels only when a model in the team takes one.
describe('a reasoning level per task', () => {
  it('keeps a plain level word from the chat plan, and drops anything else', () => {
    const plan = (effort) => parsePlan(`<orqestra-plan>${JSON.stringify({ goal: 'Pages', tasks: [{ id: 't1', title: 'Page', role: 'Builder', goal: 'Write a.html.', dependsOn: [], deliverables: ['a.html'], effort }] })}</orqestra-plan>`).plan.tasks[0];
    expect(plan('high').effort).toBe('high');
    expect(plan('Extra High').effort).toBe('Extra High');
    for (const bad of [3, '', 'high; rm -rf', 'x'.repeat(30), null]) expect(plan(bad).effort, String(bad)).toBeUndefined();
  });

  it('marks a member whose tool has models with levels', () => {
    const graph = { nodes: [{ id: 'b', name: 'Builder', role: 'Builder', agent: { tool: 'codex', model: null } }, { id: 'c', name: 'Writer', role: 'Developer', agent: { tool: 'claude', model: null } }] };
    const [onCodex, onClaude] = teamMembers(graph, [codex, claude]);
    expect(onCodex.levels).toBe(true);
    expect(onClaude.levels).toBeUndefined();
  });
});

import { retryChoices } from './live-chat.mjs';

describe('try again with another AI', () => {
  const orqestraAI = { provider: 'conn_orqestraai', name: 'Orqestra AI', installed: true, subscription: true, signedIn: true, billing: 'orqestra', models: [{ id: 'claude-sonnet-5', label: 'Claude Sonnet 5', efforts: [], isDefault: true }, { id: 'gpt-6.2-mini', label: 'GPT-6.2 mini', efforts: [], isDefault: false }, { id: 'gemini-3-flash', label: 'Gemini 3 Flash', efforts: [], isDefault: false }, { id: 'mystery-1', label: 'Mystery', efforts: [], isDefault: false }] };

  it('offers each tool the person can pick, on its Auto', () => {
    expect(retryChoices([claude, codex]).map(({ name, target }) => ({ name, target }))).toEqual([
      { name: 'Claude Code', target: { provider: 'claude', model: 'auto', effort: null } },
      { name: 'Codex', target: { provider: 'codex', model: 'auto', effort: null } },
    ]);
  });

  it('offers Orqestra AI by company, as the picker does, and leaves out models without a company', () => {
    const choices = retryChoices([orqestraAI]);
    expect(choices.map((c) => c.name)).toEqual(['Claude', 'ChatGPT', 'Gemini']);
    expect(choices[0].target).toEqual({ provider: 'conn_orqestraai', model: 'auto', effort: null, family: 'anthropic' });
    // The picker's logo for the row: the company's first model, and no tool logo for a company row.
    expect(choices[1]).toMatchObject({ logoModel: 'gpt-6.2-mini', logoProvider: null });
  });

  it('offers nothing when no AI can answer, and an AI that ran out of use is not offered', () => {
    expect(retryChoices([])).toEqual([]);
    expect(retryChoices([{ ...codex, exhausted: true }, claude]).map((c) => c.name)).toEqual(['Claude Code']);
  });

  it('answers with the AI picked, as the picker would send it', () => {
    const [first] = retryChoices([orqestraAI]);
    expect(effectiveTarget(first.target, [orqestraAI])).toMatchObject({ provider: 'conn_orqestraai', model: 'auto', family: 'anthropic' });
  });
});

describe('request count on the run card', () => {
  it('shows what has been used of what is allowed now, and nothing before the first request', () => {
    expect(requestsText({ budget: { mode: 'adaptive', used: 31, allowed: 45, hardLimit: null, segment: 3 } })).toBe('31 of 45 requests');
    expect(requestsText({})).toBe(null);
    // The estimate made before the start stays while later events only carry the count.
    let started = applyTeamEvent({ status: 'running', tasks: [] }, { type: 'budget', mode: 'adaptive', used: 0, allowed: 100, hardLimit: null, segment: 1, estimate: 26 });
    started = applyTeamEvent(started, { type: 'budget', mode: 'adaptive', used: 3, allowed: 100, hardLimit: null, segment: 1 });
    expect(requestsText(started)).toBe('3 of 100 requests (about 26 expected)');
    const run = applyTeamEvent({ status: 'running', tasks: [] }, { type: 'budget', mode: 'adaptive', used: 1, allowed: 100, hardLimit: null, segment: 1 });
    expect(requestsText(run)).toBe('1 of 100 requests');
  });
});

import { askerHead } from './live-chat.mjs';
describe('askerHead', () => {
  it('names who asks and the part by its title, never the task id', () => {
    const h = askerHead({ askers: [{ taskId: 't7', agentName: 'Menydesigner' }], blocker: 'Task t7 (Fix sound and animation) cannot continue without it.' });
    expect(h).toEqual({ who: 'Menydesigner', part: 'Fix sound and animation', waits: 'Your answer goes to Menydesigner, and “Fix sound and animation” continues.' });
    expect(JSON.stringify(h)).not.toContain('t7');
  });
  it('joins several askers and copes with no blocker', () => {
    expect(askerHead({ askers: [{ agentName: 'Ada' }, { agentName: 'Bo' }, { agentName: 'Ada' }] })).toEqual({ who: 'Ada and Bo', part: null, waits: null });
    expect(askerHead({}).who).toBe('A specialist');
  });
});
