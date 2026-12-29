import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Every folder the person adds is open to the whole team, to read and to change, until the person says otherwise.
const h = vi.hoisted(() => ({ handlers: new Map<string, (...a: unknown[]) => unknown>(), data: "", choice: "" }));
vi.mock("electron", () => ({
  app: { getPath: () => h.data }, shell: { openPath: async () => "" }, dialog: {}, BrowserWindow: class {},
  ipcMain: { handle: (name: string, fn: (...a: unknown[]) => unknown) => h.handlers.set(name, fn) },
}));
vi.mock("../folders/folders-ipc", () => ({ addKnownFolders() {}, folderChoices: { resolve: () => h.choice } }));
import { useWorkspaces, Workspaces } from "../workspace/index.js";
import { registerAccessIpc } from "./access-ipc.js";
import type { AccessService } from "./access-service.js";
import { useAccess } from "./registry.js";

let dir: string, folder: string, access: AccessService, ws: Workspaces, link: string | null;
const call = (name: string, ...a: unknown[]) => h.handlers.get(name)!({}, ...a);
const grantOf = (p = folder) => access.store.project("p1").folders.find((f) => f.path === p)!;
const can = (key: string, p = folder) => access.store.agent("p1", key, p);
beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-team-default-")));
  h.data = path.join(dir, "data");
  folder = h.choice = path.join(dir, "MyApp");
  link = null;
  fs.mkdirSync(folder);
  fs.mkdirSync(h.data);
  fs.writeFileSync(path.join(folder, "a.md"), "hello");
  fs.writeFileSync(path.join(folder, ".env"), "KEY=top-secret");
  access = registerAccessIpc(() => true, () => null, { linkFor: () => (link ? { path: link } : null), ownFolder: () => null, reservedByOthers: () => null });
  ws = new Workspaces(h.data, { grantedFolders: (id) => access.store.project(id).folders, checkoutFor: () => null, repoOf: () => null });
  useWorkspaces(ws);
});
afterEach(() => {
  useWorkspaces(null);
  useAccess(null);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("a folder the person adds", () => {
  it.each(["access:add-folder", "access:setup-folder", "access:add-checkout"])("%s: every agent, also one hired later, may read and change it", async (channel) => {
    link = folder;
    await call(channel, "p1", "choice");
    expect(grantOf().write).toBe(true);
    expect(can("hired-later")).toEqual({ read: true, write: true, commands: false });
    expect(access.gateFor("p1").read("hired-later", "Ny", `${grantOf().id}/a.md`)).toMatchObject({ ok: true });
    expect(ws.resolver.resolve("p1", "direct")).toMatchObject({ dir: folder, blocked: null });
    expect(can(undefined as unknown as string)).toEqual({ read: false, write: false, commands: false });
  });

  it("gives nobody its secret files that way", async () => {
    await call("access:add-folder", "p1", "choice");
    const gate = access.gateFor("p1");
    expect(gate.read("bo", "Bo", `${grantOf().id}/.env`)).toMatchObject({ ok: false });
    expect(JSON.stringify([gate.read("bo", "Bo", grantOf().id), gate.search("bo", "Bo", "top-secret"), access.library("p1", folder)!.sharedFiles(10)])).not.toContain(".env");
  });

  it("keeps what the person chose for the folder when it is added again", async () => {
    await call("access:add-folder", "p1", "choice");
    await call("access:set-folder-write", "p1", grantOf().id, false);
    await call("access:add-folder", "p1", "choice");
    await call("access:setup-folder", "p1", "choice");
    expect(grantOf().write).toBe(false);
  });

  it("applies what an agent without ticks delivers, but not to a folder that is read only", async () => {
    await call("access:add-folder", "p1", "choice");
    fs.writeFileSync(path.join(ws.dir("p1", "team-run"), "new.md"), "new");
    access.recordFiles("p1", "r1", "t1", "bo", "Bo", ["new.md"]);
    access.runEvent("p1", "r1", { type: "task", taskId: "t1", status: "done" });
    expect((await access.reviewRun("p1", "r1")).files[0]).toMatchObject({ status: "ready" });
    access.store.setFolderWrite("p1", grantOf().id, false);
    expect((await access.reviewRun("p1", "r1")).files[0]).toMatchObject({ status: "blocked" });
  });
});

describe("what the person chose wins", () => {
  beforeEach(async () => { await call("access:add-folder", "p1", "choice"); });

  it("an agent made read only, or kept out, stays so also in folders added later", async () => {
    access.store.setAgent("p1", "reader", { read: true, write: false });
    access.store.setAgent("p1", "outside", {});
    const second = h.choice = path.join(dir, "Second");
    fs.mkdirSync(second);
    await call("access:add-folder", "p1", "choice");
    for (const p of [folder, second]) {
      expect(can("reader", p)).toEqual({ read: true, write: false, commands: false });
      expect(can("outside", p).read).toBe(false);
      expect(can("bo", p).write).toBe(true);
    }
    // What one of the team may not read is not handed to the whole team.
    expect(access.library("p1", folder, () => ["bo", "outside"])!.sharedFiles(10)).toEqual([]);
    expect(access.library("p1", folder, () => ["bo", undefined])!.open()).toBe(true);
    expect(access.library("p1", folder, () => ["bo", "reader"])!.sharedFiles(10)).toEqual(["a.md"]);
  });

  it("a folder closed to the team is only for agents with ticks of their own, and can be opened again", () => {
    access.store.setAgent("p1", "ticked", { read: true });
    access.store.setFolderShared("p1", grantOf().id, false);
    expect([can("bo").read, can("ticked").read, access.managerMayRead("p1", folder)]).toEqual([false, true, false]);
    access.store.setFolderShared("p1", grantOf().id, true);
    expect([can("bo").read, access.managerMayRead("p1", folder)]).toEqual([true, true]);
  });

  it("Revoke all agents closes every folder, also for agents hired later", () => {
    access.store.revokeAgents("p1");
    expect(can("hired-later")).toEqual({ read: false, write: false, commands: false });
    expect(access.store.view("p1").defaultAccess).toBeNull();
  });

  it("is what the window shows", () => {
    const shown = () => access.store.view("p1");
    expect(shown()).toMatchObject({ defaultAccess: { read: true, write: true, commands: false }, ownWorkspace: false, folders: [{ everyoneReads: true }] });
    access.store.setAgent("p1", "outside", {});
    expect(shown().folders[0]!.everyoneReads).toBe(false);
    access.store.setFolderShared("p1", grantOf().id, true);
    expect(shown().folders[0]!.everyoneReads).toBe(true);
    expect(can("outside").read).toBe(true);
  });
});
