import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isSecretFile } from "../workspace/secret-files";
import { MAX_OPEN_FILES, safeRelativePath, type PlanTask } from "./plan";
import { fileVersion, MAX_FILE_BYTES } from "./workspace";

// Tool mode (root cause G1 in docs/ai-arkitektur-rotorsaker.md): a team agent works with tools (files and a terminal)
// in its own copy of the run's folder, never in the folder itself. What it changed there is read back here and goes
// through the same pipeline as an answer with <orqestra-file> blocks (runner.ts): the delivery checks, the version check
// against the project, the write, Undo, the review and the history. Nothing an agent does in a copy reaches the project
// any other way.
//
// One copy per task (kept across the task's attempts, so a retry continues from its own unwritten work), one per review
// (thrown away after it), and in solo mode one for the run's lead builder, kept from task to task so one mind holds the
// whole product (its installed packages included).

// Folders that are never copied and never read back: installed packages, git, caches and build output, which an agent
// can make again inside its copy (npm install, a build). A task that delivers a file in one of them keeps that folder.
export const GENERATED_DIRS = ["node_modules", ".git", "graphify-out", ".next", ".nuxt", ".cache", ".parcel-cache", ".turbo", ".vite", "coverage", "dist", "test-results", "playwright-report", "__pycache__", ".pytest_cache", ".venv", "venv", "target"];
// A file larger than this is not copied (a video, a data dump); the copy says so in its notes.
export const MAX_COPY_FILE_BYTES = 25_000_000;
// A project larger than this is not copied at all: the task then runs without tools, as before.
export const MAX_COPY_BYTES = 400_000_000;
export const MAX_COPY_FILES = 20_000;

export class CopyTooLarge extends Error {}

// Where the copies live: the system's temporary folder, never the project or the run's own folder.
export const copiesRoot = (base?: string): string => base ?? path.join(os.tmpdir(), "orqestra-tool-copies");

export interface ToolChange { path: string; content: string; isNew: boolean }
export interface CopyChanges {
  // Text files added or changed, with a plain relative path (what the pipeline can write).
  changed: ToolChange[];
  // Files the agent removed: the pipeline never deletes, so these are reported and put back.
  deleted: string[];
  // Changes that cannot be written as text: binary files, files over the write limit, paths the project cannot hold.
  unwritable: { path: string; why: string }[];
}

interface Entry { version: string; size: number }

// The project's own files under a folder: plain relative paths, no links, no secret files, no generated folders.
function walk(root: string, skip: ReadonlySet<string>, limits?: { files: number; bytes: number }): Map<string, Entry & { full: string }> {
  const out = new Map<string, Entry & { full: string }>();
  let bytes = 0;
  const visit = (dir: string, prefix: string) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isSymbolicLink() || e.name.endsWith(".orqestra-tmp")) continue;
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (!skip.has(e.name)) visit(full, rel); continue; }
      if (!e.isFile() || isSecretFile(rel)) continue;
      let size: number;
      try { size = fs.statSync(full).size; } catch { continue; }
      if (size > MAX_COPY_FILE_BYTES) continue;
      bytes += size;
      if (limits && (out.size >= limits.files || bytes > limits.bytes)) throw new CopyTooLarge(`The project is too large to copy for an agent with tools (more than ${limits.files} files or ${Math.round(limits.bytes / 1_000_000)} MB, not counting installed packages and build output).`);
      let version: string;
      try { version = fileVersion(fs.readFileSync(full)); } catch { continue; }
      out.set(rel, { version, size, full });
    }
  };
  visit(root, "");
  return out;
}

// The generated folders a task may still deliver into (a task whose deliverable is dist/app.js keeps dist).
export function skipFor(allowed: readonly string[] = []): Set<string> {
  const used = new Set(allowed.flatMap((p) => p.replace(/\\/g, "/").split("/").slice(0, -1)));
  return new Set(GENERATED_DIRS.filter((d) => !used.has(d)));
}

const isText = (bytes: Buffer): boolean => !bytes.includes(0) && Buffer.from(bytes.toString("utf8"), "utf8").equals(bytes);

export class ToolCopy {
  // What the copy held of the project when it was last brought up to date: each file's version then.
  private base = new Map<string, Entry>();
  private removed = false;

  private constructor(readonly dir: string, private readonly skip: ReadonlySet<string>) {}

  // A new, empty copy under the copies folder, filled from the project (sync).
  static create(workspace: string, o: { root?: string; label: string; allowed?: readonly string[] }): ToolCopy {
    const root = copiesRoot(o.root);
    fs.mkdirSync(root, { recursive: true });
    const dir = fs.mkdtempSync(path.join(root, `${o.label.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 40) || "copy"}-`));
    const copy = new ToolCopy(dir, skipFor(o.allowed));
    try {
      copy.sync(workspace);
    } catch (error) {
      copy.remove();
      throw error;
    }
    return copy;
  }

