// The checks of a version that has started, before it is called verified: it answers, everything its page loads is there, its page
// runs without errors in a browser, and the project's own criteria (verify-spec.ts) hold, played by clients that share nothing but
// what a criterion passes between them. Plain code, no AI. It talks only to the app's own address (or folder), follows no redirect
// elsewhere, and everything it quotes from the app is cut short and has keys and passwords taken out.

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { WebSocket } from "ws";
import { contentType } from "../../../desktop/src/main/preview/products";
import type { BrowserInput, BrowserResult } from "./browser-runner";
import { scrubSecrets } from "./failure";
import { readVerifySpec, type Criterion, type Match, type Step } from "./verify-spec";

export interface CheckResult {
  id: string;
  title: string;
  required: boolean;
  status: "passed" | "failed" | "waiting";
  detail: string;
}

// failed: something required does not work. waiting: a person or the app still has to check something. passed: every required
// criterion of the project holds. basic: it runs, but the project has no criteria, so its features are not verified.
export const VERIFICATION_STATES = ["passed", "failed", "waiting", "basic"] as const;
export type VerificationState = (typeof VERIFICATION_STATES)[number];
export interface Verification { state: VerificationState; checks: CheckResult[] }

export type AppTarget = { kind: "container"; host: string; port: number } | { kind: "files"; root: string };
// Plays the browser checks against the same app (browser-box.ts). null: there is no browser here just now.
export type AppBrowser = (input: Pick<BrowserInput, "console" | "consolePath" | "criteria">) => Promise<BrowserResult | null>;

const MAX_BODY = 262_144;
const REQUEST_MS = 5_000;
const CRITERION_MS = 30_000;
const ALL_MS = 90_000;
const SETTLE_MS = 300;
const LATEST_MS = 3_000;
// What one client keeps of what the app sent: the newest messages, within these. The checks run inside the worker.
const MAX_MESSAGES = 500;
const MAX_HELD = 4 * 1024 * 1024;

interface Reply { status: number; type: string; headers: http.IncomingHttpHeaders; body: string }

const short = (text: string, n = 160): string => (text.length > n ? `${text.slice(0, n - 1)}…` : text);
const why = (e: unknown): string => (e instanceof Error ? (e as NodeJS.ErrnoException).code ?? e.message : String(e));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// One request to the app: over HTTP to its container, or from its folder of files (GET only, the way the gateway serves it).
function request(target: AppTarget, method: string, at: string, headers: Record<string, string> = {}, body?: string): Promise<Reply> {
  if (target.kind === "files") {
    const pathname = decodeURIComponent(new URL(at, "http://app").pathname);
    let rel = pathname.split("/").filter((p) => p && p !== "." && p !== "..").join("/");
    if (!rel || fs.statSync(path.join(target.root, rel), { throwIfNoEntry: false })?.isDirectory()) rel = path.posix.join(rel, "index.html");
    const file = path.join(target.root, rel);
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (method !== "GET" || !stat?.isFile()) return Promise.resolve({ status: method === "GET" ? 404 : 405, type: "text/plain", headers: {}, body: "" });
    return Promise.resolve({ status: 200, type: contentType(rel), headers: {}, body: fs.readFileSync(file).subarray(0, MAX_BODY).toString("utf8") });
  }
  return new Promise((resolve, reject) => {
    const req = http.request({ host: target.host, port: target.port, method, path: at, headers: { ...headers, ...(body === undefined ? {} : { "content-length": String(Buffer.byteLength(body)) }) }, timeout: REQUEST_MS }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => { if (size < MAX_BODY) chunks.push(c); size += c.length; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, type: String(res.headers["content-type"] ?? ""), headers: res.headers, body: Buffer.concat(chunks).subarray(0, MAX_BODY).toString("utf8") }));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", reject);
    req.end(body);
  });
}

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { text };
  }
};

const at = (value: unknown, dotted: string): unknown => {
  let v = value;
  for (const key of dotted.split(".").filter(Boolean)) {
    if (key === "length" && (Array.isArray(v) || typeof v === "string")) v = v.length;
    else v = v && typeof v === "object" && Object.hasOwn(v, key) ? (v as Record<string, unknown>)[key] : undefined;
  }
  return v;
};

const isFields = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

