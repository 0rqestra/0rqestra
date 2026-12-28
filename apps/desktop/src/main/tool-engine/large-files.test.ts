import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceGuard } from "./guard";
import { runTool, TOOL_OUTPUT, TOOLS, type ToolContext } from "./tools";

// Large files and large projects through the agents' file tools.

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

describe("read_file on a large file", () => {
  it("gives whole lines that fit in one answer and says which line to go on from, to the end of the file", async () => {
    const lines = Array.from({ length: 1500 }, (_, i) => `const value${i + 1} = "${"x".repeat(40)}";`);
    put("big.ts", lines.join("\n"));
    const ctx = context();
    const got: string[] = [];
    let calls = 0;
    for (let start: number | null = 1; start !== null; calls++) {
      const answer = await use(ctx, "read_file", { path: "big.ts", start_line: start });
      expect(answer.length).toBeLessThanOrEqual(TOOL_OUTPUT);
      got.push(...answer.split("\n").filter((l) => /^ *\d+ {2}/.test(l)).map((l) => l.slice(7)));
      const next = /read from line (\d+)/.exec(answer);
      start = next ? Number(next[1]) : null;
    }
    expect(got).toEqual(lines);
    expect(calls).toBeLessThan(8);
  });

  it("says a page is unchanged only for the lines it gave, and points to the rest", async () => {
    put("big.ts", Array.from({ length: 1500 }, () => "x".repeat(60)).join("\n"));
    const ctx = context();
    const next = Number(/read from line (\d+)/.exec(await use(ctx, "read_file", { path: "big.ts" }))![1]);
    const again = await use(ctx, "read_file", { path: "big.ts" });
    expect(again).toContain(`lines 1-${next - 1} are unchanged`);
    expect(again).toContain(`Read on from line ${next}.`);
  });

  it("still gives a file whose only line is longer than an answer", async () => {
    put("min.js", "a".repeat(50_000));
    expect((await use(context(), "read_file", { path: "min.js" })).length).toBeGreaterThan(TOOL_OUTPUT);
  });
});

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
