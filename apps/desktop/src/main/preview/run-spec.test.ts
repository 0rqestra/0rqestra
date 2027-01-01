import { describe, expect, it } from "vitest";
import { manualConfig, parseManualRun, parseRunDeclaration, resolveRunSpec, scriptFor } from "./run-spec.js";

const files = (map: Record<string, unknown>) => (rel: string) => (rel in map ? (typeof map[rel] === "string" ? (map[rel] as string) : JSON.stringify(map[rel])) : null);

describe("how a product runs", () => {
  it("follows orqestra.json first, in the cloud host's format", () => {
    const spec = resolveRunSpec({ read: files({ "orqestra.json": { install: "npm ci", build: "npm run build", start: "npm run serve", port: 4000 }, "package.json": { scripts: { serve: "node server.js", dev: "vite" } }, "package-lock.json": "{}" }) });
    expect(spec).toMatchObject({ how: "server", source: "orqestra.json", install: "npm ci", build: "npm run build", start: "npm run serve", port: 4000, script: "serve", staticDir: null });
    expect(manualConfig(spec)).toEqual({ install: "npm ci", build: "npm run build", start: "npm run serve", port: 4000 });
  });

  it("serves a built folder from orqestra.json, and shows a dev server until it is built", () => {
    const before = resolveRunSpec({ read: files({ "orqestra.json": { build: "npm run build", dir: "dist" }, "package.json": { scripts: { build: "vite build", dev: "vite --host 0.0.0.0 --port 3000" } } }) });
    expect(before).toMatchObject({ how: "static", staticDir: "dist", builtDir: null, script: "dev", install: "npm install" });
    const after = resolveRunSpec({ read: files({ "orqestra.json": { build: "npm run build", dir: "dist" }, "package.json": { scripts: { build: "vite build" } }, "dist/index.html": "<div id=app></div>" }) });
    expect(after).toMatchObject({ how: "static", staticDir: "dist", builtDir: "dist", script: null });
  });

  it("says why an orqestra.json is ignored and falls back to package.json", () => {
    const spec = resolveRunSpec({ read: files({ "orqestra.json": { strat: "npm start" }, "package.json": { scripts: { start: "node server.js" } } }) });
    expect(spec).toMatchObject({ how: "server", source: "package.json", script: "start" });
    expect(spec.reason).toContain('unknown setting "strat"');
    expect(parseManualRun('{"start": "npm start; rm -rf /"}')).toMatchObject({ ok: false });
    expect(parseManualRun('{"dir": "../x"}')).toMatchObject({ ok: false });
  });

  it("starts with the start script, then the dev script", () => {
    expect(resolveRunSpec({ read: files({ "package.json": { scripts: { start: "node server.js", dev: "nodemon server.js" } } }) })).toMatchObject({ how: "server", start: "npm run start", script: "start", source: "package.json" });
    expect(resolveRunSpec({ read: files({ "package.json": { scripts: { dev: "vite" } }, "index.html": "<div></div>" }) })).toMatchObject({ how: "server", start: "npm run dev", script: "dev" });
  });

  it("serves a Vite build's dist folder when it has no server script", () => {
    expect(resolveRunSpec({ read: files({ "package.json": { scripts: { build: "vite build" } }, "index.html": "src", "dist/index.html": "built" }) })).toMatchObject({ how: "static", staticDir: "dist", builtDir: "dist", build: "npm run build" });
  });

  it("serves a page of files", () => {
    expect(resolveRunSpec({ read: files({ "index.html": "<h1>Hi</h1>" }) })).toMatchObject({ how: "static", staticDir: ".", builtDir: ".", source: "files", install: null });
    // A package.json with only a test script next to an index.html is still a page.
    expect(resolveRunSpec({ read: files({ "package.json": { scripts: { test: "vitest" } }, "index.html": "<h1>Hi</h1>" }) })).toMatchObject({ how: "static", staticDir: "." });
  });

  it("says what is missing when nothing says how to run it", () => {
    const none = resolveRunSpec({ read: files({}) });
    expect(none.how).toBe("unknown");
    expect(none.reason).toMatch(/^unknown: there is no orqestra\.json, no package\.json and no index\.html/);
    const built = resolveRunSpec({ read: files({ "package.json": { scripts: { build: "vite build" } } }) });
    expect(built).toMatchObject({ how: "unknown", script: null });
    expect(built.reason).toContain("none of dist, build, out has an index.html");
    expect(resolveRunSpec({ read: files({ "package.json": "{not json" }) }).reason).toContain("package.json is not valid JSON");
  });

  it("uses the plan's declaration when there is no orqestra.json, and says when the sandbox cannot run its command", () => {
    const spec = resolveRunSpec({ read: files({ "package.json": { scripts: { dev: "vite" } } }), declared: { start: "node server.js" } });
    expect(spec).toMatchObject({ how: "server", source: "plan", start: "node server.js", script: null });
    expect(spec.reason).toContain("runs only package.json scripts");
    expect(parseRunDeclaration({ start: "npm start", staticDir: "../up", port: 80, extra: 1 })).toEqual({ start: "npm start" });
    expect(parseRunDeclaration({ start: "a && b" })).toBeNull();
  });

  it("maps a command to the script the sandbox runs", () => {
    const scripts = { start: "node server.js", serve: "vite preview" };
    expect(scriptFor("npm start", scripts)).toBe("start");
    expect(scriptFor("npm run serve", scripts)).toBe("serve");
    expect(scriptFor("node server.js", scripts)).toBe("start");
    expect(scriptFor("npm run missing", scripts)).toBeNull();
  });
});
