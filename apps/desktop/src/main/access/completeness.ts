import fs from "node:fs";
import path from "node:path";
import { importSpecifiers, isCode, isRelative, resolveImport } from "../team/execution";

// Whether the files about to be applied hold together in the folder they go to. A run is checked against the team's own
// folder, which also holds files of earlier runs that were never applied, so a file can pass there and still miss what it
// imports here (a server.js applied without its history.js). Plain code: relative imports, and a page's own scripts and styles.

// waiting: delivered and not applied yet. blocked: delivered, but it cannot be applied. team: only in the team's folder.
export type MissingState = "waiting" | "blocked" | "team" | "nowhere";
export interface Origin { path: string; state: Exclude<MissingState, "nowhere">; here: boolean; runId: string | null; agent: string | null; reason: string | null }
// here: it can be selected in the same review. outdated: the folder has the file, but not the version that is waiting.
export interface MissingFile { path: string; neededBy: string[]; state: MissingState; here: boolean; outdated: boolean; runId: string | null; agent: string | null; reason: string | null }

interface Names { has(rel: string): boolean }

// The names in a folder (lower case), read one directory at a time. What lies behind a link counts as there: it is not followed.
export function namesIn(root: string): Names {
  const seen = new Map<string, Map<string, { name: string; kind: "dir" | "file" | "link" }>>();
  const list = (dir: string) => {
    let names = seen.get(dir);
    if (!names) {
      names = new Map();
      try {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) names.set(e.name.toLowerCase(), { name: e.name, kind: e.isSymbolicLink() ? "link" : e.isDirectory() ? "dir" : "file" });
      } catch { /* not there */ }
      seen.set(dir, names);
    }
    return names;
  };
  return {
    has(rel) {
      const parts = rel.toLowerCase().split("/");
      let dir = root;
      for (const [i, part] of parts.entries()) {
        const found = list(dir).get(part);
        if (!found) return false;
        if (found.kind === "link") return true;
        if (i === parts.length - 1) return found.kind === "file";
        if (found.kind !== "dir") return false;
        dir = path.join(dir, found.name);
      }
      return false;
    },
  };
}

