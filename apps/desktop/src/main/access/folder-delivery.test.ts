import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccessService } from "./access-service.js";
import { AccessStore } from "./access-store.js";

// A finished run's approved files go into the person's own project folder by themselves, and never over the person's work.

let dir: string;
let folder: string;
let workspace: string;
let backups: string;
let store: AccessStore;
let service: AccessService;
let primary: string | null;
beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-deliver-")));
  folder = path.join(dir, "Mitt projekt å");
  workspace = path.join(dir, "workspace");
  backups = path.join(dir, "backups");
  for (const d of [folder, workspace]) fs.mkdirSync(d);
  primary = folder;
  open();
  store.setFolderWrite("p", store.addFolder("p", folder).folders[0]!.id, true);
  store.setAgent("p", "a", { write: true });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function open(backupDir: string | undefined = backups) {
  store = new AccessStore(path.join(dir, "data"));
  service = new AccessService(store, () => workspace, () => {}, () => null, { ledgerDir: path.join(dir, "ledger"), ...(backupDir ? { backupDir } : {}), primaryFor: () => primary, branchOf: async () => null });
}
const put = (root: string, files: Record<string, string>) => {
  for (const [p, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
    fs.writeFileSync(path.join(root, p), content);
  }
};
const mine = (p: string) => (fs.existsSync(path.join(folder, p)) ? fs.readFileSync(path.join(folder, p), "utf8") : null);
function work(id: string, files: Record<string, string>, o: { task?: string; approved?: boolean; status?: string; note?: string } = {}) {
  const task = o.task ?? "t1";
  put(workspace, files);
  service.recordFiles("p", id, task, "a", "Bob", Object.keys(files));
  if (o.approved !== false) service.runEvent("p", id, { type: "review", taskId: task, approved: true, problems: [] });
  service.runEvent("p", id, { type: "task", taskId: task, status: o.status ?? "done", ...(o.note ? { note: o.note } : {}) });
}
const finish = (id: string, status = "done") => { service.runEvent("p", id, { type: "run-finished", status }); return service.deliveries(); };
// The file was last changed before the run started, as a file of the person's normally is.
const tick = () => new Promise((resolve) => setTimeout(resolve, 15));
async function run(id: string, files: Record<string, string>, o: Parameters<typeof work>[2] & { end?: string; meanwhile?: () => void } = {}) {
  await tick();
  service.runStarting("p", id);
  await tick();
  o.meanwhile?.();
  work(id, files, o);
  await finish(id, o.end);
}
const heldOf = async (id: string) => Object.fromEntries((await service.reviewRun("p", id)).files.map((f) => [f.path, f.held]));

describe("into the person's own folder", () => {
  it("adds new and changed files, and keeps what they replaced", async () => {
    put(folder, { "app.js": "old\n" });
    await run("r1", { "app.js": "new\n", "lib/more.js": "1;\n" });
    expect([mine("app.js"), mine("lib/more.js")]).toEqual(["new\n", "1;\n"]);
    const row = service.pendingByRun("p").r1!;
    expect(row).toMatchObject({ pending: 0, current: 0, applied: 2 });
    expect(row.saved!.startsWith(backups)).toBe(true);
    expect(fs.readFileSync(path.join(row.saved!, "app.js"), "utf8")).toBe("old\n");
  });

  it("writes nothing after a stopped or failed run, and says which files are not in the folder", async () => {
    await run("r1", { "a.js": "1;\n" }, { end: "stopped" });
    await run("r2", { "b.js": "1;\n" }, { end: "failed" });
    expect(fs.readdirSync(folder)).toEqual([]);
    expect(service.pendingByRun("p")).toMatchObject({
      r1: { held: [{ path: "a.js", why: "The run did not finish.", needsTeam: true }] },
      r2: { held: [{ path: "b.js", why: "The run did not finish.", needsTeam: true }] },
    });
  });

  it("saves what a failed run had finished once the team finished the work", async () => {
    await run("r1", { "a.js": "1;\n" }, { end: "failed" });
    await service.finishRun("p", "r1");
    await run("r2", { "b.js": "2;\n" });
    expect([mine("a.js"), mine("b.js")]).toEqual(["1;\n", "2;\n"]);
    expect(service.pendingByRun("p").r1!.held).toBeUndefined();
  });

  it("gives the team the person's own version before it redoes a held change", async () => {
    put(folder, { "a.js": "v0\n" });
    await run("r1", { "a.js": "team\n" }, { meanwhile: () => put(folder, { "a.js": "mine\n" }) });
    expect((await service.finishRun("p", "r1")).map((f) => f.path)).toEqual(["a.js"]);
    expect(fs.readFileSync(path.join(workspace, "a.js"), "utf8")).toBe("mine\n");
    expect(mine("a.js")).toBe("mine\n");
    await run("r2", { "a.js": "mine and team\n" });
    expect(mine("a.js")).toBe("mine and team\n");
  });

  it("saves into a folder that was read only without asking the team again", async () => {
    const id = store.view("p").folders[0]!.id;
    store.setFolderWrite("p", id, false);
    await run("r1", { "a.js": "1;\n" });
    expect(service.pendingByRun("p").r1!.held).toMatchObject([{ path: "a.js", needsTeam: false }]);
    store.setFolderWrite("p", id, true);
    // Still offered: nothing has saved it yet.
    expect(service.pendingByRun("p").r1!.held).toEqual([{ path: "a.js", why: "It has not been saved to your folder yet.", needsTeam: false }]);
    expect(await service.finishRun("p", "r1")).toEqual([]);
    expect(mine("a.js")).toBe("1;\n");
    expect(service.pendingByRun("p").r1!.held).toBeUndefined();
  });

  it("tells the Manager that passed files land by themselves, never that the person reviews them first", () => {
    expect(service.overview("p")).toContain("put into the folder by themselves");
    expect(service.overview("p")).not.toContain("reviews each change");
    store.setFolderWrite("p", store.view("p").folders[0]!.id, false);
    expect(service.overview("p")).toContain("Nothing is saved into these folders by itself");
  });

  it("says which files a run saved and where, so exactly those can be committed", async () => {
    await run("r1", { "a.js": "1;\n", "b.js": "2;\n" });
    expect(service.pendingByRun("p").r1).toMatchObject({ applied: 2, files: ["a.js", "b.js"], folder: store.view("p").folders[0]!.path });
  });

  it("also writes files the app judged to need no review, such as a stylesheet", async () => {
    await run("r1", { "a.css": "a{}\n" }, { approved: false, note: "No review needed: docs, styling or config. The app's delivery check passed." });
    expect(mine("a.css")).toBe("a{}\n");
  });

  it("only writes files a reviewer approved", async () => {
    await run("r1", { "a.js": "1;\n" }, { approved: false });
    expect(mine("a.js")).toBeNull();
    expect((await heldOf("r1"))["a.js"]).toContain("No reviewer approved it");
  });

  it("holds a file the person changed while the run worked, before or after the run wrote its own", async () => {
    put(folder, { "a.js": "v0\n", "b.js": "v0\n" });
    await run("r1", { "a.js": "team\n", "new.js": "1;\n" }, { meanwhile: () => put(folder, { "a.js": "mine\n" }) });
    expect([mine("a.js"), mine("new.js")]).toEqual(["mine\n", "1;\n"]);
    expect((await heldOf("r1"))["a.js"]).toContain("changed in your folder");
    await tick();
    service.runStarting("p", "r2");
    await tick();
    work("r2", { "b.js": "team\n" });
    put(folder, { "b.js": "mine\n" });
    await finish("r2");
    expect(mine("b.js")).toBe("mine\n");
  });

  it("holds a file when the team worked from another version than the folder's", async () => {
    put(folder, { "a.js": "mine, newer\n" });
    put(workspace, { "a.js": "old copy\n" });
    await run("r1", { "a.js": "old copy, edited\n" });
    expect(mine("a.js")).toBe("mine, newer\n");
  });

  it("does not bring back a file the person removed", async () => {
    await run("r1", { "a.js": "1;\n" });
    fs.rmSync(path.join(folder, "a.js"));
    await run("r2", { "a.js": "2;\n" });
    expect(mine("a.js")).toBeNull();
    expect((await heldOf("r2"))["a.js"]).toContain("removed");
  });

  it("goes on over its own earlier work, also after a run that failed first", async () => {
    put(folder, { "a.js": "v0\n" });
    put(workspace, { "a.js": "v0\n" });
    await run("r1", { "a.js": "v1\n" }, { end: "failed" });
    await run("r2", { "a.js": "v2\n" });
    expect(mine("a.js")).toBe("v2\n");
    await run("r3", { "a.js": "v3\n" });
    // The same run again (Retry), after its files are in the folder.
    work("r3", { "a.js": "v4\n" });
    await finish("r3");
    expect(mine("a.js")).toBe("v4\n");
    expect(service.undoDelivered("p", "r3")).toEqual({ restored: ["a.js"], removed: [], kept: [] });
    expect(mine("a.js")).toBe("v2\n");
    // Failed work in between does not hide what the person did.
    await run("r4", { "a.js": "v5\n" }, { end: "failed" });
    put(folder, { "a.js": "mine\n" });
    await run("r5", { "a.js": "v6\n" });
    expect(mine("a.js")).toBe("mine\n");
  });

  it("holds an incomplete set, and says what is missing", async () => {
    await run("r0", { "history.js": "1;\n" }, { end: "stopped" });
    await run("r1", { "server.js": "require('./history');\n", "readme.md": "hi\n" });
    expect(fs.readdirSync(folder)).toEqual(["readme.md"]);
    expect((await heldOf("r1"))["server.js"]).toContain("history.js");
  });

  it("never writes secrets, workflows or git's own files", async () => {
    await run("r1", { ".env": "A=1\n", ".github/workflows/x.yml": "on: push\n", "key.js": `const k = "ghp_${"a".repeat(36)}";\n`, "ok.js": "1;\n" });
    expect(fs.readdirSync(folder)).toEqual(["ok.js"]);
    const held = await heldOf("r1");
    expect(held["key.js"]).toContain("a GitHub token");
    expect(Object.keys(held).sort()).toEqual([".env", ".github/workflows/x.yml", "key.js"]);
  });

  it.skipIf(process.platform === "win32")("never writes through a link that leaves the folder", async () => {
    const outside = path.join(dir, "outside");
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(folder, "lib"));
    await run("r1", { "lib/a.js": "1;\n" });
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it("writes only with permission, a known start and somewhere to save", async () => {
    primary = null;
    await run("r1", { "a.js": "1;\n" });
    primary = folder;
    work("r2", { "b.js": "1;\n" });
    await finish("r2"); // no start recorded: a run from an earlier version of the app
    put(folder, { "c.js": "old\n" });
    store.setAgent("p", "a", { write: false });
    await run("r3", { "d.js": "1;\n" });
    store.setAgent("p", "a", { write: true });
    fs.writeFileSync(path.join(dir, "blocked"), "");
    open(path.join(dir, "blocked"));
    expect(() => service.runStarting("p", "r4")).toThrow();
    work("r4", { "c.js": "new\n" });
    await finish("r4");
    expect(fs.readdirSync(folder)).toEqual(["a.js", "c.js"]); // a.js: with no main folder, the one the team may change
    expect(mine("c.js")).toBe("old\n");
  });

  it("does not save somewhere else when the main folder is read only", async () => {
    primary = path.join(dir, "main");
    fs.mkdirSync(primary);
    store.addFolder("p", primary);
    await run("r1", { "a.js": "1;\n" });
    expect([...fs.readdirSync(primary), ...fs.readdirSync(folder)]).toEqual([]);
    expect(service.pendingByRun("p").r1!.held).toMatchObject([{ path: "a.js", needsTeam: false }]);
  });
});

describe("Undo", () => {
  it("puts the folder back, but not what the person changed since", async () => {
    put(folder, { "a.js": "a0\n", "b.js": "b0\n" });
    await run("r1", { "a.js": "a1\n", "b.js": "b1\n", "new.js": "1;\n" });
    put(folder, { "b.js": "mine\n" });
    open(); // also after a restart
    expect(service.undoDelivered("p", "r1")).toEqual({ restored: ["a.js"], removed: ["new.js"], kept: ["b.js"] });
    expect([mine("a.js"), mine("b.js"), mine("new.js")]).toEqual(["a0\n", "mine\n", null]);
    expect(service.undoDelivered("p", "r1")).toEqual({ restored: [], removed: [], kept: [] });
  });
});

describe("Apply by hand", () => {
  it("saves the version it replaces too", async () => {
    put(folder, { "a.js": "old\n" });
    await run("r1", { "a.js": "new\n" }, { approved: false });
    const review = await service.reviewRun("p", "r1");
    expect((await service.applyRun("p", "r1", review.previewId, ["a.js"])).applied).toEqual(["a.js"]);
    expect(fs.readFileSync(path.join(service.pendingByRun("p").r1!.saved!, "a.js"), "utf8")).toBe("old\n");
    // Undo is for what was added without asking; what the person applied stays, as before.
    expect(service.undoDelivered("p", "r1")).toEqual({ restored: [], removed: [], kept: [] });
  });
});
