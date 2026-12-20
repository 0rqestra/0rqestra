// Scratch harness bundler (outside the repo): compiles the real UI modules the same way build-ui does and wraps them with a tiny require.
const fs = require('fs'), path = require('path');
const root = '/home/user/0rqestra/apps/desktop';
const ts = require('/home/user/0rqestra/node_modules/typescript');
const src = path.join(root, 'src/ui'), vendor = path.join(root, 'vendor/react');
const jsx = { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023, esModuleInterop: true };
const mods = {};
const compile = (rel, o, file = path.join(src, rel)) => ts.transpileModule(fs.readFileSync(file, 'utf8'), { fileName: rel.replace(/\.mjs$/, '.js'), compilerOptions: o }).outputText;
for (const f of ['Areas.jsx', 'ApplyIncoming.jsx', 'ShareArea.jsx']) mods['./' + f] = compile(f, jsx);
for (const f of ['areas-ui.mjs', 'apply-ui.mjs', 'share-ui.mjs']) mods['./' + f] = compile(f, jsx);
mods['harness'] = compile('harness.jsx', jsx, path.join(__dirname, 'harness.jsx'));
mods['react'] = fs.readFileSync(path.join(vendor, 'react.js'), 'utf8');
mods['react-dom'] = fs.readFileSync(path.join(vendor, 'react-dom.js'), 'utf8');
mods['react-dom/client'] = fs.readFileSync(path.join(vendor, 'react-dom-client.js'), 'utf8');
mods['scheduler'] = fs.readFileSync(path.join(vendor, 'scheduler.js'), 'utf8');
const alias = { 'next/dist/compiled/react': 'react', 'next/dist/compiled/react-dom': 'react-dom', 'next/dist/compiled/scheduler': 'scheduler' };
let out = 'var __defs={' + Object.entries(mods).map(([k, v]) => JSON.stringify(k) + ':function(module,exports,require,process){' + v + '\n}').join(',') + '};var __cache={};' +
  'function __req(n){n=' + JSON.stringify(alias) + '[n]||n;if(__cache[n])return __cache[n].exports;if(!__defs[n])throw new Error("no module "+n);var m={exports:{}};__cache[n]=m;__defs[n](m,m.exports,__req,{env:{NODE_ENV:"production"}});return m.exports}__req("harness");';
fs.writeFileSync(path.join(__dirname, 'harness.js'), out);
console.log('bundled', out.length);