const PAGE = /\.html?$/i;
const clean = (spec: string) => spec.replace(/[?#].*$/, "");

// What a page loads from its own project: <script src> and <link rel="stylesheet" href>, never an address elsewhere.
function pageFiles(content: string): string[] {
  const text = content.replace(/<!--[\s\S]*?-->/g, " ");
  const out: string[] = [];
  for (const [tag] of text.matchAll(/<(?:script|link)\b[^>]*>/gi)) {
    const script = /^<script/i.test(tag);
    if (!script && !/\brel\s*=\s*["']?stylesheet/i.test(tag)) continue;
    const value = (script ? /\bsrc\s*=\s*["']([^"']+)["']/i : /\bhref\s*=\s*["']([^"']+)["']/i).exec(tag)?.[1];
    if (value && !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value)) out.push(clean(value));
  }
  return [...new Set(out)].filter(Boolean);
}

const MANIFEST = /(?:^|\/)package\.json$/i;

// The files a package.json runs: its main file, and what its start script gives to node.
function manifestFiles(content: string): string[] {
  let pkg: { main?: unknown; scripts?: { start?: unknown } } | null;
  try {
    pkg = JSON.parse(content) as typeof pkg;
  } catch {
    return [];
  }
  const start = typeof pkg?.scripts?.start === "string" ? pkg.scripts.start : "";
  const run = start.split(/&&|;|\|\|/).map((part) => /^\s*(?:[A-Za-z_]\w*=\S*\s+)*node\s+(?:--?[\w-]+(?:=\S+)?\s+)*["']?([^\s"'-][^\s"']*)/.exec(part)?.[1]);
  return [...new Set([pkg?.main, ...run].filter((x): x is string => typeof x === "string" && x !== "" && !x.startsWith("/")))];
}

// Loaded inside a try block: it may be missing on purpose.
const optional = (content: string, spec: string) =>
  new RegExp(`\\btry\\s*\\{[^{}]*\\b(?:require|import)\\s*\\(\\s*["']${spec.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']`).test(content);

// The path a relative specifier names, for a person; null when it leaves the project.
function named(from: string, spec: string): string | null {
  const p = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
  return p === ".." || p.startsWith("../") ? null : p;
}

export function missingFiles(o: {
  selected: { path: string; content: string }[];
  folder: Names;
  before: (path: string) => string | null; // the file in the folder now
  team: Names;
  origin: (key: string) => Origin | null; // where a file the team has comes from
  differs: (key: string) => boolean; // a waiting file is not what the folder holds
}): MissingFile[] {
  const chosen = new Set(o.selected.map((f) => f.path.toLowerCase()));
  const there: Names = { has: (p) => chosen.has(p) || o.folder.has(p) };
  const known: Names = { has: (p) => o.origin(p) !== null || o.team.has(p) };
  const out = new Map<string, MissingFile>();
  const add = (by: string, name: string, from: Origin | null, outdated: boolean) => {
    const key = (from?.path ?? name).toLowerCase();
    const row = out.get(key) ?? { path: from?.path ?? name, neededBy: [], state: from?.state ?? "nowhere", here: from?.here ?? false, outdated, runId: from?.runId ?? null, agent: from?.agent ?? null, reason: from?.reason ?? null };
    if (!row.neededBy.includes(by)) row.neededBy.push(by);
    out.set(key, row);
  };
  for (const file of o.selected) {
    const page = PAGE.test(file.path);
    const manifest = MANIFEST.test(file.path);
    if (!page && !manifest && !isCode(file.path)) continue;
    const specs = page ? pageFiles(file.content) : manifest ? manifestFiles(file.content) : importSpecifiers(file.content).filter(isRelative);
    let earlier: Set<string> | null = null;
    for (const spec of specs) {
      const wanted = page ? spec : clean(spec);
      // "/app.js" in a page is served from the page's folder or from the project's.
      const tries: [string, string][] = page && wanted.startsWith("/") ? [[file.path, `.${wanted}`], ["index.html", `.${wanted}`]] : [[file.path, isRelative(wanted) ? wanted : `./${wanted}`]];
      const find = (names: Names) => { for (const [from, s] of tries) { const hit = resolveImport(from, s, names); if (hit) return hit; } return null; };
      const present = find(there);
      if (present) {
        const from = chosen.has(present) ? null : o.origin(present);
        if (from?.state === "waiting" && o.differs(present)) add(file.path, present, from, true);
        continue;
      }
      const elsewhere = find(known);
      if (elsewhere) {
        // What a package.json runs may be built from its sources: only a file an agent delivered is waited for.
        if (manifest && !o.origin(elsewhere)) continue;
        add(file.path, elsewhere, o.origin(elsewhere) ?? { path: elsewhere, state: "team", here: false, runId: null, agent: null, reason: null }, false);
        continue;
      }
      // Nobody has it: a page may ask for a route of its server, an import may be optional, and what was missing before is not this change's.
      if (page || manifest || optional(file.content, spec)) continue;
      earlier ??= new Set(importSpecifiers(o.before(file.path) ?? ""));
      const name = named(file.path, wanted);
      if (name && !earlier.has(spec)) add(file.path, name, null, false);
    }
  }
  return [...out.values()].sort((a, b) => a.path.localeCompare(b.path));
}

// The files that can go by themselves: those that need a file still waiting or blocked are held back, and so are those
// that need one held back. missingOf: missingFiles for a selection. strict: hold back for anything that is missing.
export function deliverable(paths: string[], missingOf: (paths: string[]) => MissingFile[], strict = false): { ready: string[]; held: Map<string, string> } {
  const held = new Map<string, string>();
  let ready = paths;
  for (;;) {
    const before = held.size;
    for (const m of missingOf(ready)) if (strict || ((m.state === "waiting" || m.state === "blocked") && !m.outdated)) for (const by of m.neededBy) if (!held.has(by)) held.set(by, m.path);
    if (held.size === before) return { ready, held };
    ready = ready.filter((p) => !held.has(p));
  }
}

// Which of the missing files the person has not said yes to.
export function notAccepted(missing: MissingFile[], accept: unknown): MissingFile[] {
  const yes = new Set(Array.isArray(accept) ? accept.filter((p): p is string => typeof p === "string").map((p) => p.toLowerCase()) : []);
  return missing.filter((m) => !yes.has(m.path.toLowerCase()));
}
