// An instruction the app sends to the Manager by itself (automatic recovery) is not the person's message: the chat
// shows one quiet line for it, with the full text behind it, instead of a long bubble in the person's place.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { autoStep } from './calm-run.mjs';
import { replanMessage } from './live-chat.mjs';

const read = (name) => fs.readFileSync(new URL(name, import.meta.url), 'utf8');

describe('autoStep', () => {
  it('gives the person\'s own messages no step: they stay their bubble', () => {
    expect(autoStep({ kind: 'user', text: 'Build a padel site' })).toBeNull();
    expect(autoStep({ kind: 'assistant', text: 'Hi', auto: 'replan' })).toBeNull();
    expect(autoStep(null)).toBeNull();
  });

  it('gives a re-plan and a decision request one short line each, never the instruction itself', () => {
    const run = { goal: 'Dogfight', summary: '1 of 3 tasks done.', files: [], tasks: [{ id: 't2', title: 'Effects', role: 'Developer', status: 'failed', note: 'No changes', files: [] }] };
    const text = replanMessage(run);
    const replan = autoStep({ kind: 'user', auto: 'replan', text });
    expect(replan).toEqual({ icon: 'retry', text: 'Sent what is left to the Manager for another round' });
    expect(replan.text).not.toContain('Make a new plan');
    expect(autoStep({ kind: 'user', auto: 'decision', text: 'The team needs your decision on …' })).toEqual({ icon: 'chat', text: 'Asked the Manager to decide how to go on' });
  });
});

describe('the chat draws automatic messages as a quiet line', () => {
  it('sends a user message marked auto to AutoStep, before the bubble branch', () => {
    const app = read('./App.jsx');
    const step = app.indexOf("m.kind==='user'&&m.auto?<AutoStep key={m.id} m={m} Icon={Icon}/>");
    expect(step).toBeGreaterThan(-1);
    expect(app.indexOf('<div className={`message message-${m.kind}`} key={m.id}>', step)).toBeGreaterThan(step);
  });

  it('keeps the full text one click away, in a disclosure', () => {
    const jsx = read('./TeamRun.jsx');
    const body = jsx.slice(jsx.indexOf('export function AutoStep'), jsx.indexOf('export function PlanCard'));
    expect(body).toContain('<details className="auto-step">');
    expect(body).toContain('<summary>');
    expect(body).toContain('<div className="auto-step-text">{m.text}</div>');
    const css = read('./livechat.css');
    expect(css).toContain('.auto-step>summary{');
    expect(css).toMatch(/\.auto-step>summary:focus-visible\{outline:2px solid/);
    expect(css).toMatch(/\.auto-step-text\{[^}]*max-height:280px;overflow:auto/);
  });

  it('offers no manual "fix it" while automatic recovery already handles the run', () => {
    const jsx = read('./TeamRun.jsx');
    expect(jsx).toContain("const handled = run.autoReplan === 'sent' || run.autoReplan === 'decision';");
    expect(jsx).toContain("{run.status === 'failed' && onReplan && !handled && <button");
  });
});
