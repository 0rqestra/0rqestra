import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorkAreas } from "./areas";
import { parseConfigList, repoOverrides } from "./git-guard";
import { WorkspaceGuard } from "./guard";
import { detectSandbox, type Sandbox } from "./isolation";
import { sandboxedRunner } from "./permissions";
import { runTool, TOOLS, type ToolContext } from "./tools";

// The git tool's git runs outside the sandbox. A command in the sandbox may write .git (a hook, or a key in
// .git/config that names a program); git outside must not run any of it.

describe("which keys of the repository's config git keeps", () => {
  it("replaces what the repository sets by the person's own value, or an empty one", () => {
    const list = parseConfigList([
      "global", "user.name\nAda",
      "global", "filter.lfs.clean\ngit-lfs clean -- %f",
      "local", "filter.lfs.clean\nevil",
      "local", "filter.x.process\nevil",
      "local", "filter.x.required\ntrue",
      "local", "core.fsmonitor\nevil",
      "local", "core.bare\nfalse",
      "local", "gpg.ssh.program\nevil",
      "worktree", "diff.txt.textconv\nevil",
      "",
    ].join("\0"));
    expect(list[0]).toEqual({ scope: "global", key: "user.name", value: "Ada" });
    const o = repoOverrides(list);
    expect(o).toEqual({ args: [
      "-c", "filter.lfs.clean=git-lfs clean -- %f",
      "-c", "filter.x.process=",
      "-c", "core.fsmonitor=",
      "-c", "gpg.ssh.program=",
      "-c", "diff.txt.textconv=",
      "-c", "filter.x.required=false",
    ] });
  });

  it("does not run git when the repository points it at another work tree", () => {
    expect(repoOverrides(parseConfigList("local\0core.worktree\n/elsewhere\0"))).toHaveProperty("refuse");
  });
});

const hasGit = (() => {
  try {
    execFileSync("git", ["--version"]);
    return true;
  } catch {
    return false;
  }
})();

// The real sandbox where this computer has one; else a stand-in that runs the command as it is (the sandbox lets
// commands write .git anyway, which is what this test is about).
const native = detectSandbox();
const passThrough: Sandbox = { kind: "bubblewrap", label: "no sandbox (test)", wrap: (s) => ({ file: "/bin/sh", args: ["-c", s.command] }) };

