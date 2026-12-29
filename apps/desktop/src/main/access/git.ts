import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { liveRoot, relativeParts } from "./paths";
import { gitSettingsProblemSync, readsRepoSettings, SAFE_GIT_ARGS, safeGitEnv } from "../git-safety";

// Commit and push what the user applied to a granted folder. Only the user starts these, with a
// button, never an agent. git runs without a shell (arguments, not a command line), never asks in a
// terminal, and with the repository's hooks switched off: a hook is code in the repository, and the
// files that just arrived there were written by agents. Pushing uses the user's own git sign-in
// (their credential helper), as when they push in a terminal.

// out: what git said, both streams and only the end of it, for messages and short answers. stdout: all of git's own
// output and nothing else, for lists that are read entry by entry; null when it was too large to keep.
export interface GitResult { code: number | null; out: string; stdout: string | null }
export type GitRunner = (cwd: string, args: string[], timeoutMs?: number) => Promise<GitResult>;

export interface GitState {
  repo: boolean;
  branch: string | null;
  upstream: string | null;
  // Commits on this branch that are not on its upstream yet.
  ahead: number;
  remote: boolean;
  problem: string | null;
}

const OUTPUT = 8000;
const STDOUT = 32 * 1024 * 1024;

// True for a path inside a .git folder (any of its parts). Such files are never applied or committed.
export function insideGitFolder(rel: string): boolean {
  return rel.replace(/\\/g, "/").split("/").some((p) => p.toLowerCase() === ".git");
}

export function gitRunner(noHooksDir: string): GitRunner {
  return (cwd, args, timeoutMs = 60_000) => new Promise((resolve) => {
    fs.mkdirSync(noHooksDir, { recursive: true });
    const env: NodeJS.ProcessEnv = { ...safeGitEnv(process.env), LC_ALL: "C" };
    // Hooks are off; so are the other settings in the repository that could start a program (git-safety.ts).
    const refused = readsRepoSettings(args) ? gitSettingsProblemSync(cwd, env) : null;
    if (refused) return resolve({ code: 1, out: refused, stdout: "" });
    let out = "";
    let child;
    try {
      child = spawn("git", [...SAFE_GIT_ARGS, "-c", `core.hooksPath=${noHooksDir}`, ...args], { cwd, env, windowsHide: true, shell: false });
    } catch (error) {
      resolve({ code: null, out: (error as Error).message, stdout: "" });
      return;
    }
    const add = (b: Buffer) => { if (out.length < OUTPUT * 2) out += b.toString("utf8"); };
    // Joined before it is decoded: a letter such as "å" can be split between two pieces.
    let kept: Buffer[] | null = [];
    let size = 0;
    child.stdout?.on("data", (b: Buffer) => {
      add(b);
      size += b.length;
      if (size > STDOUT) kept = null;
      else kept?.push(b);
    });
    child.stderr?.on("data", add);
    const timer = setTimeout(() => { out += "\nStopped: git took too long."; child.kill("SIGKILL"); }, timeoutMs);
    child.on("error", (error) => { out += `\n${error.message.includes("ENOENT") ? "git is not installed on this computer." : error.message}`; });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, out: out.length > OUTPUT ? out.slice(-OUTPUT) : out, stdout: kept && Buffer.concat(kept).toString("utf8") }); });
  });
}

