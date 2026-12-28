// A project's acceptance criteria as machine-readable checks, in orqestra.verify.json at its root (or the app's folder). The file is
// written by the agents, so everything in it is read strictly: what is not understood fails the check instead of being skipped.
//
//   { "criteria": [
//     { "id": "join", "title": "A second player joins the first one's lobby", "steps": [
//       { "client": "ann", "request": "POST /api/join", "body": { "name": "Ann" }, "save": { "ann": "token" } },
//       { "client": "ann", "stream": "/api/events", "headers": { "authorization": "Bearer ${ann}" } },
//       { "client": "ann", "wait": { "lobby.players.length": 2 } } ] },
//     { "id": "ui", "title": "Both players see each other", "steps": [
//       { "client": "ann", "open": "/" }, { "client": "ann", "fill": "#name", "text": "Ann" }, { "client": "ann", "click": "#create" },
//       { "client": "ann", "read": "#code", "save": "code" }, { "client": "ben", "open": "/" },
//       { "client": "ben", "fill": "#code-input", "text": "${code}" }, { "client": "ben", "click": "#join" },
//       { "client": "ann", "see": "#players", "contains": "Ben" } ] },
//     { "id": "looks", "title": "The board is readable on a phone", "manual": true } ] }
//
// Every client has its own cookies, stream and socket; values saved by one can be used by another. Requests go only to the app itself.
// A criterion with "open", "click", "fill", "press", "see" or "read" steps is played in a real browser (browser-runner.ts), each
// client in a browser context of its own; it cannot also have the server steps.

import fs from "node:fs";
import path from "node:path";
import type { BrowserStep } from "./browser-runner";

export const VERIFY_FILE = "orqestra.verify.json";
const MAX_BYTES = 65_536;

// Dot paths into a JSON message ("lobby.players.length") and what each must be: a value, { "contains": text } or { "exists": true }.
export type Match = Record<string, unknown>;

export type Step =
  | { client: string; kind: "request"; method: string; path: string; headers: Record<string, string>; body?: unknown; status?: number; expect?: Match; save?: Record<string, string> }
  | { client: string; kind: "stream" | "socket"; path: string; headers: Record<string, string> }
  | { client: string; kind: "send"; message: unknown }
  | { client: string; kind: "wait"; match: Match; save?: Record<string, string>; timeoutMs: number }
  | { client: string; kind: "latest"; match: Match }
  | { client: string; kind: "close" };

export interface Criterion {
  id: string;
  title: string;
  required: boolean;
  // Checked against the server ("worker"), in a browser ("browser") or by a person ("manual").
  steps: Step[] | null;
  browser?: BrowserStep[];
  by: "worker" | "browser" | "manual";
}

export type VerifySpec = { ok: true; criteria: Criterion[] } | { ok: false; error: string };

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const HEADER = /^[A-Za-z0-9-]{1,64}$/;
const FORBIDDEN_HEADER = /^(host|content-length|connection|upgrade|transfer-encoding)$/i;
const METHODS = /^(GET|POST|PUT|PATCH|DELETE|HEAD) (\S{1,500})$/;
const SERVER_KINDS = ["request", "stream", "socket", "send", "wait", "latest"];
const BROWSER_KINDS = ["open", "click", "fill", "press", "see", "read"];
const STEP_KEYS = ["client", ...SERVER_KINDS, "close", "headers", "body", "status", "expect", "save", "timeoutMs"];
const BROWSER_KEYS = ["client", ...BROWSER_KINDS, "close", "text", "holdMs", "contains", "count", "save", "timeoutMs"];
const PRESSABLE = /^(ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Enter|Space|Escape|Tab|Backspace|[A-Za-z0-9])$/;

const object = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
// A path on the app itself: never another host ("//…", "http://…").
const local = (p: unknown): p is string => typeof p === "string" && p.startsWith("/") && !p.startsWith("//") && !p.includes("\\") && p.length <= 500;

class Wrong extends Error {}
const no = (why: string): never => { throw new Wrong(why); };

