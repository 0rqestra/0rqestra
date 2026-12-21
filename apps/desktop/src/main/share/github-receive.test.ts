import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { realGitRun, repoOfRemote, type GitRun } from "../github/broker.js";
import { ghEnv } from "../github/github.js";
import { AppliedState, applyIncoming, previewIncoming } from "./apply-incoming";
import { GitHubTransport, ShareFetchError, realGitBlob, shareBranch, type GitHubShareDeps } from "./github-transport";
import { SHARE_LIMITS } from "./transport";

// Receiving a GitHub share (G2): a sharer's computer pushes the share branch to a bare repository, a teammate's clone fetches it and brings the area's files
// in through the shared apply step. Real git on disk; no network, no model, no real GitHub.
let dir: string;
let bare: string;
let sara: string;
let per: string;
const ident = { GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...ident } }).trim();
const put = (root: string, rel: string, content: string | Buffer) => { const f = path.join(root, ...rel.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content); };
const read = (root: string, rel: string) => fs.readFileSync(path.join(root, ...rel.split("/")));
// Each person has a branch of their own (their name and a short id from their user id).
const IDS: Record<string, string> = { Sara: "11111111-aaaa-4aaa-8aaa-111111111111", Per: "22222222-bbbb-4bbb-8bbb-222222222222" };
const REF = shareBranch("characters", "Sara", IDS.Sara!)!;
const PRIVATE = `refs/orqestra/share/${REF.slice("0rqestra/share/".length)}`;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00, 0x80, 0x0d, 0x0a, 0xc3]);

