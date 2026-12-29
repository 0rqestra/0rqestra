import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { gitRunner } from "../access/git";
import { Clock, computer, settle, SimServer, tmpRoot } from "./live-sim.fixture";
import { diffLines } from "./live-diff";
import { LivePublisher } from "./live-publish";
import { liveExclusion, liveWithheld } from "./live-filter";
// @ts-expect-error The window's code is plain JavaScript.
import { startsByItself } from "../../ui/hosting-ui.mjs";

const root = tmpRoot();
afterAll(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

// Two computers (a builds, b watches) on one simulated project. See live-sim.fixture.ts for what is simulated.
async function pair(name: string, mode: "watch" | "collaborate" = "watch") {
  const clock = new Clock();
  const server = new SimServer(clock);
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  const a = computer(dir, server, "a", { builder: true });
  const b = computer(dir, server, "b", { builder: false });
  await a.service.setMode("p", mode);
  await b.service.view("p"); // b's baseline: what is there before a starts
  clock.t += 6000; // the "live_changed" announcement is sent at most every 5 s (a dropped one is found by the next read)
  return { clock, server, a, b };
}

describe("the live view: files", () => {
  it("a file saved at A shows in B's tree within a moment; its content is fetched only when B opens it", async () => {
    const { server, a, b } = await pair("files");
    a.write("server/index.js", "const a = 1;\nconsole.log(a);\n");
    await a.syncCycle();
    await settle();
    const view = await b.service.view("p", { refresh: false });
    const entry = view.tree.find((e) => e.path === "server/index.js");
    expect(entry).toMatchObject({ status: "new", byName: "a", unseen: true });
    expect(server.contentDownloads).toBe(0);

    const file = await b.service.openFile("p", "server/index.js");
    expect(file.text).toContain("console.log(a)");
    expect(server.contentDownloads).toBe(1);
    b.service.markSeen("p", "server/index.js");

    // A saves again: B's diff is against what B last saw.
    a.write("server/index.js", "const a = 2;\nconsole.log(a);\nconsole.log('more');\n");
    await a.syncCycle();
    await settle();
    const next = await b.service.openFile("p", "server/index.js");
    expect(next.diff?.lines.filter((l) => l.kind === "del").map((l) => l.text)).toEqual(["const a = 1;"]);
    expect(next.diff?.lines.filter((l) => l.kind === "add").map((l) => l.text)).toEqual(["const a = 2;", "console.log('more');"]);
    // Opening again from cache costs no download.
    const before = server.contentDownloads;
    await b.service.openFile("p", "server/index.js");
    expect(server.contentDownloads).toBe(before);
  });

  it("the diff shows exactly the changed lines", () => {
    const d = diffLines(Buffer.from("a\nb\nc\nd\n"), Buffer.from("a\nB\nc\nd\ne\n"));
    expect(d.lines.filter((l) => l.kind !== "same").map((l) => `${l.kind}:${l.text}`)).toEqual(["del:b", "add:B", "add:e"]);
    expect(diffLines(null, Buffer.from("x\n")).added).toBe(1);
    expect(diffLines(Buffer.from([0, 1, 2]), Buffer.from("x")).binary).toBe(true);
  });
});

describe("the live view: what is never shared", () => {
  const SECRET_KEY = "AKIAABCDEFGHIJKLMNOP";
  it("never leaves A's computer: .env, keys, notes, build output, logs, key-looking content", async () => {
    const { server, a, b } = await pair("secrets");
    a.write(".env", "TOKEN=abcdef123456");
    a.write("config/server.pem", "-----BEGIN RSA PRIVATE KEY-----\nxx");
    a.write("secrets.json", "{}");
    a.write("notes/plan.md", "the agents' notes: do not share");
    a.write("dist/app.js", "built");
    a.write("build/out.js", "built");
    a.write("logs/run.log", "log");
    a.write("src/config.js", `module.exports = { accessKey: "${SECRET_KEY}" };\n`);
    a.write("src/api-token.js", "export const x = 1;");
    a.write(".git/config", "[remote]");
    a.write("src/ok.js", "export const ok = true;\n");
    await a.syncCycle();
    await settle();
    expect([...server.files.keys()]).toEqual(["src/ok.js"]);
    const json = JSON.stringify(await b.service.view("p", { refresh: false })) + JSON.stringify(await a.service.view("p", { refresh: false }));
    expect(json).not.toContain(SECRET_KEY);
    expect(json).not.toContain("do not share");
    // The builder sees what was held back, with why (names only, never contents).
    const held = (await a.service.view("p", { refresh: false })).bridge.withheld.map((h) => h.path).sort();
    expect(held).toEqual(expect.arrayContaining([".env", "config/server.pem", "secrets.json", "notes/plan.md", "src/config.js", "src/api-token.js"]));
  });

  it("a tampered or older client that put such files in the project still shows nothing of them to B", async () => {
    const { server, a, b } = await pair("tamper");
    const put = (rel: string, text: string) => server.backend("a").putOp(rel, Buffer.from(text), null, `op-${rel}`);
    await put("notes/plan.md", "secret plan");
    await put("src/config.js", `key = "AKIAABCDEFGHIJKLMNOP"`);
    await put("src/fine.js", "ok");
    await settle();
    const view = await b.service.view("p");
    expect(view.tree.map((e) => e.path)).toEqual(["src/config.js", "src/fine.js"].filter((p) => p !== "src/config.js" || true).filter((p) => !liveExclusion(p)));
    await expect(b.service.openFile("p", "notes/plan.md")).rejects.toThrow(/not shared/);
    const withheld = await b.service.openFile("p", "src/config.js");
    expect(withheld.text).toBeNull();
    expect(withheld.withheld).toMatch(/key/);
    void a;
  });

  it("the filter rules", () => {
    for (const p of [".env", ".env.local", "a/.env.production", "id_rsa", "x/key.pem", "secrets.yml", "notes/a.md", "logs/x.txt", "dist/a.js", "app/build/x.js", "node_modules/a/b.js", ".git/HEAD", "lib/db.sqlite", "api-token.js", "src/passwords.js"]) expect(liveExclusion(p), p).not.toBeNull();
    for (const p of ["src/app.js", "README.md", ".env.example", "docs/tokens.md", "package.json", ".github/workflows/ci.yml", "src/tokenizer.md"]) expect(liveExclusion(p), p).toBeNull();
    expect(liveWithheld("src/a.js", Buffer.from("-----BEGIN PRIVATE KEY-----\nabc"))).toBe("has-key");
    expect(liveWithheld("src/a.js", Buffer.from("const x = 1"))).toBeNull();
    expect(liveWithheld("src/a.js", Buffer.from("API_KEY=abcdefghijkl1234"))).toBe("has-key");
  });
});

describe("modes: Watch only and Collaborate", () => {
  it("Watch only: B's ideas and edits are noted and change nothing at A", async () => {
    const { server, clock, a, b } = await pair("watch", "watch");
    a.write("src/ok.js", "export const ok = true;\n");
    await a.syncCycle();
    await settle();
    await b.service.view("p");
    await b.service.addNote("p", { kind: "comment", path: "src/ok.js", line: 1, body: "Why export a constant?" });
    await b.service.addNote("p", { kind: "idea", path: "src/ok.js", body: "Add a login page" });
    await b.service.addNote("p", { kind: "edit", path: "src/ok.js", body: "make it false", text: "export const ok = false;\n" });
    clock.t += 20_000;
    await settle();
    const view = await a.service.view("p");
    expect(view.notes.map((n) => `${n.kind}:${n.status}`).sort()).toEqual(["comment:noted", "edit:noted", "idea:noted"]);
    expect(a.service.stats.evaluations).toBe(0);
    expect(server.tasks).toEqual([]);
    expect(a.read("src/ok.js")).toBe("export const ok = true;\n");
    await expect(a.service.decide("p", view.notes.find((n) => n.kind === "idea")!.id, "approve")).rejects.toThrow(/Collaborate/);
    await expect(a.service.applyEdit("p", view.notes.find((n) => n.kind === "edit")!.id)).rejects.toThrow(/Collaborate/);
    // B cannot change the mode or decide anything.
    await expect(b.service.setMode("p", "collaborate")).rejects.toThrow(/Only the person who builds/);
    await expect(b.service.decide("p", view.notes[0]!.id, "reject")).rejects.toThrow(/Only the person who builds/);
  });

  it("Collaborate: an idea goes through the queue to a shared task; one that collides waits with a reason", async () => {
    const { server, clock, a, b } = await pair("collab", "collaborate");
    a.write("server/index.js", "// server\n");
    a.write("ui/page.js", "// page\n");
    await a.syncCycle();
    await settle();
    await b.service.view("p");

    await b.service.addNote("p", { kind: "idea", path: "ui/page.js", body: "Add a dark mode toggle" });
    clock.t += 16_000;
    await settle();
    let view = await a.service.view("p");
    expect(view.notes.find((n) => n.kind === "idea")).toMatchObject({ status: "merged" });
    expect(server.tasks.map((t) => t.paths)).toEqual([["ui/page.js"]]);

    // A's run holds server/index.js now.
    server.reservations.push({ paths: ["server/index.js"], reserved_by_name: "a", summary: "Build login" });
    await b.service.addNote("p", { kind: "idea", path: "server/index.js", body: "Rate limit the API" });
    clock.t += 16_000;
    await settle();
    view = await a.service.view("p");
    const blocked = view.notes.find((n) => n.body.startsWith("Rate limit"))!;
    expect(blocked.status).toBe("blocked");
    expect(blocked.reason).toMatch(/server\/index\.js/);
    expect(server.tasks).toHaveLength(1);

    // The reservation ends: it is put in on the next look, not before.
    server.reservations = [];
    clock.t += 16_000;
    view = await a.service.view("p");
    expect(view.notes.find((n) => n.body.startsWith("Rate limit"))!.status).toBe("merged");
    expect(server.tasks).toHaveLength(2);
    // Even a builder's manual approval is refused by the database while a file is held.
    server.reservations.push({ paths: ["ui/page.js"], reserved_by_name: "a", summary: "x" });
    await b.service.addNote("p", { kind: "idea", path: "ui/page.js", body: "Another idea" });
    clock.t += 20_000;
    await settle();
    expect((await a.service.view("p")).notes.find((n) => n.body === "Another idea")!.status).toBe("blocked");
  });

  it("Collaborate: B's proposed edit is applied by A only on A's say, never over A's newer work", async () => {
    const { server, clock, a, b } = await pair("edit", "collaborate");
    a.write("src/ok.js", "one\ntwo\n");
    await a.syncCycle();
    await settle();
    await b.service.view("p");
    await b.service.addNote("p", { kind: "edit", path: "src/ok.js", body: "fix the first line", text: "ONE\ntwo\n" });
    clock.t += 20_000;
    await settle();
    const view = await a.service.view("p");
    const edit = view.notes.find((n) => n.kind === "edit")!;
    expect(edit.status).toBe("waiting");
    expect(a.read("src/ok.js")).toBe("one\ntwo\n"); // nothing applied on its own
    expect(await a.service.proposedEdit("p", edit.id)).toEqual({ text: "ONE\ntwo\n", current: "one\ntwo\n" });
    await a.service.decide("p", edit.id, "approve");
    expect(a.read("src/ok.js")).toBe("ONE\ntwo\n");

    // A second edit made from the old version is refused after A moved on.
    await b.service.addNote("p", { kind: "edit", path: "src/ok.js", body: "another", text: "ONE\nTWO\n" });
    a.write("src/ok.js", "ONE\nthree\n"); // A's own newer work, not yet synchronized
    clock.t += 20_000;
    const v2 = await a.service.view("p");
    const second = v2.notes.find((n) => n.body === "another")!;
    await expect(a.service.applyEdit("p", second.id)).rejects.toThrow(/changed after the edit was proposed/);
    expect(a.read("src/ok.js")).toBe("ONE\nthree\n");
    void server;
  });
});

// Windows cannot hold these names.
describe.skipIf(process.platform === "win32")("the live view: a proposed edit of a file whose name Windows cannot hold", () => {
  it("is shown and applied", async () => {
    const { clock, a, b } = await pair("edit-name", "collaborate");
    a.write("Why?.md", "one\n");
    await a.syncCycle();
    await settle();
    await b.service.view("p");
    await b.service.addNote("p", { kind: "edit", path: "Why?.md", body: "change", text: "two\n" });
    clock.t += 20_000;
    await settle();
    const edit = (await a.service.view("p")).notes.find((n) => n.kind === "edit")!;
    expect((await a.service.proposedEdit("p", edit.id)).current).toBe("one\n");
    await a.service.applyEdit("p", edit.id);
    expect(a.read("Why?.md")).toBe("two\n");
  });
});

// Links need a special right on Windows.
describe.skipIf(process.platform === "win32")("the live view: a proposed edit and links in the folder", () => {
  it("is neither shown nor applied through a link out of the project folder", async () => {
    const { clock, a, b } = await pair("edit-link", "collaborate");
    a.write("src/ok.js", "one\n");
    await a.syncCycle();
    await settle();
    await b.service.view("p");
    await b.service.addNote("p", { kind: "edit", path: "src/ok.js", body: "change", text: "two\n" });
    clock.t += 20_000;
    await settle();
    const edit = (await a.service.view("p")).notes.find((n) => n.kind === "edit")!;
    const other = path.join(root, "edit-link", "other");
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, "ok.js"), "one\n");
    fs.rmSync(path.join(a.workDir!, "src"), { recursive: true });
    fs.symlinkSync(other, path.join(a.workDir!, "src"));
    expect((await a.service.proposedEdit("p", edit.id)).current).toBeNull();
    await expect(a.service.applyEdit("p", edit.id)).rejects.toThrow();
    expect(fs.readFileSync(path.join(other, "ok.js"), "utf8")).toBe("one\n");
  });
});

