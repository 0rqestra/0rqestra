import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { safeRelativePath } from "../team/plan.js";
import { readStored } from "../stored-json.js";
import { inside, replaceFile } from "../team/workspace.js";
import { resolveForRead } from "../access/paths.js";
import { builtinExclusion, skipDir } from "./sync-policy.js";
import { libraryHidden } from "./library-files.js";

// A team run's agents work in the app's own folder for the project (resolver.ts, "team-run"). In a project in
// Orqestra Cloud the files live in the shared copy, which other people change, so they are brought into that folder
// before the team plans or starts. Nothing the folder changed itself is replaced: `record` remembers what was last
// copied, and a delivery that waits for review is never touched.

export interface RunFolderRefresh {
  shared: string; // this computer's copy of the shared project's files
  run: string; // the folder the project's team works in
  record: string; // what was last copied: path -> sha256
  // "pending": delivered and waiting for review. "applied": exactly what was applied to the shared copy.
  delivery?: (rel: string) => "pending" | "applied" | null;
  // While a team works in the folder (runner.ts refreshFiles): the files it works on stay as they are, and nothing is
  // removed, so a task never loses a file under it. What others removed goes at the next refresh before a start.
  during?: { keep: (rel: string) => boolean };
}

const hashOf = (file: string): string | null => {
  try {
    return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  } catch {
    return null;
  }
};

// While a team works this runs every few seconds, and nearly every file is as it was: a file is read again only when
// its size, times or identity changed (ctime moves with every write, also one that puts the old mtime back). As in git's
// own index, a file written just before it was read is not trusted by its times: a second write could look the same.
// Only the files of the last refreshed project are remembered.
const RECENT_NS = 2_000_000_000n;
type Known = Map<string, { sign: string; hash: string }>;
let last: { record: string; known: Known } | null = null;

function hasher(record: string): { hash(file: string): string | null; done(): void } {
  const before: Known = last?.record === record ? last.known : new Map();
  const known: Known = new Map();
  return {
    hash(file) {
      let st: fs.BigIntStats;
      try { st = fs.statSync(file, { bigint: true }); } catch { return null; }
      const sign = [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(":");
      const same = before.get(file);
      if (same?.sign === sign) { known.set(file, same); return same.hash; }
      const started = BigInt(Date.now()) * 1_000_000n;
      const hash = hashOf(file);
      const written = st.ctimeNs > st.mtimeNs ? st.ctimeNs : st.mtimeNs;
      if (hash && started - written > RECENT_NS) known.set(file, { sign, hash });
      return hash;
    },
    done() { last = { record, known }; },
  };
}

function sharedFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isSymbolicLink() || e.name.endsWith(".orqestra-tmp")) continue;
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!skipDir(e.name)) walk(path.join(dir, e.name), rel);
      } else if (e.isFile() && !builtinExclusion(rel)) out.push(rel);
    }
  };
  walk(root, "");
  return out;
}

// Throws when the record is there but cannot be read right now. Taken as empty, every file here that differs would look
// changed in this folder, be written down as such, and never get others' changes again.
function readRecord(file: string): Record<string, string> {
  let value: unknown;
  try {
    value = readStored(file);
  } catch (error) {
    throw new Error("The record of the shared project's files could not be read right now, so none were brought in. Try again.", { cause: error });
  }
  return value && typeof value === "object" ? (value as Record<string, string>) : {};
}