function match(v: unknown, what: string): Match {
  if (!object(v) || Object.keys(v).length === 0 || Object.keys(v).length > 20) return no(`${what} must be an object of paths and values`);
  return v;
}
function saves(v: unknown): Record<string, string> {
  if (!object(v) || !Object.entries(v).every(([k, p]) => NAME.test(k) && typeof p === "string" && p.length <= 200)) return no(`"save" must map names to paths`);
  return v as Record<string, string>;
}
function headers(v: unknown): Record<string, string> {
  if (v === undefined) return {};
  if (!object(v) || Object.keys(v).length > 20 || !Object.entries(v).every(([k, x]) => HEADER.test(k) && !FORBIDDEN_HEADER.test(k) && typeof x === "string" && x.length <= 2_000)) return no(`"headers" must be plain header names and values`);
  return v as Record<string, string>;
}

function step(raw: unknown): Step {
  if (!object(raw)) return no("a step must be an object");
  const unknown = Object.keys(raw).find((k) => !STEP_KEYS.includes(k));
  if (unknown) return no(`unknown step key "${unknown}"`);
  const client = clientOf(raw);
  const kinds = [...SERVER_KINDS, "close"].filter((k) => k in raw);
  if (kinds.length !== 1) return no(`a step needs exactly one of "request", "stream", "socket", "send", "wait", "latest" or "close"`);
  switch (kinds[0]) {
    case "request": {
      const m = typeof raw.request === "string" ? METHODS.exec(raw.request) : null;
      if (!m || !local(m[2])) return no(`"request" must be a method and a path on the app, like "POST /api/join"`);
      return {
        client, kind: "request", method: m[1]!, path: m[2]!, headers: headers(raw.headers), ...(raw.body !== undefined ? { body: raw.body } : {}),
        ...(Number.isInteger(raw.status) ? { status: raw.status as number } : {}), ...(raw.expect !== undefined ? { expect: match(raw.expect, `"expect"`) } : {}), ...(raw.save !== undefined ? { save: saves(raw.save) } : {}),
      };
    }
    case "stream":
    case "socket": {
      const p = raw[kinds[0]!];
      if (!local(p)) return no(`"${kinds[0]}" must be a path on the app`);
      return { client, kind: kinds[0] as "stream" | "socket", path: p, headers: headers(raw.headers) };
    }
    case "send":
      return { client, kind: "send", message: raw.send };
    case "wait":
      return { client, kind: "wait", match: match(raw.wait, `"wait"`), ...(raw.save !== undefined ? { save: saves(raw.save) } : {}), timeoutMs: Math.min(Math.max(Number.isInteger(raw.timeoutMs) ? (raw.timeoutMs as number) : 5_000, 100), 10_000) };
    case "latest":
      return { client, kind: "latest", match: match(raw.latest, `"latest"`) };
    default:
      return { client, kind: "close" };
  }
}

const clientOf = (raw: Record<string, unknown>): string => (typeof raw.client === "string" && NAME.test(raw.client) ? raw.client : no(`every step needs a "client" name`));
const text = (v: unknown, max: number, what: string): string => (typeof v === "string" && v.length <= max ? v : no(`${what} must be text of at most ${max} characters`));
const within = (v: unknown, least: number, most: number, otherwise: number): number => Math.min(Math.max(Number.isInteger(v) ? (v as number) : otherwise, least), most);

