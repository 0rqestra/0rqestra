import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { replanAnswered, runEndMessage } from './calm-run.mjs';

// A run whose part failed, after which the app asked the Manager how to go on (seen in the real app: the Manager's answer
// had no plan, and the run kept saying "I am planning another round" with no button, for good).
const failed = { id: 'r1', status: 'failed', goal: 'Padel', files: [], startedAt: 1, tasks: [{ id: 't1', title: 'Build the booking page', role: 'Developer', status: 'failed', agentId: 'dev', files: [], note: 'padel/index.html is missing' }], autoReplan: 'decision' };
const chat = (...after) => [
  { id: 'u1', kind: 'user', text: 'Build a small padel booking page' },
  { id: 'a1', kind: 'assistant', status: 'done', text: 'Here is the plan.' },
  { id: 'm1', kind: 'team', run: failed },
  { id: 'u2', kind: 'user', auto: 'decision', text: 'The team needs your decision…' },
  ...after,
];
const answer = (text, status = 'done', more = {}) => ({ id: `a${Math.random()}`, kind: 'assistant', status, text, ...more });

describe('replanAnswered', () => {
  it('sees that the Manager answered the request without a plan', () => {
    expect(replanAnswered(chat(answer('Everything is done.')), 'm1')).toBe(true);
    // The answer failed (a usage limit, the connection): no round is coming either.
    expect(replanAnswered(chat(answer('', 'failed')), 'm1')).toBe(true);
  });

  it('keeps the round while it is coming', () => {
    expect(replanAnswered(chat(), 'm1')).toBe(false);
    expect(replanAnswered(chat(answer('Let me', 'streaming')), 'm1')).toBe(false);
    expect(replanAnswered(chat(answer('Here is a new plan.\n\n<orqestra-plan>{"goal":"x","tasks":[]}</orqestra-plan>')), 'm1')).toBe(false);
    expect(replanAnswered(chat(answer('<orqestra-plan-request>{"brief":"Fix it"}</orqestra-plan-request>')), 'm1')).toBe(false);
    expect(replanAnswered(chat(answer('', 'done', { planning: { status: 'running' } })), 'm1')).toBe(false);
    // A question to the person: the round continues with their answer.
    expect(replanAnswered(chat(answer('One thing first.\n\n<orqestra-question>{"question":"Which day?","options":[{"label":"Friday"}]}</orqestra-question>')), 'm1')).toBe(false);
  });

  it('follows the latest request, and a later run is the round that came', () => {
    // The person asked again with the card's button, and that answer is still coming.
    expect(replanAnswered(chat(answer('Everything is done.'), { id: 'u3', kind: 'user', auto: 'replan', text: 'Continue' }, answer('', 'streaming')), 'm1')).toBe(false);
    expect(replanAnswered(chat(answer('Everything is done.'), { id: 'u3', kind: 'user', auto: 'replan', text: 'Continue' }, answer('I cannot.')), 'm1')).toBe(true);
    expect(replanAnswered([...chat(answer('Here.')).slice(0, 3), { id: 'm2', kind: 'team', run: { ...failed, id: 'r2', autoReplan: null } }], 'm1')).toBe(false);
    // A run nobody asked about, or not marked, is left alone.
    expect(replanAnswered(chat(answer('Everything is done.')).map((m) => (m.id === 'm1' ? { ...m, run: { ...failed, autoReplan: null } } : m)), 'm1')).toBe(false);
    expect(replanAnswered(chat(answer('x')), 'nope')).toBe(false);
    expect(replanAnswered(null, 'm1')).toBe(false);
  });

  it('turns the promise into what is not finished, and the card into one with its button', () => {
    expect(runEndMessage(failed).text).toBe('0 of 1 parts are finished. I am planning another round for “Build the booking page”.');
    const shown = runEndMessage({ ...failed, autoReplan: { stopped: 'answered' } });
    expect(shown.tone).toBe('failed');
    expect(shown.text).toMatch(/^Not finished: 0 of 1 parts are done\./);
    expect(shown.text).not.toContain('planning another round');
    const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(app).toContain("<TeamRunCard key={m.id} run={replanAnswered(project.messages,m.id)?{...m.run,autoReplan:{stopped:'answered'}}:m.run} ");
    const card = readFileSync(new URL('./TeamRun.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(card).toContain("const handled = run.autoReplan === 'sent' || run.autoReplan === 'decision';");
  });
});
