import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { bringToFront, claimSingleInstance } from "./single-instance";

function fakeApp(lock: boolean) {
  const app = {
    quits: 0,
    asked: 0,
    secondInstance: null as null | (() => void),
    requestSingleInstanceLock: () => {
      app.asked += 1;
      return lock;
    },
    quit: () => {
      app.quits += 1;
    },
    on: (_event: "second-instance", listener: () => void) => {
      app.secondInstance = listener;
    },
  };
  return app;
}

function fakeWindow(minimized = false) {
  const calls: string[] = [];
  const window = {
    destroyed: false,
    isDestroyed: () => window.destroyed,
    isMinimized: () => minimized,
    restore: () => calls.push("restore"),
    show: () => calls.push("show"),
    focus: () => calls.push("focus"),
  };
  return { window, calls };
}

describe("one app per data folder", () => {
  it("lets a second start quit, and the first one shows its window", () => {
    const second = fakeApp(false);
    expect(claimSingleInstance(second, { alone: false, window: () => null })).toBe(false);
    expect(second.quits).toBe(1);
    expect(second.secondInstance).toBeNull();

    const first = fakeApp(true);
    const { window, calls } = fakeWindow(true);
    expect(claimSingleInstance(first, { alone: false, window: () => window })).toBe(true);
    expect(first.quits).toBe(0);
    first.secondInstance?.();
    expect(calls).toEqual(["restore", "show", "focus"]);
  });

  it("asks for no lock in smoke mode, which runs on its own", () => {
    const app = fakeApp(false);
    expect(claimSingleInstance(app, { alone: true, window: () => null })).toBe(true);
    expect(app.asked).toBe(0);
    expect(app.quits).toBe(0);
  });

  it("brings a window forward without restoring one that is not minimized, and leaves a closed one alone", () => {
    const open = fakeWindow();
    bringToFront(open.window);
    expect(open.calls).toEqual(["show", "focus"]);
    const closed = fakeWindow(true);
    closed.window.destroyed = true;
    bringToFront(closed.window);
    bringToFront(null);
    expect(closed.calls).toEqual([]);
  });

  it("opens no window in the app that quits", () => {
    const main = readFileSync(path.join(__dirname, "main.ts"), "utf8");
    expect(main).toContain("const firstInstance = claimSingleInstance(app, { alone: smoke !== null, window: () => mainWindow });");
    expect(main).toContain("if (firstInstance) createMainWindow();");
  });
});
