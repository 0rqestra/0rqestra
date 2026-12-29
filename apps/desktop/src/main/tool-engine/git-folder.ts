import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { nestedRepositoriesSync, plainSetting, safeGitEnv } from "../git-safety";
import { SKIP_DIRS } from "./guard";

// The project's own .git around a sandboxed command.
//
// The app's own git ignores hooks and refuses settings that start a program (git-safety.ts). The person's git, in their
// terminal or editor, uses them as they are. So what a command may leave in .git is what git itself needs there:
// - hooks are put back as they were (git's own *.sample files start nothing and are left alone);
// - settings may change, but one that can start a program or send git elsewhere (git-safety.ts, plainSetting) is taken
//   out again, unless it was there before with the same value;
// - .git stays the same kind of thing: a folder does not become a pointer to another one, or the other way round.
// Branches, remotes, commits and everything else a command does with git stay.
// The same holds for the repositories inside the project (submodules, and any folder with its own .git): git goes into
// those the project's index names, and the person may work in the others.

type Entry = { data: Buffer; mode: number } | { link: string } | { noted: string };
interface GitFolder { config: Map<string, Entry | null>; files: Map<string, Entry> }
interface RepoSnapshot { kind: "none" | "dir" | "other"; pointer: Entry | null; dirs: Map<string, GitFolder>; more: boolean }
// Per repository, by its folder in the project ("" is the project itself).
export interface GitSnapshot { repos: Map<string, RepoSnapshot>; seen: (rel: string) => boolean; more: boolean }

