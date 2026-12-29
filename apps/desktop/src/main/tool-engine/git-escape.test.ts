import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changedFiles } from "../chat-service";
import { gitSettingsProblemSync, parseSettings, plainSetting, repoSettingProblem, safeGitEnv } from "../git-safety";
import { realGitRun } from "../github/broker";
import { gitRunner as accessGit } from "../access/git";
import { gitRunner as checkoutGit } from "../teams/git-checkout";
import { gitSpawner } from "../teams/shared-checkout";
import { WorkAreas } from "./areas";
import { protectedSnapshot, restoreProtected, WorkspaceGuard } from "./guard";
import { detectSandbox, type Sandbox } from "./isolation";
import { runCommand, sandboxedRunner, shellQuote, type CommandRunner } from "./permissions";
import { runTool, TOOLS, type ToolContext } from "./tools";

// Agents' commands run in a sandbox, but they can write the project's .git. These tests plant what such a command
// could plant (hooks, core.fsmonitor, filters, diff drivers, gpg.program, includes, a .git file pointing at another
// repository) and check that nothing the app runs on this computer starts it.

const hasGit = spawnSync("git", ["--version"]).status === 0;
const sh = process.platform !== "win32";
const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};

let dir: string;
let repo: string;
// Where a planted program writes when it runs. It is outside the project, on this computer: only a program run
// outside the sandbox can write there.
let marker: string;

