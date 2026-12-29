import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ dir: "", handlers: new Map<string, (...args: unknown[]) => unknown>() }));
vi.mock("electron", () => ({
  app: { getPath: () => fake.dir },
  ipcMain: { handle: (name: string, handler: (...args: unknown[]) => unknown) => fake.handlers.set(name, handler) },
  safeStorage: { isEncryptionAvailable: () => true, encryptString: (t: string) => Buffer.from(`locked:${t}`), decryptString: (b: Buffer) => b.toString().slice(7) },
}));
import { registerCanvasIpc } from "./canvas-ipc";

beforeEach(() => { fake.dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-canvas-ipc-")); });
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  fs.rmSync(fake.dir, { recursive: true, force: true });
});

it("keeps the earlier Canvas login when saving a new one stops halfway", async () => {
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ id: 1, name: "Test" }), { status: 200, headers: { "content-type": "application/json" } }));
  registerCanvasIpc(() => true, () => null, () => null);
  const connect = (token: string) => fake.handlers.get("canvas:connect")!({}, "https://canvas.example.test", token);
  const file = path.join(fake.dir, "canvas.json");
  await connect("first-token-000000000000");
  const before = fs.readFileSync(file, "utf8");
  expect(before).not.toContain("first-token");
  const real = fs.writeFileSync;
  vi.spyOn(fs, "writeFileSync").mockImplementation(((to: string, data: string, options: object) => { real(to, data.slice(0, 5), options); throw new Error("ENOSPC"); }) as never);
  await expect(connect("second-token-00000000000")).rejects.toThrow("ENOSPC");
  vi.restoreAllMocks();
  expect(fs.readFileSync(file, "utf8")).toBe(before);
  expect(fs.readdirSync(fake.dir)).toEqual(["canvas.json"]);
  await connect("second-token-00000000000");
  expect(fs.readFileSync(file, "utf8")).not.toBe(before);
  if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600);
});
