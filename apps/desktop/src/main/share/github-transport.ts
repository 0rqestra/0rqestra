// The GitHub transport (docs/superpowers/specs/2026-12-20-share-github-design.md, G1): Share for a project that has no Cloud. The area's changed files go to a
// share branch, 0rqestra/share/<area>/<sharer>, and nowhere else: never main, never the person's current branch, never a pull request, never a force push.
// It is a button a person presses with their own git sign-in (the app never reads a token); no agent path reaches it (github-transport.test.ts checks that),
// and the broker's levels do not apply except that level 0 ("GitHub off") closes it. The work happens in a separate git worktree, so the person's branch and
// unsaved files are never touched. Receiving (fetch and apply) is G2.

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { checkRepoLink, EMPTY_HOOKS, linkInTheWay, refusedPath, repoOfRemote, secretsInContent, secretsInDiff, type AutonomyLevel, type GitRun, type RepoLink } from "../github/broker";
import { ghEnv } from "../github/github";
import { gitSettingsProblem, SAFE_GIT_ARGS, safeGitEnv } from "../git-safety";
import { liveWithheld } from "../live/live-filter";
import { pathsOverlap } from "../teams/reservations";
import { scanWorkspace } from "../workspace/sync-policy";
import { SHARE_LIMITS, type IncomingSet, type ShareOutcome, type SharePlan, type ShareTransport } from "./transport";

// A file over this size is shared, but the person is told it stays in the repository's history (decided 2026-12-20).
export const BIG_FILE = 5 * 1024 * 1024;

const AREA = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SHARE_BRANCH = /^0rqestra\/share\/[a-z0-9][a-z0-9-]{0,39}\/[a-z0-9][a-z0-9-]{0,39}$/;
const slug = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

// 0rqestra/share/<area>/<sharer>-<id>: the sharer's name for people to read, and eight characters of a hash of their user id so that two people whose names
// give the same text never share a branch (and the same person gets the same branch on every computer). ASCII only, 40 characters at most.
export function shareBranch(areaKey: string, sharer: string, userId: string): string | null {
  if (!AREA.test(areaKey) || !userId) return null;
  const id = crypto.createHash("sha256").update(userId).digest("hex").slice(0, 8);
  return `0rqestra/share/${areaKey}/${slug(sharer).slice(0, 31).replace(/-+$/, "") || "me"}-${id}`;
}
export const isShareBranch = (branch: string) => SHARE_BRANCH.test(branch);
// The sharer as people read them: the last part of a share branch without its id ("sara-1a2b3c4d" is "sara").
const sharerOf = (ref: string) => (ref.split("/").pop() ?? "").replace(/-[0-9a-f]{8}$/, "") || "them";

export interface GitHubShareDeps {
  git: GitRun;
  // The project's linked repository and its folder on this computer (null: not linked).
  link: RepoLink | null;
  areaKey: string;
  // The person's name (shown in the branch name) and their user id (makes the branch theirs alone).
  sharer: string;
  sharerId: string;
  // Where the share work trees live (the app's folder, never the person's checkout).
  worktrees: string;
  // The project's GitHub level: 0 ("GitHub off") closes Share. Share needs no more than that (not level 1 or 2).
  level: () => AutonomyLevel;
  // false: the person is not signed in to GitHub (Share is off with a line saying so).
  signedIn?: () => boolean;
  // null: the person may share; otherwise one line of why not (a viewer).
  unavailable?: string | null;
  remoteRepo?: (url: string) => string | null;
  // The git transports a push may use. The app: https and ssh. Tests add file.
  transports?: string[];
  // The exact bytes of a stored file (git cat-file blob). GitRun returns text, which would damage a picture, so receiving reads bytes here.
  readBlob?: (sha: string, cwd: string) => Promise<Buffer>;
}

// What the app knows about GitHub for one local project (wired in team-ipc.ts, where the broker's levels live): the linked repository's folder, the project's
// level (0 closes Share), whether the person is signed in (a cached answer, refreshed before Share is offered), and where Share keeps its own files.
export interface GithubShareContext {
  link: RepoLink | null;
  level: () => AutonomyLevel;
  signedIn: () => boolean;
  refresh: () => Promise<void>;
  git: GitRun;
  worktrees: string;
  stateDir: string;
}