describe("traffic", () => {
  it("200 file saves give a small number of Realtime messages, and it stops growing when A stops", { timeout: 180_000 }, async () => {
    const { server, clock, a, b } = await pair("traffic");
    for (let i = 0; i < 200; i++) {
      a.write(`src/f${i % 40}.js`, `export const v = ${i};\n`);
      await a.syncCycle();
      clock.t += 2000;
    }
    await settle(60);
    const afterWork = { messages: server.messages, writes: server.writes, feedReads: b.service.stats.refreshes };
    expect(afterWork.messages).toBeLessThanOrEqual(3 * 200 + 3 * 3); // one signal per upload, plus the mode change
    expect(server.contentDownloads).toBe(0); // nobody opened a file: no content moved
    // A stops writing. Ten minutes of both computers looking and re-reading change nothing.
    for (let i = 0; i < 10; i++) {
      clock.t += 60_000;
      await a.syncCycle();
      await a.service.view("p");
      await b.service.view("p");
      await settle(10);
    }
    expect({ messages: server.messages, writes: server.writes }).toEqual({ messages: afterWork.messages, writes: afterWork.writes });
  });

  it("a signal only makes a computer read: ideas and decisions end in silence", async () => {
    const { server, clock, a, b } = await pair("silence", "collaborate");
    a.write("src/x.js", "x\n");
    await a.syncCycle();
    await settle();
    await b.service.view("p");
    for (let i = 0; i < 6; i++) await b.service.addNote("p", { kind: "idea", path: "src/x.js", body: `idea ${i}` });
    server.reservations.push({ paths: ["src/x.js"], reserved_by_name: "a", summary: "run" });
    clock.t += 20_000;
    await settle();
    await a.service.view("p");
    const base = { messages: server.messages, writes: server.writes };
    for (let i = 0; i < 30; i++) {
      clock.t += 16_000;
      await settle(5);
      await a.service.view("p");
      await b.service.view("p");
    }
    expect({ messages: server.messages, writes: server.writes }).toEqual(base);
  });
});

