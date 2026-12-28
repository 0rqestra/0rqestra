import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentProfileStore } from "./capabilities/profile-store";
import { SkillStore } from "./capabilities/skill-store";
import { ConnectionService, ConnectionStore } from "./connections/store";
import { AutonomyStore } from "./github/broker";
import { LimitsStore } from "./providers/limits-store";
import { COPILOT, KIMI, TextCliAdapter } from "./providers/text-cli";
import { DesktopApprovals } from "./sandbox/desktop-launch";
import { AppliedState } from "./share/apply-incoming";
import { readStored, writeStored } from "./stored-json";
import { WorkspaceRegistry } from "./workspace/registry";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-stored-")); });
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

// The file is there, but another program holds it.
function hold(...names: string[]): () => void {
  const real = fs.readFileSync;
  const spy = vi.spyOn(fs, "readFileSync").mockImplementation(((file: string, ...rest: []) => {
    if (names.includes(path.basename(String(file)))) throw Object.assign(new Error("busy"), { code: "EBUSY" });
    return real(file, ...rest);
  }) as never);
  return () => spy.mockRestore();
}
const aside = (folder: string) => fs.readdirSync(folder).filter((f) => f.includes(".unreadable-"));

describe("the app's JSON files", () => {
  it("tells a missing file from one that cannot be read, and keeps a damaged one aside", () => {
    const file = path.join(dir, "a", "x.json");
    expect(readStored(file)).toBeUndefined();
    writeStored(file, "[1]");
    expect(readStored(file)).toEqual([1]);
    const release = hold("x.json");
    expect(() => readStored(file)).toThrow("x.json could not be read right now, so nothing was changed.");
    release();
    fs.writeFileSync(file, "[1");
    expect(readStored(file)).toBeUndefined();
    expect(fs.readFileSync(path.join(dir, "a", aside(path.dirname(file))[0]!), "utf8")).toBe("[1");
  });

  it("keeps the earlier file when a write stops halfway", () => {
    const file = path.join(dir, "x.json");
    writeStored(file, "[1]");
    const real = fs.writeFileSync;
    vi.spyOn(fs, "writeFileSync").mockImplementation(((to: string, _data: string, options: object) => { real(to, "[", options); throw new Error("ENOSPC"); }) as never);
    expect(() => writeStored(file, "[1,2]")).toThrow("ENOSPC");
    expect(fs.readFileSync(file, "utf8")).toBe("[1]");
    expect(fs.readdirSync(dir)).toEqual(["x.json"]);
  });
});

