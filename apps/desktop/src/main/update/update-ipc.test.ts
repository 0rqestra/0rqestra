import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ dir: "", handlers: new Map<string, (...args: unknown[]) => unknown>(), deps: null as { writeSnooze(raw: string): void } | null }));
vi.mock("electron", () => ({
  app: { isPackaged: true, name: "Test", getPath: () => fake.dir, getAppPath: () => path.join(__dirname, "..", "..", ".."), getVersion: () => "1.0.0", on: vi.fn() },
  ipcMain: { handle: (name: string, handler: (...args: unknown[]) => unknown) => fake.handlers.set(name, handler) },
  Menu: { setApplicationMenu: vi.fn(), buildFromTemplate: vi.fn() },
  dialog: {}, session: {}, shell: {},
}));
vi.mock("./updater", async (original) => ({
  ...(await original<object>()),
  Updater: class { constructor(deps: never) { fake.deps = deps; } snapshot() { return null; } async check() { /* never reaches the network */ } },
}));
import { registerUpdateIpc, startUpdater } from "./index";

beforeEach(() => {
  vi.useFakeTimers();
  fake.dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-update-ipc-"));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  fs.rmSync(fake.dir, { recursive: true, force: true });
});

it("keeps the earlier update setting and the earlier Later when a save stops halfway", () => {
  registerUpdateIpc(() => true);
  startUpdater(() => null);
  const automatic = (on: boolean) => fake.handlers.get("update:set-automatic")!({}, on);
  const texts = () => ["update-settings.json", "update-snooze.json"].map((f) => fs.readFileSync(path.join(fake.dir, f), "utf8"));
  expect(automatic(false)).toBe(true);
  fake.deps!.writeSnooze("{\"version\":\"1.1.0\"}");
  const before = texts();
  expect(before).toEqual(["{\"automatic\":false}\n", "{\"version\":\"1.1.0\"}"]);
  const real = fs.writeFileSync;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const cut = vi.spyOn(fs, "writeFileSync").mockImplementation(((to: string, data: string, options: object) => { real(to, data.slice(0, 5), options); throw new Error("ENOSPC"); }) as never);
  expect(automatic(true)).toBe(false);
  fake.deps!.writeSnooze("{\"version\":\"1.2.0\"}");
  cut.mockRestore();
  expect(texts()).toEqual(before);
  expect(fs.readdirSync(fake.dir).sort()).toEqual(["update-settings.json", "update-snooze.json"]);
});
