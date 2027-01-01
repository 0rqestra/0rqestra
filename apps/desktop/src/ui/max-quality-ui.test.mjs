import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyTeamEvent, newTeamRun } from './live-chat.mjs';

// Max quality (main/team/best-of.ts) in the window: the plan card's switch, and the run card's line with both builds.
const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const plan = { goal: 'A page', tasks: [{ id: 't1', title: 'Page', role: 'Builder', goal: 'Write it.' }] };
const state = { phase: 'done', winner: 'A', line: 'Built twice: A (Claude Code) scored 82, B (Codex) scored 71; kept A.', improvements: ['Add a title bar'], notes: [], candidates: [{ label: 'A', name: 'Claude Code', status: 'done', score: 82, calls: 4 }, { label: 'B', name: 'Codex', status: 'done', score: 71, calls: 5, secret: 'dropped' }] };

describe('Max quality in the window', () => {
  it('keeps the verdict on the run, with plain fields only', () => {
    const run = applyTeamEvent(newTeamRun('r1', plan, 1), { type: 'best-of', state });
    expect(run.bestOf.line).toBe(state.line);
    expect(run.bestOf.winner).toBe('A');
    expect(run.bestOf.candidates.map((c) => [c.label, c.score])).toEqual([['A', 82], ['B', 71]]);
    expect(run.bestOf.candidates[1].secret).toBeUndefined();
    expect(applyTeamEvent(run, { type: 'best-of' }).bestOf).toBe(run.bestOf);
  });
  it('shows the line on the run card and offers the switch on the plan card only when main says it can run', () => {
    const card = read('./TeamRun.jsx');
    expect(card).toContain('<strong>Max quality:</strong> {run.bestOf.line}');
    expect(card).toContain("disabled={!quality.available}");
    expect(card).toContain('Two AIs build it separately and the better result is kept (about twice the usage)');
    const app = read('./App.jsx');
    expect(app).toContain('...(source?.maxQuality?{maxQuality:true}:{})');
  });
});