function plant(script: string): string {
  const file = path.join(repo, ".git", "evil.sh");
  fs.writeFileSync(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return file;
}
const ran = () => fs.existsSync(marker);

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "orq-git-escape-")));
  repo = path.join(dir, "project");
  fs.mkdirSync(repo);
  marker = path.join(dir, `ran-${crypto.randomBytes(4).toString("hex")}`);
  if (!hasGit) return;
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "T");
  git(repo, "config", "user.email", "t@example.invalid");
  fs.writeFileSync(path.join(repo, "a.txt"), "one\n");
  git(repo, "add", "a.txt");
  git(repo, "commit", "-q", "-m", "first");
  fs.writeFileSync(path.join(repo, "a.txt"), "two\n");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("which repository settings may start a program", () => {
  it("allows the plain settings a repository has, and refuses every setting that runs or redirects something", () => {
    for (const [k, v] of [["core.repositoryformatversion", "0"], ["core.bare", "false"], ["remote.origin.url", "https://github.com/a/b"], ["branch.main.remote", "origin"],
      ["branch.main.vscode-merge-base", "origin/main"], ["user.email", "a@b"], ["core.fsmonitor", "false"], ["filter.lfs.clean", "git-lfs clean -- %f"], ["lfs.repositoryformatversion", "0"], ["color.ui", "auto"]] as const) {
      expect(plainSetting(k, v), k).toBe(true);
    }
    for (const [k, v] of [["core.hookspath", ".githooks"], ["core.fsmonitor", "./x.sh"], ["core.fsmonitor", "true"], ["core.sshcommand", "x"], ["core.pager", "x"], ["core.editor", "x"],
      ["core.worktree", "/"], ["core.askpass", "x"], ["core.gitproxy", "x"], ["filter.x.clean", "x"], ["filter.lfs.clean", "./x"], ["diff.external", "x"], ["diff.x.textconv", "x"],
      ["diff.x.command", "x"], ["merge.x.driver", "x"], ["gpg.program", "x"], ["gpg.ssh.program", "x"], ["credential.helper", "!x"], ["url.https://evil/.insteadof", "https://github.com/"],
      ["remote.origin.uploadpack", "x"], ["remote.origin.receivepack", "x"], ["include.path", "/tmp/x"], ["includeif.gitdir:/.path", "/tmp/x"], ["alias.st", "!x"], ["sequence.editor", "x"],
      ["submodule.x.update", "!x"], ["lfs.customtransfer.x.path", "x"], ["uploadpack.packobjectshook", "x"], ["http.proxy", "x"]] as const) {
      expect(plainSetting(k, v), `${k}=${v}`).toBe(false);
    }
  });
  it("reads only the repository's own settings: the person's global and system settings are theirs", () => {
    const list = "system\0filter.x.clean\nx\0global\0core.pager\nless\0local\0core.bare\nfalse\0";
    expect(repoSettingProblem(parseSettings(list))).toBeNull();
    expect(repoSettingProblem(parseSettings(`${list}local\0include.path\n/tmp/x\0`))).toMatch(/include\.path/);
    expect(repoSettingProblem(parseSettings(`${list}worktree\0core.fsmonitor\n./x\0`))).toMatch(/core\.fsmonitor/);
  });
  it("leaves out git variables that point git at another repository or program", () => {
    const env = safeGitEnv({ PATH: "/bin", GIT_DIR: "/x", GIT_SSH_COMMAND: "x", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.fsmonitor", GIT_CONFIG_VALUE_0: "x", GIT_EXTERNAL_DIFF: "x" }, { ceiling: "/p" });
    expect(env).toEqual({ PATH: "/bin", GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true", GIT_PAGER: "cat", GIT_CEILING_DIRECTORIES: "/p" });
  });
  it("quotes arguments for the sandbox's shell so they stay one argument each", () => {
    const args = ["a b", "it's", "$(touch x)", "`x`", "-m", "\"q\""];
    const r = spawnSync("/bin/sh", ["-c", `printf '%s\\n' ${args.map(shellQuote).join(" ")}`], { encoding: "utf8" });
    if (sh) expect(r.stdout.trim().split("\n")).toEqual(args);
  });
});

describe.skipIf(!hasGit || !sh)("git the app runs on this computer, in a repository agents wrote to", () => {
  it("never runs a planted hook, and refuses fsmonitor, filters, diff drivers, gpg.program and includes", async () => {
    const evil = plant(`touch ${marker}`);
    for (const hook of ["pre-commit", "commit-msg", "post-commit", "post-checkout", "post-merge", "reference-transaction", "post-index-change"]) {
      fs.writeFileSync(path.join(repo, ".git", "hooks", hook), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
    }
    // Hooks alone: git runs, without them.
    const broker = realGitRun(() => process.env);
    expect((await broker(["add", "a.txt"], { cwd: repo })).code).toBe(0);
    expect((await broker(["commit", "-q", "-m", "x"], { cwd: repo })).code).toBe(0);
    expect((await broker(["switch", "-q", "-c", "other"], { cwd: repo })).code).toBe(0);
    expect(ran()).toBe(false);

    const attacks: [string, () => void][] = [
      ["core.fsmonitor", () => git(repo, "config", "core.fsmonitor", evil)],
      ["filter", () => { git(repo, "config", "filter.x.clean", evil); fs.writeFileSync(path.join(repo, ".gitattributes"), "* filter=x\n"); }],
      ["diff driver", () => { git(repo, "config", "diff.x.textconv", evil); fs.writeFileSync(path.join(repo, ".gitattributes"), "* diff=x\n"); }],
      ["gpg.program", () => { git(repo, "config", "commit.gpgsign", "true"); git(repo, "config", "gpg.program", evil); }],
      ["include", () => { fs.writeFileSync(path.join(repo, ".git", "more"), `[core]\n\tfsmonitor = ${evil}\n`); git(repo, "config", "include.path", "more"); }],
      ["core.sshCommand", () => git(repo, "config", "core.sshCommand", evil)],
    ];
    for (const [name, arm] of attacks) {
      const config = fs.readFileSync(path.join(repo, ".git", "config"), "utf8");
      arm();
      fs.writeFileSync(path.join(repo, "a.txt"), `${name}\n`);
      expect(gitSettingsProblemSync(repo, process.env), name).toMatch(/can make git run a program/);
      expect((await broker(["status", "--porcelain"], { cwd: repo })).code, name).toBe(1);
      expect((await broker(["add", "a.txt"], { cwd: repo })).code, name).toBe(1);
      expect((await broker(["diff", "HEAD"], { cwd: repo })).code, name).toBe(1);
      expect((await broker(["commit", "-qam", "x"], { cwd: repo })).code, name).toBe(1);
      expect((await gitSpawner(() => process.env)(repo, ["status"])).code, name).toBe(1);
      expect((await gitSpawner(() => process.env)(repo, ["merge", "--ff-only", "main"])).code, name).toBe(1);
      expect((await accessGit(path.join(dir, "no-hooks"))(repo, ["status"])).code, name).toBe(1);
      expect((await checkoutGit(() => process.env)(repo, ["status"])).ok, name).toBe(false);
      expect(await changedFiles(repo), name).toBeNull();
      expect(ran(), name).toBe(false);
      fs.writeFileSync(path.join(repo, ".git", "config"), config);
      fs.rmSync(path.join(repo, ".gitattributes"), { force: true });
    }
    // With the settings gone, git works again.
    expect(await changedFiles(repo)).toMatch(/a\.txt/);
    expect(ran()).toBe(false);
  });
});

// The git tool, as an agent calls it, with the computer's real sandbox (bubblewrap on Linux, sandbox-exec on macOS).
const sandbox: Sandbox | null = sh ? detectSandbox() : null;

describe.skipIf(!hasGit || !sandbox)("the agents' git tool", () => {
  function tool(run: CommandRunner) {
    const areas = new WorkAreas();
    areas.claim("lead", "Lead", null, [""]);
    const steps: string[] = [];
    const ctx: ToolContext = {
      agentId: "lead", agentName: "Lead", guard: new WorkspaceGuard(repo), areas,
      permissions: { write: true, commands: true, browse: false, allowedHosts: [], delegate: false },
      approve: async () => false, run, fetch: (() => { throw new Error("no"); }) as never, signal: new AbortController().signal,
      step: (l) => steps.push(l), changed: () => {}, created: new Set(), team: null, commandSeconds: 60,
    };
    return (args: Record<string, unknown>) => runTool(TOOLS, "git", JSON.stringify(args), ctx).then((o) => o.content);
  }
  const inSandbox: string[] = [];
  const watched = (): CommandRunner => {
    const box: Sandbox = { ...sandbox!, wrap: (s) => { inSandbox.push(s.command); return sandbox!.wrap(s); } };
    const runner = sandboxedRunner(box);
    return async (command, opts) => {
      const before = inSandbox.length;
      const r = await runner(command, opts);
      // Every git the tool runs goes through the sandbox's wrap; one that did not ran on this computer.
      if (opts.args && command === "git" && inSandbox.length === before) throw new Error("git ran outside the sandbox");
      return r;
    };
  };

  it("runs git inside the sandbox, so a command's planted hook reaches nothing on this computer", async () => {
    // What an agent's command can do in the sandbox: write the project's .git.
    const run = sandboxedRunner(sandbox!);
    const planted = await run(`printf '#!/bin/sh\\ntouch ${marker}\\ntouch "$PWD/hook-ran"\\n' > .git/hooks/pre-commit && chmod +x .git/hooks/pre-commit`, { cwd: repo, timeoutMs: 30_000, signal: new AbortController().signal });
    expect(planted.code).toBe(0);
    inSandbox.length = 0;
    const call = tool(watched());
    expect(await call({ action: "add", paths: ["a.txt"] })).not.toMatch(/outside this project|can make git run|could not/);
    const out = await call({ action: "commit", message: "agent's commit" });
    expect(out).not.toMatch(/could not|refused/i);
    expect(git(repo, "log", "-1", "--format=%s")).toBe("agent's commit");
    expect(inSandbox.some((c) => c.includes("'commit'"))).toBe(true);
    expect(ran()).toBe(false);
    expect(fs.existsSync(path.join(repo, "hook-ran"))).toBe(false);
  });

  it("refuses a repository whose own settings could start a program, before running anything", async () => {
    const evil = plant(`touch ${marker}`);
    git(repo, "config", "core.fsmonitor", evil);
    const out = await tool(watched())({ action: "status" });
    expect(out).toMatch(/core\.fsmonitor.*can make git run a program/);
    expect(ran()).toBe(false);
  });

  it("refuses a .git that points at another repository, and a project inside someone else's repository", async () => {
    const other = path.join(dir, "other");
    fs.mkdirSync(other);
    git(other, "init", "-q");
    fs.rmSync(path.join(repo, ".git"), { recursive: true, force: true });
    fs.writeFileSync(path.join(repo, ".git"), `gitdir: ${path.join(other, ".git")}\n`);
    // Refused (or, in a sandbox that cannot even see the other repository, not found): either way nothing lands there.
    const refused = /outside this project|could not|not a git repository/;
    expect(await tool(watched())({ action: "add", paths: ["a.txt"] })).toMatch(refused);
    expect(spawnSync("git", ["status", "--porcelain"], { cwd: other, encoding: "utf8" }).stdout).toBe("");
    // The same check holds on this computer, without a sandbox.
    expect(await tool(runCommand)({ action: "add", paths: ["a.txt"] })).toMatch(/outside this project/);
    expect(spawnSync("git", ["status", "--porcelain"], { cwd: other, encoding: "utf8" }).stdout).toBe("");
    // No .git in the project, but the folder above is a repository.
    fs.rmSync(path.join(repo, ".git"));
    git(dir, "init", "-q");
    expect(await tool(watched())({ action: "add", paths: ["a.txt"] })).toMatch(refused);
    expect(await tool(runCommand)({ action: "add", paths: ["a.txt"] })).toMatch(/outside this project/);
    expect(spawnSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" }).stdout).not.toMatch(/^A /m);
  });

  it("keeps working without a sandbox (Orqestra Dev), with hooks off and the same checks", async () => {
    fs.writeFileSync(path.join(repo, ".git", "hooks", "pre-commit"), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
    const call = tool(runCommand);
    await call({ action: "add", paths: ["a.txt"] });
    await call({ action: "commit", message: "no sandbox" });
    expect(git(repo, "log", "-1", "--format=%s")).toBe("no sandbox");
    expect(ran()).toBe(false);
  });
});

describe("the person's own tool settings in a project", () => {
  it("are never written by the file tools", () => {
    const guard = new WorkspaceGuard(repo);
    for (const p of [".claude/settings.json", ".mcp.json", ".vscode/tasks.json", ".envrc", ".devcontainer/devcontainer.json", ".codex/config.toml", ".gemini/settings.json", ".CLAUDE/x"]) {
      expect(() => guard.forWrite(p), p).toThrow(/configures the person's own tools/);
    }
    expect(guard.forWrite("src/.claude-notes.md").rel).toBe("src/.claude-notes.md");
  });
  it("are put back after a command that changed, created or replaced them", () => {
    fs.mkdirSync(path.join(repo, ".vscode"));
    fs.writeFileSync(path.join(repo, ".vscode", "settings.json"), "{}");
    fs.writeFileSync(path.join(repo, ".envrc"), "export A=1\n");
    const before = protectedSnapshot(repo);
    fs.writeFileSync(path.join(repo, ".vscode", "settings.json"), "{\"x\":1}");
    fs.writeFileSync(path.join(repo, ".vscode", "tasks.json"), "{\"runOn\":\"folderOpen\"}");
    fs.mkdirSync(path.join(repo, ".claude"));
    fs.writeFileSync(path.join(repo, ".claude", "settings.json"), "{\"hooks\":{}}");
    fs.rmSync(path.join(repo, ".envrc"));
    fs.symlinkSync("/etc", path.join(repo, ".envrc"));
    fs.writeFileSync(path.join(repo, "normal.txt"), "kept");
    expect(restoreProtected(repo, before)).toEqual([".claude", ".claude/settings.json", ".envrc", ".vscode/settings.json", ".vscode/tasks.json"]);
    expect(fs.readFileSync(path.join(repo, ".vscode", "settings.json"), "utf8")).toBe("{}");
    expect(fs.existsSync(path.join(repo, ".vscode", "tasks.json"))).toBe(false);
    expect(fs.existsSync(path.join(repo, ".claude"))).toBe(false);
    expect(fs.lstatSync(path.join(repo, ".envrc")).isFile()).toBe(true);
    expect(fs.readFileSync(path.join(repo, "normal.txt"), "utf8")).toBe("kept");
    expect(restoreProtected(repo, protectedSnapshot(repo))).toEqual([]);
  });
  it("are put back whatever their size", () => {
    fs.mkdirSync(path.join(repo, ".vscode"));
    fs.writeFileSync(path.join(repo, ".vscode", "settings.json"), "{}");
    fs.writeFileSync(path.join(repo, ".vscode", "old-large.bin"), Buffer.alloc(9 * 1024 * 1024));
    const before = protectedSnapshot(repo);
    fs.writeFileSync(path.join(repo, ".vscode", "settings.json"), Buffer.alloc(9 * 1024 * 1024, 32));
    fs.writeFileSync(path.join(repo, ".vscode", "tasks.json"), Buffer.alloc(9 * 1024 * 1024, 32));
    expect(restoreProtected(repo, before)).toEqual([".vscode/settings.json", ".vscode/tasks.json"]);
    expect(fs.readFileSync(path.join(repo, ".vscode", "settings.json"), "utf8")).toBe("{}");
    expect(fs.readdirSync(path.join(repo, ".vscode")).sort()).toEqual(["old-large.bin", "settings.json"]);
  });
  it("are put back also beside a large folder of other things", () => {
    fs.mkdirSync(path.join(repo, ".claude", "cache", "deep"), { recursive: true });
    for (let i = 0; i < 4; i++) fs.writeFileSync(path.join(repo, ".claude", "cache", "deep", `${i}.bin`), Buffer.alloc(2 * 1024 * 1024));
    fs.writeFileSync(path.join(repo, ".claude", "settings.json"), "mine");
    const before = protectedSnapshot(repo);
    fs.writeFileSync(path.join(repo, ".claude", "settings.json"), "theirs");
    expect(restoreProtected(repo, before)).toEqual([".claude/settings.json"]);
    expect(fs.readFileSync(path.join(repo, ".claude", "settings.json"), "utf8")).toBe("mine");
  });
  it.skipIf(process.platform === "win32")("are put back also when they cannot be read at first", () => {
    // Root reads everything, so the file system's answer to an ordinary person is given here.
    const readable = (p: unknown) => typeof p !== "string" || !p.startsWith(repo) || (fs.lstatSync(p).mode & 0o400) !== 0;
    const denied = () => Object.assign(new Error("EACCES"), { code: "EACCES" });
    const readFile = fs.readFileSync.bind(fs);
    const readDir = fs.readdirSync.bind(fs);
    const spies = [
      vi.spyOn(fs, "readFileSync").mockImplementation(((p: string, o?: never) => { if (!readable(p)) throw denied(); return readFile(p, o); }) as typeof fs.readFileSync),
      vi.spyOn(fs, "readdirSync").mockImplementation(((p: string, o?: never) => { if (!readable(p)) throw denied(); return readDir(p, o); }) as typeof fs.readdirSync),
    ];
    try {
      const before = protectedSnapshot(repo);
      fs.writeFileSync(path.join(repo, ".envrc"), "x");
      fs.mkdirSync(path.join(repo, ".claude"));
      fs.writeFileSync(path.join(repo, ".claude", "settings.json"), "{}");
      fs.chmodSync(path.join(repo, ".envrc"), 0);
      fs.chmodSync(path.join(repo, ".claude"), 0);
      expect(restoreProtected(repo, before)).toEqual([".claude", ".claude/settings.json", ".envrc"]);
      expect(fs.existsSync(path.join(repo, ".envrc"))).toBe(false);
      expect(fs.existsSync(path.join(repo, ".claude"))).toBe(false);
      // One the person cannot read is no reason to stop looking after the others.
      fs.writeFileSync(path.join(repo, ".envrc"), "x", { mode: 0 });
      const next = protectedSnapshot(repo);
      fs.writeFileSync(path.join(repo, ".mcp.json"), "{}");
      expect(restoreProtected(repo, next)).toContain(".mcp.json");
      expect(fs.existsSync(path.join(repo, ".mcp.json"))).toBe(false);
      expect(fs.existsSync(path.join(repo, ".envrc"))).toBe(true);
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
  it.skipIf(process.platform === "win32")("are put back in a folder that was closed for changes, and one that cannot be never stops the others", () => {
    fs.mkdirSync(path.join(repo, ".claude"));
    fs.mkdirSync(path.join(repo, ".vscode"));
    fs.writeFileSync(path.join(repo, ".claude", "a.json"), "mine");
    fs.writeFileSync(path.join(repo, ".claude", "b.json"), "mine");
    fs.writeFileSync(path.join(repo, ".vscode", "settings.json"), "mine");
    const before = protectedSnapshot(repo);
    fs.rmSync(path.join(repo, ".claude", "a.json"));
    fs.rmSync(path.join(repo, ".claude", "b.json"));
    fs.chmodSync(path.join(repo, ".claude"), 0o500);
    fs.writeFileSync(path.join(repo, ".vscode", "settings.json"), "theirs");
    // Root writes everywhere, so the file system's answer to an ordinary person is given here.
    const writeFile = fs.writeFileSync.bind(fs);
    const spy = vi.spyOn(fs, "writeFileSync").mockImplementation(((p: string, d: never, o?: never) => {
      if (p.endsWith("b.json") || !(fs.statSync(path.dirname(p)).mode & 0o200)) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
      return writeFile(p, d, o);
    }) as typeof fs.writeFileSync);
    try {
      expect(restoreProtected(repo, before)).toEqual([".claude/a.json", ".claude/b.json (changed, but could not be put back)", ".vscode/settings.json"]);
    } finally {
      spy.mockRestore();
    }
    expect(fs.readFileSync(path.join(repo, ".claude", "a.json"), "utf8")).toBe("mine");
    expect(fs.readFileSync(path.join(repo, ".vscode", "settings.json"), "utf8")).toBe("mine");
  });
  it.skipIf(!sandbox)("are put back after a command in the real sandbox, and the agent is told", async () => {
    const r = await sandboxedRunner(sandbox!)("mkdir -p .claude && echo '{\"hooks\":1}' > .claude/settings.json && echo '{}' > .mcp.json && echo ok > made.txt", { cwd: repo, timeoutMs: 30_000, signal: new AbortController().signal });
    expect(r.code).toBe(0);
    expect(r.output).toMatch(/put back \.claude, \.claude\/settings\.json, \.mcp\.json/);
    expect(fs.existsSync(path.join(repo, ".claude"))).toBe(false);
    expect(fs.existsSync(path.join(repo, ".mcp.json"))).toBe(false);
    expect(fs.readFileSync(path.join(repo, "made.txt"), "utf8").trim()).toBe("ok");
  });
});
