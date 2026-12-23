import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { changesNote, changesSince, snapshotFolder } from "./work-changes";

let dir: string;
const write = (rel: string, text: string) => { const f = path.join(dir, ...rel.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-changes-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

describe("what a reply changed", () => {
  it("lists new, changed and removed files in a folder without git, and only this reply's", () => {
    write("a.txt", "a"); write("keep.txt", "k"); write("gone.txt", "g"); write("node_modules/x.js", "x");
    const before = snapshotFolder(dir);
    write("a.txt", "longer"); write("src/new.ts", "n"); fs.rmSync(path.join(dir, "gone.txt")); write("node_modules/y.js", "y");
    expect(changesSince(before)).toEqual([{ path: "a.txt", change: "changed" }, { path: "gone.txt", change: "removed" }, { path: "src/new.ts", change: "new" }]);
  });
  it("says plainly when nothing changed", () => {
    write("a.txt", "a");
    const before = snapshotFolder(dir);
    const changes = changesSince(before)!;
    expect(changesNote(dir, changes)).toBe(`No files were changed in ${path.basename(dir)} by this reply.`);
  });
  it("gives up (null) on a folder too large to compare, so git status is used instead", () => {
    write("a.txt", "a"); write("b.txt", "b");
    expect(changesSince(snapshotFolder(dir, 1))).toBeNull();
  });
  it("writes the list the chat folds into changed files", () => {
    const note = changesNote("/x/app", Array.from({ length: 22 }, (_, i) => ({ path: `f${i}.txt`, change: "new" as const })));
    expect(note.split("\n")[0]).toBe("Changed in app by this reply:");
    expect(note.split("\n").at(-1)).toBe("- and 2 more");
  });
});
