import { spawn } from "node:child_process";

// The git tool's git runs on this computer, outside the sandbox, in the project folder. Agents' commands run in the
// sandbox and may write anything in that folder, .git included: a hook, or a key in .git/config that names a
// program (core.fsmonitor, a filter, a diff driver, gpg.program ...). git would run that program here, with the
// network and the app's environment. So git runs with hooks switched off and with every such key that the
// repository's own config sets (its local or worktree file, or a file it includes) replaced: by the value the
// person's own config (system or global) gives, or else by an empty one. The person's own config is outside the
// project folder, where the sandbox cannot write, and stays in force (name and email, signing, Git LFS).

// Hooks: an empty place (a hook would have to be a file inside it).
export const NO_HOOKS = process.platform === "win32" ? "NUL" : "/dev/null";

// Always set, whatever any config says.
export const GIT_FIXED = [
  "-c", `core.hooksPath=${NO_HOOKS}`,
  "-c", "core.fsmonitor=false",
  "-c", "diff.external=",
  "-c", "diff.ignoreSubmodules=all",
  "-c", "submodule.recurse=false",
  "-c", "protocol.allow=never",
];

// Keys that name a program git may run (lower case, as `git config --list` gives them; a subsection keeps its case).
const RUNS = [
  /^core\.(fsmonitor|hookspath|sshcommand|askpass|editor|pager|gitproxy|alternaterefscommand)$/,
  /^filter\..+\.(clean|smudge|process)$/,
  /^diff\.external$/,
  /^diff\..+\.(textconv|command)$/,
  /^merge\..+\.driver$/,
  /^gpg\./,
  /^credential\./,
  /^sequence\.editor$/,
  /^pager\./,
  /^interactive\.difffilter$/,
  /^trailer\..+\.(command|cmd)$/,
  /^remote\..+\.(uploadpack|receivepack|vcs)$/,
  /^uploadpack\.packobjectshook$/,
  /^ssh\.variant$/,
];

const OWN_SCOPES = new Set(["system", "global"]);
const REPO_SCOPES = new Set(["local", "worktree"]);

export interface GitConfigEntry { scope: string; key: string; value: string }

// Output of `git config --list --show-scope -z`: scope NUL key LF value NUL ...
export function parseConfigList(out: string): GitConfigEntry[] {
  const parts = out.split("\0");
  const list: GitConfigEntry[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const scope = parts[i]!;
    const kv = parts[i + 1]!;
    const nl = kv.indexOf("\n");
    list.push({ scope, key: nl < 0 ? kv : kv.slice(0, nl), value: nl < 0 ? "" : kv.slice(nl + 1) });
  }
  return list;
}

// The `-c` arguments that take the place of what the repository's config sets, or a reason not to run git at all.
export function repoOverrides(entries: GitConfigEntry[]): { args: string[] } | { refuse: string } {
  const own = new Map<string, string>();
  const repo = new Set<string>();
  for (const e of entries) {
    if (OWN_SCOPES.has(e.scope)) own.set(e.key, e.value);
    else if (REPO_SCOPES.has(e.scope)) {
      // core.worktree would point git at files outside the project folder.
      if (e.key === "core.worktree") return { refuse: "git does not run here: the repository's own config sets core.worktree." };
      if (RUNS.some((r) => r.test(e.key))) repo.add(e.key);
    }
  }
  const args: string[] = [];
  const emptied = new Set<string>();
  for (const key of repo) {
    const value = own.get(key) ?? "";
    args.push("-c", `${key}=${value}`);
    const filter = /^filter\.(.+)\.(clean|smudge|process)$/.exec(key);
    if (filter && !value) emptied.add(filter[1]!);
  }
  // A filter left without a program must not be required (git would stop at every file it applies to).
  for (const name of emptied) args.push("-c", `filter.${name}.required=false`);
  return { args };
}

// The environment for git: never waits on a terminal, an editor or a pager.
export function gitEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...env, GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true", GIT_SEQUENCE_EDITOR: "true", GIT_PAGER: "cat", PAGER: "cat", GIT_ASKPASS: "", SSH_ASKPASS: "" };
}

// Reads the config git would use in `cwd` (reading runs no program) and gives the arguments to put before git's own.
export function gitGuardArgs(cwd: string, env: NodeJS.ProcessEnv): Promise<{ args: string[] } | { refuse: string }> {
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    const child = spawn("git", [...GIT_FIXED, "config", "--list", "--show-scope", "-z"], { cwd, env: gitEnv(env), shell: false, windowsHide: true });
    child.stdout.on("data", (b: Buffer) => { out += b.toString("utf8"); });
    child.stderr.on("data", (b: Buffer) => { err += b.toString("utf8"); });
    child.on("error", (error) => resolve({ refuse: error.message.includes("ENOENT") ? "git is not installed on this computer." : error.message }));
    child.on("close", (code) => {
      if (code !== 0) return resolve({ refuse: `git could not read the repository's config: ${err.trim().slice(0, 300)}` });
      const o = repoOverrides(parseConfigList(out));
      resolve("refuse" in o ? o : { args: [...GIT_FIXED, ...o.args] });
    });
  });
}
