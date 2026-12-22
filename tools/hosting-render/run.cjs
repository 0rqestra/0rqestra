/* eslint-disable no-undef, @typescript-eslint/no-require-imports -- a plain CommonJS script (Playwright is loaded from where it is installed), and the functions given to page.evaluate run in the browser, where window and document exist */
// See build.mjs. Scenarios: an editor of a shared app (running), a viewer, a failed deploy, nothing deployed, a log that cannot be read, and the files the running version was built from (current, moved on, unsent changes).
const { chromium } = require('playwright');
const fs = require('fs');
const S = require('path').resolve(process.argv[2] || '.');
const NODE = { sharedProjectId: '30000000-0000-4000-8000-000000000002', key: '0123456789abcdef' };
const PROJECT = `${NODE.sharedProjectId}-${NODE.key}`;
const URLX = 'https://padel-12345678.161-35-194-152.sslip.io/';
const base = { project: PROJECT, state: 'running', version: 2, versions: [1, 2], lastError: null, log: [], url: URLX, access: 'shared', owned: false, ownerId: 'o', pending: null, updatedAt: null };
const scenarios = {
  'editor-running': { canEdit: true, view: base, logs: { build: [{ attempt: 2, ok: true, at: 'x', lines: ['$ npm ci', 'added 3 packages', '$ npm run build', 'built in 2s'] }, { attempt: 1, ok: false, at: 'x', lines: ['$ npm ci', 'ENOENT: package.json'] }], runtime: [{ attempt: 0, ok: null, at: 'x', lines: ['listening on 3000', 'GET / 200', 'player joined'] }] } },
  'viewer-running': { canEdit: false, view: base, logs: {} },
  'failed': { canEdit: true, view: { ...base, state: 'failed', version: null, url: null, versions: [1], lastError: 'npm run build failed (exit 1).' }, logs: { build: [{ attempt: 3, ok: false, at: 'x', lines: ['$ npm run build', 'the build is broken on purpose'] }, { attempt: 2, ok: true, at: 'x', lines: ['built in 2s'] }], runtime: [] } },
  'not-deployed': { canEdit: true, view: { ...base, state: 'not_deployed', version: null, url: null, versions: [] }, logs: { build: [], runtime: [] } },
  'built-current': { canEdit: true, view: { ...base, workspaceVersion: 12 }, logs: {}, live: { head: 12, sync: { pending: 0, conflicts: 0 } } },
  'built-old': { canEdit: true, view: { ...base, workspaceVersion: 12 }, logs: {}, live: { head: 15, sync: { pending: 2, conflicts: 1 } } },
  'logs-error': { canEdit: true, view: base, logsError: 'Hosting could not do that. Try again in a moment.', logs: {} },
};
(async () => {
  const browser = await chromium.launch();
  const results = {};
  for (const [name, sc] of Object.entries(scenarios)) {
    const page = await browser.newPage({ viewport: { width: 1180, height: 700 }, deviceScaleFactor: 1 });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto('file://' + S + '/index.html');
    await page.evaluate(({ sc, NODE, PROJECT }) => {
      const React = window.__req('react');
      const { createRoot } = window.__req('react-dom-client');
      const { HostingBar } = window.__req('HostingBar');
      window.__calls = [];
      const rec = (n, ...a) => window.__calls.push([n, ...a]);
      window.orqestra = { hosting: {
        available: async () => true, view: async () => sc.view, onChanged: () => () => {},
        request: async (...a) => { rec('request', a[1]); return 'id'; },
        logs: async (p, kind, shared) => { rec('logs', kind, Boolean(shared)); if (sc.logsError) throw new Error(sc.logsError); return { kind, entries: sc.logs[kind] || [] }; },
        secrets: async () => [{ name: 'STRIPE_KEY', version: 1, updatedAt: null }], setSecret: async (...a) => { rec('setSecret', a[1]); return { name: a[1], version: 1 }; }, deleteSecret: async () => true,
        open: async () => rec('open'), link: async () => ({ url: 'x', minutes: 60 }), access: async () => 1, revoke: async () => 0,
      } };
      window.orqestra.teams = { live: { view: async (id, refresh) => { rec('liveView', id, refresh); if (!sc.live) throw new Error('not a Cloud project'); return sc.live; }, onEvent: () => () => {} } };
      const Icon = ({ name }) => React.createElement('span', null, name);
      createRoot(document.getElementById('root')).render(React.createElement(HostingBar, { projectId: PROJECT, Icon, notify: () => {}, shared: NODE, canEdit: sc.canEdit, onOpenFiles: () => rec('openFiles') }));
    }, { sc, NODE, PROJECT });
    await page.waitForSelector('.hosting-bar .hosting-row strong:not(:has-text("Hosting…"))', { timeout: 5000 });
    const buttons = async () => (await page.$$eval('.hosting-bar .hosting-row button', (b) => b.map((x) => x.textContent.trim()))).filter(Boolean);
    const r = { buttons: await buttons(), notes: await page.$$eval('.hosting-source', (n) => n.map((x) => `${x.className.match(/hosting-source-(\w+)/)[1]}: ${x.textContent}`)) };
    const calls = () => page.evaluate(() => window.__calls);
    const clickText = (t) => page.locator('.hosting-bar button', { hasText: t }).first().click();
    const panelText = async () => (await page.locator('.hosting-logs').first().innerText().catch(() => null));
    if (r.buttons.includes('Open Files')) { await clickText('Open Files'); r.openFilesCalled = (await calls()).some((c) => c[0] === 'openFiles'); }
    if (r.buttons.includes('Build log')) {
      await clickText('Build log'); await page.waitForTimeout(400);
      r.buildPanel = await panelText();
      const picks = await page.$$eval('.hosting-logs [role=group] button', (b) => b.map((x) => x.textContent));
      r.buildPicks = picks;
      if (picks.length > 1) { await page.locator('.hosting-logs [role=group] button').nth(1).click(); await page.waitForTimeout(100); r.buildEarlier = await panelText(); }
      await page.screenshot({ path: `${S}/${name}-build.png` });
      await clickText('Runtime log'); await page.waitForTimeout(400);
      r.runtimePanel = await panelText();
      await page.screenshot({ path: `${S}/${name}-runtime.png` });
      r.separate = r.buildPanel !== r.runtimePanel;
    }
    if (r.buttons.includes('Secrets')) { await clickText('Secrets'); await page.waitForTimeout(300); r.secretsPanel = await page.locator('.hosting-secrets').innerText(); r.secretInputIsPassword = await page.locator('input[aria-label="Secret value"]').getAttribute('type'); }
    r.calls = (await calls()).map((c) => c.join(':'));
    r.errors = errors;
    await page.screenshot({ path: `${S}/${name}.png` });
    results[name] = r;
    await page.close();
  }
  await browser.close();
  fs.writeFileSync(S + '/results.json', JSON.stringify(results, null, 1));
  console.log(JSON.stringify(results, null, 1));
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
