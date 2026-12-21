import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { realGitRun, repoOfRemote, type GitRun } from "../github/broker.js";
import { ghEnv } from "../github/github.js";
import { GitHubTransport, shareBranch } from "./github-transport";

// Where a Share starts from, and what it leaves alone in the person's repository. Real local git repositories; no network, no real GitHub.
let dir: string;
let bare: string;
let a: string;
const ident = { GIT_AUTHOR_NAME: "Sara", GIT_AUTHOR_EMAIL: "s@example.com", GIT_COMMITTER_NAME: "Sara", GIT_COMMITTER_EMAIL: "s@example.com" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...ident } }).trim();
const put = (root: string, rel: string, content: string) => { const f = path.join(root, ...rel.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content); };
const ID = "11111111-aaaa-4aaa-8aaa-111111111111";
const BRANCH = shareBranch("characters", "Sara", ID)!;

beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-share-base-")));
  bare = path.join(dir, "remote.git");
  a = path.join(dir, "computer-a");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  fs.mkdirSync(a);
  git(a, "init", "-q", "-b", "main");
  put(a, "characters/hero.txt", "hero v1\n");
  put(a, "characters/villain.txt", "villain v1\n");
  git(a, "add", ".");
  git(a, "commit", "-q", "-m", "start");
  git(a, "remote", "add", "origin", bare);
  git(a, "push", "-q", "origin", "main");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const real = realGitRun(() => ({ ...ghEnv(process.env), ...ident }));
const transport = (root: string, g: GitRun = real, userId = ID, name = "Sara") => new GitHubTransport({
  git: g, link: { owner: "acme", name: "maps", path: root }, areaKey: "characters", sharer: name, sharerId: userId, worktrees: path.join(dir, "trees"), level: () => 1,
  remoteRepo: (u) => (u.trim() === bare ? "acme/maps" : repoOfRemote(u)), transports: ["file"],
});
const share = async (t: GitHubTransport) => t.send(await t.plan(["characters/"]));
const clone = (name: string) => { const root = path.join(dir, name); git(dir, "clone", "-q", bare, root); return root; };

describe("the same person on another computer, or after a reinstall", () => {
  it("starts from the branch GitHub already has, in a private ref, and moves forward instead of being refused", async () => {
    put(a, "characters/hero.txt", "hero v2\n");
    const first = await share(transport(a));
    expect(first.failed).toBeUndefined();
    // A second computer: a fresh clone with no share branch of its own. Same person, so the same branch.
    const b = clone("computer-b");
    // Their folder here has the hero as it was shared (what Share compares is the person's folder with the branch), and a new villain.
    put(b, "characters/hero.txt", "hero v2\n");
    put(b, "characters/villain.txt", "villain v2\n");
    const before = { head: git(b, "rev-parse", "HEAD") };
    const tb = transport(b);
    const plan = await tb.plan(["characters/"]);
    // Compared with what GitHub's share branch holds: hero v2 is already there, so only the villain is new.
    expect(plan.toSend.map((f) => f.path)).toEqual(["characters/villain.txt"]);
    const out = await tb.send(plan);
    expect(out.failed).toBeUndefined();
    expect(out.sent).toEqual(["characters/villain.txt"]);
    expect(git(bare, "rev-list", "--count", BRANCH)).toBe("3");
    expect(git(bare, "merge-base", "--is-ancestor", first.commit!, BRANCH) || "ok").toBe("ok");
    expect(git(bare, "show", `${BRANCH}:characters/hero.txt`)).toBe("hero v2");
    // The fetched tip is in a private ref; the person's own branches, HEAD and files are as they were.
    expect(git(b, "rev-parse", `refs/orqestra/share/characters/${BRANCH.split("/").pop()}`)).toBe(first.commit);
    expect(git(b, "branch", "--list").replace(/[* ]/g, "").split("\n").sort()).toEqual([BRANCH, "main"].sort());
    expect({ head: git(b, "rev-parse", "HEAD") }).toEqual(before);
    expect(git(b, "status", "--porcelain").split("\n").map((l) => l.trim()).sort()).toEqual(["M characters/hero.txt", "M characters/villain.txt"]);
    // Computer A is now behind GitHub: its next Share also continues from GitHub's tip, not a refused push.
    put(a, "characters/hero.txt", "hero v3\n");
    const again = await share(transport(a));
    expect(again.failed).toBeUndefined();
    expect(git(bare, "rev-list", "--count", BRANCH)).toBe("4");
    // What is shared is what is in the person's folder on the computer that presses Share: A still has the old villain, so that is what A shares.
    expect(git(bare, "show", `${BRANCH}:characters/hero.txt`)).toBe("hero v3");
    expect(git(bare, "show", `${BRANCH}:characters/villain.txt`)).toBe("villain v1");
  });

  it("is not fooled by another person with a similar name: their branch is their own, and a push is never forced", async () => {
    put(a, "characters/hero.txt", "hero v2\n");
    await share(transport(a));
    const b = clone("computer-b");
    put(b, "characters/hero.txt", "hero by Åsa\n");
    const other = transport(b, real, "22222222-bbbb-4bbb-8bbb-222222222222", "Åsa");
    const asa = await share(other);
    expect(asa.failed).toBeUndefined();
    expect(asa.ref).not.toBe(BRANCH);
    expect(git(bare, "show", `${BRANCH}:characters/hero.txt`)).toBe("hero v2");
    expect(git(bare, "show", `${asa.ref}:characters/hero.txt`)).toBe("hero by Åsa");
  });

  it("still plans when GitHub cannot be reached, from what this computer has", async () => {
    put(a, "characters/hero.txt", "hero v2\n");
    const calls: string[][] = [];
    const offline: GitRun = (args, o) => { calls.push(args); return args.includes("ls-remote") ? Promise.resolve({ code: 128, stdout: "", stderr: "Could not resolve host: github.com", error: null }) : real(args, o); };
    const plan = await transport(a, offline).plan(["characters/"]);
    expect(plan.blocked).toBeNull();
    expect(plan.toSend.map((f) => f.path)).toEqual(["characters/hero.txt"]);
    // Looking up the remote tip is read-only and never touches a ref.
    expect(calls.filter((c) => c.includes("ls-remote")).every((c) => c.at(-1) === `refs/heads/${BRANCH}`)).toBe(true);
  });
});

