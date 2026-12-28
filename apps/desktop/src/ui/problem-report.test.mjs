import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { forgetErrors, noteError, recentErrors, reportText, scrub, watchErrors } from './problem-report.mjs';

// Fake secrets are put together here, so that no whole key is written in the source.
const key = (prefix) => `${prefix}${'a1B2c3D4'.repeat(4)}`;
const AT = Date.parse('2026-12-28T00:10:00Z');

beforeEach(() => forgetErrors());

describe('what a problem report leaves out', () => {
  it('hides keys, tokens, email addresses and the person’s own folder', () => {
    const jwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'c2lnbmF0dXJlLXZhbHVl'].join('.');
    const text = scrub([
      `Anthropic said no to ${key('sk-ant-')}`,
      `Supabase ${key('sb_secret_')}`,
      `GitHub ${key('ghp_')}`,
      `Authorization: Bearer ${key('x')}`,
      `session ${jwt}`,
      'https://example.test/callback?code=abc123&state=ok',
      'Mail anna.berg@example.com',
      'at /Users/anna/Projects/tennis/app.js:3:9',
      'at C:\\Users\\Anna\\AppData\\Local\\Programs\\orqestra\\app.js',
      'at file:///C:/Users/Bertil/AppData/Local/Programs/orqestra/resources/app.asar/dist/renderer/app.js:9:1',
      `blob ${'Zm9vYmFy'.repeat(8)}`,
    ].join('\n'));
    for (const secret of [key('sk-ant-'), key('sb_secret_'), key('ghp_'), key('x'), jwt, 'abc123', 'anna.berg@example.com', '/Users/anna', 'Users\\Anna', 'Bertil', 'Zm9vYmFy'.repeat(8)]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain('~/Projects/tennis/app.js:3:9');
    expect(text).toContain('file:///~/AppData/Local/Programs/orqestra/resources/app.asar/dist/renderer/app.js:9:1');
    expect(text).toContain('state=ok');
  });

  it('keeps what helps to find the problem: the words, a project id and a path in the app', () => {
    const plain = "Error invoking remote method 'teams:create-invite-link': Error: Orqestra's server cannot do this yet.";
    expect(scrub(plain)).toBe(plain);
    const id = 'run 6f1c2a9e-1b2c-4d5e-8f90-a1b2c3d4e5f6 in dist/renderer/app.js:120:33';
    expect(scrub(id)).toBe(id);
  });
});

describe('the errors a window keeps', () => {
  it('keeps the newest first, counts a repeat once, and keeps at most 20', () => {
    noteError('promise', new Error('first'), '', AT);
    noteError('promise', new Error('second'), '', AT + 1000);
    noteError('promise', new Error('second'), '', AT + 2000);
    expect(recentErrors().map((e) => [e.message, e.count])).toEqual([['second', 2], ['first', 1]]);
    for (let i = 0; i < 30; i++) noteError('error', `error ${i}`, '', AT + i);
    expect(recentErrors()).toHaveLength(20);
    expect(recentErrors()[0].message).toBe('error 29');
  });

  it('names the components React reports, and ignores the browser’s own noise', () => {
    noteError('message', new TypeError("Cannot read properties of undefined (reading 'map')"), '\n    at TaskList\n    at TeamRunCard\n    at ErrorGuard\n    at div\n    at App', AT);
    noteError('error', 'ResizeObserver loop completed with undelivered notifications.', '', AT);
    const [e] = recentErrors();
    expect(recentErrors()).toHaveLength(1);
    expect(e.where).toBe('at TaskList\nat TeamRunCard\nat ErrorGuard\nat div');
  });

  it('hears an error and a promise nobody waited for, once per window', () => {
    const target = new EventTarget();
    watchErrors(target);
    watchErrors(target);
    const thrown = new Event('error');
    thrown.error = new Error(`boom with ${key('sk-')}`);
    target.dispatchEvent(thrown);
    const rejected = new Event('unhandledrejection');
    rejected.reason = new Error('nobody waited');
    target.dispatchEvent(rejected);
    expect(recentErrors().map((e) => [e.kind, e.message, e.count])).toEqual([['promise', 'nobody waited', 1], ['error', 'boom with <key>', 1]]);
  });
});

describe('the text Copy details puts on the clipboard', () => {
  it('names the app and the computer, then each error with its time', () => {
    noteError('message', new Error('bad chart'), '\n    at Visual\n    at Markdown', AT);
    const text = reportText({ info: { appVersion: '0.2.31', flavorName: 'Orqestra', platform: 'win32', electronVersion: '39.2.0' }, now: AT + 60_000 });
    expect(text).toBe([
      'Orqestra 0.2.31 (Orqestra) on Windows, Electron 39.2.0',
      'Copied 2026-12-28T00:11:00Z',
      '',
      'Errors in this window, newest first (1):',
      '- 2026-12-28T00:10:00Z A message could not be shown: bad chart',
      '    at Visual',
      '    at Markdown',
    ].join('\n'));
  });

  it('says so when there was nothing, and names the browser on the web', () => {
    expect(reportText({ userAgent: 'Mozilla/5.0 (Macintosh) Safari/605.1.15', now: AT })).toBe('Orqestra on the web, Mozilla/5.0 (Macintosh) Safari/605.1.15\nCopied 2026-12-28T00:10:00Z\n\nThis window has had no errors since it opened.');
  });
});

describe('where the window uses it', () => {
  const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');

  it('guards the whole window and every chat message on its own', () => {
    expect(app).toContain('watchErrors(window);');
    expect(app).toContain('render(<ErrorGuard kind="window" fallback={WindowCrash}><App/></ErrorGuard>)');
    expect(app).toContain('project.messages.slice(shownFrom).map(m=><ErrorGuard key={m.id} kind="message" resetKey={m} fallback={MessageCrash}>{');
  });

  it('is offered in Help, and both files are in the interface bundle', () => {
    expect(readFileSync(new URL('./Shell.jsx', import.meta.url), 'utf8')).toContain('onClick={async () => setReportNote(await copyProblemReport())}>Copy details</button>');
    const build = readFileSync(new URL('../../scripts/build-ui.mjs', import.meta.url), 'utf8');
    expect(build).toContain("'./ErrorGuard.jsx': 'errorGuard', './problem-report.mjs': 'problemReport'");
  });

  it('copies through the main process on the desktop, where the window may not write the clipboard itself', () => {
    // main.ts grants the window only the preview's and the microphone's permissions, so the browser's own
    // clipboard write is refused there ("Write permission denied"). The web has no bridge and uses the browser's.
    const guard = readFileSync(new URL('./ErrorGuard.jsx', import.meta.url), 'utf8');
    expect(guard).toContain('const copy = window.orqestra?.chat?.copy;');
    expect(guard).toContain('const copied = copy ? await copy(text) : await navigator.clipboard.writeText(text).then(() => true);');
  });
});
