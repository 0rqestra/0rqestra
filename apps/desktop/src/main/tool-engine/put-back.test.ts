import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { localCheckRunner } from "../team/project-checks";
import type { Sandbox } from "./isolation";
import { sandboxedRunner } from "./permissions";
import { putBackLine, setPutBackFolder } from "./put-back";

// Commands that run at the same time in one folder, and what the person had changed meanwhile.

const works = process.platform !== "win32" && spawnSync("git", ["--version"]).status === 0;
// The sandbox's part does not matter here: only what happens around the commands.
const plain: Sandbox = { kind: "bubblewrap", label: "test", wrap: (s) => ({ file: "/bin/sh", args: ["-c", s.command] }) };

let dir: string;
let repo: string;
let kept: string;
const at = (...p: string[]) => path.join(repo, ...p);
const run = (command: string, cwd = repo) => sandboxedRunner(plain)(command, { cwd, timeoutMs: 30_000, signal: new AbortController().signal });
const until = async (file: string) => { for (let i = 0; i < 400 && !fs.existsSync(file); i++) await new Promise((r) => setTimeout(r, 25)); expect(fs.existsSync(file)).toBe(true); };
const wait = (name: string) => `touch ${dir}/${name}; until [ -e ${dir}/${name}-go ]; do sleep 0.02; done`;
const go = (name: string) => fs.writeFileSync(path.join(dir, `${name}-go`), "");
const files = (folder: string): string[] => fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(folder, path.join(e.parentPath, e.name))).sort();

beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-put-back-")));
  repo = path.join(dir, "project");
  kept = path.join(dir, "kept");
  fs.mkdirSync(repo);
  if (works) for (const folder of [repo, at("lib")]) spawnSync("git", ["init", "-q", folder]);
  for (const folder of [repo, at("lib")]) fs.mkdirSync(path.join(folder, ".git", "hooks"), { recursive: true });
  setPutBackFolder(kept);
});
afterEach(() => {
  setPutBackFolder(null);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe.skipIf(!works)("commands that run at the same time", () => {
  const plant = "mkdir -p .vscode; echo x > .vscode/tasks.json; echo x > .git/hooks/pre-commit";
  const clean = () => [at(".vscode"), at(".git", "hooks", "pre-commit")].filter((f) => fs.existsSync(f));

  it("share what the folder held before the first of them", async () => {
    const a = run(`${plant}; ${wait("a")}`);
    await until(path.join(dir, "a"));
    const b = run(wait("b"));
    await until(path.join(dir, "b"));
    go("a");
    await a;
    expect(clean()).toEqual([]);
    go("b");
    await b;
    expect(clean()).toEqual([]);
    // Once none runs, the next one starts from what is there then.
    fs.writeFileSync(at(".git", "hooks", "pre-commit"), "mine");
    expect((await run("true")).putBack).toBeUndefined();
    expect(fs.readFileSync(at(".git", "hooks", "pre-commit"), "utf8")).toBe("mine");
  });

  it("also when one of them runs in a repository further down, whichever started first", async () => {
    const hook = at("lib", ".git", "hooks", "pre-commit");
    const a = run(`echo x > lib/.git/hooks/pre-commit; ${wait("a")}`);
    await until(path.join(dir, "a"));
    const b = run(wait("b"), at("lib"));
    await until(path.join(dir, "b"));
    go("a");
    await a;
    go("b");
    await b;
    expect(fs.existsSync(hook)).toBe(false);
    const c = run(`echo x > .git/hooks/pre-commit; ${wait("c")}`, at("lib"));
    await until(path.join(dir, "c"));
    const d = run(wait("d"));
    await until(path.join(dir, "d"));
    go("c");
    await c;
    go("d");
    await d;
    expect(fs.existsSync(hook)).toBe(false);
  });
});

describe.skipIf(!works)("what is put back", () => {
  it("is kept in the app's folder as it was, and the person is told where", async () => {
    fs.writeFileSync(at(".git", "hooks", "pre-push"), "before", { mode: 0o755 });
    fs.writeFileSync(at(".envrc"), "before");
    const running = run(wait("a"));
    await until(path.join(dir, "a"));
    // The person, meanwhile, in their own editor.
    fs.writeFileSync(at(".git", "hooks", "pre-push"), "my new hook", { mode: 0o755 });
    fs.writeFileSync(at(".envrc"), "my new settings");
    spawnSync("git", ["config", "core.editor", "mine"], { cwd: repo });
    go("a");
    const r = await running;
    expect(r.putBack?.what).toEqual([".envrc", ".git/hooks/pre-push", ".git/config (core.editor)"]);
    const folder = r.putBack!.kept!;
    expect(path.dirname(folder)).toBe(kept);
    // Not under the names that tools look for, and not as programs.
    expect(files(folder)).toEqual(["_envrc", "_git/config", "_git/hooks/pre-push", "where.txt"]);
    expect(fs.readFileSync(path.join(folder, "_git", "hooks", "pre-push"), "utf8")).toBe("my new hook");
    expect(fs.readFileSync(path.join(folder, "_git", "config"), "utf8")).toMatch(/editor = mine/);
    expect(fs.statSync(path.join(folder, "_git", "hooks", "pre-push")).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(path.join(folder, "where.txt"), "utf8")).toContain(repo);
    expect(putBackLine(r.putBack!)).toContain(folder);
    // The agent is told what, never where the copies are.
    expect(r.output).toMatch(/put back \.git\/hooks\/pre-push/);
    expect(r.output).not.toContain(kept);
  });

  it("is still put back, and said to have no copy, when none can be kept", async () => {
    fs.writeFileSync(kept, "a file is in the way");
    const r = await run("echo x > .git/hooks/pre-commit");
    expect(fs.existsSync(at(".git", "hooks", "pre-commit"))).toBe(false);
    expect(r.putBack).toMatchObject({ kept: null, missed: true });
    expect(putBackLine(r.putBack!)).toMatch(/no copy/i);
  });

  it("is said in the result of a project check", async () => {
    fs.writeFileSync(at("package.json"), '{"scripts":{"test":"x"}}');
    const box: Sandbox = { ...plain, wrap: () => ({ file: "/bin/sh", args: ["-c", "echo x > .git/hooks/pre-commit; echo 3 passed"] }) };
    const r = await localCheckRunner({ enabled: () => true, sandbox: () => ({ sandbox: box, policy: "preferred" }) }).run("test", repo);
    expect(r).toMatchObject({ ok: true, note: expect.stringMatching(/^3 tests pass\. Put back as before the command: \.git\/hooks\/pre-commit\. .*kept/) });
  });

  it("leaves nothing behind when nothing was put back", async () => {
    const r = await run("echo hi > a.txt");
    expect(r.putBack).toBeUndefined();
    expect(fs.existsSync(kept)).toBe(false);
  });
});
