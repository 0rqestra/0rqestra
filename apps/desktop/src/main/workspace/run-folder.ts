import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { inside, replaceFile } from "../team/workspace.js";
import { builtinExclusion, skipDir } from "./sync-policy.js";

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
  const files = sharedFiles(o.shared);
  fs.mkdirSync(o.run, { recursive: true });
  try {
    for (const rel of files) {
      const to = target(rel);
      const wanted = to ? hashOf(path.join(o.shared, rel)) : null;
      if (!to || !wanted) continue;
      const have = hashOf(to);
      const delivery = o.delivery?.(rel) ?? null;
      if (have !== wanted) {
        const untouched = have === null || have === before[rel] || delivery === "applied";
        if (delivery === "pending" || !untouched || o.during?.keep(rel)) continue;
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
  }
  return brought;
}
