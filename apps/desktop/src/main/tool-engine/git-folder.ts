import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { plainSetting, safeGitEnv } from "../git-safety";

// The project's own .git around a sandboxed command.
//
// The app's own git ignores hooks and refuses settings that start a program (git-safety.ts). The person's git, in their
// terminal or editor, uses them as they are. So what a command may leave in .git is what git itself needs there:
// - hooks are put back as they were (git's own *.sample files start nothing and are left alone);
// - settings may change, but one that can start a program or send git elsewhere (git-safety.ts, plainSetting) is taken
//   out again, unless it was there before with the same value;
// - .git stays the same kind of thing: a folder does not become a pointer to another one, or the other way round.
// Branches, remotes, commits and everything else a command does with git stay.

type Entry = { data: Buffer; mode: number } | { link: string } | { noted: string };
interface GitFolder { config: Map<string, Entry | null>; files: Map<string, Entry> }
export interface GitSnapshot { kind: "none" | "dir" | "other"; pointer: Entry | null; dirs: Map<string, GitFolder> }

const FILE_LIMIT = 1024 * 1024;
const TOTAL_LIMIT = 8 * 1024 * 1024;
const MAX_GIT_FOLDERS = 200;
// Settings files, and files that point git at another folder for them.
const CONFIGS = ["config", "config.worktree"];
const POINTERS = ["commondir"];

const at = (root: string, rel: string) => path.join(root, ...rel.split("/"));
const stat = (full: string) => { try { return fs.lstatSync(full); } catch { return null; } };
const names = (full: string) => { try { return stat(full)?.isDirectory() ? fs.readdirSync(full) : []; } catch { return []; } };
const same = (a: Entry | null | undefined, b: Entry | null | undefined) =>
  a === b || Boolean(a && b && ("data" in a && "data" in b ? a.mode === b.mode && a.data.equals(b.data) : "link" in a && "link" in b ? a.link === b.link : "noted" in a && "noted" in b && a.noted === b.noted));

function entryOf(full: string, budget: { left: number }): Entry | null {
  const st = stat(full);
  if (!st) return null;
  if (st.isSymbolicLink()) return { link: fs.readlinkSync(full) };
  if (st.isFile() && st.size <= Math.min(FILE_LIMIT, budget.left)) {
    try {
      const data = fs.readFileSync(full);
      budget.left -= data.length;
      return { data, mode: st.mode & 0o777 };
    } catch { /* not readable: noted */ }
  }
  return { noted: `${st.mode} ${st.size} ${st.mtimeMs} ${st.ctimeMs}` };
}

// The git folders in .git: itself, its submodules' (.git/modules/<name>, also nested) and its worktrees'.
function gitFolders(root: string): string[] {
  const out = [".git"];
  for (const w of names(at(root, ".git/worktrees"))) out.push(`.git/worktrees/${w}`);
  const queue: [string, number][] = [[".git/modules", 0]];
  for (let i = 0; i < queue.length && out.length < MAX_GIT_FOLDERS; i++) {
    const [dir, depth] = queue[i]!;
    for (const name of names(at(root, dir))) {
      const rel = `${dir}/${name}`;
      if (!stat(at(root, rel))?.isDirectory()) continue;
      if (stat(at(root, `${rel}/HEAD`))) {
        out.push(rel);
        queue.push([`${rel}/modules`, depth + 1]);
      } else if (depth < 6) queue.push([rel, depth + 1]);
    }
  }
  return out;
}

function folderSnapshot(root: string, dir: string, budget: { left: number }): GitFolder {
  const files = new Map<string, Entry>();
  const keep = (rel: string) => { const e = entryOf(at(root, rel), budget); if (e) files.set(rel, e); };
  for (const p of POINTERS) keep(`${dir}/${p}`);
  for (const p of ["modules", "worktrees"]) if (stat(at(root, `${dir}/${p}`))?.isSymbolicLink()) keep(`${dir}/${p}`);
  const hooks = stat(at(root, `${dir}/hooks`));
  if (hooks && !hooks.isDirectory()) keep(`${dir}/hooks`);
  else for (const name of names(at(root, `${dir}/hooks`))) if (!name.toLowerCase().endsWith(".sample")) keep(`${dir}/hooks/${name}`);
  return { files, config: new Map(CONFIGS.map((c) => [`${dir}/${c}`, entryOf(at(root, `${dir}/${c}`), budget)])) };
}

export function gitSnapshot(root: string): GitSnapshot {
  const st = stat(path.join(root, ".git"));
  if (!st) return { kind: "none", pointer: null, dirs: new Map() };
  const budget = { left: TOTAL_LIMIT };
  if (!st.isDirectory()) return { kind: "other", pointer: entryOf(path.join(root, ".git"), budget), dirs: new Map() };
  return { kind: "dir", pointer: null, dirs: new Map(gitFolders(root).map((d) => [d, folderSnapshot(root, d, budget)])) };
}

function put(full: string, entry: Entry): void {
  if ("noted" in entry) throw new Error("no copy");
  fs.rmSync(full, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(full), { recursive: true });
  if ("link" in entry) fs.symlinkSync(entry.link, full);
  else {
    fs.writeFileSync(full, entry.data, { flag: "wx" });
    fs.chmodSync(full, entry.mode);
  }
}

