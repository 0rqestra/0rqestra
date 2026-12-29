import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkAreas } from "./areas";
import { WorkspaceGuard } from "./guard";
import { runTool, TOOLS, type ToolContext } from "./tools";

// The file tools check a path first and use it after. Other programs may work in the folder at the same time (the
// project's own dev server or tests), so what was checked must still hold when the file is read, written or deleted.

let root: string;
let project: string;
let other: string;
beforeEach(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-tools-")));
  project = path.join(root, "project");
  other = path.join(root, "other");
  fs.mkdirSync(path.join(project, "sub"), { recursive: true });
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(project, "sub", "a.txt"), "inside");
  fs.writeFileSync(path.join(other, "a.txt"), "elsewhere");
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

function context(over: Partial<ToolContext> = {}): ToolContext {
  const areas = new WorkAreas();
  areas.claim("a", "A", null, [""]);
  return {
    agentId: "a", agentName: "A", guard: new WorkspaceGuard(project), areas,
    permissions: { write: true, commands: false, browse: false, delegate: false } as ToolContext["permissions"],
    approve: async () => true, run: async () => ({ code: 0, output: "" }) as never, fetch: async () => { throw new Error("no network"); },
    signal: new AbortController().signal, step: () => {}, changed: () => {}, created: new Set(), team: null, commandSeconds: 1, ...over,
  };
}
const use = (name: string, args: Record<string, unknown>, ctx: ToolContext) => runTool(TOOLS, name, JSON.stringify(args), ctx);
// The folder "sub" becomes a link to another folder.
const moveSub = () => {
  fs.renameSync(path.join(project, "sub"), path.join(project, "was-sub"));
  fs.symlinkSync(other, path.join(project, "sub"));
};

// Links need a special right on Windows.
describe.skipIf(process.platform === "win32")("the file tools when the folder changes while they work", () => {
  it("read a file only where it was checked", async () => {
    const ctx = context();
    const check = ctx.guard.forRead.bind(ctx.guard);
    ctx.guard.forRead = (input) => { const r = check(input); moveSub(); return r; };
    expect((await use("read_file", { path: "sub/a.txt" }, ctx)).content).not.toContain("elsewhere");
  });

  it("write a file only where it was checked", async () => {
    const ctx = context();
    ctx.areas.writeProblem = () => { moveSub(); return null; };
    await use("write_file", { path: "sub/new.txt", content: "x" }, ctx);
    expect(fs.readdirSync(other)).toEqual(["a.txt"]);
  });

  it("write only the named file, whatever lies next to it", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    fs.symlinkSync(path.join(other, "a.txt"), path.join(project, `new.txt.orq-${process.pid}-1700000000000`));
    const r = await use("write_file", { path: "new.txt", content: "x" }, context());
    expect(r.content).toMatch(/^Wrote new\.txt/);
    expect(fs.readFileSync(path.join(other, "a.txt"), "utf8")).toBe("elsewhere");
    expect(fs.lstatSync(path.join(project, "new.txt")).isFile()).toBe(true);
  });

  it("delete a file only where it was checked, also after waiting for the person", async () => {
    await use("delete_file", { path: "sub/a.txt" }, context({ approve: async () => { moveSub(); return true; } }));
    expect(fs.existsSync(path.join(other, "a.txt"))).toBe(true);
  });

  // The last moment there is: the folder moves inside the very call that makes or removes the file.
  const moveDuring = (names: ("openSync" | "writeFileSync" | "unlinkSync" | "rmSync")[], when: (file: string) => boolean) => {
    let moved = false;
    for (const name of names) {
      const original = fs[name].bind(fs) as (...a: unknown[]) => unknown;
      vi.spyOn(fs, name).mockImplementation(((...a: unknown[]) => {
        if (!moved && typeof a[0] === "string" && when(a[0])) { moved = true; moveSub(); }
        return original(...a);
      }) as never);
    }
    return () => moved;
  };
  it("write nothing elsewhere when the folder moves as the file is made", async () => {
    const moved = moveDuring(["openSync", "writeFileSync"], (f) => f.includes("new.txt.orq-"));
    await use("write_file", { path: "sub/new.txt", content: "x" }, context());
    expect(moved()).toBe(true);
    vi.restoreAllMocks();
    expect(fs.readdirSync(other)).toEqual(["a.txt"]);
  });
  // Elsewhere than on Linux this moment stays: Node cannot delete relative to an open folder.
  it.skipIf(process.platform !== "linux")("delete nothing elsewhere when the folder moves as the file is deleted", async () => {
    const moved = moveDuring(["unlinkSync", "rmSync"], (f) => f.endsWith("/a.txt"));
    await use("delete_file", { path: "sub/a.txt" }, context());
    expect(moved()).toBe(true);
    vi.restoreAllMocks();
    expect(fs.existsSync(path.join(other, "a.txt"))).toBe(true);
    expect(fs.existsSync(path.join(project, "was-sub", "a.txt"))).toBe(false);
  });

  it("read and write as usual when nothing moves", async () => {
    const ctx = context();
    expect((await use("read_file", { path: "sub/a.txt" }, ctx)).content).toContain("inside");
    expect((await use("write_file", { path: "sub/a.txt", content: "changed" }, ctx)).content).toMatch(/^Wrote/);
    expect((await use("write_file", { path: "deep/er/b.txt", content: "b" }, ctx)).content).toMatch(/^Wrote/);
    expect(fs.readFileSync(path.join(project, "sub", "a.txt"), "utf8")).toBe("changed");
    expect(fs.readdirSync(path.join(project, "deep", "er"))).toEqual(["b.txt"]);
  });
});
