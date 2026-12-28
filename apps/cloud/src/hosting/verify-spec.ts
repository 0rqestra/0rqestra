// A project's acceptance criteria as machine-readable checks, in orqestra.verify.json at its root (or the app's folder). The file is
// written by the agents, so everything in it is read strictly: what is not understood fails the check instead of being skipped.
//
//   { "criteria": [
//     { "id": "join", "title": "A second player joins the first one's lobby", "steps": [
//       { "client": "ann", "request": "POST /api/join", "body": { "name": "Ann" }, "save": { "ann": "token" } },
//       { "client": "ann", "stream": "/api/events", "headers": { "authorization": "Bearer ${ann}" } },
//       { "client": "ann", "wait": { "lobby.players.length": 2 } } ] },
//     { "id": "looks", "title": "The board is readable on a phone", "manual": true } ] }
//
// Every client has its own cookies, stream and socket; values saved by one can be used by another. Requests go only to the app itself.

import fs from "node:fs";
import path from "node:path";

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
  // Checked by this worker when there are steps; else by the app in two windows ("browser") or by a person ("manual").
  steps: Step[] | null;
  by: "worker" | "browser" | "manual";
}

export type VerifySpec = { ok: true; criteria: Criterion[] } | { ok: false; error: string };

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const HEADER = /^[A-Za-z0-9-]{1,64}$/;
const FORBIDDEN_HEADER = /^(host|content-length|connection|upgrade|transfer-encoding)$/i;
const METHODS = /^(GET|POST|PUT|PATCH|DELETE|HEAD) (\S{1,500})$/;
const STEP_KEYS = ["client", "request", "stream", "socket", "send", "wait", "latest", "close", "headers", "body", "status", "expect", "save", "timeoutMs"];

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
  const client = typeof raw.client === "string" && NAME.test(raw.client) ? raw.client : no(`every step needs a "client" name`);
  const kinds = ["request", "stream", "socket", "send", "wait", "latest", "close"].filter((k) => k in raw);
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
        if (c.browser === true) return { id: c.id, title, required, steps: null, by: "browser" };
        if (!Array.isArray(c.steps) || !c.steps.length || c.steps.length > 60) return no(`it needs "steps" (at most 60), "browser": true or "manual": true`);
        const steps = c.steps.map(step);
        if (new Set(steps.map((s) => s.client)).size > 6) return no("at most 6 clients");
        return { id: c.id, title, required, steps, by: "worker" };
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
