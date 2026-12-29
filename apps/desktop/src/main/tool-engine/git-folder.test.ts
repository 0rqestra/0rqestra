import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gitSnapshot, restoreGit } from "./git-folder";
import { detectSandbox } from "./isolation";
import { sandboxedRunner } from "./permissions";

// What a command may leave in the project's .git: everything git does itself, but no hook or setting that starts a
// program when the person later uses git in their own terminal.

const hasGit = spawnSync("git", ["--version"]).status === 0;
const git = (cwd: string, ...args: string[]) => {
  // Git for Windows cannot open Node's null device; a settings file that does not exist is simply empty.
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(dir, "no-git-settings") };
  const r = spawnSync("git", ["-c", "protocol.file.allow=always", ...args], { cwd, encoding: "utf8", env });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};

let dir: string;
let repo: string;
const inGit = (...p: string[]) => path.join(repo, ".git", ...p);
const commit = (cwd: string) => {
  git(cwd, "config", "user.name", "T");
  git(cwd, "config", "user.email", "t@example.invalid");
  fs.writeFileSync(path.join(cwd, "a.txt"), "one\n");
  git(cwd, "add", "a.txt");
  git(cwd, "commit", "-q", "-m", "first");
};

beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-git-folder-")));
  repo = path.join(dir, "project");
  fs.mkdirSync(repo);
  if (!hasGit) return;
  git(repo, "init", "-q", "-b", "main");
  commit(repo);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