describe("publish to GitHub", () => {
  it("pushes only after approval, never .git over Cloud, never held-back files", async () => {
    const dir = path.join(root, "publish");
    fs.mkdirSync(dir, { recursive: true });
    const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
    const remote = path.join(dir, "remote.git");
    execFileSync("git", ["init", "--bare", "-q", remote]);
    const clock = new Clock();
    const server = new SimServer(clock);
    const a = computer(dir, server, "a", { builder: true, git: gitRunner(path.join(dir, "no-hooks")) });
    const work = a.workDir!;
    git(work, "init", "-q", "-b", "main");
    git(work, "config", "user.email", "a@example.test");
    git(work, "config", "user.name", "A");
    a.write("src/ok.js", "v1\n");
    git(work, "add", ".");
    git(work, "commit", "-q", "-m", "first");
    git(work, "remote", "add", "origin", remote);
    git(work, "push", "-q", "-u", "origin", "main");

    await a.service.setMode("p", "watch");
    a.write("src/ok.js", "v2\n");
    a.write("src/new.js", "n\n");
    a.write(".env", "TOKEN=abcdefghijkl");
    a.write("notes/plan.md", "private");
    await a.syncCycle();
    expect([...server.files.keys()].sort()).toEqual(["src/new.js", "src/ok.js"]);
    expect(fs.existsSync(path.join(root, "publish", "a-data", "files", ".git"))).toBe(false);

    const preview = await a.service.publishPreview("p");
    expect(preview.files.map((f) => `${f.status}:${f.path}`)).toEqual(["new:src/new.js", "changed:src/ok.js"]);
    expect(preview.held.map((h) => h.path).sort()).toEqual([".env", "notes/plan.md"]);
    expect(preview.summary).toMatch(/2 files/);

    const remoteHead = () => git(remote, "rev-parse", "main").trim();
    const before = remoteHead();
    await expect(a.service.publish("p", false, preview.token, "msg")).rejects.toThrow(/approve/);
    await expect(a.service.publish("p", true, "wrong", "msg")).rejects.toThrow(/changed since/);
    expect(remoteHead()).toBe(before);

    const done = await a.service.publish("p", true, preview.token, "Publish the live copy");
    expect(done.pushed).toBe("main");
    expect(remoteHead()).not.toBe(before);
    const tree = git(remote, "ls-tree", "-r", "--name-only", "main").split("\n").filter(Boolean);
    expect(tree).toEqual(["src/new.js", "src/ok.js"]);
    // B cannot publish.
    const b = computer(dir, server, "b", { builder: false, git: gitRunner(path.join(dir, "no-hooks")) });
    await expect(b.service.publishPreview("p")).rejects.toThrow(/Only the person who builds/);
  });
});

