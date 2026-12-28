// The script that plays a project's browser criteria (verify-spec.ts) in a headless browser, run inside its own container
// (browser-box.ts). It is kept here as text so that it travels inside the worker's one file. It talks to the browser over a
// pipe, so no debugging port is ever opened, and each client gets a browser context of its own (its own cookies and storage).
// Plain Node with no packages; no backticks or template substitutions inside it.

export interface BrowserStep {
  client: string;
  kind: "open" | "click" | "fill" | "press" | "see" | "read" | "close";
  path?: string;
  selector?: string;
  text?: string;
  key?: string;
  holdMs?: number;
  contains?: string;
  count?: number;
  save?: string;
  timeoutMs?: number;
}

export interface BrowserInput {
  // Where the app answers; null for a page of files, which the script serves itself from root.
  origin: string | null;
  root: string | null;
  // Also open the home page and report what fails on it.
  console: boolean;
  consolePath?: string;
  budgetMs: number;
  criteria: { id: string; steps: BrowserStep[] }[];
}

export interface BrowserResult {
  console: { ok: boolean; detail: string } | null;
  results: { id: string; ok: boolean; detail: string }[];
}

const MARK = "ORQ_BROWSER ";

// The script's answer, read strictly: what it says can hold text from the app. null: it gave none.
export function parseBrowserOutput(stdout: string): BrowserResult | null {
  const line = stdout.split("\n").reverse().find((l) => l.startsWith(MARK));
  if (!line) return null;
  let raw: { fatal?: unknown; console?: { ok?: unknown; detail?: unknown } | null; results?: unknown };
  try {
    raw = JSON.parse(line.slice(MARK.length)) as typeof raw;
  } catch {
    return null;
  }
  if (!raw || raw.fatal !== undefined || !Array.isArray(raw.results)) return null;
  const said = (x: { ok?: unknown; detail?: unknown }) => ({ ok: x.ok === true, detail: String(x.detail ?? "").slice(0, 600) });
  return {
    console: raw.console ? said(raw.console) : null,
    results: (raw.results as { id?: unknown; ok?: unknown; detail?: unknown }[]).map((r) => ({ id: String(r.id), ...said(r) })),
  };
}

