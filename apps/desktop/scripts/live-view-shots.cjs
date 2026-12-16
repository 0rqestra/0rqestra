/* eslint-disable @typescript-eslint/no-require-imports */
// Screenshots of the live view with two simulated people (Edwin builds, Anna looks), made with the real
// LiveView component and the real stylesheets. The data comes from the simulator:
//   $env:LIVE_SHOTS_OUT="<abs path>\data.json"; npx vitest run apps/desktop/src/main/live/live-shots.test.ts
//   npm run build; npx electron scripts/live-view-shots.cjs <data.json> <output folder>
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const src = path.join(root, 'src', 'ui');
const dist = path.join(root, 'dist', 'renderer');
const [dataFile, outDir] = process.argv.slice(2);
if (!dataFile || !outDir) throw new Error('Usage: electron scripts/live-view-shots.cjs <data.json> <output folder>');
const data = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
fs.mkdirSync(outDir, { recursive: true });

const compile = (file, jsx) => ts.transpileModule(fs.readFileSync(path.join(src, file), 'utf8'), { fileName: file.replace(/\.mjs$/, '.js'), compilerOptions: { jsx: jsx ? ts.JsxEmit.React : undefined, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023, esModuleInterop: true } }).outputText;
const vendor = (n) => fs.readFileSync(path.join(root, 'vendor', 'react', `${n}.js`), 'utf8');
const harness = `
const React = require('react'); const { createRoot } = require('react-dom-client'); const { LiveDialog } = require('./LiveView.jsx');
const D = window.__DATA__; const q = new URLSearchParams(location.hash.slice(1)); const who = q.get('who') || 'anna'; const mode = q.get('mode') || 'collaborate';
let view = who === 'anna' ? D.annaView : D.edwinView;
view = { ...view, mode, notes: view.notes.map((n) => mode === 'watch' && n.kind !== 'comment' ? { ...n, status: 'noted', reason: null } : n) };
const file = who === 'anna' ? D.annaFile : { ...D.annaFile, diff: null, byName: 'Edwin' };
const api = { view: async () => view, openFile: async () => file, seen: async () => {}, setMode: async () => view, addNote: async () => view, decide: async () => view, proposedEdit: async () => ({}), publishPreview: async () => D.publish, publish: async () => ({}), previewStart: async () => ({ state: 'docker', message: 'Docker is not running.' }), onEvent: () => () => {} };
const Icon = ({ name }) => React.createElement('span', { 'aria-hidden': true }, name === 'close' ? '×' : '');
createRoot(document.getElementById('root')).render(React.createElement('div', { className: 'modal-scrim' }, React.createElement('div', { className: 'modal', role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'dialog-title' }, React.createElement(LiveDialog, { api, sharedProjectId: 'p', Icon, notify: () => {}, onClose: () => {} }))));
`;
const modules = { react: vendor('react'), 'react-dom': vendor('react-dom'), 'react-dom-client': vendor('react-dom-client'), scheduler: vendor('scheduler'), liveViewUI: compile('LiveView.jsx', true), liveViewText: compile('live-ui.mjs', false), harness };
const aliases = { './LiveView.jsx': 'liveViewUI', './live-ui.mjs': 'liveViewText', 'react-dom/client': 'react-dom-client', 'next/dist/compiled/react': 'react', 'next/dist/compiled/react-dom': 'react-dom', 'next/dist/compiled/scheduler': 'scheduler' };
const body = Object.entries(modules).map(([k, c]) => `${JSON.stringify(k)}:function(module,exports,require){\n${c}\n}`).join(',\n');
fs.writeFileSync(path.join(dist, 'live-harness.js'), `window.__DATA__=${JSON.stringify(data)};(()=>{'use strict';const modules={${body}};const cache={};const aliases=${JSON.stringify(aliases)};function require(n){n=aliases[n]||n;if(cache[n])return cache[n].exports;if(!modules[n])throw Error('Unknown module '+n);const m=cache[n]={exports:{}};modules[n](m,m.exports,require);return m.exports;}require('harness');})();`);
const css = ['app.css', 'theme.css', 'look.css', 'shell.css', 'live-view.css'].map((f) => `<link rel="stylesheet" href="${f}">`).join('');
fs.writeFileSync(path.join(dist, 'live-harness.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Live view</title>${css}</head><body><div id="root"></div><script src="live-harness.js"></script></body></html>`);

const shots = [
  { name: '1-partner-reads-file-light', hash: 'who=anna&mode=collaborate', theme: 'light', run: `document.querySelector('[role=tab]:nth-child(1)').click()` },
  { name: '2-partner-diff-light', hash: 'who=anna&mode=collaborate', theme: 'light', run: '' },
  { name: '3-builder-idea-queue-light', hash: 'who=edwin&mode=collaborate', theme: 'light', run: '' },
  { name: '4-partner-diff-dark', hash: 'who=anna&mode=collaborate', theme: 'dark', run: '' },
  { name: '5-builder-publish-dark', hash: 'who=edwin&mode=collaborate', theme: 'dark', run: `[...document.querySelectorAll('button')].find((b) => /Publish to GitHub/.test(b.textContent)).click()` },
  { name: '6-builder-watch-only-light', hash: 'who=edwin&mode=watch', theme: 'light', run: '' },
  { name: '7-builder-queue-dark', hash: 'who=edwin&mode=collaborate', theme: 'dark', run: '' },
];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1280, height: 900, show: true, x: 40, y: 40, focusable: false, webPreferences: { backgroundThrottling: false } });
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 2) process.stderr.write(`[page] ${message}\n`); });
  for (const s of shots) {
    await win.loadURL(`${require('node:url').pathToFileURL(path.join(dist, 'live-harness.html')).href}?s=${encodeURIComponent(s.name)}#${s.hash}`);
    await win.webContents.executeJavaScript(`document.documentElement.dataset.theme=${JSON.stringify(s.theme)};document.documentElement.style.colorScheme=${JSON.stringify(s.theme)};const st=document.createElement('style');st.textContent='*,*::before,*::after{animation:none!important;transition:none!important}';document.head.appendChild(st);`);
    await wait(500);
    // Open the changed file the way a person would: click it in the tree.
    await win.webContents.executeJavaScript(`(() => { const f = [...document.querySelectorAll('[role=treeitem]')].find((b) => /index\\.js/.test(b.textContent)); if (f) f.click(); })()`);
    await wait(900);
    if (s.run) { await win.webContents.executeJavaScript(s.run); await wait(900); }
    if (process.env.LIVE_SHOTS_DEBUG) process.stderr.write(`[debug] ${s.name} publish=${await win.webContents.executeJavaScript("String(!!document.querySelector('.lv-publish'))")} scroll=${await win.webContents.executeJavaScript('document.querySelector(".modal").scrollHeight+"/"+document.querySelector(".modal").clientHeight')}\n`);
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(outDir, `${s.name}.png`), img.toPNG());
  }
  win.destroy();
  fs.rmSync(path.join(dist, 'live-harness.js'), { force: true });
  fs.rmSync(path.join(dist, 'live-harness.html'), { force: true });
  app.quit();
});
