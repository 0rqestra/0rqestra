import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gitRunner as accessGit } from "./access/git";
import { changedFiles } from "./chat-service";
import { gitCommandProblemSync, safeGitCommand } from "./git-safety";
import { realGitRun } from "./github/broker";
import { gitRunner as checkoutGit } from "./teams/git-checkout";
import { gitSpawner } from "./teams/shared-checkout";

// A repository inside the project (a submodule, or any folder with its own .git that the project's index names) has
// settings of its own, and git looks into it for a status or a diff. The app's git never starts a program from there.

const works = spawnSync("git", ["--version"]).status === 0 && process.platform !== "win32";
const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: os.devNull } });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};

let dir: string;
let repo: string;
let lib: string;
let marker: string;
const ran = () => fs.existsSync(marker);
const init = (folder: string) => {
  fs.mkdirSync(folder, { recursive: true });
  git(folder, "init", "-q", "-b", "main");
  git(folder, "config", "user.name", "T");
  git(folder, "config", "user.email", "t@example.invalid");
};

beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-git-nested-")));
  repo = path.join(dir, "project");
  lib = path.join(repo, "lib");
  marker = path.join(dir, "ran");
  if (!works) return;
  init(repo);
  init(lib);
  fs.writeFileSync(path.join(lib, "f.txt"), "1\n");
  git(lib, "add", "f.txt");
  git(lib, "commit", "-q", "-m", "first");
  for (const f of ["a.txt", "b.txt"]) fs.writeFileSync(path.join(repo, f), "1\n");
  // The project's own file asks git to look into it, whatever the settings say.
  fs.writeFileSync(path.join(repo, ".gitmodules"), '[submodule "lib"]\n\tpath = lib\n\turl = ../lib\n\tignore = none\n');
  git(repo, "add", ".gitmodules", "a.txt", "b.txt", "lib");
  git(repo, "commit", "-q", "-m", "first");
  git(repo, "branch", "other");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const withProgram = () => {
  git(lib, "config", "filter.x.clean", `touch ${marker}; cat`);
  fs.writeFileSync(path.join(lib, ".gitattributes"), "* filter=x\n");
  fs.writeFileSync(path.join(lib, "f.txt"), "2\n");
};

describe("the arguments the app gives git", () => {
  it("keep a status and a diff out of nested repositories, and change nothing else", () => {
    const after = (args: string[]) => safeGitCommand(args).slice(safeGitCommand([]).length);
    expect(after(["-C", "/p", "status", "--porcelain"])).toEqual(["-C", "/p", "status", "--ignore-submodules=dirty", "--porcelain"]);
    expect(after(["diff", "--cached", "--", "status"])).toEqual(["diff", "--ignore-submodules=dirty", "--cached", "--", "status"]);
    expect(after(["commit", "-m", "status"])).toEqual(["commit", "-m", "status"]);
    expect(safeGitCommand([]).join(" ")).toMatch(/core\.hooksPath=.*core\.fsmonitor=false.*submodule\.recurse=false.*fetch\.recurseSubmodules=false.*push\.recurseSubmodules=no/);
  });
});

describe.skipIf(!works)("the app's git around a repository inside the project", () => {
  it("shows the project's changes without starting anything from it", async () => {
    withProgram();
    fs.writeFileSync(path.join(repo, "a.txt"), "2\n");
    // The program is there: plain git starts it.
    git(repo, "status", "--porcelain");
    expect(ran()).toBe(true);
    fs.rmSync(marker);
    fs.writeFileSync(path.join(lib, "f.txt"), "3\n");
    expect(await changedFiles(repo)).toMatch(/a\.txt/);
    const shared = await gitSpawner(() => process.env)(repo, ["status", "--porcelain"]);
    expect([shared.code, shared.out.trim()]).toEqual([0, "M a.txt"]);
    const read = await checkoutGit(() => process.env)(repo, ["status", "--porcelain"]);
    expect(read.ok && read.stdout.trim()).toBe("M a.txt");
    expect((await accessGit(path.join(dir, "no-hooks"))(repo, ["status", "--porcelain"])).out.trim()).toBe("M a.txt");
    const broker = realGitRun(() => process.env);
    expect((await broker(["diff", "--name-only"], { cwd: repo })).stdout.trim()).toBe("a.txt");
    expect(ran()).toBe(false);
  });

  it("still shows that the nested repository is at another commit", async () => {
    git(lib, "commit", "-q", "--allow-empty", "-m", "second");
    expect(await changedFiles(repo)).toMatch(/lib/);
    git(repo, "add", "lib");
    expect((await realGitRun(() => process.env)(["diff", "--cached", "--name-only"], { cwd: repo })).stdout.trim()).toBe("lib");
  });

  it("refuses the commands that cannot be kept out while its settings can start a program, and says where", async () => {
    withProgram();
    const broker = realGitRun(() => process.env);
    for (const args of [["add", "-A"], ["commit", "-m", "x"], ["checkout", "other"], ["merge", "--no-edit", "other"]]) {
      const r = await broker(args, { cwd: repo });
      expect(r.code, args[0]).toBe(1);
      expect(r.stderr, args[0]).toMatch(/lib.*filter\.x\.clean/);
      expect((await gitSpawner(() => process.env)(repo, args)).code, args[0]).toBe(1);
      expect((await accessGit(path.join(dir, "no-hooks"))(repo, args)).code, args[0]).toBe(1);
    }
    expect((await broker(["rev-parse", "HEAD"], { cwd: repo })).code).toBe(0);
    const tree = path.join(dir, "tree");
    expect((await broker(["worktree", "add", "-b", "w", tree, "HEAD"], { cwd: repo })).code).toBe(0);
    expect((await broker(["worktree", "remove", "--force", tree], { cwd: repo })).code).toBe(0);
    expect(ran()).toBe(false);
  });

  it("looks also in a repository inside the nested one, and never fetches in either", async () => {
    const inner = path.join(lib, "inner");
    init(inner);
    git(inner, "commit", "-q", "--allow-empty", "-m", "first");
    git(lib, "add", "inner");
    expect(gitCommandProblemSync(repo, process.env, ["add", "-A"])).toBeNull();
    git(inner, "config", "core.sshCommand", "x");
    expect(gitCommandProblemSync(repo, process.env, ["add", "-A"])).toMatch(/lib.inner.*core\.sshcommand/);
    expect(gitCommandProblemSync(repo, process.env, ["fetch", "origin"])).toBeNull();
  });

  it("works with an ordinary submodule, whose settings name its own folder", async () => {
    git(repo, "submodule", "absorbgitdirs");
    expect(git(lib, "config", "core.worktree")).toBe("../../../lib");
    fs.writeFileSync(path.join(repo, "a.txt"), "2\n");
    expect((await realGitRun(() => process.env)(["add", "-A"], { cwd: repo })).code).toBe(0);
    git(lib, "config", "core.worktree", "../../..");
    expect(gitCommandProblemSync(repo, process.env, ["add", "-A"])).toMatch(/core\.worktree/);
  });
});
