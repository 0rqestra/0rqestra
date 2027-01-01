import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

// The preload runs with a mocked Electron: the exposed API is captured and IPC messages are emitted
// on a plain event emitter, as ipcRenderer would deliver them.
const ipc = new EventEmitter();
const exposed: Record<string, unknown> = {};
vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: (key: string, api: unknown) => { exposed[key] = api; } },
  ipcRenderer: Object.assign(ipc, { invoke: vi.fn(async () => null), send: vi.fn() }),
}));

describe("preload Teams API", () => {
  it("offers no way to publish the user's own Manager chat to the team", async () => {
    await import("./preload.js");
    const teams = (exposed.orqestra as { teams: Record<string, unknown> }).teams;
    expect(teams.logActivity).toBeUndefined();
  });
});

describe("preload Teams updates", () => {
  it("keeps the app listening when a panel subscribes too, and stops only the one that asks", async () => {
    await import("./preload.js");
    const teams = (exposed.orqestra as { teams: { subscribe: (fn: (m: unknown) => void) => () => void } }).teams;
    const app: unknown[] = [];
    const panel: unknown[] = [];
    teams.subscribe((m) => app.push(m));
    const stop = teams.subscribe((m) => panel.push(m));
    ipc.emit("teams:event", {}, { view: 1 });
    expect(app).toEqual([{ view: 1 }]);
    expect(panel).toEqual([{ view: 1 }]);
    stop();
    ipc.emit("teams:event", {}, { view: 2 });
    expect(app).toEqual([{ view: 1 }, { view: 2 }]);
    expect(panel).toEqual([{ view: 1 }]);
  });
});

describe("preload Live Sync messages", () => {
  it("delivers every message to every listener, not only the last one registered", async () => {
    await import("./preload.js");
    const teams = (exposed.orqestra as { teams: { onLive: (fn: (m: unknown) => void) => () => void } }).teams;
    const status: unknown[] = [];
    const work: unknown[] = [];
    teams.onLive((m) => status.push(m));
    const stop = teams.onLive((m) => work.push(m));
    ipc.emit("teams:live", {}, { type: "state", state: { connection: "reconnecting" } });
    expect(status).toEqual([{ type: "state", state: { connection: "reconnecting" } }]);
    expect(work).toEqual(status);
    expect(ipc.listenerCount("teams:live")).toBe(1);
    stop();
    ipc.emit("teams:live", {}, { type: "state", state: { connection: "live" } });
    expect(status).toHaveLength(2);
    expect(work).toHaveLength(1);
  });
});

describe("preload hosting API", () => {
  it("passes only plain values to the main process, and offers nothing that opens an address the window chose", async () => {
    const invoke = (ipc as unknown as { invoke: ReturnType<typeof vi.fn> }).invoke;
    await import("./preload.js");
    const hosting = (exposed.orqestra as { hosting: Record<string, (...a: unknown[]) => unknown> }).hosting;
    expect(Object.keys(hosting).sort()).toEqual(["access", "available", "deleteSecret", "link", "logs", "onChanged", "open", "openTesting", "overview", "panelClose", "panelMove", "panelReload", "panelShow", "repairClaim", "repairReset", "request", "revoke", "secrets", "setSecret", "setTester", "testers", "testing", "view"]);
    await hosting.setSecret!("padel", "STRIPE_KEY", 12345, { sharedProjectId: "s", key: "k" });
    expect(invoke).toHaveBeenLastCalledWith("hosting:secret-set", "padel", "STRIPE_KEY", "12345", { sharedProjectId: "s", key: "k" });
    await hosting.logs!("padel", "runtime");
    expect(invoke).toHaveBeenLastCalledWith("hosting:logs", "padel", "runtime", null);
    await hosting.secrets!("padel");
    expect(invoke).toHaveBeenLastCalledWith("hosting:secrets", "padel", null);
    await hosting.deleteSecret!("padel", "STRIPE_KEY");
    expect(invoke).toHaveBeenLastCalledWith("hosting:secret-delete", "padel", "STRIPE_KEY", null);
    await hosting.repairClaim!({ toString: () => "padel" }, { sharedProjectId: "s", key: "k", more: "no" }, "2", "7", 12);
    expect(invoke).toHaveBeenLastCalledWith("hosting:repair-claim", "padel", { sharedProjectId: "s", key: "k" }, 2, 7, "12");
    await hosting.repairReset!("padel", { sharedProjectId: "s", key: "k", more: "no" });
    expect(invoke).toHaveBeenLastCalledWith("hosting:repair-reset", "padel", { sharedProjectId: "s", key: "k" });
    invoke.mockClear();
    await hosting.view!({ toString: () => "padel" });
    await hosting.link!("padel", "60");
    await hosting.access!("padel", "shared", undefined);
    await hosting.open!("padel", "Padel");
    await hosting.request!("padel", "deploy", undefined, { sharedProjectId: "s", key: "k", extra: "ignored" });
    expect(invoke.mock.calls).toEqual([["hosting:view", "padel"], ["hosting:link", "padel", 60], ["hosting:access", "padel", "shared", null], ["hosting:open", "padel", "Padel"], ["hosting:request", "padel", "deploy", undefined, { sharedProjectId: "s", key: "k" }]]);
    // The window hears of changes, and stops listening when asked.
    const seen: unknown[] = [];
    const stop = (hosting.onChanged as unknown as (cb: (m: unknown) => void) => () => void)((m) => seen.push(m));
    ipc.emit("hosting:changed", {}, { sharedProjectId: "s" });
    stop();
    ipc.emit("hosting:changed", {}, { sharedProjectId: "t" });
    expect(seen).toEqual([{ sharedProjectId: "s" }]);
    invoke.mockClear();
    await hosting.overview!("ignored");
    await hosting.request!("padel", "deploy", undefined, null, "Padel");
    expect(invoke.mock.calls).toEqual([["hosting:overview"], ["hosting:request", "padel", "deploy", undefined, null, "Padel"]]);
    // open takes a project and its name, not an address.
    expect(hosting.open!.length).toBe(2);
    // One more player window is asked for with a plain true, and nothing else counts as that.
    invoke.mockClear();
    await hosting.open!("padel", "Padel", true);
    await hosting.open!("padel", "Padel", "yes");
    expect(invoke.mock.calls).toEqual([["hosting:open", "padel", "Padel", true], ["hosting:open", "padel", "Padel"]]);
  });
});

