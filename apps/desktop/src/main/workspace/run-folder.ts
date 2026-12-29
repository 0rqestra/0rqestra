import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { inside } from "../team/workspace.js";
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

function sharedFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isSymbolicLink() || e.name.endsWith(".orqestra-tmp")) continue;
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (e.name !== ".git" && !skipDir(e.name)) walk(path.join(dir, e.name), rel);
      } else if (e.isFile() && !builtinExclusion(rel)) out.push(rel);
    }
  };
  walk(root, "");
  return out;
}

function readRecord(file: string): Record<string, string> {
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    return value && typeof value === "object" ? (value as Record<string, string>) : {};
  } catch {
    return {};
  }
}

// Returns the files it brought in (new or changed by others).
export function refreshRunFolder(o: RunFolderRefresh): string[] {
  const brought: string[] = [];
  const before = readRecord(o.record);
  const after: Record<string, string> = {};
  // A path the folder may not hold (too deep, odd characters, through a link) is left alone.
  const target = (rel: string): string | null => {
    try {
      return inside(o.run, rel);
    } catch {
      return null;
    }
  };
  const files = sharedFiles(o.shared);
  fs.mkdirSync(o.run, { recursive: true });
  for (const rel of files) {
    const to = target(rel);
    const wanted = to ? hashOf(path.join(o.shared, rel)) : null;
    if (!to || !wanted) continue;
    const have = hashOf(to);
    const delivery = o.delivery?.(rel) ?? null;
    if (have !== wanted) {
      const untouched = have === null || have === before[rel] || delivery === "applied";
      if (delivery === "pending" || !untouched || o.during?.keep(rel)) {
        if (before[rel]) after[rel] = before[rel];
        continue;
      }
      fs.mkdirSync(path.dirname(to), { recursive: true });
      // Written whole or not at all, so a stopped copy is never mistaken for a change made in the folder.
      fs.copyFileSync(path.join(o.shared, rel), `${to}.orqestra-tmp`);
      fs.renameSync(`${to}.orqestra-tmp`, to);
      brought.push(rel);
    }
    after[rel] = wanted;
  }
  const present = new Set(files);
  for (const rel of Object.keys(before)) {
    if (o.during) {
      if (!present.has(rel)) after[rel] = before[rel]!;
      continue;
    }
    const to = present.has(rel) ? null : target(rel);
    if (to && hashOf(to) === before[rel] && o.delivery?.(rel) !== "pending") fs.rmSync(to, { force: true });
  }
  fs.mkdirSync(path.dirname(o.record), { recursive: true });
  fs.writeFileSync(o.record, JSON.stringify(after));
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
