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

describe("a package.json and the file it starts", () => {
  const pkg = { "package.json": JSON.stringify({ scripts: { start: "node server.js" } }) };

  it("is not delivered by itself while that file is held for review", async () => {
    setup();
    run("r1", "done", [{ id: "t1", files: server, approved: false }, { id: "t2", files: pkg }]);
    const review = await service.reviewRun("p", "r1");
    const out = await service.applyRun("p", "r1", review.previewId, ["package.json"]);
    expect(out.missing).toMatchObject([{ path: "server.js", neededBy: ["package.json"], state: "waiting" }]);
    expect(inTarget()).toEqual([]);
  });

  it("does not ask for a build output that nobody delivered", async () => {
    setup();
    write(workspace, { "dist/server.js": "" });
    run("r1", "done", [{ id: "t1", files: { "package.json": JSON.stringify({ main: "dist/server.js", scripts: { build: "tsc", start: "node dist/server.js" } }) } }]);
    expect((await apply("r1", ["package.json"])).applied).toEqual(["package.json"]);
  });
});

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

// The game that could not be deployed: the server imports lobby, lobby imports match, and match never passed review.
describe("files held back from 0rqestra's own copy", () => {
  const lobby = { "lobby.js": "require('./match');\n" };
  const index = { "index.js": "require('./lobby');\n" };
  const match = { "match.js": "exports.m = 1;\n" };
  const chain = async () => {
    setup(true);
    run("r1", "failed", [{ id: "t3", files: match, status: "failed", approved: false }, { id: "t4", files: lobby }]);
    run("r2", "done", [{ id: "t1", files: index }]);
    await service.deliveries();
    expect(inTarget()).toEqual([]);
  };
  const fix = async () => {
    run("r3", "done", [{ id: "t1", files: { "match.js": "exports.m = 2;\n" } }]);
    await service.deliveries();
  };

  it("are named with why", async () => {
    await chain();
    expect(service.pendingByRun("p").r1!.held).toEqual(expect.arrayContaining([
      { path: "lobby.js", why: "It needs match.js, which is not in the project.", needsTeam: true },
      { path: "match.js", why: expect.stringContaining("Its task did not pass"), needsTeam: true },
    ]));
    expect(service.pendingByRun("p").r2).toMatchObject({ project: true, held: [{ path: "index.js", why: "It needs lobby.js, which is not in the project." }] });
  });

  it("follow once a later run brings what they need", async () => {
    await chain();
    await fix();
    expect(inTarget()).toEqual(["index.js", "lobby.js", "match.js"]);
    expect(service.pendingByRun("p").r2!.held).toBeUndefined();
  });

  it("never include one that no reviewer approved, or that was stopped", async () => {
    setup(true);
    run("r1", "done", [{ id: "t0", files: match, status: "failed", approved: false }, { id: "t1", files: lobby, status: "unverified", approved: false }]);
    run("r2", "stopped", [{ id: "t1", files: index }]);
    await service.deliveries();
    await fix();
    expect(inTarget()).toEqual(["match.js"]);
    expect(service.pendingByRun("p").r1!.held).toMatchObject([{ path: "lobby.js", why: "No reviewer approved it." }]);
  });

  it("never overwrite a newer file, and never carry content other than the approved", async () => {
    await chain();
    write(target, { "lobby.js": "// newer\n" });
    write(workspace, { "index.js": "require('./lobby'); // changed since the review\n" });
    await fix();
    expect(inTarget()).toEqual(["lobby.js", "match.js"]);
    expect(fs.readFileSync(path.join(target, "lobby.js"), "utf8")).toBe("// newer\n");
  });

  it("are tried again when the person asks, without touching the team's files", async () => {
    await chain();
    await service.finishRun("p", "r2");
    expect(inTarget()).toEqual([]);
    expect(fs.readFileSync(path.join(workspace, "index.js"), "utf8")).toBe(index["index.js"]);
  });

  const unreviewed = async () => {
    setup(true);
    run("r1", "done", [{ id: "t0", files: match, status: "failed", approved: false }, { id: "t1", files: lobby, status: "unverified", approved: false }]);
    await service.deliveries();
    await fix();
  };

  it("are not published by Finish when no reviewer approved them", async () => {
    await unreviewed();
    await service.finishRun("p", "r1");
    expect(inTarget()).toEqual(["match.js"]);
  });

  it("are not published by the same run finishing again when no reviewer approved them", async () => {
    await unreviewed();
    service.runEvent("p", "r1", { type: "run-finished", status: "done" });
    await service.deliveries();
    expect(inTarget()).toEqual(["match.js"]);
  });

  it("still follow when their finished run is only rebuilt to be shown", async () => {
    await chain();
    service.runStarting("p", "r1"); // after a restart: no events follow
    await fix();
    expect(inTarget()).toEqual(["index.js", "lobby.js", "match.js"]);
  });

  it("wait while their run is at work again", async () => {
    await chain();
    service.runEvent("p", "r1", { type: "task", taskId: "t3", status: "working" });
    await fix();
    expect(inTarget()).toEqual(["match.js"]);
    service.runEvent("p", "r1", { type: "run-finished", status: "done" });
    await service.deliveries();
    expect(inTarget()).toEqual(["index.js", "lobby.js", "match.js"]);
  });
});

describe("a local project whose files were moved to 0rqestra Cloud", () => {
  const files = { "server.js": "require('./lobby');\n", "lobby.js": "exports.l = 1;\n", "extra.js": "exports.e = 1;\n" };
  // No folder while local: the team's files stay in its workspace. The move copies some of them into the cloud copy.
  async function moved(copied: Record<string, string>) {
    let cloud = false;
    store = new AccessStore(path.join(dir, "data"), () => (cloud ? target : null));
    service = new AccessService(store, () => workspace, () => {}, () => null, { branchOf: async () => null });
    run("r1", "done", [{ id: "t1", files }]);
    await service.deliveries();
    write(target, copied);
    const id = store.addFolder("p", target).folders[0]!.id;
    store.setFolderWrite("p", id, true);
    cloud = true;
  }

  it("says nothing about files the project already holds, also after they change there", async () => {
    await moved(files);
    expect(service.pendingByRun("p").r1!.held).toBeUndefined();
    write(target, { "server.js": "// a teammate's later version\n" });
    expect(service.pendingByRun("p").r1!.held).toBeUndefined();
  });

  it("still names a file that is missing there or differs, and writes nothing", async () => {
    await moved({ "server.js": files["server.js"], "lobby.js": "// other\n" });
    expect(service.pendingByRun("p").r1!.held!.map((h) => h.path).sort()).toEqual(["extra.js", "lobby.js"]);
    expect(inTarget()).toEqual(["lobby.js", "server.js"]);
  });
});
