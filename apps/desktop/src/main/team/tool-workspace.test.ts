import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parsePlan } from "./plan.js";
import { toolReviewParts, toolSummary, NO_TOOLS_REVIEW, TOOL_REVIEW } from "./tool-prompts.js";
import { mergeManifest, skipFor, ToolCopy, toolDelivery } from "./tool-workspace.js";

let dir: string;
let ws: string;
let copies: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-tool-ws-"));
  ws = path.join(dir, "workspace");
  copies = path.join(dir, "copies");
  fs.mkdirSync(ws);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const put = (root: string, rel: string, content: string | Buffer) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), content); };
const task = parsePlan({ goal: "g", tasks: [{ id: "t1", title: "Page", role: "Builder", goal: "Write the page", dependsOn: [], deliverables: ["index.html", "src/app.js"] }] }, ["Builder"]).tasks[0]!;

describe("a copy of the project for an agent with tools", () => {
  it("copies the project's own files, never secrets, installed packages or git", () => {
    put(ws, "index.html", "<h1>A</h1>");
    put(ws, "src/app.js", "let a = 1;");
    put(ws, ".env", "KEY=secret");
    put(ws, "node_modules/x/index.js", "x");
    put(ws, ".git/config", "[core]");
    const copy = ToolCopy.create(ws, { root: copies, label: "t1" });
    expect(copy.dir.startsWith(copies)).toBe(true);
    expect(copy.read("index.html")).toBe("<h1>A</h1>");
    expect(copy.read("src/app.js")).toBe("let a = 1;");
    for (const gone of [".env", "node_modules/x/index.js", ".git/config"]) expect(fs.existsSync(path.join(copy.dir, gone))).toBe(false);
    expect(copy.changes()).toEqual({ changed: [], deleted: [], unwritable: [] });
    copy.remove();
    expect(fs.existsSync(copy.dir)).toBe(false);
  });

  it("reads back what the agent added, changed and deleted, and what cannot be written as text", () => {
    put(ws, "index.html", "<h1>A</h1>");
    put(ws, "old.txt", "old");
    const copy = ToolCopy.create(ws, { root: copies, label: "t1" });
    put(copy.dir, "index.html", "<h1>B</h1>");
    put(copy.dir, "src/app.js", "new");
    put(copy.dir, "logo.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
    put(copy.dir, ".eslintcache", "{}");
    put(copy.dir, "node_modules/lib/index.js", "installed");
    put(copy.dir, "dist/bundle.js", "built");
    fs.rmSync(path.join(copy.dir, "old.txt"));
    const changes = copy.changes();
    expect(changes.changed).toEqual([{ path: "index.html", content: "<h1>B</h1>", isNew: false }, { path: "src/app.js", content: "new", isNew: true }]);
    expect(changes.deleted).toEqual(["old.txt"]);
    expect(changes.unwritable.map((u) => u.path).sort()).toEqual([".eslintcache", "logo.png"]);
    // A task that delivers into a generated folder keeps that folder.
    expect(skipFor(["dist/app.js"]).has("dist")).toBe(false);
    expect(skipFor([]).has("dist")).toBe(true);
  });

  it("delivers the task's files, refuses the rest, and puts refused changes back", () => {
    put(ws, "index.html", "<h1>A</h1>");
    put(ws, "README.md", "readme");
    const copy = ToolCopy.create(ws, { root: copies, label: "t1" });
    put(copy.dir, "src/app.js", "let b = 2;");
    put(copy.dir, "README.md", "changed by the agent");
    put(copy.dir, "hack.sh", "rm -rf /");
    const d = toolDelivery(task, copy, copy.changes());
    // index.html was already right: it is delivered as it is, so it is not "missing".
    expect(d.files).toEqual([{ path: "index.html", content: "<h1>A</h1>" }, { path: "src/app.js", content: "let b = 2;" }]);
    expect(d.refused.map((r) => r.path).sort()).toEqual(["README.md", "hack.sh"]);
    copy.revert(ws, d.refused.map((r) => r.path));
    expect(copy.read("README.md")).toBe("readme");
    expect(fs.existsSync(path.join(copy.dir, "hack.sh"))).toBe(false);
  });

  it("merges the libraries an agent adds into the project's package.json, reporting conflicts instead of dropping them", () => {
    put(ws, "package.json", JSON.stringify({ name: "app", type: "module", scripts: { start: "vite" }, dependencies: { three: "^0.160.0" } }, null, 2));
    put(ws, "package-lock.json", "{\"lockfileVersion\": 3}");
    const copy = ToolCopy.create(ws, { root: copies, label: "t1" });
    put(copy.dir, "index.html", "<h1>A</h1>");
    put(copy.dir, "src/app.js", "import * as THREE from 'three';");
    put(copy.dir, "package.json", JSON.stringify({ name: "app", type: "commonjs", scripts: { start: "node x.js", build: "vite build" }, dependencies: { three: "^0.160.0", cannon: "^0.6.2" }, devDependencies: { vite: "^5.0.0" } }, null, 2));
    put(copy.dir, "package-lock.json", "{\"lockfileVersion\": 3, \"packages\": {}}");
    const d = toolDelivery(task, copy, copy.changes(), { workspace: ws, dependencies: true });
    expect(d.refused).toEqual([]);
    expect(d.added).toEqual(["package-lock.json", "package.json"]);
    const pkg = JSON.parse(d.files.find((f) => f.path === "package.json")!.content);
    expect(pkg).toEqual({ name: "app", type: "module", scripts: { start: "vite", build: "vite build" }, dependencies: { three: "^0.160.0", cannon: "^0.6.2" }, devDependencies: { vite: "^5.0.0" } });
    expect(d.notes.join(" ")).toContain("scripts.start: kept \"vite\", not \"node x.js\"");
    expect(d.notes.join(" ")).toContain("type: kept the project's value");
    // A lockfile the project changed meanwhile is not written over; without the option nothing beyond the task is taken.
    put(ws, "package-lock.json", "{\"lockfileVersion\": 3, \"other\": true}");
    const later = toolDelivery(task, copy, copy.changes(), { workspace: ws, dependencies: true });
    expect(later.refused).toEqual([{ path: "package-lock.json", why: expect.stringContaining("changed meanwhile") }]);
    expect(toolDelivery(task, copy, copy.changes()).refused.map((r) => r.path).sort()).toEqual(["package-lock.json", "package.json"]);
    expect(mergeManifest("not json", "{}")).toBeNull();
    expect(mergeManifest("{\n    \"a\": 1\n}", "{\"a\": 1}")).toEqual({ content: "{\n    \"a\": 1\n}\n", changed: false, conflicts: [] });
  });

  it("lets the lead builder add new files no other task delivers", () => {
    put(ws, "taken.js", "x");
    const copy = ToolCopy.create(ws, { root: copies, label: "lead" });
    put(copy.dir, "src/new-module.js", "export {}");
    put(copy.dir, "src/theirs.js", "mine");
    put(copy.dir, "taken.js", "changed");
    const d = toolDelivery(task, copy, copy.changes(), { workspace: ws, dependencies: true, create: { taken: new Set(["src/theirs.js"]) } });
    expect(d.added).toEqual(["src/new-module.js"]);
    expect(d.refused.map((r) => r.path).sort()).toEqual(["src/theirs.js", "taken.js"]);
  });

  it("brings a kept copy up to date without losing the agent's own unwritten work or its installed packages", () => {
    put(ws, "index.html", "v1");
    put(ws, "shared.css", "a{}");
    const copy = ToolCopy.create(ws, { root: copies, label: "lead" });
    put(copy.dir, "index.html", "agent draft");
    put(copy.dir, "node_modules/three/index.js", "three");
    // Another task changes shared.css and removes nothing; the person adds a file.
    put(ws, "shared.css", "b{}");
    put(ws, "notes.md", "n");
    copy.sync(ws);
    expect(copy.read("index.html")).toBe("agent draft");
    expect(copy.read("shared.css")).toBe("b{}");
    expect(copy.read("notes.md")).toBe("n");
    expect(copy.read("node_modules/three/index.js")).toBe("three");
    // The draft is still a change against the project.
    expect(copy.changes().changed.map((c) => c.path)).toEqual(["index.html"]);
    // Once the project has the same version, it is no longer a change.
    put(ws, "index.html", "agent draft");
    copy.sync(ws);
    expect(copy.changes().changed).toEqual([]);
  });
});

describe("tool prompts", () => {
  it("gives a reviewer with tools the tool sentence instead of the no-tools one, never both", () => {
    const parts = toolReviewParts({ stable: `Intro\n${NO_TOOLS_REVIEW}\nCheck`, text: "Review now." });
    expect(parts.stable).toContain(TOOL_REVIEW);
    expect(parts.stable).not.toContain(NO_TOOLS_REVIEW);
    expect(toolReviewParts({ stable: "Other words", text: "Review now." }).text).toContain(TOOL_REVIEW);
  });

  it("keeps the summary of a tool run without its step lines and its brief", () => {
    expect(toolSummary('› Read `index.html`\n\n› Ran `npm test`\n\nBuilt the page; npm test passed.\n<orqestra-brief>{"summary": "x"}</orqestra-brief>')).toBe("Built the page; npm test passed.");
  });
});
