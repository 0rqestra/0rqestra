import { spawnSync } from "node:child_process";

// git run by the app itself, on this computer, in folders that agents can write to.
//
// Agents' commands run in a sandbox, but the project folder (and its .git folder) is writable from there. git reads
// the repository's own settings (.git/config, and files it includes), and several of those settings make git start a
// program: hooks, core.fsmonitor, filters, diff drivers, gpg.program, credential.helper, core.sshCommand and more.
// Run outside the sandbox, such a setting would run an agent's code with the person's files, network and sign-ins.
//
// So every git the app runs on this computer in such a folder:
// - switches hooks and the file-system monitor off on the command line (SAFE_GIT_ARGS: the command line wins over
//   any file), and runs without git variables from the environment that point it elsewhere (safeGitEnv);
// - first reads the settings git will use (`git config --list`, with git's own parser and includes) and refuses when
//   the repository's own settings hold anything outside a short list of settings that start no program
//   (repoSettingProblem). The person's own settings (system, global) are theirs and are trusted.
// Agents' own git (the git tool) runs inside the sandbox as well (tool-engine/permissions.ts).

export const NO_HOOKS = process.platform === "win32" ? "NUL" : "/dev/null";
export const SAFE_GIT_ARGS: readonly string[] = ["-c", `core.hooksPath=${NO_HOOKS}`, "-c", "core.fsmonitor=false"];

// Variables that make git use another repository, index or settings than the folder's own.
const GIT_REDIRECT = /^GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|NAMESPACE|CONFIG_PARAMETERS|CONFIG_COUNT|CONFIG_KEY_\d+|CONFIG_VALUE_\d+|EXTERNAL_DIFF|DIFF_OPTS|SSH|SSH_COMMAND|ASKPASS|PROXY_COMMAND|EDITOR|SEQUENCE_EDITOR|PAGER|TRACE2?(_\w+)?)$/;

export function safeGitEnv(env: NodeJS.ProcessEnv, o: { ceiling?: string } = {}): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (!GIT_REDIRECT.test(k)) out[k] = v;
  out.GIT_TERMINAL_PROMPT = "0";
  out.GIT_EDITOR = "true";
  out.GIT_PAGER = "cat";
  // git looks for the repository no higher than the folder itself.
  if (o.ceiling) out.GIT_CEILING_DIRECTORIES = o.ceiling;
  return out;
}

export interface GitSetting { scope: string; key: string; value: string | null }

// `git config --list -z --show-scope`: "<scope>\0<key>\n<value>\0" (or "<scope>\0<key>\0" for a key without a value).
export function parseSettings(out: string): GitSetting[] {
  const parts = out.split("\0");
  const settings: GitSetting[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const scope = parts[i]!;
    const entry = parts[i + 1]!;
    const nl = entry.indexOf("\n");
    settings.push({ scope, key: (nl < 0 ? entry : entry.slice(0, nl)).toLowerCase(), value: nl < 0 ? null : entry.slice(nl + 1) });
  }
  return settings;
}

// Settings a repository may hold that start no program and send nothing anywhere. Keys are compared in lower case;
// "*" is any key; for section.<name>.key the name is any. Everything else in the repository's own settings is
// refused. Includes are refused too: they would bring in settings from anywhere.
const PLAIN: Record<string, readonly string[] | "*"> = {
  core: [
    "repositoryformatversion", "filemode", "bare", "logallrefupdates", "ignorecase", "precomposeunicode", "symlinks", "autocrlf",
    "safecrlf", "eol", "quotepath", "longpaths", "checkstat", "trustctime", "sharedrepository", "abbrev", "compression",
    "loosecompression", "packedgitwindowsize", "packedgitlimit", "deltabasecachelimit", "bigfilethreshold", "sparsecheckout",
    "sparsecheckoutcone", "splitindex", "untrackedcache", "preloadindex", "fscache", "hidedotfiles", "protecthfs", "protectntfs",
    "fsync", "fsyncmethod", "commentchar", "commentstring", "warnambiguousrefs", "multipackindex", "commitgraph", "whitespace",
    "checkroundtripencoding", "filesreflocktimeout", "packedrefstimeout", "restrictinheritedhandles", "createobject", "notesref",
  ],
  user: ["name", "email", "useconfigonly", "signingkey"],
  init: ["defaultbranch"],
  extensions: ["objectformat", "refstorage", "preciousobjects", "noop", "partialclone", "worktreeconfig"],
  pull: ["rebase", "ff"],
  push: ["default", "autosetupremote", "followtags"],
  fetch: ["prune", "prunetags", "writecommitgraph"],
  merge: ["ff", "conflictstyle"],
  rebase: ["autostash", "autosquash", "updaterefs"],
  status: ["showuntrackedfiles", "relativepaths", "short", "branch"],
  gc: ["auto", "autodetach", "autopacklimit"],
  maintenance: ["auto", "strategy"],
  index: ["version", "skiphash", "threads"],
  feature: ["manyfiles", "experimental"],
  commit: ["gpgsign", "verbose", "status", "cleanup"],
  tag: ["gpgsign", "sort"],
  log: ["date", "decorate", "abbrevcommit", "follow", "showsignature"],
  diff: ["renames", "algorithm", "mnemonicprefix", "noprefix", "renamelimit", "indentheuristic", "colormoved", "context", "interhunkcontext"],
  lfs: ["repositoryformatversion"],
  submodule: ["active", "recurse"],
  color: "*",
  advice: "*",
};
const NAMED: Record<string, readonly string[] | "*"> = {
  remote: ["url", "fetch", "pushurl", "tagopt", "prune", "prunetags", "mirror", "skipdefaultupdate", "skipfetchall", "gh-resolved", "promisor", "partialclonefilter", "push"],
  branch: "*",
  lfs: ["access", "locksverify"],
  submodule: ["url", "active", "path", "branch", "shallow", "ignore", "fetchrecursesubmodules"],
  color: "*",
};
// What `git lfs install --local` writes: git-lfs itself, the program the person installed.
const LFS_FILTER: Record<string, string[]> = {
  clean: ["git-lfs clean -- %f"],
  smudge: ["git-lfs smudge -- %f", "git-lfs smudge --skip -- %f"],
  process: ["git-lfs filter-process", "git-lfs filter-process --skip"],
  required: ["true"],
};