// Why a share could not be fetched. "gone": the share branch is no longer on GitHub.
export class ShareFetchError extends Error {
  constructor(readonly kind: "rejected" | "auth" | "offline" | "no_repo" | "blocked" | "gone", message: string) { super(message); }
}

// The bytes of a blob, with the same safe git environment as every other git call (no hooks, no repository settings that run programs).
export function realGitBlob(env: () => NodeJS.ProcessEnv = () => ghEnv()): (sha: string, cwd: string) => Promise<Buffer> {
  return (sha, cwd) => new Promise((resolve, reject) => {
    if (!/^[0-9a-f]{40,64}$/.test(sha)) return reject(new Error("Not an object id."));
    const child = spawn("git", [...SAFE_GIT_ARGS, "cat-file", "blob", sha], { cwd, env: safeGitEnv(env()), stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const end = (fn: () => void) => { if (!done) { done = true; fn(); } };
    child.stdout.on("data", (c: Buffer) => {
      size += c.length;
      // Over the limit: stop reading and refuse the file. A shortened copy is never handed on as if it were the file.
      if (size > SHARE_LIMITS.maxFile) { child.kill("SIGKILL"); end(() => reject(tooLarge())); return; }
      chunks.push(c);
    });
    child.on("error", (e) => end(() => reject(e)));
    child.on("close", (code) => end(() => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`git could not read ${sha}`)))));
  });
}
// An error the apply step shows as "too large" (code "too_large") rather than "could not be read".
const tooLarge = () => Object.assign(new Error("Over 25 MB: files this large are never shared."), { code: "too_large" });

const blobSha = (data: Buffer) => crypto.createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex");
// The same bytes with Windows line endings read as LF, for a repository that stores LF (core.autocrlf).
const lf = (data: Buffer) => (data.includes(0) ? data : Buffer.from(data.toString("latin1").replace(/\r\n/g, "\n"), "latin1"));
// Line endings. A person whose git has core.autocrlf=true (the Windows default) has CRLF in every text file of their folder while git stores LF, so what
// is brought in must be compared with, and written as, their own endings; otherwise an untouched file looks edited (a false conflict).
const isText = (b: Buffer) => !b.includes(0);
const toCrlf = (b: Buffer) => (isText(b) ? Buffer.from(b.toString("latin1").replace(/\r?\n/g, "\r\n"), "latin1") : b);
const crlfStyle = (b: Buffer) => isText(b) && b.includes("\r\n") && !b.toString("latin1").replace(/\r\n/g, "").includes("\n");
const sha256 = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
const posix = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
const text = (r: { stdout: string; stderr: string; error: string | null }) => `${r.stderr}\n${r.error ?? ""}\n${r.stdout}`.trim();

export class GitHubTransport implements ShareTransport {
  readonly kind = "github" as const;
  // Files arrive only when someone presses Share and the other person fetches: the window says "arrives when shared".
  readonly receives = "manual" as const;
  readonly branch: string | null;

  constructor(private readonly d: GitHubShareDeps) {
    this.branch = shareBranch(d.areaKey, d.sharer, d.sharerId);
  }

  available(): { ok: true } | { ok: false; reason: string } {
    if (this.d.level() === 0) return { ok: false, reason: "GitHub is off for this project, so Share through GitHub is closed. Turn GitHub on in the project's settings." };
    if (this.d.unavailable) return { ok: false, reason: this.d.unavailable };
    if (!this.d.link) return { ok: false, reason: "This project is not linked to a GitHub repository on this computer." };
    if (this.d.signedIn && !this.d.signedIn()) return { ok: false, reason: "Sign in to GitHub first." };
    if (!this.branch) return { ok: false, reason: "This area's key cannot be used in a branch name." };
    return { ok: true };
  }

