import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { withoutGithubSignIn, writesToGithub } from "../github/agent-guard";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { holdFolder } from "./held-folder";
import type { PutBack } from "./put-back";
import { hideSecrets, isSecretVariable, projectSecrets } from "./secrets";
import type { Sandbox } from "./isolation";

// What agents may do in one run, and which actions the person approves one at a time.
//
// - Files: read anywhere in the project folder (not secrets); write in the agent's own area (areas.ts).
// - Commands: only when the person turned on Run commands. A plain command (a build, a test, a script) runs at once,
//   in the project folder, without keys in its environment. Installing packages, pushing, reaching the network and
//   touching paths outside the folder each need the person's approval. Some commands are never run.
// - The browser: reading a page on an allowed host runs at once; any other host needs approval.
// Every approval is asked through `approve`; without an approver (tests, or no window) the answer is no.

export interface Permissions {
  // Write files (false for reviewers: they read, run tests and report).
  write: boolean;
  commands: boolean;
  browse: boolean;
  // Hosts the browser tool may read without asking (exact names, lower case).
  allowedHosts: string[];
  // Delegate subtasks and ask for reviews.
  delegate: boolean;
}

export type ApprovalKind = "install" | "command" | "push" | "github" | "browse" | "delete";

export interface ApprovalRequest {
  kind: ApprovalKind;
  agent: string;
  // One short line: what will happen.
  title: string;
  // The exact command, URL or file.
  detail: string;
}

export type Approver = (request: ApprovalRequest) => Promise<boolean>;

export const denyAll: Approver = async () => false;

export type CommandClass = "plain" | "install" | "push" | "network" | "outside" | "never" | "github";

