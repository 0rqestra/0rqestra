import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { realGitRun, repoOfRemote, type GitRun } from "../github/broker.js";
import { ghEnv } from "../github/github.js";
import { BIG_FILE, GitHubTransport, isShareBranch, shareBranch, type GitHubShareDeps } from "./github-transport";

// The same branch the transport builds for Sara (her user id makes it hers alone).
const SARA_ID = "11111111-aaaa-4aaa-8aaa-111111111111";
import { ShareService } from "./share-service";

// The GitHub transport against real git repositories on disk (no network, no model, nothing on GitHub). The checkout's origin names github.com/acme/maps;
// pushes go to a bare repository next to it, as GitHub would take them.
let dir: string;
let checkout: string;
let bare: string;
const ident = { GIT_AUTHOR_NAME: "Sara", GIT_AUTHOR_EMAIL: "s@example.com", GIT_COMMITTER_NAME: "Sara", GIT_COMMITTER_EMAIL: "s@example.com" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...ident } }).trim();
const put = (rel: string, content: string | Buffer) => { const f = path.join(checkout, ...rel.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content); };
const BRANCH = shareBranch("characters", "Sara", SARA_ID)!;

beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-share-gh-")));
  bare = path.join(dir, "remote.git");
  checkout = path.join(dir, "maps");
  execFileSync("git", ["init", "-q", "--bare", bare]);
  fs.mkdirSync(checkout);
  git(checkout, "init", "-q", "-b", "main");
  put("README.md", "# Maps\n");
  put("characters/hero.txt", "hero v1\n");
  put("world/map.txt", "map v1\n");
  git(checkout, "add", ".");
  git(checkout, "commit", "-q", "-m", "start");
  git(checkout, "remote", "add", "origin", "https://github.com/acme/maps.git");
  git(checkout, "remote", "set-url", "--push", "origin", bare);
  // GitHub has the person's latest commit (the push also records origin/main here).
  git(checkout, "push", "-q", bare, "main:main");
  git(checkout, "update-ref", "refs/remotes/origin/main", "HEAD");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const remoteRepo = (u: string) => (u.trim() === bare ? "acme/maps" : repoOfRemote(u));
const real = realGitRun(() => ({ ...ghEnv(process.env), ...ident }));
function transport(over: Partial<GitHubShareDeps> = {}, git: GitRun = real) {
  return new GitHubTransport({ git, link: { owner: "acme", name: "maps", path: checkout }, areaKey: "characters", sharer: "Sara", sharerId: SARA_ID, worktrees: path.join(dir, "trees"), level: () => 1, remoteRepo, transports: ["file", "https", "ssh"], ...over });
}
const remoteFiles = () => git(bare, "ls-tree", "-r", "--name-only", BRANCH).split("\n").filter(Boolean);

describe("branch names", () => {
  it("is 0rqestra/share/<area>/<name>-<id>, ASCII, inside the branch rule and the database's, and never main", () => {
    expect(BRANCH).toMatch(/^0rqestra\/share\/characters\/sara-[0-9a-f]{8}$/);
    expect(shareBranch("characters", "Åsa Öberg", SARA_ID)).toMatch(/^0rqestra\/share\/characters\/asa-oberg-[0-9a-f]{8}$/);
    expect(shareBranch("characters", "!!!", SARA_ID)).toMatch(/\/me-[0-9a-f]{8}$/);
    expect(shareBranch("../main", "Sara", SARA_ID)).toBeNull();
    expect(shareBranch("Bad Key", "Sara", SARA_ID)).toBeNull();
    expect(shareBranch("characters", "Sara", "")).toBeNull();
    // The longest names and area keys still fit, and every name passes the share-branch rule and the database check on a ref (^[A-Za-z0-9][A-Za-z0-9/_.-]{0,159}$).
    const long = shareBranch("a".repeat(40), "x".repeat(200), SARA_ID)!;
    expect(isShareBranch(long)).toBe(true);
    for (const b of [BRANCH, long, shareBranch("characters", "Åsa", SARA_ID)!]) { expect(isShareBranch(b)).toBe(true); expect(b).toMatch(/^[A-Za-z0-9][A-Za-z0-9/_.-]{0,159}$/); }
    for (const b of ["main", "orqestra/run/x", "0rqestra/share/a", "0rqestra/share/a/b/c", "0rqestra/share/../main/x"]) expect(isShareBranch(b)).toBe(false);
    // The same person gets the same branch on every computer; two people whose names give the same text never share one.
    expect(shareBranch("characters", "Sara", SARA_ID)).toBe(BRANCH);
    expect(shareBranch("characters", "Asa", "id-one")).not.toBe(shareBranch("characters", "Åsa", "id-two"));
    expect(shareBranch("characters", "Sara", "id-one")).not.toBe(shareBranch("characters", "Sara", "id-two"));
  });
});

