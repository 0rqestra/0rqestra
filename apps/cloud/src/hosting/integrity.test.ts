import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { detectHosting } from "./detect";
import { checkIntegrity } from "./integrity";

// Before anything starts: does the project hold every file and package its server needs? Run after the build, on the version's folder.
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

function check(files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-integrity-"));
  dirs.push(dir);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  const packageJson = files["package.json"] ? JSON.parse(files["package.json"]) : null;
  return checkIntegrity(dir, detectHosting({ packageJson, files: Object.keys(files) }));
}
const pkg = (more: object = {}) => JSON.stringify({ type: "module", scripts: { start: "node server.js" }, ...more });

describe("the check before a version starts", () => {
  it("passes a project whose imports all resolve, packages included", () => {
    expect(check({
      "package.json": pkg({ dependencies: { ws: "^8.0.0" } }), "server.js": 'import http from "node:http";\nimport fs from "fs";\nimport { WebSocketServer } from "ws";\nimport { match } from "./game/match.js";\n',
      "game/match.js": 'import "../util.js";\nexport const match = 1;\n', "util.js": "", "node_modules/ws/package.json": "{}",
    })).toBeNull();
  });

  it("finds an imported file that is not there, and says who imports it", () => {
    expect(check({ "package.json": pkg(), "server.js": 'import { play } from "./match.js";\n' })!.failure).toMatchObject({ kind: "missing_file", file: "match.js", summary: "Missing required module: match.js, imported by server.js." });
  });

  it("finds a missing require deeper in the project", () => {
    expect(check({ "package.json": JSON.stringify({ scripts: { start: "node src/index.js" } }), "src/index.js": 'const rooms = require("./rooms");\n', "src/rooms.js": 'const x = require("./words/list");\n' })!.failure)
      .toMatchObject({ kind: "missing_file", file: "src/words/list", summary: "Missing required module: ./words/list, imported by src/rooms.js." });
  });

  it("sees that a name differs only in its letter case, which a Linux server does not forgive", () => {
    const f = check({ "package.json": pkg(), "server.js": 'import "./Match.js";\n', "match.js": "" })!.failure;
    expect(f.summary).toBe("server.js imports ./Match.js, but the file is named match.js. The server is case sensitive.");
    expect(f).toMatchObject({ kind: "missing_file", file: "Match.js" });
  });

  it("finds an ES module import without its file extension", () => {
    expect(check({ "package.json": pkg(), "server.js": 'import "./match";\n', "match.js": "" })!.failure.summary).toBe("server.js imports ./match without its file extension. An ES module needs ./match.js.");
  });

  it("reads plain .js as an ES module when it uses import, as Node does", () => {
    expect(check({ "server.js": 'import "./match";\n', "match.js": "", "package.json": JSON.stringify({ scripts: { start: "node server.js" } }) })!.failure.kind).toBe("missing_file");
  });

  it("finds a package that is neither installed nor listed", () => {
    expect(check({ "package.json": pkg(), "server.js": 'import express from "express";\n' })!.failure).toMatchObject({ kind: "missing_dependency", summary: "Missing package: express, imported by server.js. It is not in package.json." });
  });

  it("finds a start command whose file is not there", () => {
    expect(check({ "package.json": JSON.stringify({ scripts: { start: "node dist/main.js" } }), "server.js": "" })!.failure).toMatchObject({ kind: "missing_file", file: "dist/main.js", summary: "The start command runs dist/main.js, which is not in the project." });
  });

  it("leaves alone what may not run at startup: optional packages, lazy imports, comments and files nothing reaches", () => {
    expect(check({
      "package.json": JSON.stringify({ scripts: { start: "node server.js" } }),
      "server.js": 'let fast;\ntry {\n  fast = require("bufferutil");\n} catch {}\nasync function later() { return import("./plugins.js"); }\n// require("./old")\n/* import "./older.js" */\nfunction rare() {\n  return require("sharp");\n}\n',
      "scripts/seed.js": 'require("./nothing");\n',
    })).toBeNull();
  });

  it("does not guess what a framework or a page of files runs", () => {
    expect(check({ "package.json": JSON.stringify({ scripts: { start: "next start" }, dependencies: { next: "15" } }) })).toBeNull();
    expect(check({ "index.html": '<script src="app.js"></script>' })).toBeNull();
  });
});