describe("a store whose file cannot be read right now never writes over it", () => {
  it("connections and their keys", () => {
    const box = { available: () => true, encrypt: (t: string) => Buffer.from(`s:${t}`), decrypt: (b: Buffer) => b.toString().slice(2) };
    const add = (s: ConnectionService, name: string) => s.save({ method: "custom-openai", name, baseUrl: "http://127.0.0.1:1/v1", model: "m", key: `key-${name}` });
    const first = add(new ConnectionService(new ConnectionStore(dir, box)), "One");
    for (const held of ["connections.json", "connection-keys.json"]) {
      const before = ["connections.json", "connection-keys.json"].map((f) => fs.readFileSync(path.join(dir, f), "utf8"));
      const release = hold(held);
      // The app still starts.
      const store = new ConnectionStore(dir, box);
      store.ensureWritten();
      const service = new ConnectionService(store);
      expect(() => add(service, "Two")).toThrow(/could not be read right now/);
      expect(() => service.remove(first.id)).toThrow(/could not be read right now/);
      release();
      expect(["connections.json", "connection-keys.json"].map((f) => fs.readFileSync(path.join(dir, f), "utf8"))).toEqual(before);
      // Read again as soon as it can be, without a restart.
      expect(service.list().map((c) => [c.name, c.hasKey])).toEqual([["One", true]]);
    }
  });

  it("connections and keys that cannot be written stay as saved, and the same change works when tried again", () => {
    const box = { available: () => true, encrypt: (t: string) => Buffer.from(`s:${t}`), decrypt: (b: Buffer) => b.toString().slice(2) };
    const store = new ConnectionStore(dir, box);
    const service = new ConnectionService(store);
    const one = service.save({ method: "custom-openai", name: "One", baseUrl: "http://127.0.0.1:1/v1", model: "m", key: "old" });
    const real = fs.renameSync;
    // Windows: another program has the file open, so it can be read but not replaced.
    for (const locked of ["connections.json", "connection-keys.json"]) {
      const spy = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
        if (path.basename(String(to)) === locked) throw Object.assign(new Error("locked"), { code: "EPERM" });
        real(from, to);
      });
      const change = locked === "connections.json" ? () => store.put({ ...store.get(one.id)!, name: "Two" }) : () => store.setKey(one.id, "new");
      expect(change).toThrow("locked");
      expect([store.get(one.id)?.name, store.key(one.id)]).toEqual(["One", "old"]);
      expect(() => service.remove(one.id)).toThrow("locked");
      expect(service.list().map((c) => c.name)).toEqual(["One"]);
      spy.mockRestore();
      store.setKey(one.id, "old");
    }
    expect(service.remove(one.id)).toBe(true);
    expect(new ConnectionStore(dir, box).all()).toEqual([]);
    expect(fs.readFileSync(path.join(dir, "connection-keys.json"), "utf8")).toBe("{}");
  });

  it("connections written by a newer version: the app starts, and the file is left alone", () => {
    const file = path.join(dir, "connections.json");
    fs.writeFileSync(file, JSON.stringify({ version: 99, connections: ["new"] }));
    const store = new ConnectionStore(dir, { available: () => false, encrypt: () => Buffer.alloc(0), decrypt: () => "" });
    store.ensureWritten();
    expect(() => new ConnectionService(store).save({ method: "custom-openai", name: "One", baseUrl: "http://127.0.0.1:1/v1", model: "m" })).toThrow(/newer version/);
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ version: 99, connections: ["new"] });
  });

  it("saved agents", () => {
    const store = new AgentProfileStore(dir);
    const one = store.save({ name: "One", role: "Builder" });
    const release = hold("profiles.json");
    expect(store.list()).toEqual([]);
    expect(() => store.save({ name: "Two", role: "Builder" })).toThrow(/could not be read right now/);
    expect(() => store.remove(one.id)).toThrow(/could not be read right now/);
    release();
    expect(store.list().map((p) => p.name)).toEqual(["One"]);
  });

  it("skills and which agents have them", () => {
    const store = new SkillStore(dir);
    const add = (name: string) => store.install(store.stageText("SKILL.md", `# ${name}\n\nText.\n`).selectionId);
    const one = add("One");
    store.assign("agent_1", one.id, "A");
    let release = hold("skills.json");
    expect(() => add("Two")).toThrow(/could not be read right now/);
    release();
    release = hold("assignments.json");
    expect(store.installedOn("agent_1")).toEqual([]);
    expect(() => store.assign("agent_2", one.id, "B")).toThrow(/could not be read right now/);
    release();
    expect(store.list().map((s) => s.name)).toEqual(["One"]);
    expect(store.installedOn("agent_1")).toEqual([one.id]);
  });

  it("where each project's files are", () => {
    const registry = new WorkspaceRegistry(dir);
    const none = () => ({ granted: [], checkout: null, repoOf: () => null });
    registry.ensure("p1", none);
    const release = hold("registry.json");
    expect(() => registry.ensure("p2", none)).toThrow(/could not be read right now/);
    release();
    expect(registry.get("p1")).not.toBeNull();
  });

  it("the GitHub level: off for every project until it can be read", () => {
    const file = path.join(dir, "github-autonomy.json");
    const saved = new AutonomyStore(file);
    saved.set("p1", 0, null, false);
    saved.set("p2", 2, "a/b", true);
    const release = hold("github-autonomy.json");
    const store = new AutonomyStore(file);
    expect(store.effective("p1", "a/b")).toBe(0);
    expect(store.effective("p2", "a/b")).toBe(0);
    expect(() => store.set("p3", 1, null, false)).toThrow(/could not be read right now/);
    release();
    expect(store.effective("p1", "a/b")).toBe(0);
    expect(store.effective("p2", "a/b")).toBe(2);
  });
});

describe("a store stopped in the middle of a write keeps its earlier file", () => {
  const file = () => path.join(dir, "store.json");
  const limits = () => { const s = new LimitsStore(() => 1000); s.persistTo(file()); return s; };
  const window = (usedPercent: number) => [{ label: "5-hour limit", usedPercent, windowMinutes: 300 }];
  it.each([
    ["usage limits", (n: number) => limits().record("claude", window(n))],
    ["which command-line tools answered", (n: number) => (new TextCliAdapter(COPILOT, { stateFile: file() }) as unknown as { saveModel(m: string): void }).saveModel(`m${n}`)],
    ["approved desktop apps", (n: number) => new DesktopApprovals(file()).approve("p", "a", `npm run ${n}`)],
    ["what was brought in from others", (n: number) => new AppliedState(file()).set({ a: String(n) })],
  ])("%s", (_name, write) => {
    write(1);
    const before = fs.readFileSync(file(), "utf8");
    const real = fs.writeFileSync;
    vi.spyOn(fs, "writeFileSync").mockImplementation(((to: string, data: string, options: object) => { real(to, data.slice(0, 5), options); throw new Error("ENOSPC"); }) as never);
    try { write(2); } catch { /* some stores say so, some keep it for this session */ }
    vi.restoreAllMocks();
    expect(fs.readFileSync(file(), "utf8")).toBe(before);
    write(2);
    expect(fs.readFileSync(file(), "utf8")).not.toBe(before);
  });

  it("one tool's answer is not lost when the other's is saved while the file cannot be read", () => {
    const tool = (spec: typeof KIMI) => new TextCliAdapter(spec, { stateFile: file() }) as unknown as { remember(on: boolean): void; verified(): boolean };
    tool(COPILOT).remember(true);
    const release = hold("store.json");
    tool(KIMI).remember(true);
    release();
    expect(tool(COPILOT).verified()).toBe(true);
  });
});
