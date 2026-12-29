import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccessService } from "./access-service.js";
import { AccessStore } from "./access-store.js";

// Applying a file whose imports are not in the folder: said before anything is written, and never delivered by itself.

let dir: string;
let target: string;
let workspace: string;
let store: AccessStore;
let service: AccessService;
let folderId: string;
beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-complete-")));
  target = path.join(dir, "target");
  workspace = path.join(dir, "workspace");
  for (const d of [target, workspace]) fs.mkdirSync(d);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function setup(own = false) {
  store = new AccessStore(path.join(dir, "data"), () => (own ? target : null));
  service = new AccessService(store, () => workspace, () => {}, () => null, { branchOf: async () => null });
  folderId = store.addFolder("p", target).folders[0]!.id;
  store.setFolderWrite("p", folderId, true);
  store.setAgent("p", "a", { write: true });
}
const write = (root: string, files: Record<string, string>) => {
  for (const [p, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
    fs.writeFileSync(path.join(root, p), content);
  }
};
interface Work { id: string; files: Record<string, string>; status?: string; approved?: boolean }
function run(id: string, end: string, tasks: Work[]) {
  for (const t of tasks) {
    write(workspace, t.files);
    service.recordFiles("p", id, t.id, "a", "Bob", Object.keys(t.files));
    if (t.approved !== false) service.runEvent("p", id, { type: "review", taskId: t.id, approved: true, problems: [] });
    service.runEvent("p", id, { type: "task", taskId: t.id, status: t.status ?? "done" });
  }
  service.runEvent("p", id, { type: "run-finished", status: end });
}
async function apply(runId: string, paths: string[], accept?: string[]) {
  const review = await service.reviewRun("p", runId);
  return service.applyRun("p", runId, review.previewId, paths, accept);
}
const inTarget = () => fs.readdirSync(target).sort();
const history = { "history.js": "exports.list = () => [];\n" };
const server = { "server.js": "const { list } = require('./history');\nlist();\n" };

describe("a run's files that need others", () => {
  it("names a file an earlier run left waiting, writes nothing, and applies when that is accepted", async () => {
    setup();
    run("r1", "stopped", [{ id: "t1", files: history }]);
    run("r2", "done", [{ id: "t1", files: server }]);
    const review = await service.reviewRun("p", "r2");
    const first = await service.applyRun("p", "r2", review.previewId, ["server.js"]);
    expect(first.applied).toEqual([]);
    expect(first.missing).toEqual([{ path: "history.js", neededBy: ["server.js"], state: "waiting", here: false, outdated: false, runId: "r1", agent: "Bob", reason: null }]);
    expect(inTarget()).toEqual([]);
    // Accepting something else is not accepting this; the same review still answers.
    expect((await service.applyRun("p", "r2", review.previewId, ["server.js"], ["other.js"])).applied).toEqual([]);
    const second = await service.applyRun("p", "r2", review.previewId, ["server.js"], ["history.js"]);
    expect(second).toMatchObject({ applied: ["server.js"], missing: [] });
  });

  it("names a file of the same run that was not selected, and is quiet when it is", async () => {
    setup();
    run("r1", "done", [{ id: "t2", files: { "match.js": "exports.m = 1;\n" }, approved: false }, { id: "t5", files: { "match.test.js": "require('./match');\n" } }]);
    expect((await apply("r1", ["match.test.js"])).missing).toMatchObject([{ path: "match.js", state: "waiting", here: true, runId: "r1" }]);
    expect(await apply("r1", ["match.js", "match.test.js"])).toMatchObject({ applied: ["match.js", "match.test.js"], missing: [] });
  });

  it("is quiet when the folder has the file, whatever its case, and tells when its version there is older", async () => {
    setup();
    write(target, { "History.js": "exports.list = () => [];\n" });
    run("r1", "done", [{ id: "t1", files: server }]);
    expect(await apply("r1", ["server.js"])).toMatchObject({ applied: ["server.js"], missing: [] });
    write(target, { "lib.js": "exports.a = 1;\n" });
    run("r2", "stopped", [{ id: "t1", files: { "lib.js": "exports.a = 1; exports.b = 2;\n" } }]);
    run("r3", "done", [{ id: "t1", files: { "use.js": "require('./lib').b;\n" } }]);
    expect((await apply("r3", ["use.js"])).missing).toMatchObject([{ path: "lib.js", state: "waiting", outdated: true, runId: "r2" }]);
  });

  it("says when the file's task did not pass", async () => {
    setup();
    run("r1", "failed", [{ id: "t1", files: history, status: "failed", approved: false }, { id: "t2", files: server }]);
    expect((await apply("r1", ["server.js"])).missing).toMatchObject([{ path: "history.js", state: "blocked", here: false }]);
  });

  it("reads a page's own scripts and styles, not addresses or server routes", async () => {
    setup();
    run("r1", "stopped", [{ id: "t1", files: { "public/app.js": "1;\n", "public/styles.css": "a{}\n" } }]);
    run("r2", "done", [{ id: "t1", files: { "public/index.html": '<link rel="stylesheet" href="styles.css?v=2"><script src="/app.js"></script><script src="/socket.io/socket.io.js"></script><script src="https://x.test/a.js"></script><!-- <script src="old.js"></script> -->' } }]);
    expect((await apply("r2", ["public/index.html"])).missing.map((m) => m.path).sort()).toEqual(["public/app.js", "public/styles.css"]);
  });

  it("names a file that is nowhere, but not an optional one or one that was missing before", async () => {
    setup();
    write(target, { "old.js": "require('./generated');\n" });
    run("r1", "done", [{ id: "t1", files: { "new.js": "import x from './gone.js';\n", "old.js": "require('./generated');\nlet y;\n", "opt.js": "try { require('./extra'); } catch {}\nrequire('express');\n" } }]);
    expect((await apply("r1", ["new.js", "old.js", "opt.js"])).missing).toMatchObject([{ path: "gone.js", neededBy: ["new.js"], state: "nowhere" }]);
  });
});

describe("the project-wide list", () => {
  it("asks the same before it writes", () => {
    setup();
    run("r1", "stopped", [{ id: "t1", files: history }]);
    run("r2", "done", [{ id: "t1", files: server }]);
    const preview = service.previewApply("p", folderId);
    expect(service.apply("p", preview.previewId, ["server.js"])).toMatchObject({ applied: [], missing: [{ path: "history.js", here: true }] });
    expect(service.apply("p", preview.previewId, ["server.js", "history.js"]).applied.sort()).toEqual(["history.js", "server.js"]);
  });
});

describe("delivery into 0rqestra's own copy", () => {
  it("holds back what needs a waiting file, and what needs that, and delivers the rest", async () => {
    setup(true);
    run("r1", "stopped", [{ id: "t1", files: history }]);
    run("r2", "done", [{ id: "t1", files: { ...server, "main.js": "require('./server');\n", "readme.md": "hi\n" } }]);
    await service.deliveries();
    expect(inTarget()).toEqual(["readme.md"]);
    expect(service.pendingByRun("p").r2).toMatchObject({ pending: 2, current: 2 });
  });

  it("does not move the finished half of a pair whose other task failed", async () => {
    setup(true);
    run("r1", "failed", [{ id: "t1", files: history, status: "failed", approved: false }, { id: "t2", files: server }]);
    await service.deliveries();
    expect(inTarget()).toEqual([]);
  });

  it("delivers a run whose files hold together, and one that imports what no agent made", async () => {
    setup(true);
    run("r1", "done", [{ id: "t1", files: history }, { id: "t2", files: { ...server, "gen.js": "require('./generated');\n" } }]);
    await service.deliveries();
    expect(inTarget()).toEqual(["gen.js", "history.js", "server.js"]);
  });
});
