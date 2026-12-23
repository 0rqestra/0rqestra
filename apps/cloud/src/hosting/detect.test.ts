import { describe, expect, it } from "vitest";
import { detectHosting, parseCommand, parseManual } from "./detect";

const pkg = (o: Record<string, unknown>) => o;

describe("hosting detection", () => {
  it("serves a page of files without a server", () => {
    const p = detectHosting({ packageJson: null, files: ["index.html", "style.css"] });
    expect(p).toMatchObject({ framework: "static", start: null, install: null, staticDir: ".", port: 8080, source: "auto" });
  });

  it("builds a Vite project with no server and serves dist", () => {
    const p = detectHosting({ packageJson: pkg({ devDependencies: { vite: "^6" }, scripts: { build: "vite build", dev: "vite" } }), files: ["package.json", "package-lock.json", "index.html", "src/main.js"] });
    expect(p).toMatchObject({ framework: "vite", install: ["npm", "ci"], build: ["npm", "run", "build"], start: null, staticDir: "dist" });
  });

  it("runs Next.js with its build and start", () => {
    const p = detectHosting({ packageJson: pkg({ dependencies: { next: "15" }, scripts: { build: "next build", start: "next start" } }), files: ["package.json"] });
    expect(p).toMatchObject({ framework: "next", install: ["npm", "install"], build: ["npm", "run", "build"], start: ["npm", "run", "start"], port: 3000, staticDir: null });
  });

  it("runs a Node backend by its start script, or by its server file", () => {
    expect(detectHosting({ packageJson: pkg({ scripts: { start: "node server.js" } }), files: ["package.json", "server.js"] })).toMatchObject({ framework: "node", start: ["npm", "run", "start"] });
    expect(detectHosting({ packageJson: pkg({ dependencies: { express: "5" } }), files: ["package.json", "index.js"] })).toMatchObject({ framework: "node", start: ["node", "index.js"], build: null });
  });

  it("keeps a Vite project that has its own server as a Node project", () => {
    const p = detectHosting({ packageJson: pkg({ devDependencies: { vite: "6" }, scripts: { build: "vite build", start: "node server.js" } }), files: ["package.json", "server.js"] });
    expect(p.framework).toBe("node");
  });

  it("says so when there is nothing to go on", () => {
    expect(detectHosting({ packageJson: null, files: ["notes.txt"] })).toMatchObject({ framework: "unknown", start: null });
    expect(detectHosting({ packageJson: null, files: [] }).reason).toMatch(/by hand/);
  });

  it("gives the same plan for the same files", () => {
    const input = { packageJson: pkg({ scripts: { start: "node a.js" } }), files: ["package.json", "a.js"] };
    expect(detectHosting(input)).toEqual(detectHosting(input));
  });
});

describe("manual config", () => {
  it("overrides the guess and marks it as manual", () => {
    const p = detectHosting({ packageJson: pkg({ scripts: { start: "node a.js" } }), files: ["package.json"], manual: { start: "node dist/main.js", port: 4000, build: "npm run compile" } });
    expect(p).toMatchObject({ source: "manual", start: ["node", "dist/main.js"], build: ["npm", "run", "compile"], port: 4000, staticDir: null });
  });

  it("can turn a step off, and serve a folder when nothing is started", () => {
    const p = detectHosting({ packageJson: pkg({ scripts: { start: "x" } }), files: ["package.json"], manual: { start: null, dir: "public", build: null } });
    expect(p).toMatchObject({ source: "manual", start: null, build: null, staticDir: "public" });
  });

  it("refuses shell text, bad ports, unknown keys and folders outside the project, and keeps the guess", () => {
    for (const bad of [{ start: "node a.js && curl evil.example" }, { start: "node $(x)" }, { start: "a;b" }, { port: 80 }, { port: "3000" }, { strat: "x" }, { dir: "../x" }, { dir: "/etc" }, [1], "x"]) {
      expect(parseManual(bad).ok).toBe(false);
    }
    const p = detectHosting({ packageJson: null, files: ["index.html"], manual: { start: "node a.js; rm -rf /" } });
    expect(p).toMatchObject({ framework: "static", source: "auto" });
    expect(p.reason).toMatch(/Manual config ignored/);
  });

  it("only splits plain words into arguments", () => {
    expect(parseCommand("npm run build")).toEqual(["npm", "run", "build"]);
    for (const bad of ["", " npm", "a  b", "a|b", "a`b`", "a\nb", "a".repeat(201), 7, null]) expect(parseCommand(bad)).toBeNull();
  });
});