// One object with every named field (dot paths) exactly as given. No fields would match any object, so that names nothing.
const hasFields = (item: unknown, wanted: unknown): boolean => isFields(item) && isFields(wanted)
  && Object.keys(wanted).length > 0 && Object.entries(wanted).every(([dotted, want]) => isDeepStrictEqual(at(item, dotted), want));

// A text holds a part of itself; a list holds an item that is the wanted one, an object with the wanted fields, or a text with
// the wanted one in it. An object is never read as text.
const contains = (got: unknown, wanted: unknown): boolean => {
  const inText = (text: string) => typeof wanted !== "object" && text.includes(String(wanted));
  if (typeof got === "string") return inText(got);
  return Array.isArray(got) && got.some((item) => isDeepStrictEqual(item, wanted) || hasFields(item, wanted) || (typeof item === "string" && inText(item)));
};

// The first path that does not hold, as "path = expected, got actual"; null when all do.
function unmet(value: unknown, match: Match): string | null {
  for (const [dotted, want] of Object.entries(match)) {
    const got = at(value, dotted);
    const w = want as { contains?: unknown; exists?: unknown } | null;
    const holds = w && typeof w === "object" && "contains" in w ? contains(got, w.contains)
      : w && typeof w === "object" && "exists" in w ? (got !== undefined && got !== null) === Boolean(w.exists)
      : isDeepStrictEqual(got, want);
    if (!holds) return `${dotted} = ${JSON.stringify(want)}, got ${short(JSON.stringify(got) ?? "nothing", 80)}`;
  }
  return null;
}

// "${name}" alone keeps the saved value's type; inside a longer text it is written out.
function fill(value: unknown, vars: Map<string, unknown>): unknown {
  const get = (name: string): unknown => {
    if (!vars.has(name)) throw new Error(`nothing was saved as "${name}"`);
    return vars.get(name);
  };
  if (typeof value === "string") {
    const whole = /^\$\{(\w+)\}$/.exec(value);
    return whole ? get(whole[1]!) : value.replace(/\$\{(\w+)\}/g, (_m, name: string) => String(get(name)));
  }
  if (Array.isArray(value)) return value.map((v) => fill(v, vars));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, vars)]));
  return value;
}

interface Client {
  cookies: Map<string, string>;
  messages: unknown[];
  sizes: number[];
  held: number;
  received: number;
  cursor: number;
  news: (() => void)[];
  // The app sent a message larger than a check can hold: the criterion fails.
  oversized?: boolean;
  send?: (text: string) => void;
  close?: () => void;
}

const newClient = (): Client => ({ cookies: new Map(), messages: [], sizes: [], held: 0, received: 0, cursor: 0, news: [] });
const wake = (c: Client) => { for (const f of c.news.splice(0)) f(); };

const push = (c: Client, raw: string, size = raw.length) => {
  if (size > MAX_BODY) c.oversized = true;
  else {
    c.messages.push(parsed(raw));
    c.sizes.push(size);
    c.held += size;
    c.received++;
    // The oldest go first: an app that keeps sending its state is judged by the newest.
    while (c.messages.length > MAX_MESSAGES || c.held > MAX_HELD) {
      c.messages.shift();
      c.held -= c.sizes.shift()!;
      if (c.cursor > 0) c.cursor--;
    }
  }
  wake(c);
};
const cookieHeader = (c: Client): Record<string, string> => (c.cookies.size ? { cookie: [...c.cookies].map(([k, v]) => `${k}=${v}`).join("; ") } : {});
const keepCookies = (c: Client, headers: http.IncomingHttpHeaders) => {
  for (const line of headers["set-cookie"] ?? []) {
    const m = /^\s*([^=;\s]+)=([^;]*)/.exec(line);
    if (m) c.cookies.set(m[1]!, m[2]!);
  }
};

// A long answer of lines (NDJSON or server-sent events), read as messages.
function openStream(target: AppTarget, c: Client, where: string, headers: Record<string, string>): Promise<void> {
  if (target.kind !== "container") return Promise.reject(new Error("a page of files has no server to listen to"));
  return new Promise((resolve, reject) => {
    const req = http.request({ host: target.host, port: target.port, path: where, headers: { ...cookieHeader(c), ...headers } }, (res) => {
      if ((res.statusCode ?? 0) >= 300) { req.destroy(); return reject(new Error(`status ${res.statusCode}`)); }
      keepCookies(c, res.headers);
      let buffer = "";
      res.on("data", (chunk: Buffer) => {
        const lines = (buffer + chunk.toString("utf8")).split("\n");
        const rest = lines.pop()!;
        if (rest.length > MAX_BODY) { c.oversized = true; wake(c); }
        buffer = rest.slice(-MAX_BODY);
        for (const line of lines) {
          const text = line.replace(/\r$/, "").replace(/^data:\s?/, "");
          if (text && !/^(:|event:|id:|retry:)/.test(text)) push(c, text);
        }
      });
      res.on("error", () => undefined);
      resolve();
    });
    const timer = setTimeout(() => req.destroy(new Error("timed out")), REQUEST_MS);
    req.on("response", () => clearTimeout(timer));
    req.on("error", reject);
    req.end();
    c.close = () => req.destroy();
  });
}

