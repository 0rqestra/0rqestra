import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { GuardError, readInside, TOOL_CONFIG } from "../../desktop/src/main/tool-engine/guard";

// Where a person's project files live, and the checkpoints of a run in progress. The prototype keeps both in folders
// on the worker (LocalProjectFiles); in production the project is the person's managed workspace in Supabase Storage
// (apps/desktop/src/main/workspace/managed-workspace.ts) and checkpoints are a private bucket (docs/molnkorning.md).
//
// Never copied: symbolic links (a command could point one anywhere on the worker), and anything that is not a plain
// file or folder. Never published to the project: installed dependencies and build caches, which can be made again.

export interface ProjectFiles {
  // Fills an empty folder with the project's files, and remembers them as the run's base.
  pull(userId: string, projectId: string, into: string, runId: string): Promise<void>;
  // Keeps the run's folder as it is now, so another worker can go on from here (incremental after the first time).
  // Each attempt has checkpoints of its own: a worker that lost the run can never change the one the next attempt
  // resumes from. Returns the digest of the checkpoint's manifest (every file and its SHA-256), which the worker
  // keeps with the journal in the database, so a checkpoint changed in storage is never resumed from.
  checkpoint(runId: string, attempt: number, from: string): Promise<string>;
  // Puts an attempt's last checkpoint into an empty folder; false when there is none, or when it does not match the
  // digest (the folder is emptied again then).
  restore(runId: string, attempt: number, into: string, digest?: string): Promise<boolean>;
  dropCheckpoint(runId: string): Promise<void>;
  // Saves the run's work to the project: what the run changed, added or deleted since its base. A file the person
  // changed in the meantime is kept, and the run's version is saved next to it (conflicts). In Supabase Storage that
  // holds up to the write itself (production.ts, putIf); on a disk a changed file is checked right before it is replaced.
  publish(userId: string, projectId: string, from: string, runId: string): Promise<Published>;
}

export interface Published {
  written: string[];
  deleted: string[];
  // The person's file was kept; the run's version is at `<file>.from-cloud` (`-2`, `-3` … when an earlier copy is there).
  // No copy when the run has no version to save: it deleted the file, or left a link or a folder that cannot be read there.
  conflicts: string[];
}

const hashOf = (file: string): string | null => {
  try {
    return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  } catch {
    return null;
  }
};

// Stands in for the hash of a project file that is there but cannot be read. It equals no hash and is not null ("not
// there"), so publish keeps that file as a conflict and never writes over it or deletes it.
export const UNREADABLE = "unreadable";
const projectHash = (file: string): string | null => hashOf(file) ?? (fs.lstatSync(file, { throwIfNoEntry: false }) ? UNREADABLE : null);

// Rebuilt by installing or building; kept out of checkpoints and projects.
export const NOT_KEPT = new Set(["node_modules", ".venv", "venv", "__pycache__", ".cache", ".turbo", ".next", ".nuxt", "target", ".pytest_cache", ".mypy_cache"]);
// Also kept out of the project (but in checkpoints, so a resumed run keeps its git history): .git, and the person's
// own tool settings (guard.ts, TOOL_CONFIG), which could make their tools run programs on their computer once synced.
export const NOT_PUBLISHED = new Set([...NOT_KEPT, ".git", ...TOOL_CONFIG]);

const skipped = (name: string, skip: Set<string>) => skip.has(name) || skip.has(name.toLowerCase());
// Whether a file of the project is left out when a run is saved. The run's folder says nothing about such a file: that
// it is missing from the run's list never means that the run deleted it.
export const notPublished = (rel: string): boolean => rel.split("/").some((name) => skipped(name, NOT_PUBLISHED));

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

// A checkpoint's manifest: every file and its SHA-256, in a fixed order, and the digest of that. null instead of a
// hash: a file the run was given that is not in the checkpoint, though the run did not remove it (hiddenFiles).
export type Manifest = [string, string | null][];
export const manifestDigest = (m: Manifest): string => createHash("sha256").update(JSON.stringify(m)).digest("hex");