beforeEach(async () => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-share-recv-")));
  bare = path.join(dir, "remote.git");
  sara = path.join(dir, "sara");
  per = path.join(dir, "per");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  fs.mkdirSync(sara);
  git(sara, "init", "-q", "-b", "main");
  put(sara, "README.md", "# Maps\n");
  put(sara, "characters/hero.txt", "hero v1\n");
  put(sara, "characters/villain.txt", "villain v1\n");
  put(sara, "world/map.txt", "map v1\n");
  git(sara, "add", ".");
  git(sara, "commit", "-q", "-m", "start");
  git(sara, "remote", "add", "origin", bare);
  git(sara, "push", "-q", "origin", "main");
  // The clone is explicit about line endings: a CI machine's global core.autocrlf (Windows runners have it on) must not decide what these tests see.
  git(dir, "clone", "-q", "-c", "core.autocrlf=false", bare, per);
  // Sara changes the area and shares it.
  put(sara, "characters/hero.txt", "hero v2\n");
  put(sara, "characters/Kartor åäö/Karta 1.png", PNG);
  const out = await transport(sara, "Sara").send(await transport(sara, "Sara").plan(["characters/"]));
  expect(out.failed).toBeUndefined();
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const remoteRepo = (u: string) => (u.trim() === bare ? "acme/maps" : repoOfRemote(u));
const real = realGitRun(() => ({ ...ghEnv(process.env), ...ident }));
function transport(root: string, who: string, over: Partial<GitHubShareDeps> = {}, g: GitRun = real) {
  return new GitHubTransport({ git: g, link: { owner: "acme", name: "maps", path: root }, areaKey: "characters", sharer: who, sharerId: IDS[who]!, worktrees: path.join(dir, `trees-${who}`), level: () => 1, remoteRepo, transports: ["file"], ...over });
}
const share = { paths: ["characters/"], ref: REF };
const applied = () => new AppliedState(path.join(dir, "share-applied.json"));

describe("fetching a share", () => {
  it("lists only what the share changed inside the area, fetches into a private ref and touches none of the person's own branches or files", async () => {
    put(per, "notes.txt", "my unsaved notes\n");
    const before = { head: git(per, "rev-parse", "HEAD"), branches: git(per, "branch", "--list"), status: git(per, "status", "--porcelain") };
    const set = await transport(per, "Per").incoming(share);
    expect(set.source).toBe("share-branch");
    expect(set.files.map((f) => f.path).sort()).toEqual(["characters/Kartor åäö/Karta 1.png", "characters/hero.txt"]);
    expect(await set.files.find((f) => f.path === "characters/hero.txt")!.theirs()).toEqual(Buffer.from("hero v2\n"));
    // Pictures come through byte for byte.
    expect(await set.files.find((f) => f.path.endsWith(".png"))!.theirs()).toEqual(PNG);
    expect(git(per, "rev-parse", PRIVATE)).toBe(git(bare, "rev-parse", REF));
    expect({ head: git(per, "rev-parse", "HEAD"), branches: git(per, "branch", "--list"), status: git(per, "status", "--porcelain") }).toEqual(before);
    expect(fs.existsSync(path.join(per, "characters", "hero.txt")) && read(per, "characters/hero.txt").toString()).toBe("hero v1\n");
  });

  it("brings the files in through the apply step: a changed file and a new one are written after the click, with no commit", async () => {
    const set = await transport(per, "Per").incoming(share);
    const preview = await previewIncoming(per, set, applied());
    expect(Object.fromEntries(preview.map((f) => [f.path, f.state]))).toEqual({ "characters/hero.txt": "changed", "characters/Kartor åäö/Karta 1.png": "new" });
    expect(read(per, "characters/hero.txt").toString()).toBe("hero v1\n");
    const head = git(per, "rev-parse", "HEAD");
    const choices = { "characters/hero.txt": "theirs", "characters/Kartor åäö/Karta 1.png": "theirs" } as const;
    const none = await applyIncoming({ folder: per, set, preview, choices: {}, applied: applied(), backupDir: path.join(dir, "backup") });
    expect(none.applied).toEqual([]);
    expect(read(per, "characters/hero.txt").toString()).toBe("hero v1\n");
    const r = await applyIncoming({ folder: per, set, preview, choices, applied: applied(), backupDir: path.join(dir, "backup") });
    expect(r.applied.sort()).toEqual(["characters/Kartor åäö/Karta 1.png", "characters/hero.txt"]);
    expect(read(per, "characters/hero.txt").toString()).toBe("hero v2\n");
    expect(read(per, "characters/Kartor åäö/Karta 1.png")).toEqual(PNG);
    expect(git(per, "rev-parse", "HEAD")).toBe(head);
  });

  it("never reverts the person's own newer work: a file the share did not change is not offered, and a locally edited one is a conflict that keeps theirs by default", async () => {
    // Per committed a change to villain.txt that Sara's share does not know about, and has an unsaved edit of hero.txt.
    put(per, "characters/villain.txt", "villain v2 (Per's commit)\n");
    git(per, "commit", "-qam", "villain v2");
    put(per, "characters/hero.txt", "hero, Per's own edit\n");
    const set = await transport(per, "Per").incoming(share);
    expect(set.files.map((f) => f.path)).not.toContain("characters/villain.txt");
    const preview = await previewIncoming(per, set, applied());
    expect(preview.find((f) => f.path === "characters/hero.txt")!.state).toBe("conflict");
    // Nothing is written without a choice, and Keep mine is the default the window starts from.
    const idle = await applyIncoming({ folder: per, set, preview, choices: {}, applied: applied(), backupDir: path.join(dir, "backup") });
    expect(idle.applied).toEqual([]);
    const kept = await applyIncoming({ folder: per, set, preview, choices: { "characters/hero.txt": "mine" }, applied: applied(), backupDir: path.join(dir, "backup") });
    expect(kept.keptMine).toEqual(["characters/hero.txt"]);
    expect(read(per, "characters/hero.txt").toString()).toBe("hero, Per's own edit\n");
    expect(read(per, "characters/villain.txt").toString()).toBe("villain v2 (Per's commit)\n");
    // Keep both writes the share's version next to it; the edit stays.
    const both = await applyIncoming({ folder: per, set, preview, choices: { "characters/hero.txt": "both" }, applied: applied(), backupDir: path.join(dir, "backup") });
    expect(both.keptBoth).toHaveLength(1);
    expect(read(per, "characters/hero.txt").toString()).toBe("hero, Per's own edit\n");
    expect(read(per, both.keptBoth[0]!.copy).toString()).toBe("hero v2\n");
  });
});

describe("what goes wrong", () => {
  it("says the share is gone when the branch was deleted on GitHub, and changes nothing", async () => {
    git(bare, "branch", "-D", REF);
    const before = git(per, "status", "--porcelain");
    const e = await transport(per, "Per").incoming(share).catch((x) => x as ShareFetchError);
    expect(e).toBeInstanceOf(ShareFetchError);
    expect(e).toMatchObject({ kind: "gone", message: expect.stringMatching(/no longer on GitHub\. Ask sara to share again/) });
    expect(git(per, "status", "--porcelain")).toBe(before);
  });

  it("is plain about being offline, signed out, or not able to see the repository, and changes nothing", async () => {
    const failing = (stderr: string): GitRun => (args, o) => args.includes("fetch") ? Promise.resolve({ code: 128, stdout: "", stderr, error: null }) : real(args, o);
    for (const [stderr, kind, text] of [
      ["fatal: unable to access 'https://github.com/acme/maps.git/': Could not resolve host: github.com", "offline", /Could not reach GitHub, so nothing was changed/],
      ["fatal: could not read Username for 'https://github.com': terminal prompts disabled", "auth", /Fetch once in a terminal to sign in/],
      ["remote: Repository not found.", "no_repo", /cannot find acme\/maps/],
    ] as const) {
      await expect(transport(per, "Per", {}, failing(stderr)).incoming(share)).rejects.toMatchObject({ kind, message: expect.stringMatching(text) });
    }
    expect(git(per, "status", "--porcelain")).toBe("");
  });

  it("says so when the sharer rewrote the branch on GitHub, keeps what was fetched before, and never forces the private ref", async () => {
    await transport(per, "Per").incoming(share);
    const before = git(per, "rev-parse", PRIVATE);
    // Sara's branch is replaced by one that does not contain the old tip.
    git(sara, "checkout", "-q", "--orphan", "rewritten");
    put(sara, "characters/hero.txt", "hero from nowhere\n");
    git(sara, "add", "characters/hero.txt");
    git(sara, "commit", "-qm", "rewritten");
    git(sara, "push", "-q", "--force", "origin", `rewritten:${REF}`);
    const e = await transport(per, "Per").incoming(share).catch((x) => x as ShareFetchError);
    expect(e).toMatchObject({ kind: "blocked", message: expect.stringMatching(/sara rewrote this share on GitHub.*Ask sara to share again/s) });
    expect((e as Error).message).not.toMatch(/[0-9a-f]{8}\b/);
    expect(git(per, "rev-parse", PRIVATE)).toBe(before);
  });

  it("is closed at level 0 and when signed out, and runs no git at all", async () => {
    const calls: string[][] = [];
    const spy: GitRun = (args, o) => { calls.push(args); return real(args, o); };
    await expect(transport(per, "Per", { level: () => 0 }, spy).incoming(share)).rejects.toMatchObject({ kind: "blocked", message: expect.stringMatching(/GitHub is off/) });
    await expect(transport(per, "Per", { signedIn: () => false }, spy).incoming(share)).rejects.toMatchObject({ kind: "blocked", message: "Sign in to GitHub first." });
    expect(calls).toEqual([]);
  });

  it("only ever fetches a share branch: any other name from the database is refused before git runs", async () => {
    const calls: string[][] = [];
    const spy: GitRun = (args, o) => { calls.push(args); return real(args, o); };
    for (const ref of ["main", "refs/heads/main", "0rqestra/share/../main/x", "orqestra/run-1/x", "", undefined]) {
      await expect(transport(per, "Per", {}, spy).incoming({ paths: ["characters/"], ...(ref === undefined ? {} : { ref }) })).rejects.toMatchObject({ kind: "blocked" });
    }
    expect(calls).toEqual([]);
  });

  it("fetches with one explicit refspec into the private namespace, and never pushes or forces anything on GitHub", async () => {
    const calls: string[][] = [];
    const spy: GitRun = (args, o) => { calls.push(args); return real(args, o); };
    await transport(per, "Per", {}, spy).incoming(share);
    const fetches = calls.filter((c) => c.includes("fetch"));
    expect(fetches).toHaveLength(1);
    expect(fetches[0]!.at(-1)).toBe(`refs/heads/${REF}:${PRIVATE}`);
    // No "+" anywhere: nothing is forced, not even into the private ref.
    expect(fetches[0]!.some((x) => x.startsWith("+"))).toBe(false);
    expect(calls.some((c) => c.includes("push") || c.includes("merge") || c.includes("checkout") || c.includes("reset") || c.includes("pull"))).toBe(false);
  });
});

// A Windows person with core.autocrlf=true: every text file in their folder has CRLF endings while git stores LF. A file they have not touched must never look
// like a conflict, and what is brought in must arrive with their own line endings, so their diff shows the real change and not the whole file.
describe("a folder with core.autocrlf=true", () => {
  const crlf = (root: string) => { git(root, "config", "core.autocrlf", "true"); fs.rmSync(path.join(root, "characters"), { recursive: true }); git(root, "checkout", "--", "characters"); };
  it("shows an untouched file as changed (not conflict), brings it in with CRLF, and a locally edited one stays a conflict", async () => {
    crlf(per);
    expect(read(per, "characters/hero.txt").toString()).toBe("hero v1\r\n");
    const set = await transport(per, "Per").incoming(share);
    const preview = await previewIncoming(per, set, applied());
    expect(Object.fromEntries(preview.map((f) => [f.path, f.state]))).toEqual({ "characters/hero.txt": "changed", "characters/Kartor åäö/Karta 1.png": "new" });
    const r = await applyIncoming({ folder: per, set, preview, choices: { "characters/hero.txt": "theirs", "characters/Kartor åäö/Karta 1.png": "theirs" }, applied: applied(), backupDir: path.join(dir, "backup") });
    expect(r.applied).toHaveLength(2);
    expect(read(per, "characters/hero.txt").toString()).toBe("hero v2\r\n");
    expect(read(per, "characters/Kartor åäö/Karta 1.png")).toEqual(PNG);
    // Git sees one line changed in the hero, not a file whose every line ending differs.
    expect(git(per, "diff", "--numstat", "--", "characters/hero.txt")).toBe("1\t1\tcharacters/hero.txt");
    // An edit of their own is still a conflict (their file is CRLF, their edit is not the committed text).
    put(per, "characters/villain.txt", "villain, my own edit\r\n");
    put(sara, "characters/villain.txt", "villain v2\n");
    expect((await transport(sara, "Sara").send(await transport(sara, "Sara").plan(["characters/"]))).failed).toBeUndefined();
    const again = await previewIncoming(per, await transport(per, "Per").incoming(share), applied());
    expect(again.find((f) => f.path === "characters/villain.txt")!.state).toBe("conflict");
  });

  it("writes a new text file with CRLF when git is set to, and leaves binary files alone", async () => {
    crlf(per);
    put(sara, "characters/notes.txt", "one\ntwo\n");
    await transport(sara, "Sara").send(await transport(sara, "Sara").plan(["characters/"]));
    const set = await transport(per, "Per").incoming(share);
    const preview = await previewIncoming(per, set, applied());
    await applyIncoming({ folder: per, set, preview, choices: { "characters/notes.txt": "theirs", "characters/Kartor åäö/Karta 1.png": "theirs" }, applied: applied(), backupDir: path.join(dir, "backup") });
    expect(read(per, "characters/notes.txt").toString()).toBe("one\r\ntwo\r\n");
    expect(read(per, "characters/Kartor åäö/Karta 1.png")).toEqual(PNG);
  });
});

describe("limits on what is brought in", () => {
  // A blob written straight into the sharer's repository (the sharing side never sends one this big), then put on the share branch by hand.
  const withBlob = (size: number) => { fs.writeFileSync(path.join(dir, "blob.bin"), Buffer.alloc(size, 7)); return git(sara, "hash-object", "-w", path.join(dir, "blob.bin")); };

  it("a blob over the size limit is stopped and refused, never delivered as a shorter file; one exactly at the limit comes whole", async () => {
    const read = realGitBlob(() => ({ ...ghEnv(process.env), ...ident }));
    const exact = await read(withBlob(SHARE_LIMITS.maxFile), sara);
    expect(exact.length).toBe(SHARE_LIMITS.maxFile);
    await expect(read(withBlob(SHARE_LIMITS.maxFile + 1), sara)).rejects.toMatchObject({ code: "too_large", message: expect.stringMatching(/25 MB/) });
    // End to end: the share branch holds a file one byte over the limit and a normal one; the window gets the normal one and a refusal for the big one.
    const big = withBlob(SHARE_LIMITS.maxFile + 1);
    git(sara, "update-index", "--add", "--cacheinfo", `100644,${big},characters/huge.bin`);
    git(sara, "update-index", "--add", "--cacheinfo", `100644,${withBlob(10)},characters/small.bin`);
    git(sara, "commit", "-qm", "two more files");
    git(sara, "push", "-q", "--force", "origin", `HEAD:${REF}`);
    const set = await transport(per, "Per").incoming(share);
    const preview = await previewIncoming(per, set, applied());
    expect(preview.find((f) => f.path === "characters/huge.bin")).toMatchObject({ state: "refused", why: expect.stringMatching(/Over 25 MB/) });
    expect(preview.find((f) => f.path === "characters/small.bin")?.state).toBe("new");
    await expect(set.files.find((f) => f.path === "characters/huge.bin")!.theirs()).rejects.toMatchObject({ code: "too_large" });
  });

  // Windows cannot make a folder called "maps *", so the case cannot occur there; everywhere else it can.
  it.skipIf(process.platform === "win32")("a folder name with a wildcard is a name, not a pattern, when the share is compared", async () => {
    put(sara, "maps */x.txt", "in the star folder\n");
    put(sara, "maps b/y.txt", "another folder, not this one\n");
    const t = transport(sara, "Sara");
    const out = await t.send(await t.plan(["maps */", "maps b/"]));
    expect(out.failed).toBeUndefined();
    expect(out.sent.sort()).toEqual(["maps */x.txt", "maps b/y.txt"]);
    const set = await transport(per, "Per").incoming({ paths: ["maps */"], ref: REF });
    expect(set.files.map((f) => f.path)).toEqual(["maps */x.txt"]);
  });

  it("says when the list is cut: nothing is dropped silently", async () => {
    git(sara, "checkout", "-q", "-b", "many");
    for (let i = 0; i < 205; i++) put(sara, `characters/many/f${String(i).padStart(3, "0")}.txt`, `file ${i}\n`);
    git(sara, "add", ".");
    git(sara, "commit", "-qm", "many files");
    git(sara, "push", "-q", "--force", "origin", `HEAD:${REF}`);
    const set = await transport(per, "Per").incoming(share);
    expect(set.files).toHaveLength(200);
    expect(set.omitted).toBeGreaterThanOrEqual(5);
    const preview = await previewIncoming(per, set, applied());
    const note = preview.at(-1)!;
    expect(note).toMatchObject({ state: "refused", path: `${set.omitted} more files`, why: expect.stringMatching(/Only the first 200 files are listed/) });
    // The ones that are listed can be brought in, and a second look lists the rest.
    // (The branch also carries Sara's changed hero and her picture from the shared setup, so not all of them are new.)
    expect(preview.filter((f) => f.state !== "refused")).toHaveLength(200);
  });
});
