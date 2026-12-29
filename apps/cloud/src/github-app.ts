import { spawn } from "node:child_process";
import { createSign } from "node:crypto";
import path from "node:path";
import { gitSettingsProblemSync, safeGitCommand, safeGitEnv, SAFE_GIT_ARGS } from "../../desktop/src/main/git-safety";

// Private repositories in cloud runs, through Orqestra's GitHub App: the person installs the app on the repositories
// they choose, and the worker asks GitHub for a token that works for one repository, for one hour, with only the
// permission the step needs:
//   - clone: contents read, when the run starts, by the worker (never by an agent, never in the container);
//   - push: contents write, after the person approved it, to a branch of its own (orqestra/<run>), never main.
// The token is never written to disk or into the repository's settings and never reaches the container: git gets it
// as an HTTP header through its environment (GIT_CONFIG_*), for that one command.
// Before git runs on a folder the agents worked in, the repository's own settings are checked (git-safety.ts): an
// agent cannot make the worker's git run a program or push somewhere else.

export type GitHubFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<Response>;

export interface GitHubApp {
  appId: string;
  // The app's private key (PEM), from the worker's environment; never in git or in a run.
  privateKey: string;
  fetch?: GitHubFetch;
  api?: string;
}

const REPO = /^https:\/\/github\.com\/([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})$/;
const RUN = /^[A-Za-z0-9-]{1,64}$/;

export function repoOf(url: string): { owner: string; name: string } | null {
  const m = REPO.exec(url.replace(/\.git$/, ""));
  return m && m[2] !== "." && m[2] !== ".." ? { owner: m[1]!, name: m[2]! } : null;
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");

// The app's own short JWT (RS256, ten minutes at most, as GitHub requires).
export function appJwt(app: GitHubApp, nowMs = Date.now()): string {
  const now = Math.floor(nowMs / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64url(JSON.stringify({ iat: now - 60, exp: now + 540, iss: app.appId }));
  const signature = createSign("RSA-SHA256").update(`${head}.${body}`).sign(app.privateKey);
  return `${head}.${body}.${b64url(signature)}`;
}

export interface RepoToken {
  token: string;
  expiresAt: string;
}

// A token for one repository with one permission. The installation is the one on the repository's owner.
export async function repoToken(app: GitHubApp, repoUrl: string, access: "read" | "write"): Promise<RepoToken> {
  const repo = repoOf(repoUrl);
  if (!repo) throw new Error("Not a GitHub repository address.");
  const api = app.api ?? "https://api.github.com";
  const f: GitHubFetch = app.fetch ?? ((u, i) => fetch(u, i));
  const headers = { accept: "application/vnd.github+json", authorization: `Bearer ${appJwt(app)}`, "x-github-api-version": "2022-11-28", "user-agent": "orqestra-cloud" };
  const inst = await f(`${api}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/installation`, { method: "GET", headers });
  if (inst.status === 404) throw new Error(`Orqestra's GitHub app is not installed on ${repo.owner}/${repo.name}. Install it on that repository first.`);
  if (!inst.ok) throw new Error(`GitHub did not answer as expected (${inst.status}).`);
  const id = ((await inst.json()) as { id?: unknown }).id;
  if (typeof id !== "number") throw new Error("GitHub did not name the app's installation.");
  const res = await f(`${api}/app/installations/${id}/access_tokens`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ repositories: [repo.name], permissions: { contents: access, metadata: "read" } }),
  });
  if (!res.ok) throw new Error(`GitHub did not give a token for ${repo.owner}/${repo.name} (${res.status}).`);
  const t = (await res.json()) as { token?: unknown; expires_at?: unknown };
  if (typeof t.token !== "string" || typeof t.expires_at !== "string") throw new Error("GitHub's token answer could not be read.");
  return { token: t.token, expiresAt: t.expires_at };
}

export type GitRun = (args: string[], o: { cwd: string; env: NodeJS.ProcessEnv }) => Promise<{ code: number | null; output: string }>;

const gitCli: GitRun = (args, o) =>
  new Promise((resolve) => {
    const child = spawn("git", args, { cwd: o.cwd, env: o.env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    const add = (b: Buffer) => { if (output.length < 100_000) output += b.toString("utf8"); };
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    child.on("error", (e) => resolve({ code: 1, output: e.message }));
    child.on("close", (code) => resolve({ code, output }));
  });

// git's environment for one command with the token: no user or system settings, no prompts, only HTTPS, and the token
// as a header that is in no file and no argument (other processes on the worker cannot read it from the command line).
export function tokenEnv(token: string): NodeJS.ProcessEnv {
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  return {
    ...safeGitEnv({ PATH: process.env.PATH ?? "/usr/bin:/bin" }),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "3",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
    GIT_CONFIG_KEY_1: "protocol.allow",
    GIT_CONFIG_VALUE_1: "never",
    GIT_CONFIG_KEY_2: "protocol.https.allow",
    GIT_CONFIG_VALUE_2: "always",
  };
}

// The worker's clone of the run's repository (read only), into `target` (an empty folder in the run's folder).
export async function cloneRepo(token: string, repoUrl: string, target: string, git: GitRun = gitCli): Promise<{ ok: boolean; output: string }> {
  const repo = repoOf(repoUrl);
  if (!repo) return { ok: false, output: "Not a GitHub repository address." };
  const r = await git([...SAFE_GIT_ARGS, "clone", "--depth", "50", "--no-recurse-submodules", "--", `https://github.com/${repo.owner}/${repo.name}.git`, target], { cwd: path.dirname(target), env: tokenEnv(token) });
  return { ok: r.code === 0, output: r.output.split(token).join("***") };
}

// The run's work pushed to a branch of its own, after the person approved it. The address is Orqestra's, never the
// repository's remote settings; the repository's own settings are checked first.
export async function pushRunBranch(token: string, repoUrl: string, folder: string, runId: string, git: GitRun = gitCli): Promise<{ ok: boolean; output: string; branch: string }> {
  const repo = repoOf(repoUrl);
  const branch = `orqestra/${runId}`;
  if (!repo || !RUN.test(runId)) return { ok: false, output: "Invalid repository or run.", branch };
  const env = tokenEnv(token);
  const problem = gitSettingsProblemSync(folder, env);
  if (problem) return { ok: false, output: problem, branch };
  const r = await git(safeGitCommand(["push", "--no-verify", "--", `https://github.com/${repo.owner}/${repo.name}.git`, `HEAD:refs/heads/${branch}`]), { cwd: folder, env });
  return { ok: r.code === 0, output: r.output.split(token).join("***"), branch };
}