  // Every git call carries the app's safe arguments (hooks and the file-system monitor off) whatever runner was given: git worktree add runs post-checkout,
  // add may start core.fsmonitor, commit and push run their hooks, and agents can write into .git. The runner adds the rest (git's environment).
  private readonly git: GitRun = (args, o) => this.d.git([...SAFE_GIT_ARGS, ...args], o);
  private run(args: string[], cwd: string, timeoutMs = 120_000) { return this.git(args, { cwd, timeoutMs }); }

  // The repository's own git settings that could start a program or send somewhere else (git-safety.ts): Share does not run git in such a repository.
  private async settingsProblem(): Promise<string | null> {
    // A guarded runner refuses the settings read itself and says exactly which setting; that sentence is the one to show.
    let said = "";
    const problem = await gitSettingsProblem(async (args) => {
      const r = await this.d.git(args, { cwd: this.d.link!.path, timeoutMs: 20_000 });
      if (r.code !== 0 && /Orqestra does not run git/.test(r.stderr)) said = r.stderr.trim();
      return r;
    });
    return said || problem;
  }

  // Removes this feature's own leftovers: share work trees (share-<area>-<hex>) under the app's own folder that an earlier Share left behind (a crash, a closed
  // laptop), by explicit path. A tree younger than half an hour may belong to a Share still running and is left. Nothing else is pruned: a person's own
  // worktrees, even ones whose folder is on a drive that is not plugged in, keep their records.
  private async removeLeftovers(repo: string): Promise<void> {
    const root = path.resolve(this.d.worktrees);
    const ours = (p: string) => path.dirname(path.resolve(p)).toLowerCase() === root.toLowerCase() && /^share-[a-z0-9][a-z0-9-]*-[0-9a-f]{8}$/.test(path.basename(p));
    const listed = await this.run(["worktree", "list", "--porcelain"], repo, 30_000);
    const paths = listed.stdout.split(/\r?\n/).filter((l) => l.startsWith("worktree ")).map((l) => l.slice(9)).filter(ours);
    const stale = (p: string) => { try { return Date.now() - fs.statSync(p).mtimeMs > 30 * 60_000; } catch { return true; } };
    for (const p of paths) if (stale(p)) await this.run(["worktree", "remove", "--force", p], repo, 60_000);
    let names: string[] = [];
    try { names = fs.readdirSync(root); } catch { /* no folder yet */ }
    for (const n of names) { const p = path.join(root, n); if (ours(p) && stale(p)) fs.rmSync(p, { recursive: true, force: true }); }
  }

  // What the share branch holds now, and where a Share starts from: the tip GitHub has for it (this person's earlier Share, perhaps from another computer or
  // before a reinstall), else its own tip here, else the person's HEAD, but only when GitHub already has that commit (Share must not publish commits the
  // person has not pushed). The tip from GitHub is fetched into a private ref with a plain refspec (no "+"), never into one of the person's branches.
  // local: this computer's own share branch (null when there is none), which a failed Share puts back exactly as it was.
  private async base(): Promise<{ sha: string; local: string | null } | { blocked: string }> {
    const cwd = this.d.link!.path;
    const own = await this.run(["rev-parse", "--verify", "-q", `refs/heads/${this.branch}`], cwd, 15_000);
    const local = own.code === 0 && own.stdout.trim() ? own.stdout.trim() : null;
    const allow = (this.d.transports ?? ["https", "ssh"]).flatMap((t) => ["-c", `protocol.${t}.allow=always`]);
    const ls = await this.run(["-c", "protocol.allow=never", ...allow, "ls-remote", "origin", `refs/heads/${this.branch}`], cwd, 60_000);
    // Not reachable now (offline): the plan goes on with what is here, and the push says so in words if it still cannot be reached.
    const remote = ls.code === 0 ? /^([0-9a-f]{40,64})\t/.exec(ls.stdout.trim())?.[1] ?? null : null;
    if (remote && remote !== local) {
      const priv = `refs/orqestra/share/${this.branch!.slice("0rqestra/share/".length)}`;
      const f = await this.run(["-c", "protocol.allow=never", ...allow, "fetch", "--no-tags", "origin", `refs/heads/${this.branch}:${priv}`], cwd, 180_000);
      if (f.code !== 0) return { blocked: `Your share branch on GitHub could not be fetched (${text(f).slice(0, 160)}), so nothing was shared.` };
      const tip = (await this.run(["rev-parse", "--verify", "-q", priv], cwd, 15_000)).stdout.trim();
      // This computer's own branch is only moved forward to GitHub's; one that has commits GitHub lacks is left, and the push says so.
      const ahead = local ? (await this.run(["merge-base", "--is-ancestor", local, tip], cwd, 15_000)).code !== 0 : false;
      if (tip && !ahead) return { sha: tip, local };
    }
    if (local) return { sha: local, local };
    // A first Share starts from the tip of the default branch GitHub already has (origin/HEAD, else origin/main or origin/master), never from the person's
    // HEAD: only the area's files from the working folder go on top, so commits the person has not pushed are never published as commits and nothing has
    // to be pushed first. The files in those commits are shared as files, and the plan says how many commits there are.
    const sym = await this.run(["symbolic-ref", "-q", "refs/remotes/origin/HEAD"], cwd, 15_000);
    for (const name of [sym.code === 0 ? sym.stdout.trim() : "", "refs/remotes/origin/main", "refs/remotes/origin/master"].filter((n) => /^refs\/remotes\/origin\/[A-Za-z0-9._/-]+$/.test(n))) {
      const tip = await this.run(["rev-parse", "--verify", "-q", `${name}^{commit}`], cwd, 15_000);
      if (tip.code === 0 && tip.stdout.trim()) return { sha: tip.stdout.trim(), local: null };
    }
    return { blocked: "GitHub's default branch is not known on this computer yet. Run git fetch once in this project, then try again." };
  }