  // Brings the copy up to date with the project. A file that changed in the project since the copy last looked (another
  // task wrote it, the person edited it) is copied in; a file only the agent changed keeps the agent's version, so a
  // retry continues from its own unwritten work. Installed packages and build output in the copy are kept.
  sync(workspace: string): void {
    const now = walk(workspace, this.skip, { files: MAX_COPY_FILES, bytes: MAX_COPY_BYTES });
    const mine = walk(this.dir, this.skip);
    for (const [rel, entry] of now) {
      if (this.base.get(rel)?.version === entry.version || mine.get(rel)?.version === entry.version) continue;
      const target = path.join(this.dir, ...rel.split("/"));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(entry.full, target);
    }
    for (const [rel, entry] of this.base) {
      if (!now.has(rel) && mine.get(rel)?.version === entry.version) fs.rmSync(path.join(this.dir, ...rel.split("/")), { force: true });
    }
    this.base = new Map([...now].map(([rel, e]) => [rel, { version: e.version, size: e.size }]));
  }

  // What the agent changed in the copy since it was last brought up to date.
  changes(): CopyChanges {
    const out: CopyChanges = { changed: [], deleted: [], unwritable: [] };
    const now = walk(this.dir, this.skip);
    for (const [rel, entry] of now) {
      const before = this.base.get(rel);
      if (before?.version === entry.version) continue;
      const safe = safeRelativePath(rel);
      if (!safe) { out.unwritable.push({ path: rel, why: "not a plain relative file name the project can hold" }); continue; }
      if (entry.size > MAX_FILE_BYTES) { out.unwritable.push({ path: rel, why: `larger than ${MAX_FILE_BYTES} bytes` }); continue; }
      const bytes = fs.readFileSync(entry.full);
      if (!isText(bytes)) { out.unwritable.push({ path: rel, why: "not a text file" }); continue; }
      out.changed.push({ path: safe, content: bytes.toString("utf8"), isNew: !before });
    }
    for (const rel of this.base.keys()) if (!now.has(rel)) out.deleted.push(rel);
    out.changed.sort((a, b) => a.path.localeCompare(b.path));
    out.deleted.sort();
    return out;
  }

  // Puts files back as the project has them (or removes them where it has none): changes that were not applied never
  // come back in a later attempt.
  revert(workspace: string, paths: readonly string[]): void {
    for (const rel of paths) {
      const safe = rel.replace(/\\/g, "/");
      if (safe.split("/").some((p) => !p || p === "." || p === "..")) continue;
      const target = path.join(this.dir, ...safe.split("/"));
      const source = path.join(workspace, ...safe.split("/"));
      try {
        if (fs.lstatSync(source).isFile() && !isSecretFile(safe)) { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.copyFileSync(source, target); continue; }
      } catch { /* not in the project */ }
      fs.rmSync(target, { force: true });
    }
  }

  // The version of a file when the copy was last brought up to date with the project (undefined: the project had none).
  baseVersion(rel: string): string | undefined {
    return this.base.get(rel.replace(/\\/g, "/"))?.version;
  }

  // The file's content in the copy, or undefined.
  read(rel: string): string | undefined {
    try { return fs.readFileSync(path.join(this.dir, ...rel.split("/")), "utf8"); } catch { return undefined; }
  }

  has(rel: string): boolean {
    try { return fs.statSync(path.join(this.dir, ...rel.replace(/\\/g, "/").split("/"))).isFile(); } catch { return false; }
  }