// Plain files under `root`, relative with "/", skipping the given folder names and every link.
export function plainFiles(root: string, skip: Set<string>): Map<string, { size: number; mtimeMs: number }> {
  const out = new Map<string, { size: number; mtimeMs: number }>();
  const walk = (dir: string, rel: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (skipped(e.name, skip)) continue;
      const p = path.join(dir, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      // A file a command removes while the folder is read (a test's temporary file) is simply not there.
      let st: fs.Stats;
      try {
        st = fs.lstatSync(p);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(p, r);
      else if (st.isFile()) out.set(r, { size: st.size, mtimeMs: st.mtimeMs });
    }
  };
  walk(root, "");
  return out;
}

// A file of the run as it is now; null when it is gone, or is no longer a file in the run's own folder. The run's
// container may still be working while a checkpoint is made, so this is checked on the open file, not on its name.
export function runFile(from: string, rel: string): Buffer | null {
  try {
    return readInside(from, path.join(from, rel)).data;
  } catch (e) {
    if (e instanceof GuardError || ["ENOENT", "ENOTDIR", "ELOOP", "ENXIO"].includes((e as NodeJS.ErrnoException).code ?? "")) return null;
    throw e;
  }
}

// Names for the run's version of a file the person changed, in the order they are tried. A name the run has, or had at
// its start, is never used: what the run did to that file is saved to the project under the same name.
export function* copyNames(rel: string, used: (name: string) => boolean): Generator<string, never> {
  for (let n = 1; ; n += 1) {
    const name = `${rel}.from-cloud${n > 1 ? `-${n}` : ""}`;
    if (!used(name)) yield name;
  }
}

// Whether the run really removed a file it was given. Not when a link stands in its place or in place of a folder above
// it, or when it cannot be seen (a closed folder): links and closed folders are not in the run's list either.
export function removedByRun(from: string, rel: string): boolean {
  let at = from;
  try {
    for (const name of rel.split("/")) {
      at = path.join(at, name);
      if (fs.lstatSync(at).isSymbolicLink()) return false;
    }
    // A folder there now: the file itself is gone.
    return fs.lstatSync(at).isDirectory();
  } catch (e) {
    return ["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? "");
  }
}

// Only if nothing has that name, also when it appears at the last moment. False: there is something, and it is kept.
function copyNew(from: string, to: string): boolean {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  }
}

// The run's files that a checkpoint leaves out without the run having removed them: a link stands in their place, or they
// cannot be seen. In a folder restored from the checkpoint they are just missing, so the manifest names them. `earlier`:
// the ones an earlier checkpoint named; one that the run has written since is an ordinary file again.
export function hiddenFiles(from: string, base: Iterable<string>, now: { has(rel: string): boolean }, earlier: Set<string>): string[] {
  for (const rel of earlier) if (now.has(rel)) earlier.delete(rel);
  const out = new Set(earlier);
  for (const rel of base) if (!now.has(rel) && !notPublished(rel) && !removedByRun(from, rel)) out.add(rel);
  return [...out];
}

function copyFile(from: string, to: string): void {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  // Never through a link that appeared at the destination.
  if (fs.existsSync(to) && fs.lstatSync(to).isSymbolicLink()) fs.unlinkSync(to);
  fs.copyFileSync(from, to);
}


export class LocalProjectFiles implements ProjectFiles {
  // What each run's last checkpoint held (size and time), so the next one copies only what changed.
  private readonly seen = new Map<string, Map<string, { size: number; mtimeMs: number; hash?: string }>>();

  // Per run that goes on from a checkpoint: the files its manifest named without a hash (hiddenFiles).
  private readonly hidden = new Map<string, Set<string>>();

  constructor(private readonly root: string, private readonly maxBytes = 2_000_000_000) {}

  private project(userId: string, projectId: string): string {
    if (!SAFE_ID.test(userId.replace(/-/g, "_")) || !SAFE_ID.test(projectId)) throw new Error("Invalid project.");
    return path.join(this.root, "users", userId, "projects", projectId);
  }

  private runDir(runId: string): string {
    if (!SAFE_ID.test(runId)) throw new Error("Invalid run.");
    return path.join(this.root, "runs", runId);
  }

  private draft(runId: string, attempt: number): string {
    if (!Number.isInteger(attempt) || attempt < 1 || attempt > 100) throw new Error("Invalid attempt.");
    return path.join(this.runDir(runId), `attempt-${attempt}`);
  }

  private basePath(runId: string): string {
    return path.join(this.runDir(runId), "base.json");
  }

  // Empty when there is none (an empty project).
  private base(runId: string): Record<string, string> {
    try {
      return JSON.parse(fs.readFileSync(this.basePath(runId), "utf8")) as Record<string, string>;
    } catch {
      return {};
    }
  }

  async pull(userId: string, projectId: string, into: string, runId: string): Promise<void> {
    this.hidden.delete(runId);
    const src = this.project(userId, projectId);
    const base: Record<string, string> = {};
    for (const [rel] of plainFiles(src, new Set())) {
      copyFile(path.join(src, rel), path.join(into, rel));
      if (!NOT_PUBLISHED.has(rel.split("/")[0]!.toLowerCase())) base[rel] = hashOf(path.join(src, rel)) ?? "";
    }
    fs.mkdirSync(this.runDir(runId), { recursive: true });
    fs.writeFileSync(this.basePath(runId), JSON.stringify(base));
  }

  // Checkpoints are content-addressed: each file's content once (blobs/<sha256>), and a manifest per checkpoint
  // (manifests/<digest>.json). Nothing a checkpoint refers to is ever changed afterwards, so a worker that lost the
  // run and goes on checkpointing cannot change the one the journal in the database points at.
  async checkpoint(runId: string, attempt: number, from: string): Promise<string> {
    const dir = this.draft(runId, attempt);
    const blobs = path.join(this.runDir(runId), "blobs");
    const manifests = path.join(this.runDir(runId), "manifests");
    fs.mkdirSync(blobs, { recursive: true });
    fs.mkdirSync(manifests, { recursive: true });
    const key = `${runId}/${attempt}`;
    const now: Map<string, { size: number; mtimeMs: number; hash?: string }> = plainFiles(from, NOT_KEPT);
    const before = this.seen.get(key) ?? new Map<string, { size: number; mtimeMs: number; hash?: string }>();
    let bytes = 0;
    for (const [rel, f] of now) {
      bytes += f.size;
      if (bytes > this.maxBytes) throw new Error("The run's files are larger than a checkpoint may be.");
      const old = before.get(rel);
      if (old?.hash && old.size === f.size && old.mtimeMs === f.mtimeMs && fs.existsSync(path.join(blobs, old.hash))) {
        f.hash = old.hash;
        continue;
      }
      // Read once, then hashed: the hash is of what was kept, even if a command changes the file meanwhile.
      const body = runFile(from, rel);
      if (!body) { now.delete(rel); bytes -= f.size; continue; }
      const tmp = path.join(blobs, `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
      fs.writeFileSync(tmp, body, { flag: "wx" });
      const hash = createHash("sha256").update(body).digest("hex");
      if (fs.existsSync(path.join(blobs, hash))) fs.rmSync(tmp);
      else fs.renameSync(tmp, path.join(blobs, hash));
      f.hash = hash;
    }
    this.seen.set(key, now);
    const hidden = hiddenFiles(from, Object.keys(this.base(runId)), now, this.hidden.get(runId) ?? new Set());
    const manifest: Manifest = [...[...now].map(([rel, f]): Manifest[number] => [rel, f.hash!]), ...hidden.map((rel): Manifest[number] => [rel, null])].sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const digest = manifestDigest(manifest);
    const file = path.join(manifests, `${digest}.json`);
    if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(manifest));
    fs.writeFileSync(`${dir}.latest`, digest);
    return digest;
  }

  async restore(runId: string, attempt: number, into: string, digest?: string): Promise<boolean> {
    const dir = this.draft(runId, attempt);
    let d = digest;
    if (d === undefined) {
      try {
        d = fs.readFileSync(`${dir}.latest`, "utf8").trim();
      } catch {
        return false;
      }
    }
    if (!/^[0-9a-f]{64}$/.test(d)) return false;
    const blobs = path.join(this.runDir(runId), "blobs");
    let manifest: Manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(path.join(this.runDir(runId), "manifests", `${d}.json`), "utf8")) as Manifest;
    } catch {
      return false;
    }
    const valid = Array.isArray(manifest) && manifestDigest(manifest) === d &&
      manifest.every((e) => Array.isArray(e) && typeof e[0] === "string" && (e[1] === null || /^[0-9a-f]{64}$/.test(String(e[1]))) && !e[0].split("/").some((x) => x === ".." || x === "" || x === "."));
    if (!valid) return false;
    const undo = () => { for (const e of fs.readdirSync(into)) fs.rmSync(path.join(into, e), { recursive: true, force: true }); };
    fs.mkdirSync(into, { recursive: true });
    for (const [rel, hash] of manifest) {
      if (hash === null) continue;
      const target = path.join(into, rel);
      if (path.relative(into, target).startsWith("..")) { undo(); return false; }
      try {
        copyFile(path.join(blobs, hash), target);
      } catch {
        undo();
        return false;
      }
      // Checked where it landed.
      if (hashOf(target) !== hash) { undo(); return false; }
    }
    this.hidden.set(runId, new Set(manifest.filter((e) => e[1] === null).map((e) => e[0])));
    return true;
  }

  async dropCheckpoint(runId: string): Promise<void> {
    fs.rmSync(this.runDir(runId), { recursive: true, force: true });
    this.hidden.delete(runId);
    for (const k of this.seen.keys()) if (k.startsWith(`${runId}/`)) this.seen.delete(k);
  }

  async publish(userId: string, projectId: string, from: string, runId: string): Promise<Published> {
    const dst = this.project(userId, projectId);
    fs.mkdirSync(dst, { recursive: true });
    // No base (an empty project): everything the run has is new.
    const base = this.base(runId);
    const hidden = this.hidden.get(runId);
    const now = plainFiles(from, NOT_PUBLISHED);
    const out: Published = { written: [], deleted: [], conflicts: [] };
    for (const rel of now.keys()) {
      const mine = hashOf(path.join(from, rel));
      const was = base[rel] ?? null;
      if (mine === was) continue;
      const theirs = projectHash(path.join(dst, rel));
      if (theirs === mine) continue;
      // A new file is written only where there still is none.
      if (theirs !== was || (was === null && !copyNew(path.join(from, rel), path.join(dst, rel)))) {
        // An earlier conflict's copy is kept, unless it is this very version (a publish that is tried again).
        for (const name of copyNames(rel, (x) => now.has(x) || x in base)) {
          const copy = path.join(dst, name);
          if (copyNew(path.join(from, rel), copy)) break;
          if (fs.lstatSync(copy, { throwIfNoEntry: false })?.isFile() && hashOf(copy) === mine) break;
        }
        out.conflicts.push(rel);
        continue;
      }
      if (was !== null) copyFile(path.join(from, rel), path.join(dst, rel));
      out.written.push(rel);
    }
    for (const [rel, was] of Object.entries(base)) {
      if (now.has(rel) || notPublished(rel)) continue;
      const target = path.join(dst, rel);
      const theirs = projectHash(target);
      if (theirs === null) continue;
      if (theirs !== was || hidden?.has(rel) || !removedByRun(from, rel)) {
        out.conflicts.push(rel);
        continue;
      }
      fs.rmSync(target, { force: true });
      out.deleted.push(rel);
    }
    out.written.sort();
    out.deleted.sort();
    out.conflicts.sort();
    return out;
  }
}