describe.skipIf(!hasGit)("the project's .git around a command", () => {
  it("keeps what git does itself: branches, remotes, commits, plain settings, worktrees and submodules", () => {
    const other = path.join(dir, "library");
    fs.mkdirSync(other);
    git(other, "init", "-q", "-b", "main");
    commit(other);
    const before = gitSnapshot(repo);
    git(repo, "remote", "add", "origin", "https://github.com/a/b");
    git(repo, "switch", "-q", "-c", "work");
    git(repo, "config", "branch.work.remote", "origin");
    git(repo, "submodule", "add", "-q", other, "lib");
    git(repo, "commit", "-q", "-am", "second");
    git(repo, "worktree", "add", "-q", "tree", "main");
    const config = fs.readFileSync(inGit("config"), "utf8");
    expect(restoreGit(repo, before)).toEqual([]);
    expect(fs.readFileSync(inGit("config"), "utf8")).toBe(config);
    expect(git(path.join(repo, "lib"), "status", "--porcelain")).toBe("");
    expect(git(path.join(repo, "tree"), "branch", "--show-current")).toBe("main");
  });

  it("puts hooks back as they were", () => {
    fs.mkdirSync(inGit("hooks"), { recursive: true });
    fs.writeFileSync(inGit("hooks", "pre-commit"), "mine", { mode: 0o755 });
    fs.writeFileSync(inGit("hooks", "pre-push"), "mine too", { mode: 0o755 });
    const before = gitSnapshot(repo);
    fs.writeFileSync(inGit("hooks", "pre-commit"), "other");
    fs.rmSync(inGit("hooks", "pre-push"));
    fs.writeFileSync(inGit("hooks", "post-checkout"), "new", { mode: 0o755 });
    fs.writeFileSync(inGit("hooks", "x.sample"), "an example");
    expect(restoreGit(repo, before).sort()).toEqual([".git/hooks/post-checkout", ".git/hooks/pre-commit", ".git/hooks/pre-push"]);
    expect(fs.readFileSync(inGit("hooks", "pre-commit"), "utf8")).toBe("mine");
    expect(fs.readFileSync(inGit("hooks", "pre-push"), "utf8")).toBe("mine too");
    if (process.platform !== "win32") expect(fs.statSync(inGit("hooks", "pre-push")).mode & 0o777).toBe(0o755);
    expect(fs.existsSync(inGit("hooks", "post-checkout"))).toBe(false);
    expect(restoreGit(repo, gitSnapshot(repo))).toEqual([]);
  });

  it("takes out new settings that start a program, and keeps the person's own and the plain ones", () => {
    git(repo, "config", "core.hooksPath", ".husky");
    git(repo, "config", "diff.Mine.textconv", "cat");
    git(repo, "config", "gpg.format", "ssh");
    const before = gitSnapshot(repo);
    git(repo, "config", "core.hooksPath", ".other");
    git(repo, "config", "core.fsmonitor", "./x");
    git(repo, "config", "filter.Big.clean", "./x");
    git(repo, "config", "include.path", "more");
    git(repo, "config", "remote.origin.url", "https://github.com/a/b");
    const said = restoreGit(repo, before);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^\.git\/config \(core\.hookspath, core\.fsmonitor/);
    const get = (key: string) => spawnSync("git", ["config", "--local", "--get-all", key], { cwd: repo, encoding: "utf8" }).stdout.trim();
    expect(get("core.hooksPath")).toBe(".husky");
    expect(get("diff.Mine.textconv")).toBe("cat");
    expect(get("gpg.format")).toBe("ssh");
    expect(get("remote.origin.url")).toBe("https://github.com/a/b");
    for (const key of ["core.fsmonitor", "filter.Big.clean", "include.path"]) expect(get(key), key).toBe("");
    expect(restoreGit(repo, before)).toEqual([]);
  });

  it("puts the settings back whole when git cannot read them, or they became something else", () => {
    const before = gitSnapshot(repo);
    const config = fs.readFileSync(inGit("config"), "utf8");
    fs.writeFileSync(inGit("config"), "[core\nnot settings");
    expect(restoreGit(repo, before)).toEqual([".git/config"]);
    expect(fs.readFileSync(inGit("config"), "utf8")).toBe(config);
    fs.rmSync(inGit("config"));
    fs.mkdirSync(inGit("config"));
    expect(restoreGit(repo, before)).toEqual([".git/config"]);
    expect(fs.readFileSync(inGit("config"), "utf8")).toBe(config);
  });

  it("holds for a repository the command made, and for the settings of a submodule or a worktree", () => {
    fs.rmSync(inGit(), { recursive: true });
    const none = gitSnapshot(repo);
    git(repo, "init", "-q", "-b", "main");
    fs.mkdirSync(inGit("hooks"), { recursive: true });
    fs.writeFileSync(inGit("hooks", "pre-commit"), "x", { mode: 0o755 });
    git(repo, "config", "core.fsmonitor", "./x");
    expect(restoreGit(repo, none).sort()).toEqual([".git/config (core.fsmonitor)", ".git/hooks/pre-commit"]);
    commit(repo);
    const other = path.join(dir, "library");
    fs.mkdirSync(other);
    git(other, "init", "-q", "-b", "main");
    commit(other);
    git(repo, "submodule", "add", "-q", other, "lib");
    git(repo, "worktree", "add", "-q", "tree", "-b", "tree");
    const before = gitSnapshot(repo);
    git(path.join(repo, "lib"), "config", "core.fsmonitor", "./x");
    fs.writeFileSync(inGit("worktrees", "tree", "commondir"), "../../../other\n");
    fs.writeFileSync(inGit("commondir"), "../other\n");
    expect(restoreGit(repo, before).sort()).toEqual([".git/commondir", ".git/modules/lib/config (core.fsmonitor)", ".git/worktrees/tree/commondir"]);
    expect(git(path.join(repo, "lib"), "status", "--porcelain")).toBe("");
    expect(git(path.join(repo, "tree"), "branch", "--show-current")).toBe("tree");
  });

  it("keeps .git the kind of thing it was", () => {
    const before = gitSnapshot(repo);
    fs.renameSync(inGit(), path.join(repo, "moved"));
    fs.writeFileSync(inGit(), "gitdir: moved\n");
    expect(restoreGit(repo, before)).toEqual([".git"]);
    expect(fs.existsSync(inGit())).toBe(false);
    // A worktree or submodule opened as a project: its .git is a file.
    fs.writeFileSync(inGit(), "gitdir: ../elsewhere\n");
    const pointer = gitSnapshot(repo);
    fs.writeFileSync(inGit(), "gitdir: moved\n");
    expect(restoreGit(repo, pointer)).toEqual([".git"]);
    fs.rmSync(inGit());
    fs.renameSync(path.join(repo, "moved"), inGit());
    expect(restoreGit(repo, pointer)).toEqual([".git"]);
    expect(fs.readFileSync(inGit(), "utf8")).toBe("gitdir: ../elsewhere\n");
  });

  it("looks after a repository inside the project: one the index names, and one it does not", () => {
    const lib = path.join(repo, "packages", "lib");
    const loose = path.join(repo, "loose");
    for (const folder of [lib, loose]) {
      fs.mkdirSync(folder, { recursive: true });
      git(folder, "init", "-q", "-b", "main");
      commit(folder);
      fs.mkdirSync(path.join(folder, ".git", "hooks"), { recursive: true });
      fs.writeFileSync(path.join(folder, ".git", "hooks", "pre-commit"), "mine", { mode: 0o755 });
    }
    git(repo, "add", "packages/lib");
    const before = gitSnapshot(repo);
    for (const folder of [lib, loose]) {
      fs.writeFileSync(path.join(folder, ".git", "hooks", "pre-commit"), "other");
      git(folder, "config", "core.fsmonitor", "./x");
      git(folder, "branch", "kept");
    }
    // One the command made, and named in the index.
    const made = path.join(repo, "a", "b", "c", "d", "e", "made");
    fs.mkdirSync(made, { recursive: true });
    git(made, "init", "-q", "-b", "main");
    commit(made);
    git(made, "config", "filter.x.clean", "./x");
    git(repo, "add", "a/b/c/d/e/made");
    expect(restoreGit(repo, before).sort()).toEqual([
      "a/b/c/d/e/made/.git/config (filter.x.clean)", "loose/.git/config (core.fsmonitor)", "loose/.git/hooks/pre-commit", "packages/lib/.git/config (core.fsmonitor)", "packages/lib/.git/hooks/pre-commit",
    ]);
    for (const folder of [lib, loose]) {
      expect(fs.readFileSync(path.join(folder, ".git", "hooks", "pre-commit"), "utf8")).toBe("mine");
      expect(git(folder, "branch", "--list", "kept")).toMatch(/kept/);
    }
    expect(git(made, "log", "-1", "--format=%s")).toBe("first");
  });

  it("lets a submodule move its .git into the project's, and lets no .git inside the project lead elsewhere", () => {
    const lib = path.join(repo, "lib");
    fs.mkdirSync(lib);
    git(lib, "init", "-q", "-b", "main");
    commit(lib);
    fs.writeFileSync(path.join(repo, ".gitmodules"), '[submodule "lib"]\n\tpath = lib\n\turl = ../lib\n');
    git(repo, "add", "lib", ".gitmodules");
    const before = gitSnapshot(repo);
    git(repo, "submodule", "absorbgitdirs");
    expect(restoreGit(repo, before)).toEqual([]);
    expect(git(lib, "status", "--porcelain")).toBe("");
    const pointer = fs.readFileSync(path.join(lib, ".git"), "utf8");
    const absorbed = gitSnapshot(repo);
    // Removed first: Git for Windows hides this file, and a hidden file cannot be written over there.
    fs.rmSync(path.join(lib, ".git"));
    fs.writeFileSync(path.join(lib, ".git"), "gitdir: ../elsewhere\n");
    expect(restoreGit(repo, absorbed)).toEqual(["lib/.git"]);
    expect(fs.readFileSync(path.join(lib, ".git"), "utf8")).toBe(pointer);
  });

  it("never follows a link that took the place of a folder", () => {
    const lib = path.join(repo, "lib");
    const outside = path.join(dir, "outside");
    for (const folder of [lib, outside]) {
      fs.mkdirSync(path.join(folder, ".git", "hooks"), { recursive: true });
      fs.writeFileSync(path.join(folder, ".git", "hooks", "pre-commit"), path.basename(folder));
    }
    const before = gitSnapshot(repo);
    fs.renameSync(lib, path.join(repo, "moved"));
    fs.symlinkSync(outside, lib);
    restoreGit(repo, before);
    expect(fs.readFileSync(path.join(outside, ".git", "hooks", "pre-commit"), "utf8")).toBe("outside");
  });

  it("checks the submodules also when there are very many worktrees", () => {
    for (let i = 0; i < 260; i++) fs.mkdirSync(inGit("worktrees", `w${i}`), { recursive: true });
    fs.mkdirSync(inGit("modules", "lib", "hooks"), { recursive: true });
    fs.writeFileSync(inGit("modules", "lib", "HEAD"), "ref: refs/heads/main\n");
    const before = gitSnapshot(repo);
    fs.writeFileSync(inGit("modules", "lib", "hooks", "pre-commit"), "x");
    expect(restoreGit(repo, before)).toContain(".git/modules/lib/hooks/pre-commit");
    expect(fs.existsSync(inGit("modules", "lib", "hooks", "pre-commit"))).toBe(false);
  });

  const sandbox = process.platform === "win32" ? null : detectSandbox();
  it.skipIf(!sandbox)("is looked after around a command in the real sandbox, and the agent is told", async () => {
    const run = (command: string) => sandboxedRunner(sandbox!)(command, { cwd: repo, timeoutMs: 30_000, signal: new AbortController().signal });
    const r = await run("mkdir -p .git/hooks && echo x > .git/hooks/pre-commit && git -c safe.directory='*' config core.fsmonitor ./x && git -c safe.directory='*' branch other");
    expect(r.code, r.output).toBe(0);
    expect(r.output).toMatch(/put back \.git\/hooks\/pre-commit, \.git\/config \(core\.fsmonitor\)/);
    expect(fs.existsSync(inGit("hooks", "pre-commit"))).toBe(false);
    expect(git(repo, "branch", "--list", "other")).toMatch(/other/);
    expect((await run("git -c safe.directory='*' status")).output).not.toMatch(/put back/);
  });
});
