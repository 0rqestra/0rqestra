// Renders the REAL hosting row (apps/desktop/src/ui/HostingBar.jsx, compiled the way the app's own offline builder does, with the app's own CSS) in a
// browser with a stub of the preload API, so a person can see and click what the row shows. Not part of CI; needs Playwright with Chromium.
//   node tools/hosting-render/build.mjs <folder>   then   node tools/hosting-render/run.cjs <folder>   (screenshots and results.json land in <folder>)
// Builds a page that renders the REAL HostingBar (compiled the way the app's own offline builder does) with a stub of the preload API.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const root = path.join(repo, 'apps/desktop');
const src = path.join(root, 'src', 'ui');
const out = process.argv[2];
const jsx = { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023, esModuleInterop: true };
const plain = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023 };
const compile = (file, o) => ts.transpileModule(fs.readFileSync(path.join(src, file), 'utf8'), { fileName: file.replace(/.mjs$/, '.js'), compilerOptions: o }).outputText;
const mods = {
  react: fs.readFileSync(path.join(root, 'vendor/react/react.js'), 'utf8'),
  'react-dom': fs.readFileSync(path.join(root, 'vendor/react/react-dom.js'), 'utf8'),
  'react-dom-client': fs.readFileSync(path.join(root, 'vendor/react/react-dom-client.js'), 'utf8'),
  scheduler: fs.readFileSync(path.join(root, 'vendor/react/scheduler.js'), 'utf8'),
  'HostingBar': compile('HostingBar.jsx', jsx),
  'hosting-ui': compile('hosting-ui.mjs', plain),
  'Confirm': compile('Confirm.jsx', jsx),
  'confirm-ui': compile('confirm-ui.mjs', plain),
};
const css = ['theme.css', 'app.css', 'shell.css', 'livechat.css'].map((f) => fs.readFileSync(path.join(src, f), 'utf8')).join('\n');
const registry = Object.entries(mods).map(([k, v]) => `${JSON.stringify(k)}: function (module, exports, require) {\n${v}\n}`).join(',\n');
const html = `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style><style>body{padding:16px;max-width:1100px}</style></head><body><div id="root"></div><script>
const defs = {${registry}};
const cache = {};
function req(id) {
  let key = id.replace(/^\\.\\//, '').replace(/\\.(jsx|mjs|js)$/, '');
  if (key.startsWith('next/dist/compiled/')) key = key.split('/').pop();
  if (key === 'react/jsx-runtime' || key === 'react/jsx-dev-runtime') key = 'react';
  if (!defs[key]) throw new Error('no module ' + id);
  if (!cache[key]) { const m = { exports: {} }; cache[key] = m; defs[key].call(m.exports, m, m.exports, req); }
  return cache[key].exports;
}
window.__req = req;
</script><script>${''}</script></body></html>`;
fs.writeFileSync(path.join(out, 'index.html'), html);
console.log('built', html.length, 'bytes');
