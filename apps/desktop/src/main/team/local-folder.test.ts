import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccessService } from "../access/access-service.js";
import { AccessStore } from "../access/access-store.js";
import { useAccess } from "../access/registry.js";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { useWorkspaces, Workspaces } from "../workspace/index.js";
import { TeamService } from "./team-service.js";

// A project whose files are in a folder the person chose on this computer: the team reads that folder as it is now,
// while its own files are written in the app's folder until the person applies them.

class Tool implements ProviderAdapter {
  requests: ChatRequest[] = [];
  constructor(readonly id: ProviderId, private readonly answer: string) {}
  async status(): Promise<ProviderStatus> { throw new Error("unused"); }
  chat(request: ChatRequest) {
    this.requests.push(request);
    const q = new EventQueue<ChatEvent>();
    q.push({ type: "completed", text: this.answer, usage: { inputTokens: 1, outputTokens: 1 }, limits: [] });
    q.end();
    return { events: q, stop() {} };
  }
}

const bo = { id: "b1", name: "Bo", role: "Builder", priority: 1, tool: "codex", model: null, effort: null, agentKey: "bo" };
const vera = { id: "r1", name: "Vera", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null, agentKey: "vera" };
const agents = [bo, vera];
const plan = { goal: "g", tasks: [{ id: "t1", title: "Write", role: "Builder", goal: "Write out.md", dependsOn: [], deliverables: ["out.md"], handoff: { references: [{ file: "docs/spec.md", why: "the spec", full: true }], acceptance: ["done"] } }] };

let dir: string, folder: string, run: string, store: AccessStore, access: AccessService, codex: Tool, service: TeamService;
const spec = () => path.join(folder, "docs", "spec.md");
const own = () => path.join(run, "docs", "spec.md");
const request = (more: object = {}) => ({ runId: "run-1", projectId: "p1", agents, plan, ...more });
const tick = (key: string) => store.setAgent("p1", key, { read: true, write: true });
const refresh = () => service.refreshFromFolder(request(), path.join(dir, "records"));
beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-team-local-")));
  folder = path.join(dir, "MyApp");
  run = path.join(dir, "run");
  fs.mkdirSync(path.join(folder, "docs"), { recursive: true });
  fs.mkdirSync(run);
  fs.writeFileSync(spec(), "SPEC-V1\n");
  store = new AccessStore(path.join(dir, "data"));
  store.setFolderWrite("p1", store.addFolder("p1", folder).folders[0]!.id, true);
  access = new AccessService(store, () => run, undefined, undefined, { branchOf: async () => null });
  useAccess(access);
  useWorkspaces(new Workspaces(path.join(dir, "app"), { appDir: () => run, checkoutFor: () => null, grantedFolders: (id) => store.project(id).folders, repoOf: () => null }));
  codex = new Tool("codex", '<orqestra-file path="out.md">\nhello\n</orqestra-file>\n<orqestra-brief>{"summary":"x","verified":[],"unresolved":[]}</orqestra-brief>');
  service = new TeamService({ codex, claude: new Tool("claude", '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>') }, () => run, () => dir);
});
afterEach(() => {
  useAccess(null);
  useWorkspaces(null);
  fs.rmSync(dir, { recursive: true, force: true });
});
const start = () => new Promise<void>((done) => { service.start(request(), (_id, e) => { if (e.type === "run-finished") done(); }); });

// An earlier run delivered the file.
function deliver(content: string, runId = "r0") {
  fs.mkdirSync(path.dirname(own()), { recursive: true });
  fs.writeFileSync(own(), content);
  access.recordFiles("p1", runId, "t0", "bo", "Bo", ["docs/spec.md"]);
  access.runEvent("p1", runId, { type: "task", taskId: "t0", status: "done" });
}
async function applied(content: string) {
  deliver(content);
  const review = await access.reviewRun("p1", "r0");
  expect((await access.applyRun("p1", "r0", review.previewId, ["docs/spec.md"])).applied).toEqual(["docs/spec.md"]);
}

describe("reading the person's folder", () => {
  it("gives a plan's files to a team whose every agent is ticked", async () => {
    tick("bo"); tick("vera");
    await start();
    expect(codex.requests[0]!.text).toContain("SPEC-V1");
  });

  it("also from a folder that is only read", async () => {
    store.setFolderWrite("p1", store.project("p1").folders[0]!.id, false);
    tick("bo"); tick("vera");
    await start();
    expect(codex.requests[0]!.text).toContain("SPEC-V1");
  });

  it("gives them to a team without any ticks", async () => {
    await start();
    expect(codex.requests[0]!.text).toContain("SPEC-V1");
  });

  it("refuses while one agent may not read the folder, and says so", () => {
    store.setAgent("p1", "vera", {});
    expect(() => service.prepare(request())).toThrow(/not every agent may read that folder/);
    tick("bo");
    expect(() => service.prepare(request())).toThrow(/not every agent may read that folder/);
  });

  it("stops giving files when a tick is taken away, and never gives secrets", () => {
    fs.writeFileSync(path.join(folder, ".env"), "KEY=secret");
    tick("bo"); tick("vera");
    const library = access.library("p1", folder, () => ["bo", "vera"])!;
    expect(library.sharedFiles(10)).toEqual(["docs/spec.md"]);
    expect(library.file("Bo", ".env", 100)).toBeNull();
    store.setAgent("p1", "vera", {});
    expect(library.sharedFiles(10)).toEqual([]);
    expect(library.file("Bo", "docs/spec.md", 100)).toBeNull();
  });
});

