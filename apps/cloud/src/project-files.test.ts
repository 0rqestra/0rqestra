import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cloudApprover } from "./approvals";
import { LocalProjectFiles } from "./project-files";
import { MemoryQueue, parseClaim } from "./queue";
import { savedJournal } from "./worker";

let root: string;
const USER = "00000000-0000-4000-8000-0000000000aa";
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "orq-files-"));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const write = (dir: string, rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};
const read = (dir: string, rel: string) => fs.readFileSync(path.join(dir, rel), "utf8");

describe.skipIf(process.platform === "win32")("saving a run's work to the project", () => {
  it("writes what the run changed, deletes what it deleted, and keeps what the person changed meanwhile", async () => {
    const files = new LocalProjectFiles(path.join(root, "store"));
    const project = path.join(root, "store", "users", USER, "projects", "p");
    write(project, "same.txt", "same");
    write(project, "edit.txt", "v1");
    write(project, "gone.txt", "bye");
    write(project, "both.txt", "base");
    write(project, "theirs-deleted.txt", "x");
    const work = path.join(root, "work");
    await files.pull(USER, "p", work, "r1");
    expect(read(work, "edit.txt")).toBe("v1");
    // The run works...
    write(work, "edit.txt", "v2");
    write(work, "new/file.txt", "new");
    fs.rmSync(path.join(work, "gone.txt"));
    write(work, "both.txt", "run's version");
    write(work, "theirs-deleted.txt", "run changed it");
    write(work, "node_modules/x/index.js", "dep");
    write(work, ".git/config", "[core]");
    // The person's own tool settings could make their tools run programs once synced to their computer.
    write(work, ".claude/settings.json", "{\"hooks\":{}}");
    write(work, ".vscode/tasks.json", "{}");
    write(work, ".Envrc", "x");
    fs.symlinkSync("/etc/passwd", path.join(work, "link.txt"));
    // ...while the person edits the same project on another computer.
    write(project, "both.txt", "person's version");
    fs.rmSync(path.join(project, "theirs-deleted.txt"));
    const out = await files.publish(USER, "p", work, "r1");
    expect(out).toEqual({ written: ["edit.txt", "new/file.txt"], deleted: ["gone.txt"], conflicts: ["both.txt", "theirs-deleted.txt"] });
    expect(read(project, "edit.txt")).toBe("v2");
    expect(read(project, "both.txt")).toBe("person's version");
    expect(read(project, "both.txt.from-cloud")).toBe("run's version");
    expect(fs.existsSync(path.join(project, "gone.txt"))).toBe(false);
    for (const never of ["node_modules", ".git", "link.txt", ".claude", ".vscode", ".Envrc"]) expect(fs.existsSync(path.join(project, never)), never).toBe(false);
  });

  it("keeps the copy of an earlier conflict when the same file conflicts again", async () => {
    const files = new LocalProjectFiles(path.join(root, "store"));
    const project = path.join(root, "store", "users", USER, "projects", "p");
    write(project, "both.txt", "base");
    for (const n of [1, 2, 3]) {
      const work = path.join(root, `work-${n}`);
      await files.pull(USER, "p", work, `r${n}`);
      write(work, "both.txt", `run ${n}`);
      write(project, "both.txt", `person ${n}`);
      expect((await files.publish(USER, "p", work, `r${n}`)).conflicts).toEqual(["both.txt"]);
    }
    expect(["both.txt", "both.txt.from-cloud", "both.txt.from-cloud-2", "both.txt.from-cloud-3"].map((f) => read(project, f))).toEqual(["person 3", "run 1", "run 2", "run 3"]);
  });

  it("keeps a file that appears right before a new file or a copy is written", async () => {
    const files = new LocalProjectFiles(path.join(root, "store"));
    const project = path.join(root, "store", "users", USER, "projects", "p");
    const work = path.join(root, "work");
    fs.mkdirSync(work, { recursive: true });
    await files.pull(USER, "p", work, "r1");
    write(work, "new.txt", "run");
    const copy = fs.copyFileSync;
    const spy = vi.spyOn(fs, "copyFileSync").mockImplementation((from, to, mode) => {
      if (/new\.txt(\.from-cloud)?$/.test(String(to)) && !fs.existsSync(to)) fs.writeFileSync(to, "person");
      copy(from, to, mode);
    });
    try {
      expect(await files.publish(USER, "p", work, "r1")).toEqual({ written: [], deleted: [], conflicts: ["new.txt"] });
    } finally {
      spy.mockRestore();
    }
    expect(["new.txt", "new.txt.from-cloud", "new.txt.from-cloud-2"].map((f) => read(project, f))).toEqual(["person", "person", "run"]);
  });

  it("never replaces or passes over something in the project that it cannot read", async () => {
    const files = new LocalProjectFiles(path.join(root, "store"));
    const project = path.join(root, "store", "users", USER, "projects", "p");
    write(project, "gone.txt", "base");
    const work = path.join(root, "work");
    await files.pull(USER, "p", work, "r1");
    // Links that lead nowhere: there, but not readable (a test run as root can read any plain file).
    fs.rmSync(path.join(project, "gone.txt"));
    for (const f of ["new.txt", "gone.txt"]) fs.symlinkSync("nowhere", path.join(project, f));
    write(work, "new.txt", "run");
    fs.rmSync(path.join(work, "gone.txt"));
    expect(await files.publish(USER, "p", work, "r1")).toEqual({ written: [], deleted: [], conflicts: ["gone.txt", "new.txt"] });
    for (const f of ["new.txt", "gone.txt"]) expect(fs.readlinkSync(path.join(project, f))).toBe("nowhere");
    expect(read(project, "new.txt.from-cloud")).toBe("run");
  });

  it("never deletes a file that is left out when the run's work is saved, however deep it is", async () => {
    const files = new LocalProjectFiles(path.join(root, "store"));
    const project = path.join(root, "store", "users", USER, "projects", "p");
    const kept = [".claude/settings.json", "app/.vscode/tasks.json", "app/target/notes.txt"];
    for (const f of [...kept, "app/old.txt"]) write(project, f, "person");
    const work = path.join(root, "work");
    await files.pull(USER, "p", work, "r1");
    fs.rmSync(path.join(work, "app"), { recursive: true });
    expect(await files.publish(USER, "p", work, "r1")).toEqual({ written: [], deleted: ["app/old.txt"], conflicts: [] });
    for (const f of kept) expect(read(project, f)).toBe("person");
  });

  it("keeps the person's files, as conflicts, where the run left a link or a folder that cannot be read", async () => {
    const files = new LocalProjectFiles(path.join(root, "store"));
    const project = path.join(root, "store", "users", USER, "projects", "p");
    for (const f of ["file.txt", "linked/a.txt", "closed/b.txt", "gone/c.txt", "folder"]) write(project, f, "person");
    const work = path.join(root, "work");
    await files.pull(USER, "p", work, "r1");
    for (const f of ["file.txt", "linked", "gone", "folder"]) fs.rmSync(path.join(work, f), { recursive: true });
    fs.symlinkSync("nowhere", path.join(work, "file.txt"));
    // Also a link to a folder without the file: what is behind a link says nothing about the person's file.
    fs.symlinkSync("closed", path.join(work, "linked"));
    fs.mkdirSync(path.join(work, "folder"));
    // Closed the way the system does it (a test run as root can read any folder).
    const closed = path.join(work, "closed");
    const refuse = (p: fs.PathLike, below: string) => { if (String(p).startsWith(below)) throw Object.assign(new Error("EACCES"), { code: "EACCES" }); };
    const { readdirSync, lstatSync } = fs;
    const spies = [
      vi.spyOn(fs, "readdirSync").mockImplementation(((p: fs.PathLike, o: never) => { refuse(p, closed); return readdirSync(p, o); }) as never),
      vi.spyOn(fs, "lstatSync").mockImplementation(((p: fs.PathLike, o: never) => { refuse(p, closed + path.sep); return lstatSync(p, o); }) as never),
    ];
    try {
      expect(await files.publish(USER, "p", work, "r1")).toEqual({ written: [], deleted: ["folder", "gone/c.txt"], conflicts: ["closed/b.txt", "file.txt", "linked/a.txt"] });
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    for (const f of ["file.txt", "linked/a.txt", "closed/b.txt"]) expect(read(project, f)).toBe("person");
  });

  it("keeps those files also when the run goes on from a checkpoint, which has no links or closed folders", async () => {
    const given = ["file.txt", "linked/a.txt", "closed/b.txt", "gone/c.txt", "again/d.txt"];
    const project = path.join(root, "store", "users", USER, "projects", "p");
    for (const f of given) write(project, f, "person");
    // Every attempt is a worker of its own, that knows only what is stored.
    const worker = () => new LocalProjectFiles(path.join(root, "store"));
    const work = path.join(root, "work");
    const first = worker();
    await first.pull(USER, "p", work, "r1");
    for (const f of ["file.txt", "linked", "gone", "again"]) fs.rmSync(path.join(work, f), { recursive: true });
    fs.symlinkSync("nowhere", path.join(work, "file.txt"));
    fs.symlinkSync("closed", path.join(work, "linked"));
    fs.symlinkSync("closed", path.join(work, "again"));
    // Closed the way the system does it (a test run as root can read any folder).
    const closed = path.join(work, "closed");
    const refuse = (p: fs.PathLike, below: string) => { if (String(p).startsWith(below)) throw Object.assign(new Error("EACCES"), { code: "EACCES" }); };
    const { readdirSync, lstatSync } = fs;
    const spies = [
      vi.spyOn(fs, "readdirSync").mockImplementation(((p: fs.PathLike, o: never) => { refuse(p, closed); return readdirSync(p, o); }) as never),
      vi.spyOn(fs, "lstatSync").mockImplementation(((p: fs.PathLike, o: never) => { refuse(p, closed + path.sep); return lstatSync(p, o); }) as never),
    ];
    let digest: string;
    try {
      digest = await first.checkpoint("r1", 1, work);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    const work2 = path.join(root, "work2");
    const second = worker();
    expect(await second.restore("r1", 1, work2, digest)).toBe(true);
    expect(fs.readdirSync(work2)).toEqual([]);
    // Written again and then removed: that the run really did remove.
    write(work2, "again/d.txt", "run");
    await second.checkpoint("r1", 2, work2);
    fs.rmSync(path.join(work2, "again"), { recursive: true });
    // Restarted once more: the second checkpoint still knows what the first one could not see.
    digest = await second.checkpoint("r1", 2, work2);
    const work3 = path.join(root, "work3");
    const third = worker();
    expect(await third.restore("r1", 2, work3, digest)).toBe(true);
    expect(await third.publish(USER, "p", work3, "r1")).toEqual({ written: [], deleted: ["again/d.txt", "gone/c.txt"], conflicts: ["closed/b.txt", "file.txt", "linked/a.txt"] });
    for (const f of ["file.txt", "linked/a.txt", "closed/b.txt"]) expect(read(project, f)).toBe("person");
  });

  it("checkpoints only what changed, per attempt, without links or dependencies, and restores it", async () => {
    const files = new LocalProjectFiles(path.join(root, "store"));
    const work = path.join(root, "work");
    write(work, "a.txt", "a");
    write(work, "node_modules/big.js", "x".repeat(1000));
    fs.symlinkSync("/etc", path.join(work, "etc"));
    await files.checkpoint("r1", 1, work);
    write(work, "b.txt", "b");
    fs.rmSync(path.join(work, "a.txt"));
    await files.checkpoint("r1", 1, work);
    const back = path.join(root, "back");
    expect(await files.restore("r1", 1, back)).toBe(true);
    expect(fs.readdirSync(back).sort()).toEqual(["b.txt"]);
    expect(await files.restore("r1", 2, path.join(root, "none"))).toBe(false);
    await files.dropCheckpoint("r1");
    expect(await files.restore("r1", 1, path.join(root, "after"))).toBe(false);
    await expect(files.checkpoint("../x", 1, work)).rejects.toThrow(/Invalid run/);
    await expect(files.pull(USER, "../p", work, "r2")).rejects.toThrow(/Invalid project/);
  });

  it("restores exactly the checkpoint the journal names, and nothing that was changed or written after it", async () => {
    const files = new LocalProjectFiles(path.join(root, "store2"));
    const work = path.join(root, "work2");
    write(work, "a.txt", "first");
    const digest = await files.checkpoint("r3", 1, work);
    // A worker that lost the run goes on: a later checkpoint never changes the one the journal names.
    write(work, "a.txt", "later");
    write(work, "late.txt", "x");
    const later = await files.checkpoint("r3", 1, work);
    expect(later).not.toBe(digest);
    const back = path.join(root, "back3");
    expect(await files.restore("r3", 1, back, digest)).toBe(true);
    expect(fs.readdirSync(back)).toEqual(["a.txt"]);
    expect(fs.readFileSync(path.join(back, "a.txt"), "utf8")).toBe("first");
    // A file changed in storage, a manifest changed in storage, or a digest nobody made: nothing is restored.
    const store = path.join(root, "store2", "runs", "r3");
    const blob = fs.readdirSync(path.join(store, "blobs")).find((b) => fs.readFileSync(path.join(store, "blobs", b), "utf8") === "first")!;
    fs.writeFileSync(path.join(store, "blobs", blob), "tampered");
    const bad = path.join(root, "back4");
    expect(await files.restore("r3", 1, bad, digest)).toBe(false);
    expect(fs.readdirSync(bad)).toEqual([]);
    fs.writeFileSync(path.join(store, "manifests", `${later}.json`), JSON.stringify([["../../etc/x", "0".repeat(64)]]));
    expect(await files.restore("r3", 1, path.join(root, "back5"), later)).toBe(false);
    expect(await files.restore("r3", 1, path.join(root, "back6"), "f".repeat(64))).toBe(false);
  });
});

describe("questions to the person in a cloud run", () => {
  const request = (kind: "install" | "delete" | "push" | "github") => ({ kind, agent: "Lead", title: "t", detail: "d" });

  it("says yes at once to what was allowed in advance, never to pushing, and asks about the rest", async () => {
    const queue = new MemoryQueue();
    const run = queue.add({ user_id: USER, project_id: "p", goal: "g", budget_micros: 1 });
    await queue.claim("w", 60);
    let clock = 0;
    // The person answers yes after the agent has waited a while, when `answerYes` is on.
    let answerYes = false;
    const sleep = async (ms: number) => {
      clock += ms;
      if (answerYes && clock >= 300) for (const [id, a] of queue.approvals) if (a.answer === null) queue.personAnswers(id, true);
    };
    const approve = cloudApprover({ queue, runId: run, worker: "w", preapproved: ["install", "push"], waitMs: 1000, pollMs: 100, now: () => clock, sleep });
    expect(await approve(request("install"))).toBe(true);
    expect(await approve(request("push"))).toBe(false);
    expect(await approve(request("github"))).toBe(false);
    expect(queue.approvals.size).toBe(0);
    // The person answers yes while the agent waits.
    answerYes = true;
    expect(await approve(request("delete"))).toBe(true);
    // Nobody answers: no, and the question is closed.
    answerYes = false;
    expect(await approve(request("delete"))).toBe(false);
    expect([...queue.approvals.values()].map((a) => a.answer)).toEqual([true, false]);
    expect(queue.runs.get(run)!.status).toBe("running");
  });

  it("checks what the queue hands over before the worker acts on it", () => {
    const ok = { id: "00000000-0000-4000-8000-000000000001", user_id: USER, project_id: "p", goal: "g", budget_micros: 5, preapproved: ["install", "sudo"], repo_url: "https://github.com/a/b" };
    expect(parseClaim(ok)).toMatchObject({ preapproved: ["install"], repoUrl: "https://github.com/a/b" });
    expect(parseClaim({ ...ok, repo_url: "https://github.com/a/b;rm -rf /" })!.repoUrl).toBeNull();
    expect(parseClaim({ ...ok, project_id: "../x" })).toBeNull();
    expect(parseClaim({ ...ok, budget_micros: 0 })).toBeNull();
    expect(parseClaim({ ...ok, id: "x" })).toBeNull();
    expect(savedJournal({ attempt: 0, journal: {} })).toBeNull();
    expect(savedJournal(null)).toBeNull();
  });
});
