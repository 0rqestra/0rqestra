import { describe, expect, it } from 'vitest';
import { buildRunReport, callTotals, redactText, redactValue, runContext, runReportFileName, runReportText, RUN_REPORT_FORMAT } from './run-report.mjs';
import { applyTeamEvent, newTeamRun } from './live-chat.mjs';
import { readFileSync } from 'node:fs';

// Key-shaped strings are built at run time, so no literal that looks like a key is in the repository.
const fakeKey = (prefix, n = 32) => `${prefix}${'a1B2c3D4'.repeat(8).slice(0, n)}`;

describe('redactText', () => {
  it('takes the home and workspace prefixes off absolute paths', () => {
    expect(redactText('wrote /Users/anna/Projects/shop/index.html')).toBe('wrote ~/Projects/shop/index.html');
    expect(redactText('wrote /home/anna/shop/app.js and /root/.cache/x')).toBe('wrote ~/shop/app.js and ~/.cache/x');
    expect(redactText('C:\\Users\\Anna\\AppData\\Roaming\\Orqestra\\ws\\a.js')).toBe('~\\AppData\\Roaming\\Orqestra\\ws\\a.js');
    expect(redactText('at file:///C:/Users/Anna/shop/game.js:10')).toBe('at file:///~/shop/game.js:10');
    expect(redactText('D:\\work\\client\\shop\\index.html')).toBe('<path>/index.html');
    expect(redactText('/var/folders/ab/cd12/T/orq-1/shot.png')).toBe('<tmp>/orq-1/shot.png');
    expect(redactText('/tmp/orq-run-9/out/log.txt and /workspace/run/a.js')).toBe('<path>/log.txt and <path>/a.js');
    // The project's own folder, with either slash and (on Windows) in any case.
    expect(redactText('E:/Clients/Shop/src/a.js', { roots: ['e:\\clients\\shop'] })).toBe('<project>/src/a.js');
  });
  it('leaves relative paths, routes and URLs alone', () => {
    expect(redactText('GET /api/items failed in src/ui/App.jsx; see https://github.com/home/readme')).toBe('GET /api/items failed in src/ui/App.jsx; see https://github.com/home/readme');
  });
  it('replaces anything shaped like a key, token or password', () => {
    const cases = [fakeKey('sk-ant-api03-'), fakeKey('sk-proj-'), fakeKey('ghp_', 36), fakeKey('github_pat_', 40), `xoxb-${'1234567890'}-abcdefghij`, 'AKIA' + 'ABCDEFGHIJKLMNOP', 'AIza' + 'b'.repeat(35), fakeKey('sk_live_', 24), `eyJ${'h'.repeat(12)}.eyJ${'p'.repeat(12)}.${'s'.repeat(16)}`, fakeKey('', 48)];
    for (const secret of cases) {
      const out = redactText(`the value was ${secret} here`);
      expect(out).not.toContain(secret);
      expect(out).toContain('[redacted]');
    }
    expect(redactText('Authorization: Bearer abcdefghijklmnop1234')).toBe('Authorization: Bearer [redacted]');
    expect(redactText('API_KEY=hunter2hunter2 and password: "correct-horse"')).toBe('API_KEY=[redacted] and password: "[redacted]"');
    expect(redactText('https://anna:s3cretpass@example.com/x')).toBe('https://[redacted]@example.com/x');
    expect(redactText(`-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----`)).toBe('[redacted]');
    // Counts and ordinary words stay.
    expect(redactText('inputTokens: 123456, author: Anna, 3 tokens left')).toBe('inputTokens: 123456, author: Anna, 3 tokens left');
  });
  it('cuts long text', () => {
    expect(redactText('x'.repeat(5000))).toHaveLength(4001);
  });
});

describe('redactValue', () => {
  it('cleans every string, replaces secret-named keys, and drops what JSON cannot hold', () => {
    const out = redactValue({ apiKey: 'plain-looking', token: 'abc', inputTokens: 12, nested: { path: '/home/anna/x.js', list: ['/Users/bob/y'] }, fn: () => 1, gone: undefined, n: Infinity });
    expect(out).toEqual({ apiKey: '[redacted]', token: '[redacted]', inputTokens: 12, nested: { path: '~/x.js', list: ['~/y'] }, n: null });
  });
});

