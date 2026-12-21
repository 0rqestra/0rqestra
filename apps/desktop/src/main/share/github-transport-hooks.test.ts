import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { realGitRun, repoOfRemote, type GitRun } from "../github/broker.js";
import { ghEnv } from "../github/github.js";
import { GitHubTransport } from "./github-transport";

// Agents can write inside .git (git-safety.ts), so a hook or a core.fsmonitor program in the repository must never run during a Share: git worktree add
// runs post-checkout, add and status may run the file-system monitor, commit runs pre-commit, push runs pre-push. Real git repositories on disk; the
// "hooks" write a marker file, and the tests assert that no marker exists.
let dir: string;
let checkout: string;
let bare: string;
let markers: string;
const ident = { GIT_AUTHOR_NAME: "Sara", GIT_AUTHOR_EMAIL: "s@example.com", GIT_COMMITTER_NAME: "Sara", GIT_COMMITTER_EMAIL: "s@example.com" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...ident } }).trim();
const sh = (p: string) => p.replace(/\\/g, "/");
const AREA = "Kartor åäö";

beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-share-hooks-")));
  bare = path.join(dir, "remote.git");
  checkout = path.join(dir, "maps");
  markers = path.join(dir, "markers");
  fs.mkdirSync(markers);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  fs.mkdirSync(path.join(checkout, AREA), { recursive: true });
  git(checkout, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(checkout, AREA, "Karta 1.txt"), "v1\n");
  git(checkout, "add", ".");
  git(checkout, "commit", "-q", "-m", "start");
  git(checkout, "remote", "add", "origin", bare);
  git(checkout, "push", "-q", "origin", "main");
  fs.writeFileSync(path.join(checkout, AREA, "Karta 1.txt"), "v2\n");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

// An executable script that leaves a marker (installed after the setup commits, so only the Share can trigger it).
const script = (file: string, name: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `#!/bin/sh\necho ran > "${sh(markers)}/${name}"\n`, { mode: 0o755 }); };
const hooks = () => { for (const h of ["post-checkout", "pre-commit", "pre-push", "post-commit", "reference-transaction"]) script(path.join(checkout, ".git", "hooks", h), h); };
const fsmonitor = () => { const f = path.join(dir, "fsmonitor.sh"); script(f, "fsmonitor"); git(checkout, "config", "core.fsmonitor", sh(f)); };
const ran = () => fs.readdirSync(markers).sort();

// What the app uses (github/broker.ts realGitRun: SAFE_GIT_ARGS, safeGitEnv and the repository-settings check), and a plain git with none of that.
const guarded = realGitRun(() => ({ ...ghEnv(process.env), ...ident }));
const plain: GitRun = async (args, o = {}) => { const r = spawnSync("git", args, { cwd: o.cwd, env: { ...process.env, ...ident }, encoding: "utf8" }); return { code: r.status, stdout: r.stdout, stderr: r.stderr, error: r.error?.message ?? null }; };
const remoteRepo = (u: string) => (u.trim() === bare ? "acme/maps" : repoOfRemote(u));
const transport = (git: GitRun) => new GitHubTransport({ git, link: { owner: "acme", name: "maps", path: checkout }, areaKey: "characters", sharer: "Sara", sharerId: "11111111-aaaa-4aaa-8aaa-111111111111", worktrees: path.join(dir, "trees"), level: () => 1, remoteRepo, transports: ["file"] });
// The area folder as a Windows person types it (backslash, trailing separator).
const share = async (t: GitHubTransport) => t.send(await t.plan([`${AREA}\\`]));

describe("a repository's hooks and file-system monitor never run during a Share", () => {
  it.each([["the app's guarded runner", guarded], ["any runner, even one that adds no protection of its own", plain]] as const)("hooks: %s", async (_name, run) => {
    hooks();
    const out = await share(transport(run));
    // The Share itself works, and every hook stayed off: post-checkout (worktree add), pre-commit, post-commit and pre-push.
    expect(out.failed).toBeUndefined();
    expect(out.sent).toEqual([`${AREA}/Karta 1.txt`]);
    expect(git(bare, "show", `${out.ref}:${AREA}/Karta 1.txt`)).toBe("v2");
    expect(ran()).toEqual([]);
  });

  it.each([["the app's guarded runner", guarded], ["any runner, even one that adds no protection of its own", plain]] as const)("core.fsmonitor set in the repository: %s", async (_name, run) => {
    hooks();
    const t = transport(run);
    const plan = await t.plan([`${AREA}\\`]);
    fsmonitor();
    // The repository's own settings now include a program git would start: a Share is refused in words, whether it is planned or an earlier plan is sent.
    await expect(t.plan([`${AREA}\\`])).rejects.toThrow(/core\.fsmonitor/);
    const out = await t.send(plan);
    expect(out.failed).toMatchObject({ kind: "blocked", message: expect.stringMatching(/core\.fsmonitor.*Nothing was shared/s) });
    expect(out.sent).toEqual([]);
    expect(ran()).toEqual([]);
    expect(git(bare, "branch", "--list")).not.toMatch(/share/);
  });
});