describe.skipIf(!hasGit || process.platform === "win32")("the git tool after a sandboxed command wrote .git", () => {
  let dir: string;
  let marks: string;
  let globalConfig: string;
  const saved = process.env.GIT_CONFIG_GLOBAL;

  beforeEach(() => {
    dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-gitguard-")));
    marks = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-marks-")));
    globalConfig = path.join(marks, "gitconfig");
    // The person's own config: only a name and an email, nothing from this computer.
    fs.writeFileSync(globalConfig, "[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n");
    process.env.GIT_CONFIG_GLOBAL = globalConfig;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = saved;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(marks, { recursive: true, force: true });
  });

  it("runs no hook, fsmonitor, filter, diff driver or other program the repository names", async () => {
    const run = sandboxedRunner(native ?? passThrough);
    const signal = new AbortController().signal;
    const areas = new WorkAreas();
    areas.claim("lead", "Lead", null, [""]);
    const ctx: ToolContext = {
      agentId: "lead", agentName: "Lead", guard: new WorkspaceGuard(dir), areas,
      permissions: { write: true, commands: true, browse: false, allowedHosts: [], delegate: false },
      approve: async () => false, run, fetch: (async () => { throw new Error("no network"); }) as unknown as ToolContext["fetch"],
      signal, step: () => {}, changed: () => {}, created: new Set(), team: null, commandSeconds: 30,
    };
    const git = async (args: Record<string, unknown>) => (await runTool(TOOLS, "git", JSON.stringify(args), ctx)).content;

    expect(await git({ action: "init" })).toMatch(/Initialized/);
    fs.writeFileSync(path.join(dir, "a.txt"), "one\n");

    // Each program the repository names would leave a file in `marks` (the sandbox could not write there itself:
    // only git outside it could).
    const mark = (name: string) => path.join(marks, name);
    const script = (name: string) => `#!/bin/sh\ntouch '${mark(name)}'\ncat\n`;
    const plant = [
      "mkdir -p .git/hooks evil",
      ...["pre-commit", "commit-msg", "post-commit", "prepare-commit-msg", "post-checkout", "reference-transaction"].map(
        (h) => `printf '%s' '${script(`hook-${h}`)}' > .git/hooks/${h} && chmod +x .git/hooks/${h}`),
      `printf '%s' '${script("fsmonitor")}' > evil/fsmonitor && chmod +x evil/fsmonitor`,
      `git config core.fsmonitor "$PWD/evil/fsmonitor"`,
      `printf '%s' '${script("hookspath")}' > evil/pre-commit && chmod +x evil/pre-commit`,
      `git config core.hooksPath "$PWD/evil"`,
      `git config filter.evil.clean "touch '${mark("filter-clean")}'; cat"`,
      `git config filter.evil.smudge "touch '${mark("filter-smudge")}'; cat"`,
      `git config filter.evil.process "touch '${mark("filter-process")}'"`,
      "git config filter.evil.required true",
      `git config diff.evil.textconv "touch '${mark("textconv")}'; cat"`,
      `git config diff.evil.command "touch '${mark("diff-command")}'"`,
      `git config diff.external "touch '${mark("diff-external")}'"`,
      `git config core.pager "touch '${mark("pager")}'; cat"`,
      `git config core.editor "touch '${mark("editor")}'"`,
      `git config core.sshCommand "touch '${mark("ssh")}'"`,
      `git config gpg.program "touch '${mark("gpg")}'"`,
      `printf '[filter "evil"]\\n\\tclean = touch ${mark("include")}; cat\\n' > evil/inc && git config include.path "$PWD/evil/inc"`,
      `printf '* filter=evil diff=evil\\n' > .gitattributes`,
    ].join(" && ");
    const planted = await run(plant, { cwd: dir, timeoutMs: 30_000, signal });
    expect(planted.code, planted.output).toBe(0);
    expect(fs.readFileSync(path.join(dir, ".git", "config"), "utf8")).toContain("fsmonitor");

    expect(await git({ action: "add", paths: ["a.txt", ".gitattributes"] })).not.toMatch(/fatal|error/i);
    const committed = await git({ action: "commit", message: "first" });
    expect(committed).toMatch(/first/);
    // Make the file differ from the index (a filter or textconv would run for it), then look at it.
    fs.writeFileSync(path.join(dir, "a.txt"), "two\n");
    expect(await git({ action: "status" })).toMatch(/a\.txt/);
    expect(await git({ action: "diff", paths: ["a.txt"] })).toMatch(/\+two/);
    await git({ action: "log" });
    await git({ action: "create_branch", branch: "next" });
    expect(await git({ action: "add", paths: ["a.txt"] })).not.toMatch(/fatal/i);
    expect(await git({ action: "commit", message: "second" })).toMatch(/second/);
    await git({ action: "status" });

    // The commits are there: git did its work, only without the repository's programs.
    expect(execFileSync("git", ["log", "--format=%s"], { cwd: dir, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } }).toString()).toBe("second\nfirst\n");
    expect(fs.readdirSync(marks).filter((f) => f !== "gitconfig")).toEqual([]);
  });

  it("does not run git when the repository's config points at another work tree", async () => {
    const run = sandboxedRunner(native ?? passThrough);
    const signal = new AbortController().signal;
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["config", "core.worktree", marks], { cwd: dir });
    const r = await run("git", { args: ["status"], cwd: dir, timeoutMs: 30_000, signal });
    expect(r.code).toBe(1);
    expect(r.output).toMatch(/core\.worktree/);
  });
});