describe("share to the branch", () => {
  it("pushes only the area's changed files, to the share branch, and leaves main, the current branch and unsaved files alone", async () => {
    put("characters/hero.txt", "hero v2\n");
    put("characters/Kartor åäö/Karta 1.txt", "spaces are fine\n");
    put("world/map.txt", "map v2 (another area, not shared)\n");
    put("notes.txt", "unsaved, unrelated\n");
    const t = transport();
    const plan = await t.plan(["characters/"]);
    expect(plan.toSend.map((f) => f.path).sort()).toEqual(["characters/Kartor åäö/Karta 1.txt", "characters/hero.txt"]);
    expect(plan.unchanged).toBe(0);
    expect(t.receives).toBe("manual");
    const out = await t.send(plan);
    expect(out.failed).toBeUndefined();
    expect(out).toMatchObject({ ref: BRANCH, removed: [] });
    expect(out.sent.sort()).toEqual(plan.toSend.map((f) => f.path).sort());
    expect(out.commit).toBe(git(bare, "rev-parse", BRANCH));
    expect(git(bare, "log", "-1", "--format=%s", BRANCH)).toBe("Share characters: 2 files");
    // The branch holds the area's new files; the other area is as it was at the person's last commit.
    expect(git(bare, "show", `${BRANCH}:characters/hero.txt`)).toBe("hero v2");
    expect(git(bare, "show", `${BRANCH}:world/map.txt`)).toBe("map v1");
    expect(remoteFiles()).not.toContain("notes.txt");
    // main on GitHub, the person's branch and their unsaved work are untouched; no work tree is left behind.
    expect(git(bare, "rev-parse", "main")).toBe(git(checkout, "rev-parse", "main"));
    expect(git(checkout, "branch", "--show-current")).toBe("main");
    expect(git(checkout, "-c", "core.quotepath=false", "status", "--porcelain").split("\n").map((l) => l.trim()).sort()).toEqual(["M characters/hero.txt", "M world/map.txt", "?? \"characters/Kartor åäö/\"", "?? notes.txt"].sort());
    expect(git(checkout, "worktree", "list")).not.toMatch(/trees/);
    expect(git(bare, "branch", "--list").replace(/[* ]/g, "").split("\n").sort()).toEqual([BRANCH, "main"]);
  });

  it("sends only what changed since the last share, and removes a file the person deleted", async () => {
    put("characters/hero.txt", "hero v2\n");
    put("characters/villain.txt", "villain\n");
    const t = transport();
    await t.send(await t.plan(["characters/"]));
    const again = await t.plan(["characters/"]);
    expect(again.toSend).toEqual([]);
    expect(again.unchanged).toBe(2);
    put("characters/villain.txt", "villain v2\n");
    fs.rmSync(path.join(checkout, "characters", "hero.txt"));
    const plan = await t.plan(["characters/"]);
    expect(plan.toSend.map((f) => f.path)).toEqual(["characters/villain.txt"]);
    expect(plan.toRemove).toEqual(["characters/hero.txt"]);
    const out = await t.send(plan);
    expect(out).toMatchObject({ sent: ["characters/villain.txt"], removed: ["characters/hero.txt"] });
    expect(remoteFiles()).not.toContain("characters/hero.txt");
    expect(git(bare, "rev-list", "--count", BRANCH)).toBe("3");
  });

  it("never puts a key, a .env file, a workflow, an archive or a file with a token in it on the branch", async () => {
    put("characters/ok.txt", "fine\n");
    put("characters/.env", "API=1\n");
    put("characters/server.pem", "-----BEGIN PRIVATE KEY-----\nabc\n");
    put("characters/id_rsa", "key\n");
    put("characters/notes.md", `token ghp_${"a".repeat(36)}\n`);
    put("characters/deploy.zip", Buffer.from("PK\u0003\u0004zip"));
    put(".github/workflows/ci.yml", "on: push\n");
    const t = transport();
    const plan = await t.plan(["characters/", ".github/"]);
    expect(plan.toSend.map((f) => f.path)).toEqual(["characters/ok.txt"]);
    // Keys, .env files and the like are already skipped by the sync rules; the rest are held back by the strict filter and listed.
    expect(plan.withheld.map((w) => w.path)).toEqual(expect.arrayContaining([".github/workflows/ci.yml", "characters/notes.md"]));
    const out = await t.send(plan);
    expect(out.sent).toEqual(["characters/ok.txt"]);
    // Not in the tree, and not anywhere in the branch's history either.
    expect(remoteFiles().filter((f) => f.startsWith("characters/"))).toEqual(["characters/hero.txt", "characters/ok.txt"]);
    expect(git(bare, "log", "-p", BRANCH)).not.toMatch(/ghp_|PRIVATE KEY|API=1/);
  });

  it("re-checks at send: a file that turned into a key after the plan is left out", async () => {
    put("characters/a.txt", "fine\n");
    const t = transport();
    const plan = await t.plan(["characters/"]);
    put("characters/a.txt", `now ghp_${"b".repeat(36)}\n`);
    const out = await t.send(plan);
    expect(out.sent).toEqual([]);
    expect(out.withheld.map((w) => w.path)).toContain("characters/a.txt");
    expect(() => git(bare, "rev-parse", BRANCH)).toThrow();
    expect(() => git(checkout, "rev-parse", BRANCH)).toThrow();
  });

  it("warns about a file over 5 MB (it stays in history) and refuses one over 25 MiB", async () => {
    put("characters/big.bin", Buffer.alloc(BIG_FILE + 10, 1));
    put("characters/huge.bin", Buffer.alloc(26 * 1024 * 1024, 2));
    const plan = await transport().plan(["characters/"]);
    expect(plan.toSend.map((f) => f.path)).toEqual(["characters/big.bin"]);
    expect(plan.warnings?.[0]).toMatch(/big\.bin.*stays in the repository's history/);
    expect(plan.tooLarge.map((f) => f.path)).toEqual(["characters/huge.bin"]);
  });
});

describe("what is refused, and how", () => {
  it("is closed at level 0, without sign-in, for a viewer, and without a linked folder; level 1 and 2 are not needed", async () => {
    expect(transport({ level: () => 0 }).available()).toMatchObject({ ok: false, reason: expect.stringMatching(/GitHub is off/) });
    expect(transport({ signedIn: () => false }).available()).toEqual({ ok: false, reason: "Sign in to GitHub first." });
    expect(transport({ unavailable: "Viewers cannot share." }).available()).toEqual({ ok: false, reason: "Viewers cannot share." });
    expect(transport({ link: null }).available().ok).toBe(false);
    expect(transport({ level: () => 1 }).available().ok).toBe(true);
    expect(transport({ level: () => 2 }).available().ok).toBe(true);
    await expect(transport({ level: () => 0 }).plan(["characters/"])).rejects.toThrow(/GitHub is off/);
    put("characters/a.txt", "x\n");
    const t = transport();
    const plan = await t.plan(["characters/"]);
    const off = await transport({ level: () => 0 }).send(plan);
    expect(off.failed?.kind).toBe("blocked");
    expect(() => git(bare, "rev-parse", BRANCH)).toThrow();
  });

  it("refuses a folder whose origin is another repository", async () => {
    put("characters/a.txt", "x\n");
    const plan = await transport().plan(["characters/"]);
    expect(plan.blocked).toBeNull();
    git(checkout, "remote", "set-url", "--push", "origin", "https://github.com/other/repo.git");
    const out = await transport().send({ ...plan, toSend: [{ path: "characters/a.txt", size: 2 }] });
    expect(out.failed).toMatchObject({ kind: "no_repo", message: expect.stringMatching(/other than acme\/maps|not acme\/maps/) });
  });

  it("a push GitHub refuses changes nothing and is never forced: the share stays unshared and the next plan still lists it", async () => {
    put("characters/a.txt", "mine\n");
    const t = transport();
    await t.send(await t.plan(["characters/"]));
    const first = git(bare, "rev-parse", BRANCH);
    // Somebody else (or the same person on another computer) moved the branch on GitHub.
    const other = path.join(dir, "other");
    git(dir, "clone", "-q", "-b", BRANCH, bare, other);
    fs.writeFileSync(path.join(other, "theirs.txt"), "theirs\n");
    git(other, "add", ".");
    git(other, "commit", "-q", "-m", "theirs");
    git(other, "push", "-q", "origin", BRANCH);
    const theirs = git(bare, "rev-parse", BRANCH);
    put("characters/a.txt", "mine v2\n");
    const calls: string[][] = [];
    const spy: GitRun = (args, o) => { calls.push(args); return real(args, o); };
    const t2 = transport({}, spy);
    const plan = await t2.plan(["characters/"]);
    const out = await t2.send(plan);
    expect(out.failed?.kind).toBe("rejected");
    expect(out.failed?.message).toMatch(/nothing is forced/);
    expect(out.sent).toEqual([]);
    expect(git(bare, "rev-parse", BRANCH)).toBe(theirs);
    expect(theirs).not.toBe(first);
    // The local branch went back to where it was, so the file is still "not shared".
    expect(git(checkout, "rev-parse", BRANCH)).toBe(first);
    expect((await t2.plan(["characters/"])).toSend.map((f) => f.path)).toEqual(["characters/a.txt"]);
    // No force in any form, and every push names exactly the share branch.
    const pushes = calls.filter((c) => c.includes("push"));
    expect(pushes.length).toBe(1);
    for (const c of pushes.flat()) expect(c).not.toMatch(/^(--force|-f|--force-with-lease|--mirror|--delete|\+.*)$/);
    expect(pushes[0]!.at(-1)).toBe(`refs/heads/${BRANCH}:refs/heads/${BRANCH}`);
  });

  it("says plainly when GitHub cannot be reached, will not sign the person in, or has no such repository", async () => {
    put("characters/a.txt", "x\n");
    const failing = (stderr: string): GitRun => (args, o) => args.includes("push") ? Promise.resolve({ code: 128, stdout: "", stderr, error: null }) : real(args, o);
    for (const [stderr, kind, text] of [
      ["fatal: unable to access 'https://github.com/acme/maps.git/': Could not resolve host: github.com", "offline", /Could not reach GitHub/],
      ["fatal: could not read Username for 'https://github.com': terminal prompts disabled", "auth", /Push once in a terminal to sign in/],
      ["remote: Permission denied to sara.\nfatal: unable to access: The requested URL returned error: 403", "auth", /sign-in/],
      ["remote: Repository not found.\nfatal: repository 'https://github.com/acme/maps.git/' not found", "no_repo", /cannot find acme\/maps/],
      ["! [remote rejected] x -> x (protected branch hook declined)", "rejected", /refused the share branch/],
      // A commit id can contain 401 or 403 by chance: that is not GitHub refusing the sign-in.
      ["To https://github.com/acme/maps.git\n ! [rejected]        e4013a9..7c403f1 -> x (non-fast-forward)", "rejected", /refused the share branch/],
      ["fatal: unable to access: The requested URL returned error: 401", "auth", /sign-in/],
    ] as const) {
      const t = transport({}, failing(stderr));
      const out = await t.send(await t.plan(["characters/"]));
      expect(out.failed).toMatchObject({ kind, message: expect.stringMatching(text) });
      expect(out.sent).toEqual([]);
      expect(() => git(bare, "rev-parse", BRANCH)).toThrow();
      expect(() => git(checkout, "rev-parse", BRANCH)).toThrow();
    }
    // Seven real git plans and sends: slow on a Windows runner, so more than the default 30 s.
  }, 90_000);

  it("is not wired to anything an agent can reach: only a person's Share button may import it", () => {
    const root = path.join(__dirname, "..");
    const importers: string[] = [];
    const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\./.test(e.name) && /from "[^"]*github-transport"/.test(fs.readFileSync(p, "utf8")) && !p.endsWith("github-transport.ts")) importers.push(path.relative(root, p).replace(/\\/g, "/")); } };
    walk(root);
    // Only the Share button's side of the app (the Teams service and its IPC, behind a person's click) imports it: never the agent code, the broker or the guard.
    expect(importers.sort()).toEqual(["teams/teams-ipc.ts", "teams/teams-service.ts"]);
    expect(importers.filter((f) => /^(team|github|capabilities|providers|tool-engine|sandbox)\//.test(f))).toEqual([]);
    expect(fs.readFileSync(path.join(root, "github", "agent-guard.ts"), "utf8")).not.toMatch(/github-transport|shareBranch/);
  });

  it("never deletes anything on GitHub: no delete push, no empty source in a refspec, no branch removal outside the person's own folder", async () => {
    put("characters/a.txt", "x\n");
    const calls: string[][] = [];
    const spy: GitRun = (args, o) => { calls.push(args); return real(args, o); };
    const t = transport({}, spy);
    await t.send(await t.plan(["characters/"]));
    fs.rmSync(path.join(checkout, "characters", "a.txt"));
    await t.send(await t.plan(["characters/"]));
    for (const c of calls.filter((x) => x.includes("push"))) {
      expect(c).not.toContain("--delete");
      expect(c.at(-1)).toMatch(/^refs\/heads\/0rqestra\/share\/[^:]+:refs\/heads\/0rqestra\/share\/[^:]+$/);
    }
    // A removed file leaves the branch's tree, but the branch itself stays on GitHub.
    expect(git(bare, "rev-parse", BRANCH)).toMatch(/^[0-9a-f]{40}$/);
    // The only branch the transport ever removes is the local one a failed first share created (nothing was published then).
    expect(calls.filter((c) => c[0] === "branch" && c.includes("-D"))).toEqual([]);
  });

  it("works through the Share service like Cloud: plan first, then send exactly that plan, then the announcement carries the branch and commit", async () => {
    put("characters/a.txt", "x\n");
    const told: unknown[] = [];
    const svc = new ShareService();
    const { id, plan, receives } = await svc.prepare(transport(), ["characters/"], { areaKey: "characters", announce: async (a) => { told.push(a); } });
    expect(receives).toBe("manual");
    expect(plan.toSend).toHaveLength(1);
    const out = await svc.send(id, "first try");
    expect(out.announced).toBe(true);
    expect(told[0]).toMatchObject({ transport: "github", ref: BRANCH, commit: git(bare, "rev-parse", BRANCH), files: ["characters/a.txt"], note: "first try" });
  });
});