// The settings in one file, read by git itself (never following its includes); null when git cannot read them.
function settingsIn(file: string): { key: string; value: string | null }[] | null {
  const r = spawnSync("git", ["config", "--file", file, "--no-includes", "--list", "-z"], { cwd: path.dirname(file), env: safeGitEnv(process.env, { ceiling: path.dirname(path.dirname(file)) }), encoding: "utf8", timeout: 15_000, windowsHide: true });
  if (r.error || r.status !== 0) return null;
  return r.stdout.split("\0").filter(Boolean).map((e) => {
    const nl = e.indexOf("\n");
    return nl < 0 ? { key: e, value: null } : { key: e.slice(0, nl), value: e.slice(nl + 1) };
  });
}

// `now` without the settings that can start a program and were not in `was`; null when that could not be done.
// `allowed`: a setting that is fine in this place.
function withoutNew(now: Buffer, was: Buffer, allowed: (key: string, value: string | null) => boolean): { data: Buffer; removed: string[] } | null {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-gitconfig-"));
  try {
    const file = path.join(dir, "config");
    fs.writeFileSync(file, was);
    const before = settingsIn(file);
    fs.writeFileSync(file, now);
    const after = settingsIn(file);
    if (!before || !after) return null;
    const id = (s: { key: string; value: string | null }) => `${s.key}\n${s.value ?? ""}`;
    const known = new Set(before.map(id));
    const isNew = (s: { key: string; value: string | null }) => !plainSetting(s.key, s.value) && !allowed(s.key, s.value) && !known.has(id(s));
    const removed = [...new Set(after.filter(isNew).map((s) => s.key))];
    const edit = (...args: string[]) => spawnSync("git", ["config", "--file", file, ...args], { cwd: dir, env: safeGitEnv(process.env, { ceiling: path.dirname(dir) }), timeout: 15_000, windowsHide: true }).status === 0;
    for (const key of removed) {
      if (!edit("--unset-all", key)) return null;
      // What the person had under the same name comes back.
      for (const s of before) if (s.key === key && !edit("--add", key, s.value ?? "true")) return null;
    }
    const left = settingsIn(file);
    if (!left || left.some((s) => isNew(s) && !(s.value === "true" && known.has(`${s.key}\n`)))) return null;
    return { data: removed.length ? fs.readFileSync(file) : now, removed };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Puts .git's hooks and settings back as described at the top; returns what was put back, in words for the agent.
export function restoreGit(root: string, before: GitSnapshot): string[] {
  const done: string[] = [];
  const attempt = (rel: string, change: () => void) => {
    try {
      try { change(); } catch (error) {
        const parent = path.dirname(at(root, rel));
        if (!stat(parent)?.isDirectory()) throw error;
        fs.chmodSync(parent, 0o700);
        change();
      }
      done.push(rel);
    } catch {
      done.push(`${rel} (changed, but could not be put back)`);
    }
  };
  const git = path.join(root, ".git");
  const now = stat(git);
  if (!now) {
    // Gone. A pointer file is put back; a folder with its history cannot be.
    if (before.kind === "other") attempt(".git", () => put(git, before.pointer!));
    return done;
  }
  if (before.kind === "other") {
    if (now.isDirectory() || !same(entryOf(git, { left: TOTAL_LIMIT }), before.pointer)) attempt(".git", () => put(git, before.pointer!));
    return done;
  }
  if (!now.isDirectory()) {
    attempt(".git", () => fs.unlinkSync(git));
    return done;
  }
  const budget = { left: TOTAL_LIMIT };
  for (const dir of new Set([...gitFolders(root), ...before.dirs.keys()])) {
    if (!stat(at(root, dir))?.isDirectory()) continue;
    const was = before.dirs.get(dir) ?? { files: new Map<string, Entry>(), config: new Map<string, Entry | null>() };
    const is = folderSnapshot(root, dir, budget);
    const worktree = dir.startsWith(".git/worktrees/");
    for (const [rel, e] of is.files) {
      if (same(e, was.files.get(rel))) continue;
      // A new worktree names the folder it belongs to: the project's own .git.
      if (worktree && rel === `${dir}/commondir` && !was.files.has(rel) && "data" in e && e.data.toString("utf8").trim() === "../..") continue;
      attempt(rel, () => { const w = was.files.get(rel); if (w) put(at(root, rel), w); else fs.rmSync(at(root, rel), { recursive: true, force: true }); });
    }
    for (const [rel, e] of was.files) if (!is.files.has(rel)) attempt(rel, () => put(at(root, rel), e));
    for (const [rel, e] of is.config) {
      const w = was.config.get(rel) ?? null;
      if (!e || same(e, w)) continue;
      // A submodule's settings name its folder in the project.
      const submodule = (key: string, value: string | null) => dir.startsWith(".git/modules/") && key === "core.worktree" && value !== null && path.resolve(at(root, dir), value).startsWith(root + path.sep);
      const clean = "data" in e && (!w || "data" in w) ? withoutNew(e.data, w && "data" in w ? w.data : Buffer.alloc(0), submodule) : null;
      if (clean && !clean.removed.length) continue;
      if (clean) {
        attempt(`${rel} (${clean.removed.slice(0, 3).join(", ")})`, () => put(at(root, rel), { data: clean.data, mode: (e as { mode: number }).mode }));
      } else attempt(rel, () => { if (w) put(at(root, rel), w); else fs.rmSync(at(root, rel), { recursive: true, force: true }); });
    }
  }
  return done;
}