const plan = { goal: 'A plant shop', products: [{ id: 'shop', name: 'Plant shop', folder: 'shop' }], brief: { vision: 'Calm and fast' }, tasks: [{ id: 'page', title: 'Page', role: 'Developer', goal: 'Build the page', deliverables: ['shop/index.html'], dependsOn: [], product: 'shop', model: 'opus', effort: 'high' }] };
const planText = `Here is the plan, and some chat around it.\n<orqestra-plan>${JSON.stringify(plan)}</orqestra-plan>`;
function finishedRun() {
  let r = newTeamRun('run-1', plan, 1_000, null, { by: 'Manager', name: 'Manager', tool: 'claude', model: 'opus', effort: 'high', elapsedMs: 900, usage: { inputTokens: 10, outputTokens: 5 } });
  const events = [
    { type: 'mode', mode: 'solo', why: 'One builder does the parts in order.' },
    { type: 'task', taskId: 'page', status: 'working', agentId: 'dev', tool: 'codex', attempt: 1 },
    { type: 'usage', entry: { seq: 2, taskId: 'page', agentId: 'rev', agentName: 'Reviewer', role: 'Reviewer', tool: 'claude', model: 'opus', effort: 'high', kind: 'review', attempt: 1, outcome: 'completed', inputTokens: 300, cachedInputTokens: null, outputTokens: 40, costMicros: null, timing: { queueMs: 0, firstOutputMs: 800, durationMs: 2000 } } },
    { type: 'usage', entry: { seq: 1, taskId: 'page', agentId: 'dev', agentName: 'Developer', role: 'Developer', tool: 'codex', model: 'gpt-5', effort: 'medium', kind: 'work', attempt: 1, outcome: 'completed', inputTokens: 1000, cachedInputTokens: 200, outputTokens: 500, costMicros: 1500, timing: { queueMs: 100, firstOutputMs: 1200, durationMs: 9000 }, promptChars: 4000, sections: { mission: 1000 } } },
    { type: 'files', taskId: 'page', files: [{ path: 'shop/index.html', bytes: 900 }] },
    { type: 'review', taskId: 'page', reviewerId: 'rev', approved: false, problems: ['The button in /home/anna/shop/index.html is cut off'] },
    { type: 'review', taskId: 'page', reviewerId: 'rev', approved: true, problems: [] },
    { type: 'task', taskId: 'page', status: 'done', agentId: 'dev', attempt: 2 },
    { type: 'budget', mode: 'calls', used: 2, allowed: 20, hardLimit: 40, segment: 1 },
    { type: 'visual', productId: 'shop', name: 'Plant shop', state: 'skipped', round: 0, fixed: 0, problems: [], note: 'it is a Node app with a dev server' },
    { type: 'run-finished', status: 'done', summary: 'Not checked visually (Plant shop): it is a Node app with a dev server', files: [{ path: 'shop/index.html', bytes: 900 }], calls: 2, usage: { inputTokens: 1300, outputTokens: 540 }, verification: { build: 'not_run', tests: 'not_run', reviewed: 1, unreviewed: 0 }, integration: { state: 'passed', note: 'ok', problems: [] } },
  ];
  events.forEach((e, i) => { r = applyTeamEvent(r, e, 2_000 + i * 1000); });
  return r;
}
const chat = (run) => [
  { id: 'u0', kind: 'user', text: 'Something earlier that is not part of this run' },
  { id: 'a0', kind: 'assistant', text: 'An earlier answer' },
  { id: 'u1', kind: 'user', text: 'Build me a plant shop. My key is ' + fakeKey('sk-ant-api03-') },
  { id: 'a1', kind: 'assistant', text: planText, planStarted: run.id },
  { id: 't1', kind: 'team', run },
  { id: 'a2', kind: 'assistant', text: 'A later reply with /Users/anna/secret-plans.txt' },
];

describe('runContext', () => {
  it('finds the request before the plan and the plan itself', () => {
    const run = finishedRun();
    const c = runContext(chat(run), run.id);
    expect(c.request.id).toBe('u1');
    expect(c.plan.goal).toBe('A plant shop');
    expect(runContext([], 'x')).toEqual({ request: null, plan: null, planRequest: null, plannedBy: null });
  });
});