export const BROWSER_RUNNER = String.raw`
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const input = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (s, n) => { const t = String(s); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const firstLine = (s) => short(String(s).split('\n')[0], 200);
const deadline = Date.now() + Math.min(Number(input.budgetMs) || 90000, 180000);
const left = () => Math.max(0, deadline - Date.now());
let origin = input.origin;

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.txt': 'text/plain' };
function serve(root) {
  const base = path.resolve(root);
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://app').pathname).split('/').filter((p) => p && p !== '.' && p !== '..').join('/');
    let file = path.join(base, rel);
    if (fs.statSync(file, { throwIfNoEntry: false })?.isDirectory()) file = path.join(file, 'index.html');
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve('http://127.0.0.1:' + server.address().port)));
}

function browserPath() {
  if (process.env.CHROME) return process.env.CHROME;
  const base = '/ms-playwright';
  const found = [];
  for (const dir of fs.readdirSync(base)) {
    for (const rest of ['chrome-headless-shell-linux64/chrome-headless-shell', 'chrome-linux/headless_shell', 'chrome-linux64/chrome', 'chrome-linux/chrome']) {
      const file = path.join(base, dir, rest);
      if (fs.existsSync(file)) found.push(file);
    }
  }
  found.sort((a, b) => Number(b.includes('headless')) - Number(a.includes('headless')));
  if (!found.length) throw new Error('there is no browser in ' + base);
  return found[0];
}

function startBrowser() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-'));
  const args = ['--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--mute-audio',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--unsafely-treat-insecure-origin-as-secure=' + origin, '--user-data-dir=' + profile, '--remote-debugging-pipe', 'about:blank'];
  const proc = spawn(browserPath(), args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  let tail = '';
  proc.stderr.on('data', (d) => { tail = (tail + d).slice(-600); });
  const write = proc.stdio[3];
  const read = proc.stdio[4];
  write.on('error', () => undefined);
  read.setEncoding('utf8');
  let buffer = '';
  let count = 0;
  const pending = new Map();
  const listeners = new Set();
  read.on('data', (chunk) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\0')) >= 0) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      const waiting = message.id && pending.get(message.id);
      if (waiting) {
        pending.delete(message.id);
        clearTimeout(waiting.timer);
        if (message.error) waiting.reject(new Error(message.error.message));
        else waiting.resolve(message.result);
      } else for (const listener of listeners) listener(message);
    }
  });
  const gone = (why) => { for (const w of pending.values()) { clearTimeout(w.timer); w.reject(new Error(why)); } pending.clear(); };
  proc.on('error', (e) => gone('the browser could not start: ' + e.message));
  proc.on('exit', () => gone('the browser stopped: ' + short(tail, 300)));
  const send = (method, params, sessionId) => new Promise((resolve, reject) => {
    const id = ++count;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(method + ' timed out')); }, 15000);
    pending.set(id, { resolve, reject, timer });
    write.write(JSON.stringify(sessionId ? { id, method, params: params || {}, sessionId } : { id, method, params: params || {} }) + '\0');
  });
  return { send, listeners, stop: () => { proc.kill('SIGKILL'); try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} } };
}

const STATIC = ['Document', 'Stylesheet', 'Script', 'Image', 'Media', 'Font'];
function watch(client, page, message) {
  const p = message.params || {};
  if (message.method === 'Runtime.exceptionThrown') {
    const d = p.exceptionDetails || {};
    client.errors.push(firstLine((d.exception && d.exception.description) || d.text || 'an error'));
  } else if (message.method === 'Runtime.consoleAPICalled' && p.type === 'error') {
    client.errors.push(firstLine((p.args || []).map((a) => a.description || a.value).join(' ')));
  } else if (message.method === 'Network.requestWillBeSent') {
    page.requests.set(p.requestId, p.request.url);
  } else if (message.method === 'Network.responseReceived') {
    if (p.type === 'Document') page.status = p.response.status;
    if (p.response.status >= 400) failed(client, p.response.url, 'status ' + p.response.status, p.type);
  } else if (message.method === 'Network.loadingFailed' && !p.canceled) {
    failed(client, page.requests.get(p.requestId), p.errorText, p.type);
  } else if (message.method === 'Page.loadEventFired') {
    for (const done of page.loads.splice(0)) done();
  }
}
// What the app itself failed to give its page (not what an API answered, and not the icon every browser asks for).
function failed(client, url, why, type) {
  if (!url || !url.startsWith(origin) || !STATIC.includes(type)) return;
  const at = url.slice(origin.length).replace(/^\//, '');
  if (/(^|\/)favicon\.ico(\?|$)/.test(at)) return;
  client.failed.push((at || 'the page') + ': ' + why);
}

async function newClient(cdp) {
  const { browserContextId } = await cdp.send('Target.createBrowserContext');
  return { contextId: browserContextId, page: null, errors: [], failed: [] };
}

async function newPage(cdp, client) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId: client.contextId });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const page = { targetId, sessionId, requests: new Map(), loads: [], status: 0 };
  page.listener = (message) => { if (message.sessionId === sessionId) watch(client, page, message); };
  cdp.listeners.add(page.listener);
  for (const method of ['Runtime.enable', 'Page.enable', 'Network.enable']) await cdp.send(method, {}, sessionId);
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false }, sessionId);
  return page;
}

async function open(cdp, client, at) {
  if (!client.page) client.page = await newPage(cdp, client);
  const page = client.page;
  const loaded = new Promise((resolve) => page.loads.push(resolve));
  page.status = 0;
  const reply = await cdp.send('Page.navigate', { url: origin + at }, page.sessionId);
  if (reply.errorText) return 'it could not be opened: ' + reply.errorText;
  await Promise.race([loaded, sleep(Math.min(10000, left()))]);
  return page.status >= 400 ? 'the page answered with status ' + page.status : null;
}

async function evaluate(cdp, page, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, page.sessionId);
  if (r.exceptionDetails) throw new Error(firstLine((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
  return r.result.value;
}

const FIND = 'const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden"; }; const text = (e) => (/^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName) ? e.value : e.innerText) || "";';
const script = (selector, body) => '(() => { let all; try { all = [...document.querySelectorAll(' + JSON.stringify(selector) + ')]; } catch (e) { return { why: "it is not a CSS selector" }; } ' + FIND + ' if (!all.length) return { why: "there is no such element" }; const found = all.filter(shown); if (!found.length) return { why: "the element is not visible" }; ' + body + ' })()';

// Asks until it holds or the time is out; what did not hold the last time otherwise.
async function until(ms, ask) {
  const stop = Date.now() + Math.min(ms, left());
  for (;;) {
    const answer = await ask();
    if (!answer.why || Date.now() >= stop) return answer;
    await sleep(100);
  }
}

const KEYS = { ArrowUp: [38], ArrowDown: [40], ArrowLeft: [37], ArrowRight: [39], Enter: [13, '\r'], Space: [32, ' '], Escape: [27], Tab: [9], Backspace: [8] };
function keyOf(name) {
  if (KEYS[name]) return { key: name === 'Space' ? ' ' : name, code: name, windowsVirtualKeyCode: KEYS[name][0], text: KEYS[name][1] };
  const c = String(name);
  return { key: c, code: /\d/.test(c) ? 'Digit' + c : 'Key' + c.toUpperCase(), windowsVirtualKeyCode: c.toUpperCase().charCodeAt(0), text: c };
}

// null when the step held, else why it did not.
async function step(cdp, client, s, vars) {
  const put = (v) => String(v).replace(/\$\{(\w+)\}/g, (m, name) => {
    if (!Object.hasOwn(vars, name)) throw new Error('nothing was saved as "' + name + '"');
    return vars[name];
  });
  if (s.kind === 'open') return open(cdp, client, put(s.path));
  if (s.kind === 'close') {
    if (client.page) {
      cdp.listeners.delete(client.page.listener);
      await cdp.send('Target.closeTarget', { targetId: client.page.targetId });
      client.page = null;
      await sleep(300);
    }
    return null;
  }
  const page = client.page;
  if (!page) return 'no page is open for this client: start with "open"';
  if (s.kind === 'press') {
    const key = keyOf(s.key);
    await cdp.send('Input.dispatchKeyEvent', { type: key.text ? 'keyDown' : 'rawKeyDown', ...key }, page.sessionId);
    await sleep(Math.min(Number(s.holdMs) || 0, 2000));
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key, text: undefined }, page.sessionId);
    return null;
  }
  const selector = put(s.selector);
  const wait = Number(s.timeoutMs) || 5000;
  if (s.kind === 'see') {
    const contains = s.contains === undefined ? null : put(s.contains);
    const want = s.count === undefined ? null : Number(s.count);
    const answer = await until(wait, async () => {
      const found = await evaluate(cdp, page, script(selector, 'return { count: found.length, text: found.map(text).join("\\n") };'));
      if (found.why) return want === 0 && found.why !== 'it is not a CSS selector' ? {} : found;
      if (want !== null && found.count !== want) return { why: 'expected ' + want + ' of them, there are ' + found.count };
      if (contains !== null && !found.text.includes(contains)) return { why: 'it does not show "' + short(contains, 60) + '", it shows "' + short(found.text, 80) + '"' };
      return {};
    });
    return answer.why || null;
  }
  if (s.kind === 'read') {
    const answer = await until(wait, async () => {
      const found = await evaluate(cdp, page, script(selector, 'return { text: text(found[0]).trim() };'));
      return found.why || found.text ? found : { why: 'it is empty' };
    });
    if (answer.why) return answer.why;
    vars[s.save] = answer.text;
    return null;
  }
  if (s.kind === 'click') {
    const answer = await until(wait, () => evaluate(cdp, page, script(selector, 'const el = found[0]; if (el.disabled) return { why: "the element is disabled" }; el.scrollIntoView({ block: "center", inline: "center" }); const r = el.getBoundingClientRect(); const x = r.x + r.width / 2; const y = r.y + r.height / 2; const top = document.elementFromPoint(x, y); if (!top || (top !== el && !el.contains(top) && !(top.tagName === "LABEL" && top.contains(el)))) return { why: "something else covers it" }; return { x, y };')));
    if (answer.why) return answer.why;
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await cdp.send('Input.dispatchMouseEvent', { type, x: answer.x, y: answer.y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 }, page.sessionId);
    }
    return null;
  }
  if (s.kind === 'fill') {
    const value = put(s.text);
    const answer = await until(wait, () => evaluate(cdp, page, script(selector, 'const el = found[0]; if (el.disabled || el.readOnly) return { why: "the element cannot be typed in" }; const value = ' + JSON.stringify(value) + '; el.focus(); if (el.tagName === "SELECT" || value === "") { el.value = value; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return {}; } if (el.select) el.select(); else document.getSelection().selectAllChildren(el); return { type: true };')));
    if (answer.why) return answer.why;
    if (answer.type) await cdp.send('Input.insertText', { text: value }, page.sessionId);
    return null;
  }
  return 'unknown step';
}

async function criterion(cdp, c) {
  const clients = new Map();
  const vars = {};
  let why = null;
  let at = 0;
  try {
    for (; at < c.steps.length; at++) {
      if (!left()) { why = 'the checks took too long'; break; }
      const s = c.steps[at];
      if (!clients.has(s.client)) clients.set(s.client, await newClient(cdp));
      why = await step(cdp, clients.get(s.client), s, vars);
      if (why) break;
    }
  } catch (e) {
    why = e.message;
  }
  const reported = [...new Set([...clients.values()].flatMap((x) => [...x.errors, ...x.failed]))].slice(0, 2);
  for (const x of clients.values()) {
    if (x.page) cdp.listeners.delete(x.page.listener);
    await cdp.send('Target.disposeBrowserContext', { browserContextId: x.contextId }).catch(() => undefined);
  }
  if (!why) return { id: c.id, ok: true, detail: c.steps.length + ' steps in the browser.' };
  const s = c.steps[Math.min(at, c.steps.length - 1)];
  const where = 'Step ' + (at + 1) + ' (' + s.client + ' ' + s.kind + (s.selector ? ' ' + s.selector : s.path ? ' ' + s.path : '') + '): ';
  return { id: c.id, ok: false, detail: where + why + (reported.length ? '. The page reported: ' + reported.join(' ') : '') };
}

async function consoleCheck(cdp) {
  const client = await newClient(cdp);
  const why = await open(cdp, client, input.consolePath || '/');
  await sleep(1500);
  const problems = [...new Set([...(why ? [why] : []), ...client.errors, ...client.failed])];
  cdp.listeners.delete(client.page.listener);
  await cdp.send('Target.disposeBrowserContext', { browserContextId: client.contextId }).catch(() => undefined);
  return { ok: !problems.length, detail: problems.slice(0, 4).join(' ') || 'No errors.' };
}

// The app must answer from here before its page is judged: a browser that cannot reach it says nothing about the app.
async function reach() {
  for (let i = 0; ; i++) {
    const status = await new Promise((resolve) => {
      const req = http.get(origin + '/', { timeout: 3000 }, (res) => { res.resume(); resolve(res.statusCode); });
      req.on('timeout', () => req.destroy(new Error('timed out')));
      req.on('error', (e) => resolve(e.message));
    });
    if (typeof status === 'number') return;
    if (i === 4) throw new Error('the browser cannot reach the app (' + status + ')');
    await sleep(500);
  }
}

async function main() {
  if (!origin) origin = await serve(input.root);
  else await reach();
  const cdp = startBrowser();
  try {
    const out = { console: null, results: [] };
    if (input.console) out.console = await consoleCheck(cdp);
    for (const c of input.criteria) out.results.push(left() ? await criterion(cdp, c) : { id: c.id, ok: false, detail: 'The checks took too long.' });
    return out;
  } finally {
    cdp.stop();
  }
}

main().then((out) => out, (e) => ({ fatal: short(e.message, 400) })).then((out) => {
  process.stdout.write('ORQ_BROWSER ' + JSON.stringify(out) + '\n', () => process.exit(0));
});
`;
