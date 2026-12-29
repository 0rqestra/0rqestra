import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccessService } from "./access-service.js";
import { AccessStore } from "./access-store.js";
import { claudeArgs } from "../providers/claude-code.js";
import { listFiles } from "../team/workspace.js";
import { CLAUDE_SECRETS_DENIED, isSecretFile } from "../workspace/secret-files.js";

// Secret files are never given to an agent, also one the person gave Read itself, nor named to the Manager.

let dir: string;
let code: string;
let workspace: string;
const SECRETS = [".env", ".env.local", "server.pem", "credentials.json", "config/secrets.yaml", ".aws/config"];
beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-secret-")));
  code = path.join(dir, "code");
  workspace = path.join(dir, "ws");
  for (const d of [path.join(code, "config"), path.join(code, ".aws"), workspace]) fs.mkdirSync(d, { recursive: true });
  for (const f of SECRETS) fs.writeFileSync(path.join(code, f), "KEY=not-a-real-key");
  fs.writeFileSync(path.join(code, ".env.example"), "KEY=fill-in");
  fs.writeFileSync(path.join(code, "app.ts"), "export const KEY = 1;\n");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function setup() {
  const store = new AccessStore(path.join(dir, "data"));
  const service = new AccessService(store, () => workspace);
  const folder = store.addFolder("p1", code).folders[0]!;
  store.setFolderWrite("p1", folder.id, true);
  store.setAgent("p1", "dev", { read: true, write: true });
  return { service, folder, gate: service.gateFor("p1", "r1") };
}

describe("secret files and an agent with its own read access", () => {
  it("are never read, also through a link, while .env.example and code are", () => {
    const { gate, folder } = setup();
    for (const f of SECRETS) {
      const r = gate.read("dev", "Bo", `${folder.id}/${f}`);
      expect(r, f).toMatchObject({ ok: false, message: expect.stringMatching(/may hold secrets/) });
      expect(JSON.stringify(r)).not.toContain("not-a-real-key");
    }
    if (process.platform !== "win32") {
      fs.symlinkSync(path.join(code, ".env"), path.join(code, "notes.txt"));
      expect(gate.read("dev", "Bo", `${folder.id}/notes.txt`).ok).toBe(false);
    }
    expect(gate.read("dev", "Bo", `${folder.id}/.env.example`)).toMatchObject({ ok: true, content: expect.stringContaining("fill-in") });
    expect(gate.read("dev", "Bo", `${folder.id}/app.ts`).ok).toBe(true);
  });

  it("are left out of listings, searches and the project's file references", () => {
    const { service, gate, folder } = setup();
    const shown = JSON.stringify([gate.read("dev", "Bo", folder.id), gate.read("dev", "Bo", `${folder.id}/config`), gate.search("dev", "Bo", "KEY")]);
    expect(shown).toContain("app.ts");
    expect(shown).toContain(".env.example");
    expect(shown).not.toMatch(/\.env(?!\.example)|server\.pem|credentials\.json|secrets\.yaml|\.aws|not-a-real-key/);
    const grant = { agentKey: "dev", folderId: folder.id };
    expect(service.grantedWorkspaceFiles("p1", code, grant, 100)).toEqual([".env.example", "app.ts"]);
    expect(() => service.inspectWorkspaceFile("p1", code, "server.pem", grant)).toThrow(/Unavailable/);
    expect([...service.inspectWorkspaceFiles("p1", code, ["app.ts", "server.pem"], grant).keys()]).toEqual(["app.ts"]);
  });

  it("are not named to the Manager", () => {
    const text = setup().service.overview("p1")!;
    expect(text).toContain("app.ts");
    expect(text).toContain(".env.example");
    expect(text).not.toMatch(/\.env(?!\.example)|server\.pem|credentials\.json|secrets\.yaml|\.aws/);
  });

  it("in the app's own project folder are not offered to a task either", () => {
    fs.writeFileSync(path.join(workspace, "server.pem"), "KEY=not-a-real-key");
    fs.writeFileSync(path.join(workspace, "app.ts"), "1");
    expect(listFiles(workspace)).toEqual(["app.ts"]);
    const { service } = setup();
    expect(() => service.inspectWorkspaceFile("p1", workspace, "server.pem")).toThrow(/Unavailable/);
  });

  it("delivered by an agent are never applied over the person's own", async () => {
    const { service, folder } = setup();
    for (const f of ["server.pem", "app.ts"]) fs.writeFileSync(path.join(workspace, f), "changed");
    service.recordFiles("p1", "r1", "t1", "dev", "Bo", ["server.pem", "app.ts"]);
    service.runEvent("p1", "r1", { type: "review", taskId: "t1", approved: true, problems: [] });
    service.runEvent("p1", "r1", { type: "task", taskId: "t1", status: "done" });
    const review = await service.reviewRun("p1", "r1", folder.id);
    expect(Object.fromEntries(review.files.map((f) => [f.path, f.status]))).toEqual({ "server.pem": "blocked", "app.ts": "ready" });
    expect(JSON.stringify(review)).not.toContain("not-a-real-key");
    const applied = await service.applyRun("p1", "r1", review.previewId, ["server.pem", "app.ts"]);
    expect(applied.applied).toEqual(["app.ts"]);
    expect(fs.readFileSync(path.join(code, "server.pem"), "utf8")).toBe("KEY=not-a-real-key");
    expect(JSON.stringify(service.previewApply("p1", folder.id))).not.toContain("not-a-real-key");
  });
});

describe("the names that count as secret", () => {
  it("hold for any case and folder, and leave ordinary files alone", () => {
    for (const f of [".ENV", "a/b/.env.production", "a\\.env", "node_modules/x/key.p8", "home/.ssh/config", ".ssh/"]) expect(isSecretFile(f), f).toBe(true);
    for (const f of [".env.example", "src/environment.ts", "docs/keys.md", "keyboard.ts", ".git/HEAD"]) expect(isSecretFile(f), f).toBe(false);
  });

  it("are denied to Claude Code working directly, with and without commands", () => {
    for (const commands of [false, true]) {
      const args = claudeArgs("s", null, true, commands);
      const denied = args.slice(args.indexOf("--disallowedTools") + 1, args.indexOf("--permission-mode"));
      expect(denied).toEqual(expect.arrayContaining(CLAUDE_SECRETS_DENIED));
      // The exception only works after the rules it is an exception to.
      expect(denied.indexOf("Read(!.env.example)")).toBeGreaterThan(denied.indexOf("Read(.env.*)"));
    }
  });
});
