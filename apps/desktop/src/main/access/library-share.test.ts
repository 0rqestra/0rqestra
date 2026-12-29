import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { markdownToDocx } from "../docs/docx.js";
import { AccessService } from "./access-service.js";
import { AccessStore } from "./access-store.js";

// The Workspace Library in a folder on this computer: open to every agent (team-default.test.ts) until the person
// closes it. The switch lets every agent read it, whatever its ticks say, and never its secret files.

let dir: string;
let library: string;
let workspace: string;
beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-library-share-")));
  library = path.join(dir, "library");
  workspace = path.join(dir, "workspace");
  for (const d of [path.join(library, "docs"), path.join(library, ".git"), workspace]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(library, "docs", "api.md"), "# API\nGET /orders returns orders.\n");
  fs.writeFileSync(path.join(library, ".env"), "PAYMENT_KEY=orders-secret");
  fs.writeFileSync(path.join(library, "server.pem"), "orders private key");
  fs.writeFileSync(path.join(library, ".git", "config"), "url = https://token@orders");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function setup() {
  const store = new AccessStore(path.join(dir, "data"));
  const folder = store.addFolder("p1", library).folders[0]!;
  store.setFolderShared("p1", folder.id, false);
  const service = new AccessService(store, () => workspace);
  return { store, service, gate: service.gateFor("p1", "run1"), folder };
}

const text = (r: { ok: boolean; content?: string }) => r.content ?? "";

function fileLink(target: string, at: string): boolean {
  try {
    fs.symlinkSync(target, at, "file");
    return true;
  } catch {
    return false; // Windows without developer mode: symbolic file links need admin rights.
  }
}

describe("sharing the Library folder with every agent", () => {
  it("off: an agent without ticks reads nothing", () => {
    const { gate, folder } = setup();
    expect(gate.read("dev", "Dev", `${folder.id}/docs/api.md`)).toMatchObject({ ok: false });
    expect(gate.describe("dev")).toBeNull();
  });

  it("lets every agent read it, never run", () => {
    const { store, gate, folder } = setup();
    store.setFolderShared("p1", folder.id, true);
    expect(gate.read("dev", "Dev", `${folder.id}/docs/api.md`)).toMatchObject({ ok: true, content: expect.stringContaining("GET /orders") });
    expect(store.agent("p1", "dev", folder.path)).toEqual({ read: true, write: true, commands: false });
    expect(gate.folders("dev")).toEqual([{ id: folder.id, path: folder.path }]);
    expect(gate.describe("dev")).toContain("Workspace Library");
    // Something without an agent's key is not one of the project's agents.
    expect(gate.read(undefined, "Nobody", `${folder.id}/docs/api.md`)).toMatchObject({ ok: false });
  });

  it("also covers an agent whose own ticks are all off, and keeps its ticks for the rest", () => {
    const { store, gate, folder } = setup();
    store.setAgent("p1", "quiet", { read: false, write: false, commands: false });
    store.setFolderShared("p1", folder.id, true);
    expect(gate.read("quiet", "Quiet", `${folder.id}/docs/api.md`)).toMatchObject({ ok: true });
    expect(store.agent("p1", "quiet", folder.path).write).toBe(false);
  });

  it("never hands out secret files through the share, by name, link, listing or search", () => {
    const { store, gate, folder } = setup();
    store.setFolderShared("p1", folder.id, true);
    for (const ref of [".env", "server.pem", ".git/config"]) {
      expect(gate.read("dev", "Dev", `${folder.id}/${ref}`), ref).toMatchObject({ ok: false, message: expect.stringMatching(/shared Library never includes/) });
    }
    if (fileLink(path.join(library, ".env"), path.join(library, "notes.txt"))) {
      expect(gate.read("dev", "Dev", `${folder.id}/notes.txt`)).toMatchObject({ ok: false });
    }
    const listing = gate.read("dev", "Dev", folder.id);
    expect(text(listing)).toContain("docs/");
    expect(text(listing)).not.toMatch(/\.env|\.pem|\.git/);
    const found = gate.search("dev", "Dev", "orders");
    expect(text(found)).toContain(`${folder.id}/docs/api.md`);
    expect(text(found)).not.toMatch(/\.env|\.pem|\.git\//);
  });

  it("ends with the switch, with revoking all agents and with the folder", () => {
    const { store, gate, folder } = setup();
    const readable = () => gate.read("dev", "Dev", `${folder.id}/docs/api.md`).ok;
    store.setFolderShared("p1", folder.id, true);
    expect(readable()).toBe(true);
    store.setFolderShared("p1", folder.id, false);
    expect(readable()).toBe(false);
    store.setFolderShared("p1", folder.id, true);
    store.revokeAgents("p1");
    expect(readable()).toBe(false);
    expect(store.view("p1").folders[0]).not.toHaveProperty("readAll");
    store.setFolderShared("p1", folder.id, true);
    store.revokeFolder("p1", folder.id);
    expect(readable()).toBe(false);
  });
});

describe("reading what is in the Library", () => {
  it("gives a Word document as text, a picture as a picture and refuses other binaries", () => {
    const { store, gate, folder } = setup();
    store.setFolderShared("p1", folder.id, true);
    fs.writeFileSync(path.join(library, "docs", "spec.docx"), markdownToDocx("# Spec\n\nThe button is teal.", "Spec"));
    fs.writeFileSync(path.join(library, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]));
    fs.writeFileSync(path.join(library, "app.bin"), Buffer.from([7, 0, 7, 0]));
    expect(text(gate.read("dev", "Dev", `${folder.id}/docs/spec.docx`))).toContain("The button is teal.");
    const logo = gate.read("dev", "Dev", `${folder.id}/logo.png`);
    expect(logo).toMatchObject({ ok: true, picture: { kind: "image", mediaType: "image/png", name: "logo.png", path: path.join(library, "logo.png") } });
    expect(text(logo)).toContain("A picture (image/png");
    expect(gate.read("dev", "Dev", `${folder.id}/app.bin`)).toMatchObject({ ok: false, message: expect.stringMatching(/not a text file/) });
  });
});

describe("the Library folder as a source for team runs", () => {
  it("lists the shared files and turns a plain path into a reference the agent may read", () => {
    const { store, service, folder } = setup();
    expect(service.library("p1", library)!.sharedFiles(100)).toEqual([]);
    expect(service.library("p1", library)!.ref("dev", "docs/api.md")).toBeNull();
    store.setFolderShared("p1", folder.id, true);
    const view = service.library("p1", library)!;
    expect(view.folderId).toBe(folder.id);
    expect(view.sharedFiles(100)).toEqual(["docs/api.md"]);
    expect(view.ref("dev", "docs/api.md")).toBe(`${folder.id}/docs/api.md`);
    for (const path of [".env", "../workspace/x.md", "docs/missing.md", "docs"]) expect(view.ref("dev", path), path).toBeNull();
    // A folder that is not granted to the project has no Library view.
    expect(service.library("p1", workspace)).toBeNull();
  });
});

describe("what the Manager's chat read", () => {
  it("shows in the access log for a folder the person granted, not for the app's own files", () => {
    const { service } = setup();
    service.libraryRead("p1", "Manager", library, ["docs/api.md"]);
    expect(service.recent("p1")).toEqual([expect.objectContaining({ agent: "Manager", action: "read", allowed: true, target: path.join(library, "docs", "api.md"), detail: "from the Workspace Library" })]);
    service.libraryRead("p1", "Manager", workspace, ["report.md"]);
    expect(service.recent("p1")).toHaveLength(1);
  });
});
