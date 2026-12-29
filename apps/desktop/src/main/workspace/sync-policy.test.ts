import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { parseIgnore, scanWorkspace } from "./sync-policy";

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "orq-ignore-")); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

it("tests a file against few expressions, however many lines the ignore file has", () => {
  expect(parseIgnore(Array.from({ length: 100 }, (_, i) => `*.tmp${i}`).join("\n"), "")).toHaveLength(1);
});

it("keeps the order of the lines: the last one that matches decides, also in a subfolder's own file", () => {
  const files = ["a.log", "keep.log", "docs/b.log", "docs/keep.log", "docs/draft.md", "logs/x.txt", "src/logs", "top/only.txt", "src/top/only.txt"];
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), "x");
  }
  fs.writeFileSync(path.join(root, ".gitignore"), "*.log\n*.bak\n!keep.log\nlogs/\n/top/only.txt\n# comment\n");
  fs.writeFileSync(path.join(root, "docs", ".gitignore"), "keep.log\ndraft.*\n!b.log\n");
  // logs/ is for folders only, so the file src/logs stays; /top/only.txt is for the top folder only.
  expect(scanWorkspace(root).files.map((f) => f.rel).filter((f) => !f.endsWith(".gitignore")).sort()).toEqual(["docs/b.log", "keep.log", "src/logs", "src/top/only.txt"].sort());
});

it("never makes one expression of a very long ignore file: V8 would stop the app", () => {
  const rules = parseIgnore(Array.from({ length: 5000 }, (_, i) => `*.tmp${i}`).join("\n"), "");
  expect(rules).toHaveLength(25);
  expect(rules.filter((r) => r.re.test("a/b.tmp4999"))).toHaveLength(1);
});