  // Looks at the area's files in the person's folder and at the share branch's tip. Copies and commits nothing.
  async plan(rawPaths: string[]): Promise<SharePlan> {
    const a = this.available();
    if (!a.ok) throw new Error(a.reason);
    const paths = rawPaths.map(posix).filter(Boolean);
    if (!paths.length) throw new Error("This area has no folders yet, so there is nothing to share.");
    const unsafe = await this.settingsProblem();
    if (unsafe) throw new Error(unsafe);
    const root = this.d.link!.path;
    const inArea = (rel: string) => paths.some((p) => pathsOverlap(rel, p));
    const out: SharePlan = { paths, toSend: [], toRemove: [], unchanged: 0, withheld: [], tooLarge: [], clashes: [], bytes: 0, blocked: null, warnings: [] };
    const base = await this.base();
    if ("blocked" in base) return { ...out, blocked: base.blocked };
    // Commits that exist only here and changed this area: their files are shared as files below, the commits themselves are not.
    const unpushed = await this.run(["--literal-pathspecs", "rev-list", "--count", "HEAD", "--not", "--remotes", "--", ...paths], root, 30_000);
    const n = unpushed.code === 0 ? Number(unpushed.stdout.trim()) || 0 : 0;
    if (n > 0) out.warnings!.push(`${n === 1 ? "1 commit you have not pushed changes" : `${n} commits you have not pushed changed`} this area. Their files are shared as they are in your folder; the commits themselves stay here.`);
    const tree = await this.run(["--literal-pathspecs", "ls-tree", "-r", "-z", base.sha, "--", ...paths], root);
    if (tree.code !== 0) return { ...out, blocked: `git could not read the share branch (${text(tree).slice(0, 200)}).` };
    const held = new Map<string, string>();
    for (const row of tree.stdout.split("\0").filter(Boolean)) { const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/s.exec(row); if (m) held.set(m[2]!, m[1]!); }
    const local = new Set<string>();
    for (const f of scanWorkspace(root).files.filter((x) => inArea(x.rel))) {
      local.add(f.rel);
      const why = this.verdict(f.rel, f.size, () => fs.readFileSync(path.join(root, ...f.rel.split("/"))));
      if (why.kind === "large") { out.tooLarge.push({ path: f.rel, size: f.size }); continue; }
      if (why.kind === "held") { out.withheld.push({ path: f.rel, why: why.why }); continue; }
      const sha = held.get(f.rel);
      if (sha && (sha === blobSha(why.data) || sha === blobSha(lf(why.data)))) { out.unchanged++; continue; }
      out.toSend.push({ path: f.rel, size: f.size });
      out.bytes += f.size;
      if (f.size > BIG_FILE) out.warnings!.push(`${f.rel} is ${mb(f.size)}. It stays in the repository's history even if the branch is deleted.`);
    }
    // A file the branch holds that is gone from the person's folder is removed from the branch (never one that is merely held back).
    for (const rel of held.keys()) if (!local.has(rel) && !fs.existsSync(path.join(root, ...rel.split("/")))) out.toRemove.push(rel);
    if (out.toSend.length > SHARE_LIMITS.maxFiles) out.blocked = `Too many files for one Share (${out.toSend.length}; the limit is ${SHARE_LIMITS.maxFiles}). Share a smaller part of the area.`;
    else if (out.bytes > SHARE_LIMITS.maxBytes) out.blocked = `Too much for one Share (${mb(out.bytes)}; the limit is ${mb(SHARE_LIMITS.maxBytes)}).`;
    return out;
  }

