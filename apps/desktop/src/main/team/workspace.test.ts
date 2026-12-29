import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RunSnapshot, undoRun } from "./history.js";
import { writeFiles } from "./workspace.js";

let project: string;
let ws: string;
let other: string;
beforeEach(() => {
  project = fs.mkdtempSync(path.join(os.tmpdir(), "orq-workspace-"));
  ws = path.join(project, "workspace");
  fs.mkdirSync(ws);
  other = path.join(project, "other.txt");
  fs.writeFileSync(other, "untouched");
});
afterEach(() => fs.rmSync(project, { recursive: true, force: true }));

// Links need a special right on Windows.
describe.skipIf(process.platform === "win32")("writing an agent's files", () => {
  const leftover = () => fs.symlinkSync(other, path.join(ws, "a.txt.orqestra-tmp"));

  it("changes only the named file, whatever lies next to it", () => {
    leftover();
    writeFiles(ws, [{ path: "a.txt", content: "new" }]);
    expect(fs.readFileSync(other, "utf8")).toBe("untouched");
    expect(fs.lstatSync(path.join(ws, "a.txt")).isFile()).toBe(true);
    expect(fs.readFileSync(path.join(ws, "a.txt"), "utf8")).toBe("new");
  });

  it("undo changes only the named file, whatever lies next to it", () => {
    writeFiles(ws, [{ path: "a.txt", content: "one" }]);
    new RunSnapshot(ws, "r1", "goal", () => 1).before(["a.txt"]);
    writeFiles(ws, [{ path: "a.txt", content: "two" }]);
    leftover();
    undoRun(ws, "r1");
    expect(fs.readFileSync(other, "utf8")).toBe("untouched");
    expect(fs.readFileSync(path.join(ws, "a.txt"), "utf8")).toBe("one");
    expect(fs.lstatSync(path.join(ws, "a.txt")).isFile()).toBe(true);
  });
});
