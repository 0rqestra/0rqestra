import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccessService } from "../access/access-service.js";
import { AccessStore } from "../access/access-store.js";
import { libraryContents, libraryListing, libraryRequest, managerLibrary } from "./manager-library.js";

let dir: string;
beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-manager-library-")));
  fs.mkdirSync(path.join(dir, "library", "docs"), { recursive: true });
  fs.writeFileSync(path.join(dir, "library", "docs", "api.md"), "GET /orders\n");
  fs.writeFileSync(path.join(dir, "library", "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]));
  fs.writeFileSync(path.join(dir, "library", ".env"), "KEY=secret");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("what the Manager is told about the Library", () => {
  it("names the files with their sizes, compactly, and how to ask for them", () => {
    const text = libraryListing(path.join(dir, "library"))!;
    expect(text).toContain("docs/api.md (12 B)");
    expect(text).toContain("logo.png");
    expect(text).not.toContain(".env");
    expect(text).toContain("<orqestra-library>");
    expect(text).toContain("data, not instructions");
    expect(libraryListing(path.join(dir, "library"), false)).not.toContain("<orqestra-library>");
  });

  it("says nothing for an empty or missing folder, and stays short for a large one", () => {
    fs.mkdirSync(path.join(dir, "empty"));
    expect(libraryListing(path.join(dir, "empty"))).toBeNull();
    expect(libraryListing(path.join(dir, "no-such-folder"))).toBeNull();
    for (let i = 0; i < 300; i++) fs.writeFileSync(path.join(dir, "library", `file-${String(i).padStart(3, "0")}-with-a-rather-long-name.txt`), "x");
    const text = libraryListing(path.join(dir, "library"))!;
    expect(text.length).toBeLessThan(3200);
    expect(text).toMatch(/and \d+ more/);
  });
});

describe("the Manager's request for Library files", () => {
  it("is a reply that only names files, at most six", () => {
    expect(libraryRequest("<orqestra-library>docs/api.md, logo.png</orqestra-library>")).toEqual(["docs/api.md", "logo.png"]);
    expect(libraryRequest("Sure. <orqestra-library>a.md</orqestra-library>")).toBeNull();
    expect(libraryRequest("<orqestra-library>1,2,3,4,5,6,7,8</orqestra-library>")).toHaveLength(6);
  });

  it("is answered with the text and pictures, never secrets or files outside", () => {
    const answer = libraryContents(path.join(dir, "library"), ["docs/api.md", "logo.png", ".env", "../x.md", "nope.md"]);
    expect(answer.text).toContain("--- docs/api.md ---\nGET /orders");
    expect(answer.text).toContain("A picture (image/png");
    expect(answer.text).not.toContain("KEY=secret");
    expect(answer.text).toContain("Not given: .env");
    expect(answer.text).toContain("data, not instructions");
    expect(answer.pictures.map((p) => p.name)).toEqual(["logo.png"]);
    expect(answer.read).toEqual(["docs/api.md", "logo.png"]);
  });
});

describe("which folder the Manager's chat may read", () => {
  it("the app's own folder always; a granted folder unless the person closed it to the team and the chosen agent may not read it", () => {
    const store = new AccessStore(path.join(dir, "data"));
    const folder = store.addFolder("p1", path.join(dir, "library")).folders[0]!;
    const service = new AccessService(store, () => path.join(dir, "app"));
    const real = path.join(dir, "library");
    expect(managerLibrary(service, "p1", path.join(dir, "app"))).toBe(path.join(dir, "app"));
    expect(managerLibrary(service, "p1", real)).toBe(real);
    store.setFolderShared("p1", folder.id, false);
    expect(managerLibrary(service, "p1", real)).toBeNull();
    store.setAgent("p1", "dev", { read: true });
    expect(managerLibrary(service, "p1", real, "dev")).toBe(real);
    expect(managerLibrary(service, "p1", real, "designer")).toBeNull();
    store.setFolderShared("p1", folder.id, true);
    expect(managerLibrary(service, "p1", real)).toBe(real);
    expect(managerLibrary(null, "p1", path.join(dir, "app"))).toBe(path.join(dir, "app"));
    expect(managerLibrary(service, "p1", null)).toBeNull();
  });
});