const NEVER = [
  /(^|[;&|\s])sudo\s/i, /(^|[;&|\s])su\s/i, /\brm\s+-[a-z]*r[a-z]*f?[a-z]*\s+(\/|~|\$HOME|\*)(\s|$)/i, /\bmkfs/i, /\bdd\s+if=/i, /\b(shutdown|reboot|halt|poweroff)\b/i,
  /:\(\)\s*\{\s*:\|:&\s*\};:/, /\b(curl|wget|iwr|invoke-webrequest)\b[^|]*\|\s*(ba|z|da)?sh\b/i, /\bformat\s+[a-z]:/i, /\bdel\s+\/[sq].*[a-z]:\\/i, /\bchmod\s+-R\s+777\s+\//i,
  /(^|\s)>\s*\/dev\/(sd|nvme|disk)/i, /\bgit\s+config\s+--global\b/i, /\bsetx?\s/i, /\breg\s+(add|delete)\b/i, /\b(printenv|env)\s*($|[|>])/i,
];
const INSTALL = [
  /\b(npm|pnpm|yarn|bun)\s+(i|install|add|ci)\b/i, /\bnpx\s/i, /\bpipx?3?\s+install\b/i, /\bpython3?\s+-m\s+pip\s+install\b/i, /\bpoetry\s+(add|install)\b/i, /\buv\s+(add|sync|pip\s+install)\b/i,
  /\bcargo\s+(add|install)\b/i, /\bgo\s+(get|install)\b/i, /\bgem\s+install\b/i, /\bbundle\s+install\b/i, /\bbrew\s+install\b/i, /\b(apt|apt-get|dnf|yum|pacman|choco|winget|scoop)\s+(install|-S)\b/i,
  /\bcomposer\s+(require|install)\b/i, /\bdotnet\s+add\s+package\b/i,
];
const PUSH = [/\bgit\s+push\b/i, /\bgh\s+(pr|issue|release|repo)\s+(create|merge|close|delete|edit)\b/i, /\bnpm\s+publish\b/i, /\b(vercel|netlify|firebase|fly)\s+deploy\b/i];
const NETWORK = [/\b(curl|wget|ssh|scp|sftp|rsync|ftp|telnet|nc|ncat|iwr|invoke-webrequest)\b/i, /\bgit\s+(clone|fetch|pull)\b/i];
// An absolute path or a home folder in the command (checked against the project folder by the caller).
const ABSOLUTE = /(?:^|[\s"'=])(~[/\\]|\/(?:etc|usr|var|home|root|Users|opt|tmp|bin|sbin|private|Library|System)\b|[A-Za-z]:[\\/])/;

export function classifyCommand(command: string): CommandClass {
  if (NEVER.some((r) => r.test(command))) return "never";
  // GitHub goes only through the broker (github/agent-guard.ts): never run, never offered for approval.
  if (writesToGithub(command)) return "github";
  if (PUSH.some((r) => r.test(command))) return "push";
  if (INSTALL.some((r) => r.test(command))) return "install";
  if (NETWORK.some((r) => r.test(command))) return "network";
  if (ABSOLUTE.test(command) || /(^|[\s"'/\\])\.\.([/\\]|$)/.test(command)) return "outside";
  return "plain";
}

// Variables that hold a key, a password or a sign-in (secrets.ts) are never passed on to a command.
export function commandEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(source)) if (!isSecretVariable(k, v)) env[k] = v;
  env.CI = "1";
  env.NO_COLOR = "1";
  env.FORCE_COLOR = "0";
  return env;
}

export interface CommandResult {
  code: number | null;
  output: string;
  // Why it was stopped (a time limit, or the run was stopped), when it was.
  ended: string | null;
  ms: number;
  // What was put back in the project after it, for the person (put-back.ts).
  putBack?: PutBack;
}

export const OUTPUT_LIMIT = 40_000;

// network: the person approved this command for the network (in the sandbox, other commands get none).
export type CommandRunner = (command: string, opts: { cwd: string; timeoutMs: number; signal: AbortSignal; args?: string[]; network?: boolean }) => Promise<CommandResult>;

// Runs a command in the project folder: through the shell for `run_command`, or a program with fixed arguments
// (`args`, no shell) for git and gh. The output is kept to its last OUTPUT_LIMIT characters.
// Agents' commands never carry the person's GitHub sign-in (github/agent-guard.ts). The one exception is gh with
// fixed read-only arguments (tools.ts: view a pull request, its checks, an issue).
export const runCommand: CommandRunner = (command, opts) => collect(
  () => opts.args
    ? spawn(command, opts.args, { cwd: opts.cwd, env: command === "gh" ? commandEnv() : withoutGithubSignIn(commandEnv()), shell: false, windowsHide: true })
    : spawn(command, { cwd: opts.cwd, env: withoutGithubSignIn(commandEnv()), shell: true, windowsHide: true }),
  opts,
);

// One argument for /bin/sh, quoted so the shell reads it as it is.
export const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

// The person's name and email for commits (their global git settings), read once; agents' git in the sandbox
// does not see the person's home folder.
let identity: string[] | null = null;
function gitIdentity(): string[] {
  if (identity) return identity;
  const get = (key: string) => {
    try {
      const r = spawnSync("git", ["config", "--global", "--get", key], { cwd: os.tmpdir(), encoding: "utf8", timeout: 10_000, windowsHide: true });
      return r.status === 0 ? r.stdout.trim() : "";
    } catch {
      return "";
    }
  };
  identity = ["-c", `user.name=${get("user.name") || "Orqestra agent"}`, "-c", `user.email=${get("user.email") || "agent@orqestra.invalid"}`];
  return identity;
}

// Runs agents' commands in the sandbox (isolation.ts), each with its own empty home folder that is removed
// afterwards. Agents' git runs there too: it needs no sign-in, and a repository's own settings (hooks, filters,
// fsmonitor and the like, which agents can write) then only reach what the sandbox reaches. gh (a fixed program
// with fixed, read-only arguments) runs on this computer: it needs the person's sign-in (tools.ts checks the
// repository's settings first).
export function sandboxedRunner(sandbox: Sandbox): CommandRunner {
  return async (command, opts) => {
    if (opts.args && command === "git") {
      const argv = ["git", "-c", "safe.directory=*", ...gitIdentity(), ...opts.args];
      return sandboxedRunner(sandbox)(argv.map(shellQuote).join(" "), { cwd: opts.cwd, timeoutMs: opts.timeoutMs, signal: opts.signal });
    }
    if (opts.args) return runCommand(command, opts);
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "orq-home-"));
    try {
      const realHome = fs.realpathSync.native(home);
      const w = sandbox.wrap({ folder: opts.cwd, home: realHome, command, network: Boolean(opts.network) });
      const tmp = path.join(realHome, "tmp");
      fs.mkdirSync(tmp);
      const env = { ...withoutGithubSignIn(commandEnv()), HOME: realHome, USERPROFILE: realHome, TMPDIR: tmp, TMP: tmp, TEMP: tmp, XDG_CONFIG_HOME: path.join(realHome, ".config"), XDG_CACHE_HOME: path.join(realHome, ".cache") };
      // A command may not change the person's tool settings in the project (guard.ts, TOOL_CONFIG), nor leave hooks or
      // settings in .git that the person's own git would start (git-folder.ts): they are put back (held-folder.ts).
      const release = holdFolder(opts.cwd);
      let after: ReturnType<typeof release> | undefined;
      let result: CommandResult;
      try {
        result = await collect(() => spawn(w.file, w.args, { cwd: opts.cwd, env, shell: false, windowsHide: true }), opts);
      } finally {
        after = release();
      }
      const { tools: undone, git, putBack } = after;
      if (putBack) result.putBack = putBack;
      if (undone.length) result.output += `\n[Orqestra put back ${undone.slice(0, 5).join(", ")}${undone.length > 5 ? ` and ${undone.length - 5} more` : ""}: these configure the person's own tools and can make them run programs, so commands do not change them.]`;
      if (git.length) result.output += `\n[Orqestra put back ${git.slice(0, 5).join(", ")}${git.length > 5 ? ` and ${git.length - 5} more` : ""}: git hooks and settings that start programs also apply to the person's own git, so commands do not change them. If the project needs them, say so in your summary.]`;
      return result;
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  };
}

// What a command printed, without the secret values in the project's own .env files (secrets.ts).
function collect(start: () => ChildProcess, opts: { cwd: string; timeoutMs: number; signal: AbortSignal }): Promise<CommandResult> {
  const secrets = projectSecrets(opts.cwd);
  const child = start();
  return new Promise((resolve) => {
  const started = Date.now();
  let out = "";
  let ended: string | null = null;
  const add = (b: Buffer) => {
    out += b.toString("utf8");
    // More than is given back, so a value cut in two here is never part of it.
    if (out.length > OUTPUT_LIMIT * 3) out = out.slice(-OUTPUT_LIMIT * 2);
  };
  child.stdout?.on("data", add);
  child.stderr?.on("data", add);
  child.stdin?.end();
  const kill = (why: string) => {
    if (ended) return;
    ended = why;
    if (process.platform === "win32" && child.pid) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
    else child.kill("SIGKILL");
  };
  const timer = setTimeout(() => kill(`Stopped after ${Math.round(opts.timeoutMs / 1000)} seconds.`), opts.timeoutMs);
  const onAbort = () => kill("Stopped: the run was stopped.");
  opts.signal.addEventListener("abort", onAbort, { once: true });
  child.on("error", (error) => { out += `\n${error.message}`; });
  child.on("close", (code) => {
    clearTimeout(timer);
    opts.signal.removeEventListener("abort", onAbort);
    out = hideSecrets(out, secrets);
    resolve({ code, output: out.length > OUTPUT_LIMIT ? `[... earlier output cut ...]\n${out.slice(-OUTPUT_LIMIT)}` : out, ended, ms: Date.now() - started });
  });
  });
}