  // The strict filter, run on the bytes: sync rules were applied by the scan; here the live filter (names and key-like heads), the broker's refused paths
  // (workflows, archives, anything outside a plain path) and a read of every byte for known secret formats.
  private verdict(rel: string, size: number, read: () => Buffer): { kind: "ok"; data: Buffer } | { kind: "held"; why: SharePlan["withheld"][number]["why"] } | { kind: "large" } {
    if (size > SHARE_LIMITS.maxFile) return { kind: "large" };
    let data: Buffer;
    try { data = read(); } catch { return { kind: "held", why: "junk" }; }
    const byName = liveWithheld(rel, data.subarray(0, 8192));
    if (byName) return { kind: "held", why: byName };
    if (refusedPath(rel)) return { kind: "held", why: "app" };
    if (secretsInContent(rel, data).length) return { kind: "held", why: "has-key" };
    return { kind: "ok", data };
  }

  async send(plan: SharePlan): Promise<ShareOutcome> {
    const fail = (kind: NonNullable<ShareOutcome["failed"]>["kind"], message: string, withheld = plan.withheld): ShareOutcome => ({ sent: [], removed: [], unchanged: plan.unchanged, withheld, tooLarge: plan.tooLarge, clashes: [], pending: false, failed: { kind, message } });
    const a = this.available();
    if (!a.ok) return fail("blocked", a.reason);
    if (plan.blocked) return fail("blocked", plan.blocked);
    const link = this.d.link!;
    const branch = this.branch!;
    const unsafe = await this.settingsProblem();
    if (unsafe) return fail("blocked", `${unsafe} Nothing was shared.`);
    const problem = await checkRepoLink(this.git, this.d.remoteRepo ?? repoOfRemote, link);
    if (problem) return fail("no_repo", problem);
    const base = await this.base();
    if ("blocked" in base) return fail("blocked", base.blocked);
    const files = [...new Set([...plan.toSend.map((f) => f.path), ...plan.toRemove])];
    if (!files.length) return { sent: [], removed: [], unchanged: plan.unchanged, withheld: plan.withheld, tooLarge: plan.tooLarge, clashes: [], pending: false };

    const tree = path.join(this.d.worktrees, `share-${this.d.areaKey}-${crypto.randomBytes(4).toString("hex")}`);
    fs.mkdirSync(this.d.worktrees, { recursive: true });
    await this.removeLeftovers(link.path);
    // A new share branch starts at GitHub's tip (or HEAD); this computer's own one is used as it is, or moved forward to GitHub's tip when that is ahead of it.
    const add = base.local === null ? ["worktree", "add", "-b", branch, tree, base.sha] : base.local === base.sha ? ["worktree", "add", tree, branch] : ["worktree", "add", "-B", branch, tree, base.sha];
    const made = await this.run(add, link.path);
    if (made.code !== 0) return fail("blocked", `git could not make a separate work tree for the share (${text(made).slice(0, 200)}). Nothing was shared.`);
    let pushed = false;
    try {
      const real = fs.realpathSync(tree);
      const withheld = [...plan.withheld];
      const stage: string[] = [];
      for (const rel of files) {
        const src = path.join(link.path, ...rel.split("/"));
        const why = linkInTheWay(real, rel);
        if (why) return fail("blocked", `${why} Nothing was shared.`);
        if (!fs.existsSync(src)) { stage.push(rel); fs.rmSync(path.join(real, ...rel.split("/")), { force: true }); continue; }
        const st = fs.lstatSync(src);
        const v = !st.isFile() ? ({ kind: "held", why: "junk" } as const) : this.verdict(rel, st.size, () => fs.readFileSync(src));
        // A file that changed since the plan and is now held back is left out, never copied.
        if (v.kind !== "ok") { if (v.kind === "held") withheld.push({ path: rel, why: v.why }); continue; }
        fs.mkdirSync(path.dirname(path.join(real, ...rel.split("/"))), { recursive: true });
        fs.writeFileSync(path.join(real, ...rel.split("/")), v.data);
        stage.push(rel);
      }
      if (!stage.length) return { sent: [], removed: [], unchanged: plan.unchanged, withheld, tooLarge: plan.tooLarge, clashes: [], pending: false };
      // Literal pathspecs: a name with brackets or a leading colon is a file name, not a pattern.
      const add = await this.run(["--literal-pathspecs", "add", "-A", "--", ...stage], tree);
      if (add.code !== 0) return fail("blocked", `git could not stage the files (${text(add).slice(0, 200)}). Nothing was shared.`, withheld);
      const diff = await this.run(["diff", "--cached", "--text", "-U0", "--no-color", "--no-ext-diff", "--no-textconv"], tree);
      if (diff.code !== 0 || diff.error || diff.truncated) return fail("blocked", "The secret check could not read everything that would be shared, so nothing was shared.", withheld);
      const hits = secretsInDiff(diff.stdout);
      if (hits.length) return fail("blocked", `Not shared: ${hits.map((h) => `${h.file} contains what looks like ${h.kind}`).join("; ")}.`, withheld);
      const names = await this.run(["diff", "--cached", "--name-status", "-z"], tree);
      const parts = names.stdout.split("\0").filter(Boolean);
      const sent: string[] = [];
      const removed: string[] = [];
      for (let i = 0; i + 1 < parts.length; i += 2) (parts[i] === "D" ? removed : sent).push(parts[i + 1]!);
      if (sent.concat(removed).some((f) => !stage.includes(f))) return fail("blocked", "Something other than the area's files was staged, so nothing was shared.", withheld);
      const outcome = (extra: Partial<ShareOutcome> = {}): ShareOutcome => ({ sent, removed, unchanged: plan.unchanged + (stage.length - sent.length - removed.length), withheld, tooLarge: plan.tooLarge, clashes: [], pending: false, ...extra });
      if (!sent.length && !removed.length) return outcome({ sent: [] });
      const msg = `Share ${this.d.areaKey}: ${sent.length + removed.length} file${sent.length + removed.length === 1 ? "" : "s"}`;
      const c = await this.run(["-c", `core.hooksPath=${EMPTY_HOOKS}`, "commit", "-q", "--no-verify", "-m", msg], tree);
      if (c.code !== 0) return fail("blocked", `git did not commit (${text(c).slice(0, 200)}). Nothing was shared.`, withheld);
      const head = (await this.run(["rev-parse", "HEAD"], tree)).stdout.trim();
      // The destination is checked again right before the push: the folder's settings may have changed since the plan.
      const again = await checkRepoLink(this.git, this.d.remoteRepo ?? repoOfRemote, link, tree);
      if (again) return fail("no_repo", again, withheld);
      const allow = (this.d.transports ?? ["https", "ssh"]).flatMap((t) => ["-c", `protocol.${t}.allow=always`]);
      // One ref, spelled out, without "+" and without any force option: a branch that moved on GitHub is refused, not overwritten.
      const r = await this.run(["-c", "protocol.allow=never", ...allow, "-c", `core.hooksPath=${EMPTY_HOOKS}`, "push", "--no-verify", "--porcelain", "origin", `refs/heads/${branch}:refs/heads/${branch}`], tree, 180_000);
      if (r.code !== 0) { const f = this.failure(r, link, "push"); return fail(f.kind, f.message, withheld); }
      pushed = true;
      return outcome({ ref: branch, commit: head });
    } finally {
      await this.run(["worktree", "remove", "--force", tree], link.path, 60_000);
      fs.rmSync(tree, { recursive: true, force: true });
      // A share that did not reach GitHub leaves the local branch as it was, so the next plan still sees those files as not shared.
      if (!pushed) {
        if (base.local) await this.run(["update-ref", `refs/heads/${branch}`, base.local], link.path, 30_000);
        else await this.run(["branch", "-D", branch], link.path, 30_000);
      }
    }
  }