function browserStep(raw: unknown): BrowserStep {
  if (!object(raw)) return no("a step must be an object");
  const unknown = Object.keys(raw).find((k) => !BROWSER_KEYS.includes(k));
  if (unknown) return no(`unknown step key "${unknown}"`);
  const client = clientOf(raw);
  const kinds = [...BROWSER_KINDS, "close"].filter((k) => k in raw);
  if (kinds.length !== 1) return no(`a browser step needs exactly one of "open", "click", "fill", "press", "see", "read" or "close"`);
  const kind = kinds[0] as BrowserStep["kind"];
  if (kind === "close") return { client, kind };
  if (kind === "open") return local(raw.open) ? { client, kind, path: raw.open } : no(`"open" must be a path on the app, like "/"`);
  if (kind === "press") {
    return typeof raw.press === "string" && PRESSABLE.test(raw.press)
      ? { client, kind, key: raw.press, ...(raw.holdMs !== undefined ? { holdMs: within(raw.holdMs, 0, 2_000, 0) } : {}) }
      : no(`"press" must be an arrow key, Enter, Space, Escape, Tab, Backspace, a letter or a digit`);
  }
  const selector = text(raw[kind], 200, `"${kind}"`) || no(`"${kind}" needs a CSS selector`);
  const timing = raw.timeoutMs !== undefined ? { timeoutMs: within(raw.timeoutMs, 100, 10_000, 5_000) } : {};
  if (kind === "click") return { client, kind, selector, ...timing };
  if (kind === "fill") return { client, kind, selector, text: text(raw.text, 500, `"text"`), ...timing };
  if (kind === "read") return typeof raw.save === "string" && NAME.test(raw.save) ? { client, kind, selector, save: raw.save, ...timing } : no(`"read" needs "save" with a name`);
  return {
    client, kind, selector,
    ...(raw.contains !== undefined ? { contains: text(raw.contains, 500, `"contains"`) } : {}),
    ...(raw.count !== undefined ? { count: within(raw.count, 0, 1_000, 0) } : {}),
    ...timing,
  };
}

export function parseVerifySpec(raw: unknown): VerifySpec {
  try {
    if (!object(raw) || !Array.isArray(raw.criteria) || raw.criteria.length > 12) return no(`it needs a "criteria" list of at most 12`);
    const ids = new Set<string>();
    const criteria = raw.criteria.map((c: unknown): Criterion => {
      if (!object(c) || typeof c.id !== "string" || !ID.test(c.id) || c.id.startsWith("app-") || ids.has(c.id)) return no(`every criterion needs an "id" of its own (small letters, digits and dashes, not starting with "app-")`);
      ids.add(c.id);
      try {
        const title = typeof c.title === "string" && c.title.trim() ? c.title.trim().slice(0, 200) : no(`it needs a "title"`);
        const required = c.required !== false;
        if (c.manual === true) return { id: c.id, title, required, steps: null, by: "manual" };
        if (!Array.isArray(c.steps) || !c.steps.length || c.steps.length > 60) return no(`it needs "steps" (at most 60) or "manual": true`);
        const has = (kinds: string[]) => (c.steps as unknown[]).some((s) => object(s) && kinds.some((k) => k in s));
        if (has(BROWSER_KINDS) && has(SERVER_KINDS)) return no("its steps mix the browser and the server: make them two criteria");
        const steps = has(BROWSER_KINDS) ? c.steps.map(browserStep) : c.steps.map(step);
        if (new Set(steps.map((s) => s.client)).size > 6) return no("at most 6 clients");
        return has(BROWSER_KINDS) ? { id: c.id, title, required, steps: null, browser: steps as BrowserStep[], by: "browser" } : { id: c.id, title, required, steps: steps as Step[], by: "worker" };
      } catch (e) {
        if (e instanceof Wrong) return no(`criterion "${c.id}": ${e.message}`);
        throw e;
      }
    });
    return { ok: true, criteria };
  } catch (e) {
    if (e instanceof Wrong) return { ok: false, error: `${VERIFY_FILE}: ${e.message}.` };
    throw e;
  }
}

// null: the project has no criteria file.
export function readVerifySpec(dir: string): VerifySpec | null {
  const file = path.join(dir, VERIFY_FILE);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.size > MAX_BYTES) return { ok: false, error: `${VERIFY_FILE} must be a file of at most 64 KB.` };
  try {
    return parseVerifySpec(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch (e) {
    return { ok: false, error: `${VERIFY_FILE} is not valid JSON: ${e instanceof Error ? e.message.slice(0, 120) : "unreadable"}` };
  }
}