  remove(): void {
    if (this.removed) return;
    this.removed = true;
    try { fs.rmSync(this.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* the system's temporary folder is cleaned later */ }
  }
}

// A worker's copy read back as a delivery: the files the pipeline checks and writes, and what it leaves out and why.
// A planned task delivers each of its files that the copy holds (changed or not, so a deliverable that was already right
// is not "missing"), plus the researched files it changed; a change to any other file is outside its area and is not
// applied. A direct request (task.open) may change any plain project file, as its text answers may.
// Two exceptions in tool mode, both reported in `added` (the runner lets the task write them, as task.extra):
// - dependencies: an agent that adds a library changes package.json and the lockfile even when the task does not own
//   them. A manifest's additions are merged into the project's current one (the union of dependencies, devDependencies,
//   scripts and the other sections; a key both have with different values keeps the project's and is reported). A
//   lockfile cannot be merged: it is taken when the project's lockfile did not change meanwhile, else left for the next
//   install.
// - create: the lead builder (whole-product responsibility, work-mode.ts) may add new files no other task delivers.
export interface ToolDelivery {
  files: { path: string; content: string }[];
  // Left out, with why: outside the task's files, deleted, or not writable as text.
  refused: { path: string; why: string }[];
  // Files beyond the task's own that it delivers (merged manifests, lockfiles, the lead's new files).
  added: string[];
  // What the merge kept from the project instead of the copy, for the task's notes.
  notes: string[];
}
export interface DeliveryOptions {
  // The project folder, to read the current manifest and lockfile.
  workspace?: string;
  dependencies?: boolean;
  create?: { taken: ReadonlySet<string> };
}

export const MANIFEST = /(^|\/)package\.json$/i;
export const LOCKFILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock)$/i;
const DEP_SECTIONS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies", "scripts"];
const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

// The project's package.json with what the copy's version adds. Null: either is not a JSON object.
export function mergeManifest(project: string, copy: string): { content: string; changed: boolean; conflicts: string[] } | null {
  let base: unknown, theirs: unknown;
  try { base = JSON.parse(project); theirs = JSON.parse(copy); } catch { return null; }
  if (!isObject(base) || !isObject(theirs)) return null;
  const out: Record<string, unknown> = structuredClone(base);
  const conflicts: string[] = [];
  let changed = false;
  for (const [key, value] of Object.entries(theirs)) {
    if (!(key in out)) { out[key] = value; changed = true; continue; }
    if (DEP_SECTIONS.includes(key) && isObject(out[key]) && isObject(value)) {
      const section = out[key] as Record<string, unknown>;
      for (const [name, v] of Object.entries(value)) {
        if (!(name in section)) { section[name] = v; changed = true; }
        else if (JSON.stringify(section[name]) !== JSON.stringify(v)) conflicts.push(`${key}.${name}: kept ${JSON.stringify(section[name])}, not ${JSON.stringify(v)}`);
      }
    } else if (JSON.stringify(out[key]) !== JSON.stringify(value)) conflicts.push(`${key}: kept the project's value`);
  }
  const indent = /^\{\s*\n(\s+)"/.exec(project)?.[1] ?? "  ";
  return { content: `${JSON.stringify(out, null, indent)}\n`, changed, conflicts };
}

const readIn = (workspace: string | undefined, rel: string): string | undefined => {
  if (!workspace) return undefined;
  try { return fs.readFileSync(path.join(workspace, ...rel.split("/")), "utf8"); } catch { return undefined; }
};
const versionIn = (workspace: string | undefined, rel: string): string | undefined => {
  if (!workspace) return undefined;
  try { return fileVersion(fs.readFileSync(path.join(workspace, ...rel.split("/")))); } catch { return undefined; }
};

export function toolDelivery(task: PlanTask, copy: ToolCopy, changes: CopyChanges, o: DeliveryOptions = {}): ToolDelivery {
  const refused: ToolDelivery["refused"] = [
    ...changes.unwritable,
    ...changes.deleted.map((p) => ({ path: p, why: "deleted (the app does not delete project files; it was put back)" })),
  ];
  if (task.open) {
    const files = changes.changed.map((c) => ({ path: c.path, content: c.content }));
    if (files.length > MAX_OPEN_FILES) refused.push(...files.splice(MAX_OPEN_FILES).map((f) => ({ path: f.path, why: `more than ${MAX_OPEN_FILES} files changed for one request` })));
    return { files, refused, added: [], notes: [] };
  }
  const own = new Map(task.deliverables.map((d) => [d.toLowerCase(), d]));
  const extra = new Map((task.extra ?? []).map((d) => [d.toLowerCase(), d]));
  const files: { path: string; content: string }[] = [];
  const added: string[] = [];
  const notes: string[] = [];
  for (const [key, name] of own) {
    const changed = changes.changed.find((c) => c.path.toLowerCase() === key);
    const content = changed?.content ?? copy.read(name);
    if (content !== undefined) files.push({ path: name, content });
  }
  let created = 0;
  for (const c of changes.changed) {
    const key = c.path.toLowerCase();
    if (own.has(key)) continue;
    if (extra.has(key)) { files.push({ path: extra.get(key)!, content: c.content }); continue; }
    const now = readIn(o.workspace, c.path);
    if (o.dependencies && MANIFEST.test(c.path)) {
      if (now === undefined) {
        if (o.create?.taken.has(key)) { refused.push({ path: c.path, why: "another task delivers it" }); continue; }
        files.push({ path: c.path, content: c.content }); added.push(c.path); continue;
      }
      const merged = mergeManifest(now, c.content);
      if (!merged) { refused.push({ path: c.path, why: "not a JSON object, so its dependencies could not be merged" }); continue; }
      if (merged.conflicts.length) notes.push(`${c.path}: ${merged.conflicts.slice(0, 6).join("; ")}${merged.conflicts.length > 6 ? ` and ${merged.conflicts.length - 6} more` : ""}`);
      if (merged.changed) { files.push({ path: c.path, content: merged.content }); added.push(c.path); }
      continue;
    }
    if (o.dependencies && LOCKFILE.test(c.path)) {
      const current = versionIn(o.workspace, c.path);
      if (current === undefined || current === copy.baseVersion(c.path)) { files.push({ path: c.path, content: c.content }); added.push(c.path); }
      else refused.push({ path: c.path, why: "the project's lockfile changed meanwhile; the next install makes it again" });
      continue;
    }
    if (o.create && c.isNew && now === undefined && !o.create.taken.has(key) && created < MAX_OPEN_FILES) {
      created += 1;
      files.push({ path: c.path, content: c.content });
      added.push(c.path);
      continue;
    }
    refused.push({ path: c.path, why: "outside this task's files" });
  }
  return { files, refused, added, notes };
}

// A stable, short id for a copy's label.
export const copyLabel = (...parts: string[]): string => `${parts.join("-")}-${crypto.randomBytes(3).toString("hex")}`;