export function plainSetting(key: string, value: string | null): boolean {
  const k = key.toLowerCase();
  if (k === "core.fsmonitor") return value === "false" || value === "0" || value === "no" || value === "off" || value === "";
  const first = k.indexOf(".");
  const last = k.lastIndexOf(".");
  if (first < 0) return false;
  const section = k.slice(0, first);
  const name = k.slice(last + 1);
  if (first === last) {
    const allowed = PLAIN[section];
    return allowed === "*" || Boolean(allowed?.includes(name));
  }
  if (section === "filter" && k.slice(first + 1, last) === "lfs") return Boolean(LFS_FILTER[name]?.includes(value ?? ""));
  const allowed = NAMED[section];
  return allowed === "*" || Boolean(allowed?.includes(name));
}

// The first of the repository's own settings that could start a program (or redirect git), or null.
export function repoSettingProblem(settings: GitSetting[]): string | null {
  for (const s of settings) {
    if (s.scope !== "local" && s.scope !== "worktree") continue;
    if (!plainSetting(s.key, s.value)) {
      return `This repository's own git settings include "${s.key}", which can make git run a program or send to another place. Orqestra does not run git in it until that setting is removed from its .git/config.`;
    }
  }
  return null;
}

type Run = (args: string[]) => Promise<{ code: number | null; stdout: string }>;

// Reads the settings git will use in this folder (with SAFE_GIT_ARGS, so reading starts nothing) and checks them.
// Outside a repository there are no repository settings, and the answer is null.
export async function gitSettingsProblem(run: Run): Promise<string | null> {
  const r = await run(SETTINGS_ARGS);
  // No git at all (null): the command itself will say so.
  if (r.code === null) return null;
  if (r.code !== 0) return "git's settings in this folder could not be read, so Orqestra does not run git in it.";
  return repoSettingProblem(parseSettings(r.stdout));
}

const SETTINGS_ARGS = [...SAFE_GIT_ARGS, "config", "--list", "-z", "--show-scope", "--includes"];

// The same, for the app's own git runners (one short `git config` before the command).
export function gitSettingsProblemSync(cwd: string | undefined, env: NodeJS.ProcessEnv): string | null {
  try {
    const r = spawnSync("git", SETTINGS_ARGS, { cwd, env, encoding: "utf8", timeout: 15_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
    if (r.error) return null;
    if (r.status !== 0) return "git's settings in this folder could not be read, so Orqestra does not run git in it.";
    return repoSettingProblem(parseSettings(r.stdout));
  } catch {
    return null;
  }
}

// The subcommand in a git argument list (after options such as -c name=value and -C dir).
export function gitSubcommand(args: readonly string[]): string | null {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "-c" || a === "-C" || a === "--git-dir" || a === "--work-tree" || a === "--namespace") { i++; continue; }
    if (a.startsWith("-")) continue;
    return a;
  }
  return null;
}

// Subcommands that do not read a repository's settings from the folder they run in.
const NO_REPO = new Set(["clone", "init", "ls-remote", "version", "help"]);
export function readsRepoSettings(args: readonly string[]): boolean {
  const sub = gitSubcommand(args);
  return sub !== null && !NO_REPO.has(sub);
}