function openSocket(target: AppTarget, c: Client, where: string, headers: Record<string, string>): Promise<void> {
  if (target.kind !== "container") return Promise.reject(new Error("a page of files has no server to connect to"));
  return new Promise((resolve, reject) => {
    // maxPayload: a message too large is refused before it is held in memory.
    const socket = new WebSocket(`ws://${target.host}:${target.port}${where}`, { headers: { ...cookieHeader(c), ...headers }, maxPayload: MAX_BODY, perMessageDeflate: false });
    const timer = setTimeout(() => { socket.terminate(); reject(new Error("timed out")); }, REQUEST_MS);
    socket.on("open", () => { clearTimeout(timer); resolve(); });
    socket.on("error", (e: Error & { code?: string }) => {
      clearTimeout(timer);
      if (e.code === "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH") { c.oversized = true; wake(c); }
      reject(new Error("the WebSocket could not connect"));
    });
    socket.on("message", (data: Buffer, binary: boolean) => push(c, binary ? '{"binary":true}' : data.toString("utf8"), data.length));
    c.send = (text) => socket.send(text);
    c.close = () => socket.close();
  });
}

async function waitFor(c: Client, match: Match, ms: number): Promise<{ ok: true; message: unknown } | { ok: false; why: string }> {
  const until = Date.now() + ms;
  for (;;) {
    // From the last message a wait matched (the same state may answer the next question too), then each new one.
    for (let i = c.cursor; i < c.messages.length; i++) {
      if (unmet(c.messages[i], match) === null) { c.cursor = i; return { ok: true, message: c.messages[i] }; }
    }
    const left = until - Date.now();
    if (left <= 0) break;
    await Promise.race([new Promise<void>((r) => c.news.push(r)), sleep(left)]);
  }
  const last = c.messages.at(-1);
  return { ok: false, why: last === undefined ? "no message came" : `no message matched within ${Math.round(ms / 1000)} s; the last was ${short(JSON.stringify(last))}` };
}

const describe = (s: Step): string =>
  s.kind === "request" ? `${s.method} ${s.path}` : s.kind === "stream" || s.kind === "socket" ? `${s.kind} ${s.path}` : s.kind === "wait" || s.kind === "latest" ? `${s.kind} ${short(JSON.stringify(s.match), 80)}` : s.kind;

// null when the step held, else why it did not.
async function run(target: AppTarget, s: Step, c: Client, vars: Map<string, unknown>): Promise<string | null> {
  const remember = (from: unknown, save: Record<string, string> | undefined): string | null => {
    for (const [name, dotted] of Object.entries(save ?? {})) {
      const value = at(from, dotted);
      if (value === undefined) return `there is no "${dotted}" to save as "${name}"`;
      vars.set(name, value);
    }
    return null;
  };
  switch (s.kind) {
    case "request": {
      const body = s.body === undefined ? undefined : typeof s.body === "string" ? (fill(s.body, vars) as string) : JSON.stringify(fill(s.body, vars));
      const headers = { ...(s.body !== undefined && typeof s.body !== "string" ? { "content-type": "application/json" } : {}), ...cookieHeader(c), ...(fill(s.headers, vars) as Record<string, string>) };
      const reply = await request(target, s.method, fill(s.path, vars) as string, headers, body);
      keepCookies(c, reply.headers);
      const fits = s.status === undefined ? reply.status >= 200 && reply.status < 300 : reply.status === s.status;
      if (!fits) return `status ${reply.status} ${short(reply.body)}`.trim();
      const data = parsed(reply.body);
      const wrong = s.expect ? unmet(data, fill(s.expect, vars) as Match) : null;
      return wrong ? `expected ${wrong}` : remember(data, s.save);
    }
    case "stream":
      c.close?.();
      await openStream(target, c, fill(s.path, vars) as string, fill(s.headers, vars) as Record<string, string>);
      return null;
    case "socket":
      c.close?.();
      await openSocket(target, c, fill(s.path, vars) as string, fill(s.headers, vars) as Record<string, string>);
      return null;
    case "send": {
      if (!c.send) return "no socket is open for this client";
      const message = fill(s.message, vars);
      c.send(typeof message === "string" ? message : JSON.stringify(message));
      return null;
    }
    case "wait": {
      const found = await waitFor(c, fill(s.match, vars) as Match, s.timeoutMs);
      return found.ok ? remember(found.message, s.save) : found.why;
    }
    case "latest": {
      // Until no message has come for a moment, then the newest one must hold: what this client is shown now.
      // An app that never falls silent is looked at after a moment all the same.
      const until = Date.now() + LATEST_MS;
      for (let seen = -1; seen !== c.received && Date.now() < until; ) { seen = c.received; await sleep(SETTLE_MS); }
      const wrong = c.messages.length ? unmet(c.messages.at(-1), fill(s.match, vars) as Match) : "a message, got none";
      return wrong ? `expected ${wrong}` : null;
    }
    case "close":
      c.close?.();
      delete c.close;
      delete c.send;
      await sleep(SETTLE_MS);
      return null;
  }
}