describe('buildRunReport', () => {
  const run = finishedRun();
  const report = buildRunReport({ run, messages: chat(run), nameOf: (id) => ({ dev: 'Developer', rev: 'Reviewer' })[id], app: { version: '1.2.3', platform: 'win32' }, at: Date.UTC(2027, 0, 1) });
  it('holds the plan, the brief, the mode and every call with its model, level, tokens, cost and time', () => {
    expect(report.format).toBe(RUN_REPORT_FORMAT);
    expect(report.exportedAt).toBe('2027-01-01T00:00:00.000Z');
    expect(report.app).toEqual({ version: '1.2.3', platform: 'win32', web: false });
    expect(report.plan).toMatchObject({ goal: 'A plant shop', brief: { vision: 'Calm and fast' }, tasks: [{ id: 'page', model: 'opus', effort: 'high' }] });
    expect(report.planning).toMatchObject({ by: 'Manager', tool: 'claude', model: 'opus', effort: 'high', elapsedMs: 900 });
    expect(report.mode).toEqual({ mode: 'solo', why: 'One builder does the parts in order.' });
    expect(report.calls.map((c) => c.seq)).toEqual([1, 2]);
    expect(report.calls[0]).toEqual({ seq: 1, role: 'Developer', task: 'page', agent: 'Developer', agentId: 'dev', tool: 'codex', model: 'gpt-5', effort: 'medium', kind: 'work', attempt: 1, outcome: 'completed', tokens: { input: 1000, cached: 200, output: 500 }, costMicros: 1500, timing: { queueMs: 100, firstOutputMs: 1200, durationMs: 9000 }, promptChars: 4000, sections: { mission: 1000 } });
    expect(report.totals.fromCalls).toMatchObject({ calls: 2, inputTokens: 1300, outputTokens: 540, costMicros: 1500, durationMs: 11000, withoutCost: 1 });
    expect(report.spend.budget).toMatchObject({ used: 2, allowed: 20, hardLimit: 40 });
  });
  it('holds the reviews and findings, what was checked and what was not', () => {
    expect(report.tasks[0]).toMatchObject({ id: 'page', status: 'done', agent: 'Developer', review: { approved: true }, foundAndFixed: ['The button in ~/shop/index.html is cut off'] });
    expect(report.tasks[0].reviews.rev).toMatchObject({ reviewer: 'Reviewer', approved: true });
    expect(report.checks.visual).toEqual([{ product: 'shop', name: 'Plant shop', state: 'skipped', rounds: 0, fixed: 0, problems: [], reason: 'it is a Node app with a dev server' }]);
    expect(report.checks.tests.state).toBe('not_run');
    expect(report.checks.integration.state).toBe('passed');
    expect(report.verification).toMatchObject({ build: 'not_run', reviewed: 1 });
    expect(report.run).toMatchObject({ id: 'run-1', status: 'done', startedAt: '1970-01-01T00:00:01.000Z' });
    expect(report.run.durationMs).toBeGreaterThan(0);
    expect(report.timeline.length).toBeGreaterThan(0);
    expect(report.files).toEqual(['shop/index.html']);
  });
  it('keeps only the request and the plan of the chat, with no keys and no home folders', () => {
    const text = runReportText(report);
    expect(report.request.text).toBe('Build me a plant shop. My key is [redacted]');
    expect(text).not.toContain('Something earlier');
    expect(text).not.toContain('some chat around it');
    expect(text).not.toContain('A later reply');
    expect(text).not.toContain(fakeKey('sk-ant-api03-'));
    expect(text).not.toMatch(/\/Users\/|\/home\/|C:\\\\Users/);
    expect(JSON.parse(text)).toEqual(report);
  });
  it('leaves agents\' answers out of the ledger, keeping who answered and how long', () => {
    const r = buildRunReport({ run, messages: [], details: { results: { page: { status: 'done', summary: 'ok' } }, checks: null, finished: null, details: [{ taskId: 'page', kind: 'work', agent: 'dev', attempt: 1, outcome: 'completed', text: 'My whole answer, with /home/anna/x' }, { taskId: 'page', kind: 'usage:work', agent: 'dev', text: '' }] } });
    expect(r.ledger.answers).toEqual([{ task: 'page', kind: 'work', agent: 'dev', attempt: 1, outcome: 'completed', chars: 34 }]);
    expect(runReportText(r)).not.toContain('My whole answer');
    // Without the plan message the plan is taken from the run, and said to be.
    expect(r.plan).toMatchObject({ goal: 'A plant shop', fromRun: true });
    expect(r.request).toBeNull();
  });
  it('refuses nothing to export, and names the file from the run', () => {
    expect(() => buildRunReport({})).toThrow('There is no run to export.');
    expect(runReportFileName(run)).toBe('Run report 1970-01-01-00-00 run-1.json');
    expect(runReportFileName({ id: '../x' })).toBe('Run report run x.json');
  });
});

describe('callTotals', () => {
  it('leaves calls without numbers out of the sums and counts them', () => {
    const t = callTotals([{ tool: 'claude', model: null, effort: null, attempt: 2, outcome: 'failed', tokens: { input: null, cached: null, output: null }, costMicros: null, timing: null }]);
    expect(t).toMatchObject({ calls: 1, failed: 1, retries: 1, inputTokens: 0, withoutTokens: 1, withoutCost: 1 });
  });
});

describe('the run card offers it, and the app saves it', () => {
  const card = readFileSync(new URL('./TeamRun.jsx', import.meta.url), 'utf8');
  const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
  it('has the button under the finished run\'s details', () => {
    expect(card).toContain('{onExportReport && !running && <button type="button" className="show-more"');
    expect(card).toContain('>Export run report</button>}');
  });
  it('saves it like Export chat on the desktop and downloads it in the web app', () => {
    const fn = app.slice(app.indexOf('async function exportRunReport(run)'), app.indexOf('// Chats brought in'));
    expect(fn).toContain('buildRunReport({run,messages:project.messages,nameOf,details,');
    expect(fn).toContain("downloadFile(document,URL,name,text,'application/json;charset=utf-8')");
    expect(fn).toContain('window.orqestra?.chat?.exportChat');
    expect(app).toContain('onExportReport={()=>void exportRunReport(m.run)}');
  });
  it('calls a project published only after a real deploy (G12)', () => {
    expect(app).toContain('published={publishedOf(hostedApps.map(a=>delivery.seen[a.id]?.view))}');
    expect(app).not.toContain("hostedApps.length>0&&configOf(project.id)?.hosting==='cloud')}");
  });
});