describe("what the person changed in the folder since an earlier run", () => {
  beforeEach(() => { tick("bo"); tick("vera"); });

  it("reaches the next run, every time", async () => {
    await applied("SPEC-V2\n");
    for (const text of ["EDITED-1\n", "EDITED-2\n"]) {
      fs.writeFileSync(spec(), text);
      expect(refresh()).toEqual(["docs/spec.md"]);
      expect(fs.readFileSync(own(), "utf8")).toBe(text);
    }
    await start();
    expect(codex.requests[0]!.text).toContain("EDITED-2");
    expect(codex.requests[0]!.text).not.toContain("SPEC-V2");
  });

  it("removes a file the person removed, but nothing when the whole folder is away", async () => {
    await applied("SPEC-V2\n");
    fs.renameSync(folder, `${folder}-away`);
    expect(refresh()).toEqual([]);
    expect(fs.existsSync(own())).toBe(true);
    fs.renameSync(`${folder}-away`, folder);
    fs.rmSync(spec());
    expect(refresh()).toEqual(["docs/spec.md"]);
    expect(fs.existsSync(own())).toBe(false);
  });

  it("never replaces a delivery that waits for review, or a file of unknown origin", () => {
    deliver("WAITING\n");
    fs.writeFileSync(path.join(run, "notes.md"), "mine\n");
    fs.writeFileSync(path.join(folder, "notes.md"), "other\n");
    expect(refresh()).toEqual([]);
    expect(fs.readFileSync(own(), "utf8")).toBe("WAITING\n");
    expect(fs.readFileSync(path.join(run, "notes.md"), "utf8")).toBe("mine\n");
    expect(fs.readFileSync(spec(), "utf8")).toBe("SPEC-V1\n");
  });

  it("does not follow a link in the folder", async () => {
    await applied("SPEC-V2\n");
    fs.writeFileSync(path.join(dir, "outside.md"), "OUTSIDE\n");
    fs.rmSync(spec());
    try { fs.symlinkSync(path.join(dir, "outside.md"), spec()); } catch { return; } // Windows without the right to make links
    expect(refresh()).toEqual([]);
    expect(fs.readFileSync(own(), "utf8")).toBe("SPEC-V2\n");
  });

  it("copies nothing the agents may not read", async () => {
    await applied("SPEC-V2\n");
    fs.writeFileSync(spec(), "EDITED\n");
    store.setAgent("p1", "vera", {});
    expect(refresh()).toEqual([]);
    expect(fs.readFileSync(own(), "utf8")).toBe("SPEC-V2\n");
  });
});

describe("a finished run's files", () => {
  const withFolder = () => {
    access = new AccessService(store, () => run, undefined, undefined, { branchOf: async () => null, primaryFor: () => folder, backupDir: path.join(dir, "replaced") });
    useAccess(access);
    tick("bo"); tick("vera");
  };
  const code = { ...plan, tasks: [{ ...plan.tasks[0]!, goal: "Write out.js", deliverables: ["out.js"] }] };
  const work = async (runId: string, text: string) => {
    service = new TeamService({ codex: new Tool("codex", `<orqestra-file path="out.js">\n${text}\n</orqestra-file>\n<orqestra-brief>{"summary":"x","verified":[],"unresolved":[]}</orqestra-brief>`), claude: new Tool("claude", '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>') }, () => run, () => dir);
    await new Promise<void>((done) => { service.start(request({ runId, plan: code }), (_id, e) => { if (e.type === "run-finished") done(); }); });
    await new Promise((r) => setTimeout(r, 20));
    await access.deliveries();
  };
  const out = () => path.join(folder, "out.js");

  it("are in the person's folder without Apply, over an earlier run's version, and Undo takes them out", async () => {
    withFolder();
    await work("run-1", "export const a = 1;");
    expect(access.pendingByRun("p1")).toMatchObject({ "run-1": { pending: 0, applied: 1 } });
    expect(fs.readFileSync(out(), "utf8")).toContain("a = 1");
    await work("run-2", "export const a = 2;");
    expect(fs.readFileSync(out(), "utf8")).toContain("a = 2");
    expect(service.undo({ projectId: "p1", runId: "run-2" })).toEqual({ restored: ["out.js"], removed: [] });
    expect(fs.readFileSync(out(), "utf8")).toContain("a = 1");
    fs.writeFileSync(out(), "mine\n");
    expect(service.undo({ projectId: "p1", runId: "run-1" })).toMatchObject({ removed: ["out.js"], kept: ["out.js"] });
    expect(fs.readFileSync(out(), "utf8")).toBe("mine\n");
  });
});