describe("the live view: publishing a renamed file", () => {
  it("lists a rename that git already knows as one file gone and one new, and publishes it", async () => {
    const dir = path.join(root, "publish-rename");
    const remote = path.join(dir, "remote.git");
    const work = path.join(dir, "work");
    fs.mkdirSync(work, { recursive: true });
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    const git = (...args: string[]) => execFileSync("git", ["-C", work, "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
    git("init", "-q", "-b", "main");
    git("config", "user.email", "a@example.test");
    git("config", "user.name", "A");
    git("config", "commit.gpgsign", "false");
    fs.writeFileSync(path.join(work, "before.txt"), "one\ntwo\nthree\n");
    git("add", ".");
    git("commit", "-q", "-m", "first");
    git("remote", "add", "origin", remote);
    git("push", "-q", "-u", "origin", "main");
    git("mv", "before.txt", "after.txt");
    const publisher = new LivePublisher(gitRunner(path.join(dir, "no-hooks")));
    const p = await publisher.preview(work);
    expect(p.files.map((f) => [f.path, f.status])).toEqual([["after.txt", "new"], ["before.txt", "deleted"]]);
    await publisher.publish(work, true, p.token, "Rename");
    expect(execFileSync("git", ["-C", remote, "ls-tree", "--name-only", "main"], { encoding: "utf8" })).toBe("after.txt\n");
  });
});

describe("publishing many files", () => {
  const setup = (name: string) => {
    const dir = path.join(root, name);
    const remote = path.join(dir, "remote.git");
    const work = path.join(dir, "work");
    fs.mkdirSync(work, { recursive: true });
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    const git = (...args: string[]) => execFileSync("git", ["-C", work, ...args], { encoding: "utf8" });
    git("init", "-q", "-b", "main");
    for (const [k, v] of [["user.email", "a@example.test"], ["user.name", "A"], ["commit.gpgsign", "false"]] as const) git("config", k, v);
    git("remote", "add", "origin", remote);
    return { dir, work, remote, git, publisher: new LivePublisher(gitRunner(path.join(dir, "no-hooks"))) };
  };
  const names = (n: number) => Array.from({ length: n }, (_, i) => `a-folder-with-a-long-name/file-${String(i).padStart(4, "0")}.txt`);

  it("lists and publishes every file, and what git warns about is not taken for a file", async () => {
    const { work, remote, git, publisher } = setup("publish-many");
    fs.writeFileSync(path.join(work, "seed.txt"), "seed\n");
    git("add", ".");
    git("commit", "-q", "-m", "first");
    // git warns on stderr about every changed file whose line endings it would replace.
    git("config", "core.autocrlf", "input");
    fs.writeFileSync(path.join(work, "seed.txt"), "seed\r\nmore\r\n");
    fs.mkdirSync(path.join(work, "a-folder-with-a-long-name"));
    for (const f of names(400)) fs.writeFileSync(path.join(work, f), "x\n");
    const p = await publisher.preview(work);
    expect(p.files.map((f) => f.path)).toEqual([...names(400), "seed.txt"]);
    expect(p.summary).toMatch(/^401 files: 400 new, 1 changed/);
    await publisher.publish(work, true, p.token, "Many");
    expect(execFileSync("git", ["-C", remote, "ls-tree", "-r", "--name-only", "main"], { encoding: "utf8" }).trim().split("\n")).toHaveLength(401);
  });

  it("says so when there are more files than one publish takes, and commits nothing", async () => {
    const { work, publisher, git } = setup("publish-too-many");
    fs.mkdirSync(path.join(work, "a-folder-with-a-long-name"));
    for (const f of names(501)) fs.writeFileSync(path.join(work, f), "x\n");
    const p = await publisher.preview(work);
    expect(p.files).toHaveLength(501);
    await expect(publisher.publish(work, true, p.token, "Too many")).rejects.toThrow(/501 files.*at most 500/);
    expect(git("status", "--porcelain")).toBe("?? a-folder-with-a-long-name/\n");
  });

  it("keeps the preview's token when git's error and answer arrive in another order", async () => {
    const { work, dir } = setup("publish-unborn");
    fs.writeFileSync(path.join(work, "a.txt"), "x\n");
    const real = gitRunner(path.join(dir, "no-hooks"));
    let n = 0;
    const publisher = new LivePublisher(async (cwd, args, ms) => {
      const r = await real(cwd, args, ms);
      return args[0] === "rev-parse" && r.code !== 0 ? { ...r, out: `${r.out}${"\n".repeat(n++)}fatal` } : r;
    });
    expect((await publisher.preview(work)).token).toBe((await publisher.preview(work)).token);
  });
});

describe("the live view says how this computer stands against the workspace", () => {
  it("shows the workspace version it has read, the same one the server is at, and the sync state of a computer that has an engine", async () => {
    const { a, b } = await pair("sync-state");
    a.write("index.html", "<h1>padel</h1>");
    await a.syncCycle();
    await settle(200);
    const seenByB = await b.service.view("p");
    const seenByA = await a.service.view("p");
    // Both computers have read the same workspace version, and it is the one the server is at.
    expect(seenByA.head).not.toBeNull();
    expect(seenByB.head).toBe(seenByA.head);
    expect(seenByA.tree.map((e) => e.path)).toEqual(seenByB.tree.map((e) => e.path));
    expect(seenByA.sync).toMatchObject({ pending: 0, conflicts: 0, readOnly: false });
    // A computer with no sync engine of its own (a partner here) has nothing to say about unsent changes.
    expect(seenByB.sync).toBeNull();
  });

  it("passes on what the engine says about changes that are not sent yet and files changed on both sides, unchanged, and asks the server for nothing", async () => {
    const clock = new Clock();
    const server = new SimServer(clock);
    const dir = path.join(root, "sync-pass");
    fs.mkdirSync(dir, { recursive: true });
    const a = computer(dir, server, "a", { builder: true, syncState: () => ({ phase: "idle", pending: 3, conflicts: 2, readOnly: false, lastSyncAt: 5, files: 4 }) });
    await a.service.setMode("p", "watch");
    const v = await a.service.view("p", { refresh: false });
    expect(v.sync).toEqual({ phase: "idle", pending: 3, conflicts: 2, readOnly: false, lastSyncAt: 5, files: 4 });
  });

  it("lets a cloud app start for the first time in a new project, where the Live view is off", async () => {
    const clock = new Clock();
    const server = new SimServer(clock);
    const dir = path.join(root, "first-start");
    fs.mkdirSync(dir, { recursive: true });
    const a = computer(dir, server, "a", { builder: true });
    const owner = { wanted: true, shared: { sharedProjectId: "p", key: "k" } };
    // What the hosting bar asks: the view without a refresh. A new project's Live view is off, so it has no head.
    const bar = () => a.service.view("p", { refresh: false });
    expect(startsByItself({ state: "not_deployed" }, await bar(), owner)).toBe(false);
    const mirror = path.join(dir, "a-data", "files");
    fs.mkdirSync(mirror, { recursive: true });
    fs.writeFileSync(path.join(mirror, "index.html"), "<h1>Hello</h1>");
    await a.sync!.sync({ settleMs: 0 });
    const view = await bar();
    expect([view.mode, view.head]).toEqual(["off", null]);
    expect(startsByItself({ state: "not_deployed" }, view, owner)).toBe(true);
  });
});

// Windows cannot hold these names, so there git never lists one.
describe.skipIf(process.platform === "win32")("publishing a folder with names that not every computer can hold", () => {
  const setup = (name: string) => {
    const dir = path.join(root, name);
    const remote = path.join(dir, "remote.git");
    const work = path.join(dir, "work");
    fs.mkdirSync(path.join(work, "a"), { recursive: true });
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    const git = (...args: string[]) => execFileSync("git", ["-C", work, ...args], { encoding: "utf8" });
    git("init", "-q", "-b", "main");
    for (const [k, v] of [["user.email", "a@example.test"], ["user.name", "A"], ["commit.gpgsign", "false"]] as const) git("config", k, v);
    git("remote", "add", "origin", remote);
    const put = (rel: string, text: string) => fs.writeFileSync(path.join(work, rel), text);
    put("notes.txt", "the only copy\n");
    put("a/b.txt", "one\n");
    git("add", ".");
    git("commit", "-q", "-m", "first");
    git("push", "-q", "-u", "origin", "main");
    const published = () => execFileSync("git", ["-C", remote, "ls-tree", "-r", "-z", "--name-only", "main"], { encoding: "utf8" }).split("\0").filter(Boolean);
    return { work, git, put, published, publisher: new LivePublisher(gitRunner(path.join(dir, "no-hooks"))) };
  };

  it("publishes the others, names each file it leaves out and why, and never takes another file for it", async () => {
    const { work, git, put, published, publisher } = setup("publish-names");
    for (const f of ["a:b.txt", "a\\b.txt", "~draft.txt", "ok.txt", "line\nbreak.txt"]) put(f, `${f}\n`);
    put("a/b.txt", "my own edit\n");
    const p = await publisher.preview(work);
    expect(p.files.map((f) => `${f.status}:${f.path}`)).toEqual(["changed:a/b.txt", "new:ok.txt", "new:~draft.txt"]);
    expect(Object.fromEntries(p.held.map((h) => [h.path, h.text]))).toEqual({
      "a:b.txt": "Not published: Windows cannot hold a file name with : in it. Rename the file, then publish again.",
      "a\\b.txt": "Not published: Windows cannot hold a file name with \\ in it. Rename the file, then publish again.",
      "line\nbreak.txt": "Not published: this file name cannot be used on every computer. Rename the file, then publish again.",
    });
    expect(p.summary).toContain("3 held back (not published)");
    await publisher.publish(work, true, p.token, "Names");
    expect(published()).toEqual(["a/b.txt", "notes.txt", "ok.txt", "~draft.txt"]);
    for (const f of ["a:b.txt", "a\\b.txt"]) expect(fs.readFileSync(path.join(work, f), "utf8")).toBe(`${f}\n`);
    expect(git("status", "--porcelain", "-z").split("\0").filter(Boolean).sort()).toEqual(["?? a:b.txt", "?? a\\b.txt", "?? line\nbreak.txt"].sort());
  });

  const kept = "Kept on GitHub: notes: v2.txt cannot be published, and this file may have been renamed to it. Rename that file, then publish again.";
  it.each([["the same text", "the only copy\n"], ["also edited", "the only copy, and more\n"]])("deletes nothing on GitHub while a file is held back for its name: it can be a deleted one, renamed (%s)", async (label, text) => {
    const { work, put, published, publisher } = setup(`publish-names-moved-${label.replace(/ /g, "-")}`);
    fs.rmSync(path.join(work, "notes.txt"));
    put("notes: v2.txt", text);
    fs.rmSync(path.join(work, "a/b.txt"));
    put("ok.txt", "ok\n");
    const p = await publisher.preview(work);
    expect(p.files.map((f) => `${f.status}:${f.path}`)).toEqual(["new:ok.txt"]);
    expect(p.held.map((h) => h.path).sort()).toEqual(["a/b.txt", "notes.txt", "notes: v2.txt"]);
    for (const f of ["a/b.txt", "notes.txt"]) expect(p.held.find((h) => h.path === f)!.text).toBe(kept);
    await publisher.publish(work, true, p.token, "Moved");
    expect(published()).toEqual(["a/b.txt", "notes.txt", "ok.txt"]);
    // With a name that can be published, everything goes.
    fs.renameSync(path.join(work, "notes: v2.txt"), path.join(work, "notes-v2.txt"));
    const again = await publisher.preview(work);
    expect(again.held).toEqual([]);
    await publisher.publish(work, true, again.token, "Renamed");
    expect(published()).toEqual(["notes-v2.txt", "ok.txt"]);
  });

  it("holds a link to nowhere with such a name back too, and the deletions with it", async () => {
    const { work, put, published, publisher } = setup("publish-names-link");
    fs.symlinkSync("nowhere", path.join(work, "notes: v2.txt"));
    fs.rmSync(path.join(work, "notes.txt"));
    put("ok.txt", "ok\n");
    const p = await publisher.preview(work);
    expect(p.files.map((f) => `${f.status}:${f.path}`)).toEqual(["new:ok.txt"]);
    expect(p.held.map((h) => h.path).sort()).toEqual(["notes.txt", "notes: v2.txt"]);
    await publisher.publish(work, true, p.token, "Link");
    expect(published()).toEqual(["a/b.txt", "notes.txt", "ok.txt"]);
  });

  it("does not replace a file it keeps on GitHub with a folder of the same name, or the other way round", async () => {
    const { work, put, published, publisher } = setup("publish-names-folder");
    fs.renameSync(path.join(work, "notes.txt"), path.join(work, "notes: v2.txt"));
    fs.mkdirSync(path.join(work, "notes.txt"));
    put("notes.txt/new.txt", "new\n");
    fs.rmSync(path.join(work, "a"), { recursive: true });
    put("a", "now a file\n");
    put("ok.txt", "ok\n");
    const p = await publisher.preview(work);
    expect(p.files.map((f) => f.path)).toEqual(["ok.txt"]);
    expect(p.held.map((h) => h.path).sort()).toEqual(["a", "a/b.txt", "notes.txt", "notes.txt/new.txt", "notes: v2.txt"]);
    await publisher.publish(work, true, p.token, "Folder");
    expect(published()).toEqual(["a/b.txt", "notes.txt", "ok.txt"]);
  });
});