describe("what Share leaves alone in the person's repository", () => {
  it("removes only its own stale work trees, never someone else's worktree whose folder is missing", async () => {
    put(a, "characters/hero.txt", "hero v2\n");
    // The person's own worktree on a drive that is not plugged in: its folder is gone, its record must stay.
    const away = path.join(dir, "unplugged");
    git(a, "worktree", "add", "-q", "--detach", away);
    fs.rmSync(away, { recursive: true, force: true });
    // An earlier Share's leftovers (old), and a Share that may still be running (new).
    const trees = path.join(dir, "trees");
    const stale = path.join(trees, "share-characters-deadbeef");
    const fresh = path.join(trees, "share-characters-cafe0001");
    fs.mkdirSync(trees, { recursive: true });
    git(a, "worktree", "add", "-q", "--detach", stale);
    git(a, "worktree", "add", "-q", "--detach", fresh);
    const old = new Date(Date.now() - 2 * 60 * 60_000);
    fs.utimesSync(stale, old, old);
    const out = await share(transport(a));
    expect(out.failed).toBeUndefined();
    const listed = git(a, "worktree", "list", "--porcelain").replace(/\\/g, "/");
    expect(listed).toContain(away.replace(/\\/g, "/"));
    expect(fs.readdirSync(path.join(a, ".git", "worktrees")).some((n) => n === "unplugged")).toBe(true);
    expect(listed).not.toContain("share-characters-deadbeef");
    expect(fs.existsSync(stale)).toBe(false);
    expect(listed).toContain("share-characters-cafe0001");
    expect(fs.existsSync(fresh)).toBe(true);
  });
});

describe("a Share starts from GitHub's default branch, not from the person's HEAD", () => {
  it("shares the area's files from commits that were never pushed, without publishing those commits or anything outside the area", async () => {
    // Two commits that exist only here: one in the area (the work to share), one outside it (never to be shared).
    put(a, "characters/hero.txt", "hero v2\n");
    git(a, "commit", "-qam", "hero v2, local only");
    put(a, "world/secret-plan.txt", "not for the team\n");
    git(a, "add", ".");
    git(a, "commit", "-qm", "world, local only");
    const localTip = git(a, "rev-parse", "HEAD");
    const t = transport(a);
    const plan = await t.plan(["characters/"]);
    expect(plan.blocked).toBeNull();
    expect(plan.toSend.map((f) => f.path)).toEqual(["characters/hero.txt"]);
    expect(plan.warnings).toEqual(["1 commit you have not pushed changes this area. Their files are shared as they are in your folder; the commits themselves stay here."]);
    const out = await t.send(plan);
    expect(out.failed).toBeUndefined();
    // GitHub got one commit on top of its own default branch: the area's file. The local commits and the other area never left this computer.
    expect(git(bare, "rev-list", "--count", `main..${BRANCH}`)).toBe("1");
    expect(git(bare, "show", `${BRANCH}:characters/hero.txt`)).toBe("hero v2");
    expect(git(bare, "ls-tree", "-r", "--name-only", BRANCH)).not.toContain("secret-plan");
    expect(() => git(bare, "cat-file", "-e", localTip)).toThrow();
    expect(git(a, "rev-parse", "HEAD")).toBe(localTip);
    // The next plan is measured against the share branch: nothing new to send.
    expect((await t.plan(["characters/"])).toSend).toEqual([]);
  });

  it("uses origin/HEAD when it names another branch, takes a file deleted here as a removal, and says so in words when no default branch is known", async () => {
    git(a, "branch", "develop");
    put(a, "characters/extra.txt", "extra\n");
    git(a, "add", ".");
    git(a, "commit", "-qm", "extra on develop");
    git(a, "push", "-q", "origin", "main:develop");
    git(a, "reset", "-q", "--hard", "HEAD~1");
    git(a, "remote", "set-head", "origin", "develop");
    expect(git(a, "symbolic-ref", "refs/remotes/origin/HEAD")).toBe("refs/remotes/origin/develop");
    const t = transport(a);
    // develop has extra.txt; the working folder does not: it is a removal on the share branch.
    const plan = await t.plan(["characters/"]);
    expect(plan.toRemove).toEqual(["characters/extra.txt"]);
    git(a, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
    for (const n of ["main", "develop"]) git(a, "update-ref", "-d", `refs/remotes/origin/${n}`);
    expect((await transport(a).plan(["characters/"])).blocked).toMatch(/default branch is not known/);
  });
});