export async function gitState(run: GitRunner, folder: string): Promise<GitState> {
  const none = (problem: string | null): GitState => ({ repo: false, branch: null, upstream: null, ahead: 0, remote: false, problem });
  let cwd: string;
  try {
    cwd = liveRoot(folder);
  } catch (error) {
    return none((error as Error).message);
  }
  const inside = await run(cwd, ["rev-parse", "--is-inside-work-tree"]);
  if (inside.code !== 0 || inside.out.trim() !== "true") return none(/not installed/.test(inside.out) ? "git is not installed on this computer." : null);
  const branch = (await run(cwd, ["rev-parse", "--abbrev-ref", "HEAD"])).out.trim() || null;
  const up = await run(cwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  const upstream = up.code === 0 ? up.out.trim() : null;
  const ahead = upstream ? Number((await run(cwd, ["rev-list", "--count", "@{u}..HEAD"])).out.trim()) || 0 : 0;
  const remote = (await run(cwd, ["remote"])).out.trim().length > 0;
  return { repo: true, branch: branch === "HEAD" ? null : branch, upstream, ahead, remote, problem: null };
}

export const MAX_COMMIT_FILES = 500;

// Why a file, by its name, is never committed from here, or null when it can be. With ":" or "\\" in one name, git on
// Windows refuses to check out the whole repository, and on this computer "a\\b" is a file and not b in the folder a.
export function uncommittable(rel: string): string | null {
  if (insideGitFolder(rel)) return "Git's own data is never published.";
  if (/[:\\]/.test(rel)) return `Not published: Windows cannot hold a file name with ${rel.includes(":") ? ":" : "\\"} in it. Rename the file, then publish again.`;
  if (!relativeParts(rel, { localNames: true, tilde: true })?.length) return "Not published: this file name cannot be used on every computer. Rename the file, then publish again.";
  return null;
}

// Commits exactly these files (paths inside the folder), with the user's message. A name is only ever that file, never a
// pattern (--literal-pathspecs): "Why?.md" must not also take "WhyX.md", which nobody chose.
export async function gitCommit(run: GitRunner, folder: string, paths: unknown, message: unknown): Promise<{ commit: string; branch: string | null }> {
  const cwd = liveRoot(folder);
  const text = typeof message === "string" ? message.trim() : "";
  if (!text) throw new Error("Write a commit message.");
  if (text.length > 5000) throw new Error("The commit message is too long.");
  const files = Array.isArray(paths) ? paths.filter((p): p is string => typeof p === "string") : [];
  if (!files.length || files.length > MAX_COMMIT_FILES) throw new Error("Choose the files to commit.");
  for (const f of files) {
    if (uncommittable(f)) throw new Error(`"${f}" cannot be committed.`);
  }
  const state = await gitState(run, folder);
  if (!state.repo) throw new Error(state.problem ?? "This folder is not a git repository.");
  // A deleted file is not added (git refuses one whose removal is already staged); the commit below takes its removal.
  const there = files.filter((f) => fs.lstatSync(path.join(cwd, f), { throwIfNoEntry: false }));
  const add = there.length ? await run(cwd, ["--literal-pathspecs", "add", "--", ...there]) : { code: 0, out: "" };
  if (add.code !== 0) throw new Error(`git add failed: ${add.out.trim()}`);
  const commit = await run(cwd, ["--literal-pathspecs", "commit", "-m", text, "--", ...files]);
  if (commit.code !== 0) throw new Error(/nothing to commit|no changes added/i.test(commit.out) ? "Nothing to commit: these files are already the same in git." : `git commit failed: ${commit.out.trim()}`);
  const sha = (await run(cwd, ["rev-parse", "--short", "HEAD"])).out.trim();
  return { commit: sha, branch: state.branch };
}

// Pushes the current branch: to its upstream, or to origin (and sets it as the upstream).
export async function gitPush(run: GitRunner, folder: string): Promise<{ branch: string | null; output: string }> {
  const cwd = liveRoot(folder);
  const state = await gitState(run, folder);
  if (!state.repo) throw new Error(state.problem ?? "This folder is not a git repository.");
  if (!state.branch) throw new Error("No branch is checked out, so there is nothing to push.");
  if (!state.upstream && !state.remote) throw new Error("This repository has no remote to push to.");
  const args = state.upstream ? ["push"] : ["push", "-u", "origin", "HEAD"];
  const r = await run(cwd, args, 120_000);
  if (r.code !== 0) {
    const auth = /authentication|permission denied|could not read username|\b40[13]\b/i.test(r.out);
    // Someone else pushed first. Never forced: their commits and these both stay.
    if (/\[rejected\]|non-fast-forward|fetch first|failed to push some refs/i.test(r.out) && !auth) {
      throw new Error(`GitHub has newer commits on ${state.branch} that this copy does not have yet (someone else pushed first), so the push was refused. Nothing was lost: your commits are still here. Update from origin/${state.branch} (or git pull), resolve any conflict, then push again.\n${r.out.trim()}`);
    }
    throw new Error(auth ? `git could not sign in to push. Push once in a terminal to sign in, then try again.\n${r.out.trim()}` : `git push failed: ${r.out.trim()}`);
  }
  return { branch: state.branch, output: r.out.trim() };
}

// "Update": brings the current branch up to date with GitHub, the way a teammate's pushed work
// reaches this computer. Fast-forward only: it never merges, never rewrites anything and never
// discards a change. When that is not possible it says why and leaves the folder as it was.
export interface PullResult { branch: string | null; updated: boolean; commits: number; message: string }
export async function gitUpdate(run: GitRunner, folder: string): Promise<PullResult> {
  const cwd = liveRoot(folder);
  const state = await gitState(run, folder);
  if (!state.repo) throw new Error(state.problem ?? "This folder is not a git repository.");
  if (!state.branch) throw new Error("No branch is checked out, so there is nothing to update.");
  if (!state.remote) throw new Error("This repository has no remote on GitHub to update from.");
  const before = (await run(cwd, ["rev-parse", "HEAD"])).out.trim();
  const fetched = await run(cwd, ["fetch", "--prune"], 120_000);
  if (fetched.code !== 0) {
    const auth = /authentication|permission denied|could not read username|\b40[13]\b/i.test(fetched.out);
    throw new Error(auth ? `git could not sign in to GitHub. Fetch once in a terminal to sign in, then try again.\n${fetched.out.trim()}` : `Could not reach GitHub: ${fetched.out.trim()}`);
  }
  if (!state.upstream) return { branch: state.branch, updated: false, commits: 0, message: `Fetched. ${state.branch} has no branch on GitHub to follow yet, so nothing was changed.` };
  const merged = await run(cwd, ["merge", "--ff-only", "@{u}"], 120_000);
  if (merged.code !== 0) {
    if (/not possible to fast-forward|diverging|refusing/i.test(merged.out)) throw new Error("This branch has commits of its own that are not on GitHub, and GitHub has new ones too. Nothing was changed. Ask the Manager to merge them, or run git pull yourself.");
    if (/would be overwritten|local changes|untracked working tree/i.test(merged.out)) throw new Error("Some files you have changed would be overwritten by the update. Nothing was changed. Commit or stash those changes first.");
    throw new Error(`git could not update: ${merged.out.trim()}`);
  }
  const after = (await run(cwd, ["rev-parse", "HEAD"])).out.trim();
  if (after === before) return { branch: state.branch, updated: false, commits: 0, message: "Already up to date." };
  const commits = Number((await run(cwd, ["rev-list", "--count", `${before}..${after}`])).out.trim()) || 0;
  return { branch: state.branch, updated: true, commits, message: `Updated ${state.branch}: ${commits} new ${commits === 1 ? "commit" : "commits"} from GitHub.` };
}
