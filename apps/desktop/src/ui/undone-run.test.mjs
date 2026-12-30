import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { undoneText } from './calm-run.mjs';

// A run whose changes were undone: its card said "Changes undone." under the Open preview and Details buttons, with
// nothing where "Done" had stood, so it read as two buttons and a stray line. The plan's "Plan" toggle had no sign that
// it opens, unlike "Details ›" beside it.
const read = (file) => fs.readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('an undone run', () => {
  it('says what Undo put back', () => {
    expect(undoneText({ restored: ['padel/index.html'], removed: [] })).toBe('Undone: 1 file is back as it was before this run.');
    expect(undoneText({ restored: ['a.html'], removed: ['b.css', 'c.js'] })).toBe('Undone: 3 files are back as they were before this run.');
    // An older run saved without the lists, or nothing to put back.
    expect(undoneText({ at: 1 })).toBe('Changes undone.');
    expect(undoneText({ restored: [], removed: [] })).toBe('Changes undone.');
    expect(undoneText(true)).toBe('Changes undone.');
  });

  it('says it at the top of the card, where "Done" stood, and no longer under the buttons', () => {
    const jsx = read('TeamRun.jsx');
    const done = jsx.indexOf("{!running && !attention && !run.direct && !run.undone && !unfinished && run.status === 'done' && <RunDone run={run} rest={rest} published={published} />}");
    const undone = jsx.indexOf('{!running && run.undone && <p className="chat-work-notice run-done run-undone" role="status">');
    expect(done).toBeGreaterThan(0);
    expect(undone).toBeGreaterThan(done);
    expect(undone).toBeLessThan(jsx.indexOf('<div className="chat-work-toolbar">', done));
    expect(jsx).toContain('{undoneText(run.undone)}</p>}');
    expect(jsx).not.toContain('{run.undone && <p className="chat-work-notice" role="status">Changes undone.</p>}');
    expect(read('livechat.css')).toContain('.run-undone>svg{color:var(--shell-muted)}');
  });

  it('offers no Resume: the files it would continue from are gone', () => {
    expect(read('TeamRun.jsx')).toContain("{(run.status === 'paused' || run.interrupted || (run.status === 'failed' && run.pause)) && !run.undone && recovery?.onResume && <button");
  });

  it('gives the plan\u2019s toggle the chevron Details has', () => {
    const css = read('livechat.css');
    expect(css).toContain('.messages .plan-actions>.show-more::after{content:"";width:5px;height:5px;border-right:1px solid currentColor;border-bottom:1px solid currentColor;transform:rotate(-45deg);margin-right:3px}');
    expect(css).toContain('.messages .plan-actions>.show-more[aria-expanded="true"]::after{transform:rotate(45deg)}');
    expect(read('TeamRun.jsx')).toContain('<button type="button" className="show-more" aria-expanded={details} onClick={() => setDetails(!details)}>{details ? \'Hide plan\' : \'Plan\'}</button>');
  });
});
