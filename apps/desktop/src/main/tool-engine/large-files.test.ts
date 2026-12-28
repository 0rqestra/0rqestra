import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceGuard } from "./guard";
import { runTool, TOOLS, type ToolContext } from "./tools";

// Large projects through the agents' file tools.

let dir: string;
beforeEach(() => { dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-big-"))); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};
function context(signal = new AbortController().signal): ToolContext {
  return { agentId: "a", agentName: "A", guard: new WorkspaceGuard(dir), areas: { read() {} }, permissions: {}, step() {}, signal, seen: new Map() } as unknown as ToolContext;
}
const use = async (ctx: ToolContext, name: string, args: object) => (await runTool(TOOLS, name, JSON.stringify(args), ctx)).content;

describe("search_files in a large project", () => {
  it("finds a word past the first 5,000 files, and lets the app's other work run meanwhile", async () => {
    for (let i = 0; i < 26; i++) for (let j = 0; j < 200; j++) put(`src/part${String(i).padStart(2, "0")}/file${j}.ts`, `export const a${j} = 1;\n`);
    put("web/last.ts", "export const needleInTheEnd = 1;\n");
    let turns = 0, done = false;
    const other = () => { turns += 1; if (!done) setImmediate(other); };
    setImmediate(other);
    const found = await use(context(), "search_files", { pattern: "NEEDLEINTHEEND" });
    done = true;
    expect(found).toBe("web/last.ts:1: export const needleInTheEnd = 1;");
    expect(turns).toBeGreaterThan(1);
  }, 60_000);

  it("stops when the run is stopped, and never says there are no matches in files it did not look at", async () => {
    put("a.ts", "x\n");
    put("b.ts", "word\n");
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (now += 1000));
    const stop = new AbortController();
    stop.abort();
    const found = await use(context(stop.signal), "search_files", { pattern: "word" });
    expect(found).toContain("No matches so far.");
    expect(found).toContain("Only the first 0 files were searched");
  });

  it("does not follow a folder that became a link out of the project while it searched", async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "orq-out-"));
    try {
      for (const f of ["1.txt", "2.txt", "3.txt"]) { put(`docs/${f}`, "nothing\n"); fs.writeFileSync(path.join(outside, f), "private word\n"); }
      let now = 0;
      vi.spyOn(performance, "now").mockImplementation(() => (now += 1000));
      setImmediate(() => { fs.rmSync(path.join(dir, "docs"), { recursive: true }); fs.symlinkSync(outside, path.join(dir, "docs"), "junction"); });
      expect(await use(context(), "search_files", { pattern: "word" })).toBe("No matches.");
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});