async function criterion(target: AppTarget, k: Criterion, deadline: number): Promise<CheckResult> {
  const result = (status: CheckResult["status"], detail: string): CheckResult => ({ id: k.id, title: k.title, required: k.required, status, detail: scrubSecrets(short(detail, 400)) });
  if (k.by === "manual") return result("waiting", "For a person to check.");
  const clients = new Map<string, Client>();
  const vars = new Map<string, unknown>();
  const stop = Math.min(deadline, Date.now() + CRITERION_MS);
  try {
    for (const [i, s] of k.steps!.entries()) {
      if (Date.now() > stop) return result("failed", `Step ${i + 1}: the checks took too long.`);
      let c = clients.get(s.client);
      if (!c) clients.set(s.client, (c = newClient()));
      let problem: string | null;
      try {
        problem = await run(target, s, c, vars);
      } catch (e) {
        problem = why(e);
      }
      if ([...clients.values()].some((x) => x.oversized)) problem = "the app sent a message too large to check";
      if (problem) return result("failed", `Step ${i + 1} (${s.client} ${describe(s)}): ${problem}`);
    }
    return result("passed", `${k.steps!.length} steps.`);
  } finally {
    for (const c of clients.values()) c.close?.();
  }
}

// What the page loads from the app itself: scripts, styles, module preloads and images, resolved against the page's own path.
function assets(html: string, page: string): { path: string; kind: "script" | "style" | "other" }[] {
  const out = new Map<string, "script" | "style" | "other">();
  for (const m of html.matchAll(/<(script|link|img)\b([^>]*)>/gi)) {
    const tag = m[1]!.toLowerCase();
    const attr = (name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(m[2]!)?.slice(1).find((x) => x !== undefined);
    const rel = attr("rel")?.toLowerCase() ?? "";
    const link = tag === "link" ? (/stylesheet|modulepreload/.test(rel) ? attr("href") : undefined) : attr("src");
    if (!link || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(link)) continue;
    const resolved = new URL(link, `http://app${page}`);
    out.set(resolved.pathname + resolved.search, tag === "script" || rel.includes("modulepreload") ? "script" : rel.includes("stylesheet") ? "style" : "other");
  }
  return [...out].slice(0, 40).map(([p, kind]) => ({ path: p, kind }));
}

// The checks a version requires and runs itself (not the ones left to a person).
export function requiredIds(dir: string): string[] {
  const spec = readVerifySpec(dir);
  return spec?.ok ? spec.criteria.filter((k) => k.required && k.by !== "manual").map((k) => k.id) : [];
}

// requiredBefore: the checks the running version required and had a way to run. Taking one away must not turn a failure into a pass.
export async function checkApp(o: { target: AppTarget; dir: string; alive?: () => Promise<boolean>; browser?: AppBrowser; requiredBefore?: string[] }): Promise<Verification> {
  const checks: CheckResult[] = [];
  const add = (id: string, title: string, status: CheckResult["status"], detail: string) => checks.push({ id, title, required: true, status, detail: scrubSecrets(short(detail, 400)) });
  const hasPage = o.target.kind === "files" || ["index.html", "public/index.html", "dist/index.html"].some((f) => fs.existsSync(path.join(o.dir, f)));

  // The home page, following redirects that stay on the app.
  let page = "/";
  let home: Reply | null = null;
  try {
    for (let i = 0; i < 4; i++) {
      home = await request(o.target, "GET", page);
      const to = home.status >= 300 && home.status < 400 ? String(home.headers.location ?? "") : "";
      if (!to.startsWith("/") || to.startsWith("//")) break;
      page = to;
    }
    const good = (home!.status >= 200 && home!.status < 300) || (!hasPage && home!.status < 500);
    add("app-home", "The app answers at its address", good ? "passed" : "failed", `status ${home!.status}${good ? "" : home!.status === 404 ? ": the home page is not found" : ""}.`);
  } catch (e) {
    add("app-home", "The app answers at its address", "failed", `No answer: ${why(e)}.`);
  }

  if (home && home.status === 200 && home.type.includes("html")) {
    const problems: string[] = [];
    for (const a of assets(home.body, page)) {
      const name = a.path.replace(/^\//, "");
      try {
        const reply = await request(o.target, "GET", a.path);
        if (reply.status !== 200) problems.push(`${name}: status ${reply.status}.`);
        else if (a.kind === "script" && !/javascript|ecmascript/i.test(reply.type)) problems.push(`${name}: served as ${reply.type || "nothing"}, not JavaScript.`);
        else if (a.kind === "style" && !/css/i.test(reply.type)) problems.push(`${name}: served as ${reply.type || "nothing"}, not a stylesheet.`);
      } catch (e) {
        problems.push(`${name}: ${why(e)}.`);
      }
    }
    add("app-assets", "Everything its page loads is there", problems.length ? "failed" : "passed", problems.slice(0, 5).join(" ") || "All there.");
  }

  const spec = readVerifySpec(o.dir);
  if (spec && !spec.ok) add("app-criteria", "The project's criteria can be read", "failed", spec.error);
  const criteria = spec?.ok ? spec.criteria : [];
  const inBrowser = criteria.filter((k) => k.by === "browser");

  // The page is opened in a browser when there is one, also for a project without criteria: a script that fails shows there.
  const page200 = home?.status === 200 && home.type.includes("html");
  let played: BrowserResult | null = null;
  let playProblem = "There is no browser for checks on this server.";
  if (o.browser && (page200 || inBrowser.length)) {
    try {
      played = await o.browser({ console: page200, consolePath: page, criteria: inBrowser.map((k) => ({ id: k.id, steps: k.browser! })) });
    } catch (e) {
      playProblem = `The browser checks could not run: ${why(e)}.`;
    }
    if (page200) {
      if (played?.console) add("app-console", "Its page runs without errors in a browser", played.console.ok ? "passed" : "failed", played.console.detail);
      else checks.push({ id: "app-console", title: "Its page runs without errors in a browser", required: false, status: "waiting", detail: scrubSecrets(short(playProblem, 400)) });
    }
  }

  const deadline = Date.now() + ALL_MS;
  for (const k of criteria) {
    if (k.by !== "browser") { checks.push(await criterion(o.target, k, deadline)); continue; }
    const found = played?.results.find((r) => r.id === k.id);
    const status = found ? (found.ok ? "passed" : "failed") : "waiting";
    checks.push({ id: k.id, title: k.title, required: k.required, status, detail: scrubSecrets(short(found?.detail ?? (o.browser ? playProblem : "There is no browser for checks on this server."), 400)) });
  }

  const kept = new Set(requiredIds(o.dir));
  const gone = (o.requiredBefore ?? []).filter((id) => !kept.has(id));
  if (gone.length) add("app-criteria-kept", "The required checks are still there", "waiting", `Since the version before, these required checks were removed or made optional: ${gone.join(", ")}. A person has to agree to that.`);

  if (o.alive) {
    const up = await o.alive().catch(() => false);
    add("app-running", "It is still running after the checks", up ? "passed" : "failed", up ? "Still running." : "The server stopped while it was checked.");
  }

  const required = checks.filter((c) => c.required);
  const state: VerificationState = required.some((c) => c.status === "failed") ? "failed"
    : required.some((c) => c.status === "waiting") ? "waiting"
    : spec?.ok && spec.criteria.some((k) => k.required) ? "passed" : "basic";
  return { state, checks };
}
