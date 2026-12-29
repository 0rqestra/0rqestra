import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { limitedRuns, nextResume, RESUME_MARGIN_MS, resumeAt } from './auto-resume.mjs';
import { RESET_MARGIN_MS } from '../main/team/auto-resume.ts';

const limited = (resetsAt) => ({ id: 't1', status: 'blocked', reason: { kind: 'usage_limit', ...(resetsAt ? { resetsAt } : {}) } });
const run = (more = {}) => ({ id: 'r1', status: 'failed', tasks: [limited(1000)], ...more });
const project = (...messages) => ({ id: 'p1', messages });
const source = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');

describe('continuing after a usage limit', () => {
  it('waits for the earliest known reset and the same margin as the main process', () => {
    expect(RESUME_MARGIN_MS).toBe(RESET_MARGIN_MS);
    expect(resumeAt(run({ tasks: [limited(2000), limited(1000), limited(null)] }))).toBe(1_000_000 + RESUME_MARGIN_MS);
  });
  it('leaves every other run to the person', () => {
    for (const other of [run({ tasks: [limited(null)] }), run({ status: 'stopped' }), run({ status: 'running' }), run({ status: 'done' }), run({ undone: { at: 1 } }), run({ autoReplan: 'sent' }), run({ tasks: [{ status: 'failed', reason: { kind: 'review_rejected', resetsAt: 1000 } }] }), null]) expect(resumeAt(other)).toBeNull();
  });
  it('looks only at the newest run of a project', () => {
    expect(limitedRuns([project({ id: 'm1', kind: 'team', run: run() }, { id: 'm2', kind: 'user' })])).toMatchObject([{ projectId: 'p1', messageId: 'm1' }]);
    expect(limitedRuns([project({ id: 'm1', kind: 'team', run: run() }, { id: 'm2', kind: 'team', run: run({ id: 'r2', status: 'done' }) })])).toEqual([]);
  });
  it('asks once per limit after a never, and later when told so', () => {
    const runs = limitedRuns([project({ id: 'm1', kind: 'team', run: run() })]);
    expect(nextResume(runs, new Map([[runs[0].key, Infinity]]))).toBeNull();
    expect(nextResume(runs, new Map([[runs[0].key, 9e9]])).at).toBe(9e9);
  });
  it('is asked for only while the setting is on, never in the customer app, and is shown in Settings and on the card', () => {
    const app = source('./App.jsx');
    expect(app).toContain('if(!aiSettings.resumeAfterLimit||flavor.commercial||!window.orqestra?.team?.retry)return;');
    expect(app).toContain('agents:teamAgents(proj.graph,list),modelsOff:modelsOffFor(r.projectId),auto:true,...retrySettings()');
    expect(source('./Shell.jsx')).toMatch(/aria-label="Continue after a usage limit" checked=\{aiSettings\.resumeAfterLimit === true\}/);
    expect(source('./TeamRun.jsx')).toContain('Continue by itself after the reset');
  });
});
