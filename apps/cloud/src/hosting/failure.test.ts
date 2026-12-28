import { describe, expect, it } from "vitest";
import { buildBoxFault, diagnoseBuild, diagnoseStart, scrubSecrets, type ContainerEnd } from "./failure";

// The messages below are what Node 22 (the hosting image) prints, with the project mounted at /app.
const ended = (log: string, more: Partial<ContainerEnd> = {}): ContainerEnd => ({ running: false, exitCode: 1, oomKilled: false, log: log.split("\n").filter(Boolean), ...more });
const where = { port: 3000, memoryMb: 512 };

const esmMissing = `node:internal/modules/esm/resolve:275
    throw new ERR_MODULE_NOT_FOUND(
Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/app/match.js' imported from /app/server.js
    at finalizeResolution (node:internal/modules/esm/resolve:275:11) {
  code: 'ERR_MODULE_NOT_FOUND',
  url: 'file:///app/match.js'
}
Node.js v22.24.0`;

const cjsMissing = `node:internal/modules/cjs/loader:1433
  throw err;
Error: Cannot find module './match'
Require stack:
- /app/src/server.cjs
    at Function._resolveFilename (node:internal/modules/cjs/loader:1430:15) {
  code: 'MODULE_NOT_FOUND',
  requireStack: [ '/app/src/server.cjs' ]
}`;

describe("why a hosted project did not start", () => {
  it("names a missing file and who imports it, not just the port", () => {
    expect(diagnoseStart(ended(esmMissing), where)).toMatchObject({ kind: "missing_file", file: "match.js", summary: "Missing required module: match.js, imported by server.js." });
  });

  it("reads the CommonJS form too", () => {
    expect(diagnoseStart(ended(cjsMissing), where)).toMatchObject({ kind: "missing_file", file: "src/match", summary: "Missing required module: ./match, imported by src/server.cjs." });
  });

  it("tells a package that is not installed from a missing file", () => {
    const f = diagnoseStart(ended("Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'express' imported from /app/server.js"), where);
    expect(f).toMatchObject({ kind: "missing_dependency", file: null, summary: "Missing package: express, imported by server.js. It is not installed." });
    expect(f.action).toContain("dependencies in package.json");
  });

  it("points at a syntax error's file and line", () => {
    const log = "file:///app/game/rules.js:12\nconst x = ;\nSyntaxError: Unexpected token ';'\n    at compileSourceTextModule (node:internal/modules/esm/utils:346:16)";
    expect(diagnoseStart(ended(log), where)).toMatchObject({ kind: "syntax_error", file: "game/rules.js", summary: "Syntax error in game/rules.js line 12: Unexpected token ';'." });
  });

  it("says when the app writes to its own read-only folder", () => {
    const f = diagnoseStart(ended("Error: EROFS: read-only file system, open '/app/scores.json'"), where);
    expect(f).toMatchObject({ kind: "read_only", file: "scores.json" });
    expect(f.action).toContain("/tmp");
  });

  it("says when the app listens on another port than the one it is given", () => {
    const f = diagnoseStart(ended("Server listening on http://localhost:8080", { running: true, exitCode: null }), where);
    expect(f).toMatchObject({ kind: "wrong_port", summary: "The server listens on port 8080, but it was given port 3000." });
  });

  it("says when the machine stopped it for using too much memory", () => {
    expect(diagnoseStart(ended("", { exitCode: 137, oomKilled: true }), where)).toMatchObject({ kind: "out_of_memory", summary: "The server ran out of memory (its limit is 512 MB)." });
  });

  it("quotes the last error when nothing else is recognised", () => {
    const log = "starting\nTypeError: rooms.join is not a function\n    at file:///app/server.js:8:3";
    expect(diagnoseStart(ended(log), where)).toMatchObject({ kind: "crashed", summary: "The server stopped with exit code 1: TypeError: rooms.join is not a function" });
  });

  it("says a running server that answers nothing apart from one that stopped", () => {
    expect(diagnoseStart(ended("warming up", { running: true, exitCode: null }), where)).toMatchObject({ kind: "no_answer" });
    expect(diagnoseStart(ended("done", { exitCode: 0 }), where)).toMatchObject({ kind: "crashed", summary: "The start command ended without keeping a server running." });
  });

  it("finds a missing file that stops a build too, and otherwise quotes the build's error", () => {
    expect(diagnoseBuild(['error during build:', 'Could not resolve "./match" from "src/main.js"'], "npm run build failed (exit 1).")).toMatchObject({ kind: "missing_file", file: "src/match", summary: "Missing required module: ./match, imported by src/main.js." });
    expect(diagnoseBuild(["npm error code EUSAGE", "npm error `npm ci` can only install packages when your package.json and package-lock.json are in sync."], "npm ci failed (exit 1).")).toMatchObject({ kind: "build", summary: "npm ci failed (exit 1). npm error `npm ci` can only install packages when your package.json and package-lock.json are in sync." });
  });

  it("does not blame the project for the server's own network, disk or build box", () => {
    for (const [log, error] of [
      [["npm error code EAI_AGAIN", "npm error request to https://registry.npmjs.org/x failed, reason: getaddrinfo EAI_AGAIN registry.npmjs.org"], "npm ci failed (exit 1)."],
      [["npm error network request to https://registry.npmjs.org/x failed, reason: read ECONNRESET"], "npm ci failed (exit 1)."],
      [["Error: ENOSPC: no space left on device, write"], "npm run build failed (exit 1)."],
      [[], "The build box could not start: docker: cannot connect to the Docker daemon."],
    ] as [string[], string][]) {
      expect(diagnoseBuild(log, error)).toMatchObject({ kind: "start", file: null });
      expect(buildBoxFault(log, error)).toBe(true);
    }
    // A package that does not exist, or a build that tries to reach its own database, is the project's to fix.
    for (const log of [["npm error code E404", "npm error 404 Not Found - GET https://registry.npmjs.org/nope - Not found"], ["Error: connect ECONNREFUSED 127.0.0.1:5432"]]) {
      expect(buildBoxFault(log, "npm ci failed (exit 1).")).toBe(false);
      expect(diagnoseBuild(log, "npm ci failed (exit 1).").kind).not.toBe("start");
    }
  });

  it("takes keys, tokens and passwords out of every line it quotes", () => {
    const line = "connect failed postgres://app:hunter2secret@db:5432 key=sk-proj-abcdefghijklmnopqrstuvwxyz Authorization: Bearer abcdef0123456789abcdef";
    const clean = scrubSecrets(line);
    expect(clean).not.toMatch(/hunter2secret|sk-proj-abcdefghij|abcdef0123456789abcdef/);
    expect(clean).toContain("postgres://");
    expect(diagnoseStart(ended(`Error: ${line}`), where).summary).not.toMatch(/hunter2secret/);
  });
});