// Returns the files it brought in (new or changed by others).
export function refreshRunFolder(o: RunFolderRefresh): string[] {
  const brought: string[] = [];
  const before = readRecord(o.record);
  // Starts as it was: a file this refresh does not get to, or cannot read, keeps what was known about it. Without that
  // it would look changed in the folder, and what others do to it would never come in again.
  const after: Record<string, string> = { ...before };
  // A path the folder may not hold (too deep, odd characters, through a link) is left alone.
  const target = (rel: string): string | null => {
    try {
      return inside(o.run, rel);
    } catch {
      return null;
    }
  };
  // The same answer for comparing a file, with the folders on its way checked once each instead of once per file.
  // Before anything is written or removed, target checks the whole path again.
  const folders = new Map<string, string | null>();
  const place = (rel: string): string | null => {
    const at = rel.lastIndexOf("/");
    const folder = at < 0 ? "" : rel.slice(0, at);
    let full = folders.get(folder);
    if (full === undefined) folders.set(folder, full = folder ? target(folder) : path.resolve(o.run));
    if (!full || safeRelativePath(rel) !== rel) return null;
    const file = path.join(full, rel.slice(at + 1));
    try { return fs.lstatSync(file).isSymbolicLink() ? null : file; } catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? file : null; }
  };
  const files = sharedFiles(o.shared);
  const hashes = hasher(o.record);
  fs.mkdirSync(o.run, { recursive: true });
  try {
    for (const rel of files) {
      const to = place(rel);
      const wanted = to ? hashes.hash(path.join(o.shared, rel)) : null;
      if (!to || !wanted) continue;
      const have = hashes.hash(to);
      if (have !== wanted) {
        const delivery = o.delivery?.(rel) ?? null;
        const untouched = have === null || have === before[rel] || delivery === "applied";
        if (delivery === "pending" || !untouched || o.during?.keep(rel) || !target(rel)) continue;
        fs.mkdirSync(path.dirname(to), { recursive: true });
        // Written whole or not at all, so a stopped copy is never mistaken for a change made in the folder.
        replaceFile(to, (temp) => fs.copyFileSync(path.join(o.shared, rel), temp, fs.constants.COPYFILE_EXCL));
        brought.push(rel);
      }
      after[rel] = wanted;
    }
    const present = new Set(files);
    for (const rel of o.during ? [] : Object.keys(before)) {
      if (present.has(rel)) continue;
      const to = target(rel);
      if (to && hashOf(to) === before[rel] && o.delivery?.(rel) !== "pending") fs.rmSync(to, { force: true });
      delete after[rel];
    }
  } finally {
    // Also when a file could not be copied: the ones that were are known. Replaced whole, never half written.
    fs.mkdirSync(path.dirname(o.record), { recursive: true });
    fs.writeFileSync(`${o.record}.tmp`, JSON.stringify(after));
    fs.renameSync(`${o.record}.tmp`, o.record);
    hashes.done();
  }
  return brought;
}

export interface KnownFilesRefresh {
  shared: string; // the person's own folder
  run: string;
  records: string; // where the record of what was last the same is kept, one file per project and folder
  projectId: string;
  delivery: (rel: string) => "pending" | "applied" | null;
}

// A project in a folder on this computer: the team reads that folder itself (the Workspace Library), but a file the run
// folder has too (one an earlier run made) is read from the run folder. Those copies follow what the person changed or
// removed since. A delivery waiting for review, and a file whose origin is not known, are never touched; the person's
// folder is only read. Returns the files it changed.
export function refreshKnownFiles(o: KnownFilesRefresh): string[] {
  const changed: string[] = [];
  // Away (moved, or a drive that is not mounted) is not the same as emptied: resolveForRead throws, nothing is removed.
  const root = resolveForRead(o.shared, "");
  const key = crypto.createHash("sha256").update(root).digest("hex").slice(0, 16);
  const record = path.join(o.records, `${o.projectId}-${key}.json`);
  const before = readRecord(record);
  const after: Record<string, string> = {};
  for (const rel of sharedFiles(o.run)) {
    if (libraryHidden(rel)) continue;
    let to: string;
    let have: string | null;
    let wanted: string | null = null;
    const from = path.join(root, ...rel.split("/"));
    try {
      to = inside(o.run, rel);
      have = hashOf(to);
      if (!have) continue;
      if (exists(from)) {
        // A link, or a file that cannot be read now, says nothing about what the person wants.
        if (resolveForRead(root, rel).toLowerCase() !== from.toLowerCase() || !(wanted = hashOf(from))) throw new Error("not a plain file");
      }
    } catch {
      if (before[rel]) after[rel] = before[rel];
      continue;
    }
    const delivery = o.delivery(rel);
    if (delivery === "pending" || (have !== wanted && have !== before[rel] && delivery !== "applied")) {
      if (before[rel]) after[rel] = before[rel];
      continue;
    }
    if (have !== wanted) {
      if (wanted === null) fs.rmSync(to, { force: true });
      else {
        fs.copyFileSync(from, `${to}.orqestra-tmp`);
        fs.renameSync(`${to}.orqestra-tmp`, to);
      }
      changed.push(rel);
    }
    if (wanted !== null) after[rel] = wanted;
  }
  fs.mkdirSync(o.records, { recursive: true });
  fs.writeFileSync(record, JSON.stringify(after));
  return changed;
}

// Whether something is there. Anything but a clear "no such file" is an error, not an absence.
function exists(file: string): boolean {
  try {
    fs.lstatSync(file);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw error;
  }
}