const FILE_LIMIT = 1024 * 1024;
const TOTAL_LIMIT = 8 * 1024 * 1024;
// Each kind has its own limit, so many of one never leave the others unchecked.
const MAX_WORKTREES = 200;
const MAX_MODULES = 500;
const MAX_REPOS = 200;
// How far down a repository the index does not name is looked for.
const WALK_DEPTH = 4;
const WALK_FOLDERS = 1500;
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
// `more`: there are more of them than are looked at.
function gitFolders(root: string): { dirs: string[]; more: boolean } {
  const out = [".git"];
  let more = false;
  const queue: [string, number][] = [[".git/modules", 0]];
  for (let i = 0; i < queue.length; i++) {
    if (out.length > MAX_MODULES || i > MAX_MODULES * 4) { more = true; break; }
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
  const trees = names(at(root, ".git/worktrees"));
  out.push(...trees.slice(0, MAX_WORKTREES).map((w) => `.git/worktrees/${w}`));
  return { dirs: out, more: more || trees.length > MAX_WORKTREES };
}

// The folders the index of the repository at `root` names as repositories, read again only when the index changed.
const indexes = new Map<string, { stamp: string; nested: string[] }>();
function named(root: string): string[] {
  const file = at(root, ".git/index");
  const st = stat(file);
  const stamp = st?.isFile() ? `${st.ino} ${st.size} ${st.mtimeMs} ${st.ctimeMs}` : null;
  const known = indexes.get(file);
  if (stamp && known?.stamp === stamp) return known.nested;
  if (!stamp && stat(at(root, ".git"))?.isDirectory()) return [];
  const nested = nestedRepositoriesSync(root, safeGitEnv(process.env, { ceiling: path.dirname(root) })) ?? [];
  if (indexes.size > 500) indexes.clear();
  if (stamp) indexes.set(file, { stamp, nested });
  return nested;
}

// A folder in the project reached without passing a link.
const plainFolder = (root: string, rel: string) => rel.split("/").every((_, i, parts) => stat(at(root, parts.slice(0, i + 1).join("/")))?.isDirectory());

// The repositories inside the project: those the indexes name, wherever they are, and others near the top.
function innerRepos(root: string): { repos: string[]; seen: (rel: string) => boolean; more: boolean } {
  const repos = new Set<string>();
  const queue: [string, number][] = [["", 0]];
  let i = 0;
  for (; i < queue.length && i < WALK_FOLDERS; i++) {
    const [dir, depth] = queue[i]!;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(at(root, dir), { withFileTypes: true }); } catch { continue; }
    if (dir && entries.some((e) => e.name.toLowerCase() === ".git") && stat(at(root, `${dir}/.git`))) repos.add(dir);
    if (depth < WALK_DEPTH) for (const e of entries) if (e.isDirectory() && !SKIP_DIRS.has(e.name)) queue.push([dir ? `${dir}/${e.name}` : e.name, depth + 1]);
  }
  const whole = i >= queue.length;
  const check = [""];
  const checked = new Set<string>();
  while (check.length && checked.size <= MAX_REPOS) {
    const dir = check.pop()!;
    if (checked.has(dir)) continue;
    checked.add(dir);
    if (!stat(at(root, dir ? `${dir}/.git` : ".git"))) continue;
    for (const n of named(at(root, dir))) {
      const rel = dir ? `${dir}/${n}` : n;
      if (plainFolder(root, rel) && stat(at(root, `${rel}/.git`))) repos.add(rel);
    }
    for (const r of repos) if (!checked.has(r)) check.push(r);
  }
  const all = [...repos].sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
  const kept = new Set(all.slice(0, MAX_REPOS));
  return {
    repos: [...kept], more: all.length > MAX_REPOS,
    // Whether a repository at `rel` would have been found.
    seen: (rel) => kept.has(rel) || (whole && all.length <= MAX_REPOS && rel.split("/").length <= WALK_DEPTH && !rel.split("/").some((p) => SKIP_DIRS.has(p))),
  };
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

const NOTHING: RepoSnapshot = { kind: "none", pointer: null, dirs: new Map(), more: false };
function repoSnapshot(root: string, budget: { left: number }): RepoSnapshot {
  const st = stat(path.join(root, ".git"));
  if (!st) return NOTHING;
  if (!st.isDirectory()) return { kind: "other", pointer: entryOf(path.join(root, ".git"), budget), dirs: new Map(), more: false };
  const { dirs, more } = gitFolders(root);
  return { kind: "dir", pointer: null, more, dirs: new Map(dirs.map((d) => [d, folderSnapshot(root, d, budget)])) };
}

const within = (outer: string, inner: string): string | null => {
  const rel = path.relative(outer, inner);
  return rel === "" || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ? null : rel.split(path.sep).join("/");
};

// `others`: the snapshots held for commands that run now in a folder above this one or inside it. What they hold from
// before those commands goes before what is there now.
export function gitSnapshot(root: string, others: { root: string; git: GitSnapshot }[] = []): GitSnapshot {
  const budget = { left: TOTAL_LIMIT };
  const { repos: inner, seen, more } = innerRepos(root);
  const repos = new Map(["", ...inner].map((rel) => [rel, repoSnapshot(at(root, rel), budget)]));
  for (const o of others) {
    const below = within(root, o.root);
    if (below) for (const [rel, r] of o.git.repos) repos.set(rel ? `${below}/${rel}` : below, r);
    const above = within(o.root, root);
    if (!above) continue;
    for (const rel of [...repos.keys()]) {
      const there = rel ? `${above}/${rel}` : above;
      const was = o.git.repos.get(there);
      if (was) repos.set(rel, was);
      else if (o.git.seen(there)) repos.set(rel, NOTHING);
    }
  }
  return { repos, seen, more };
}

// A .git file that leads to a git folder looked after here: in the .git of the project, or of a repository inside it.
function leadsInside(root: string, rel: string, repos: Iterable<string>): boolean {
  try {
    const target = /^gitdir: (.+?)\r?\n?$/.exec(fs.readFileSync(at(root, `${rel}/.git`), "utf8"))?.[1];
    if (!target) return false;
    const real = fs.realpathSync.native(path.resolve(at(root, rel), target));
    for (const r of repos) {
      const inRepo = within(fs.realpathSync.native(at(root, r)), real);
      if (inRepo && inRepo !== ".git" && gitFolders(at(root, r)).dirs.includes(inRepo)) return true;
    }
  } catch { /* not one */ }
  return false;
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

// Puts the hooks and settings of the project's .git, and of the repositories inside it, back as described at the top;
// returns what was put back, in words for the agent. `keep` is told of each file before it is removed or replaced.
export function restoreGit(root: string, before: GitSnapshot, keep?: (rel: string) => void): string[] {
  const budget = { left: TOTAL_LIMIT };
  const done = restoreRepo(root, "", before.repos.get("") ?? NOTHING, budget, () => false, keep);
  const { repos, more } = innerRepos(root);
  const all = [...new Set([...before.repos.keys(), ...repos])].filter((rel) => rel && plainFolder(root, rel)).sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
  for (const rel of all) {
    done.push(...restoreRepo(at(root, rel), `${rel}/`, before.repos.get(rel) ?? NOTHING, budget, () => leadsInside(root, rel, ["", ...all.filter((r) => r !== rel)]), keep));
  }
  if (more && !before.more) done.push("(there are more repositories inside the project than are looked after)");
  return done;
}

// One repository. `prefix`: its folder in the project, with a slash ("" for the project itself). `moved`: whether its .git
// is now a file that leads to a folder looked after here (a submodule or a worktree inside the project).
function restoreRepo(root: string, prefix: string, before: RepoSnapshot, budget: { left: number }, moved: () => boolean, keep?: (rel: string) => void): string[] {
  const done: string[] = [];
  // `what`: the name in words, when it says more than the path.
  const attempt = (rel: string, change: () => void, what = rel) => {
    if (stat(at(root, rel))) keep?.(`${prefix}${rel}`);
    try {
      try { change(); } catch (error) {
        const parent = path.dirname(at(root, rel));
        if (!stat(parent)?.isDirectory()) throw error;
        fs.chmodSync(parent, 0o700);
        change();
      }
      done.push(`${prefix}${what}`);
    } catch {
      done.push(`${prefix}${rel} (changed, but could not be put back)`);
    }
  };
  const git = path.join(root, ".git");
  const now = stat(git);
  if (!now) {
    // Gone. The project's own pointer file is put back; a folder with its history cannot be, and a submodule may be closed.
    if (before.kind === "other" && !prefix) attempt(".git", () => put(git, before.pointer!));
    return done;
  }
  // A repository of its own in place of a submodule is looked after as a new one, not removed.
  if (before.kind === "other" && !(prefix && now.isDirectory())) {
    if (!now.isDirectory() && !same(entryOf(git, { left: TOTAL_LIMIT }), before.pointer) && moved()) return done;
    if (now.isDirectory() || !same(entryOf(git, { left: TOTAL_LIMIT }), before.pointer)) attempt(".git", () => put(git, before.pointer!));
    return done;
  }
  if (!now.isDirectory()) {
    if (moved()) return done;
    attempt(".git", () => fs.unlinkSync(git));
    return done;
  }
  const folders = gitFolders(root);
  if (folders.more && !before.more) done.push(`${prefix}.git (holds more submodules or worktrees than are looked after)`);
  for (const dir of new Set([...folders.dirs, ...before.dirs.keys()])) {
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
        attempt(rel, () => put(at(root, rel), { data: clean.data, mode: (e as { mode: number }).mode }), `${rel} (${clean.removed.slice(0, 3).join(", ")})`);
      } else attempt(rel, () => { if (w) put(at(root, rel), w); else fs.rmSync(at(root, rel), { recursive: true, force: true }); });
    }
  }
  return done;
}