  // Receiving (G2): fetch the share branch into a private ref (an explicit refspec; the person's branches, work folder and index are never touched) and
  // list the files that share changed inside the area. Nothing is written to the person's folder here: the shared apply step shows the diff and asks.
  async incoming(share: { paths?: string[]; ref?: string; commit?: string }): Promise<IncomingSet> {
    const a = this.available();
    if (!a.ok) throw new ShareFetchError("blocked", a.reason);
    const link = this.d.link!;
    const ref = share.ref ?? "";
    // The ref comes from the team's database: only a share branch is ever fetched.
    if (!isShareBranch(ref)) throw new ShareFetchError("blocked", "This share names no share branch on GitHub, so there is nothing to fetch.");
    const unsafe = await this.settingsProblem();
    if (unsafe) throw new ShareFetchError("blocked", unsafe);
    const problem = await checkRepoLink(this.git, this.d.remoteRepo ?? repoOfRemote, link);
    if (problem) throw new ShareFetchError("no_repo", problem);
    const paths = (share.paths ?? []).map(posix).filter(Boolean);
    if (!paths.length) throw new ShareFetchError("blocked", "This area has no folders yet, so there is nothing to bring in.");
    const priv = `refs/orqestra/share/${ref.slice("0rqestra/share/".length)}`;
    const allow = (this.d.transports ?? ["https", "ssh"]).flatMap((t) => ["-c", `protocol.${t}.allow=always`]);
    // A plain refspec (no "+"): the private ref only ever moves forward. A branch its owner rewrote is refused and said so in words below.
    const f = await this.run(["-c", "protocol.allow=never", ...allow, "fetch", "--no-tags", "origin", `refs/heads/${ref}:${priv}`], link.path, 180_000);
    if (f.code !== 0) {
      const t = text(f);
      if (/couldn't find remote ref/i.test(t)) throw new ShareFetchError("gone", `This share is no longer on GitHub. Ask ${sharerOf(ref)} to share again. Nothing was changed.`);
      if (/rejected|non-fast-forward|would clobber|\(forced update\)/i.test(t) && !/\b40[13]\b|denied|authentication/i.test(t)) throw new ShareFetchError("blocked", `${sharerOf(ref)} rewrote this share on GitHub, so it cannot be compared with the one you fetched before. Ask ${sharerOf(ref)} to share again. Nothing was changed.`);
      const why = this.failure(f, link, "fetch");
      throw new ShareFetchError(why.kind, why.message);
    }
    const tip = (await this.run(["rev-parse", "--verify", "-q", priv], link.path, 15_000)).stdout.trim();
    if (!tip) throw new ShareFetchError("gone", `This share is no longer on GitHub. Ask ${sharerOf(ref)} to share again. Nothing was changed.`);
    // What the share changed: the files that differ between where it left the person's history and its tip.
    const from = (await this.run(["merge-base", tip, "HEAD"], link.path, 30_000)).stdout.trim();
    if (!from) throw new ShareFetchError("blocked", "This share has no history in common with your project, so it cannot be compared. Ask them to share again.");
    const changed = await this.run(["--literal-pathspecs", "diff", "--name-status", "-z", "--no-renames", "--diff-filter=AMT", from, tip, "--", ...paths], link.path, 60_000);
    if (changed.code !== 0) throw new ShareFetchError("blocked", `git could not compare the share (${text(changed).slice(0, 200)}).`);
    const names: string[] = [];
    const parts = changed.stdout.split("\0").filter(Boolean);
    for (let i = 0; i + 1 < parts.length; i += 2) names.push(parts[i + 1]!);
    const shaOf = async (rev: string, rels: string[]) => {
      const out = new Map<string, { sha: string; size: number }>();
      if (!rels.length) return out;
      const r = await this.run(["--literal-pathspecs", "ls-tree", "-l", "-z", rev, "--", ...rels], link.path, 60_000);
      for (const row of r.stdout.split("\0").filter(Boolean)) { const m = /^\d+ blob ([0-9a-f]+) +(\d+)\t(.+)$/s.exec(row); if (m) out.set(m[3]!, { sha: m[1]!, size: Number(m[2]) }); }
      return out;
    };
    const theirs = await shaOf(tip, names);
    const mine = await shaOf("HEAD", names);
    const read = this.d.readBlob ?? realGitBlob();
    const autocrlf = (await this.run(["config", "--get", "core.autocrlf"], link.path, 15_000)).stdout.trim().toLowerCase() === "true";
    const files: IncomingSet["files"] = [];
    const listed = names.slice(0, 200);
    for (const rel of listed) {
      const entry = theirs.get(rel);
      if (!entry) continue;
      const blob = entry.sha;
      const here = path.join(link.path, ...rel.split("/"));
      let local: Buffer | null = null;
      try { if (fs.statSync(here).size <= SHARE_LIMITS.maxFile) local = fs.readFileSync(here); } catch { /* not in the person's folder yet */ }
      // Their own line endings: the file as it is in their folder, or git's setting for a file they do not have yet.
      const crlf = local ? crlfStyle(local) : autocrlf;
      // base: this file as the person's own latest commit has it (as git wrote it into their folder), so a file they have edited since is a conflict, never overwritten.
      const had = mine.get(rel)?.sha;
      const bytes = had ? await read(had, link.path).catch(() => null) : null;
      let base: string | null = null;
      if (bytes) {
        const converted = sha256(toCrlf(bytes));
        base = local && sha256(local) === converted ? converted : sha256(bytes);
      }
      files.push({ path: rel, base, theirs: async () => { if (entry.size > SHARE_LIMITS.maxFile) throw tooLarge(); const b = await read(blob, link.path); return crlf ? toCrlf(b) : b; } });
    }
    // The list is cut at 200 files at a time, and the apply step says how many were left out.
    return { source: "share-branch", files, ...(names.length > listed.length ? { omitted: names.length - listed.length } : {}) };
  }

  private failure(r: { stdout: string; stderr: string; error: string | null }, link: RepoLink, action: "push" | "fetch"): { kind: NonNullable<ShareOutcome["failed"]>["kind"]; message: string } {
    const t = text(r);
    const repo = `${link.owner}/${link.name}`;
    if (/could not resolve host|network is unreachable|timed out|connection (refused|reset|timed)|unable to access|early eof/i.test(t) && !/\b40[13]\b|denied/i.test(t)) return { kind: "offline", message: `Could not reach GitHub, so nothing was ${action === "push" ? "shared" : "changed"}. Check the connection and try again.` };
    if (/authentication|permission denied|could not read username|terminal prompts disabled|\b40[13]\b/i.test(t)) return { kind: "auth", message: `GitHub did not accept your sign-in, or you cannot write to ${repo}. ${action === "push" ? "Push" : "Fetch"} once in a terminal to sign in, then try again. Nothing was ${action === "push" ? "shared" : "changed"}.` };
    if (/repository not found|does not appear to be a git repository/i.test(t)) return { kind: "no_repo", message: `GitHub cannot find ${repo}. Nothing was ${action === "push" ? "shared" : "changed"}.` };
    if (/rejected|non-fast-forward|fetch first|protected branch|declined|failed to push some refs/i.test(t)) return { kind: "rejected", message: `GitHub refused the share branch (it has newer commits, or a rule blocks branches named 0rqestra/*). Nothing was changed, and nothing is forced. ${t.split("\n").find((l) => /rejected|declined|protected/i.test(l))?.trim().slice(0, 160) ?? ""}`.trim() };
    return { kind: "rejected", message: `GitHub did not take the share: ${t.slice(0, 200)}` };
  }
}
