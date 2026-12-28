import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { afterCrash, onPageGone, watchWindowPage, type RecoveryOptions, type WindowLike } from "./window-recovery";

type Listener = (...args: unknown[]) => void;

function fakeWindow() {
  const listeners = new Map<string, Listener[]>();
  const page = {
    reloads: 0,
    on(event: string, listener: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return page;
    },
    reload() {
      page.reloads += 1;
    },
    emit(event: string, ...args: unknown[]) {
      for (const listener of listeners.get(event) ?? []) listener(...args);
    },
  };
  const window = { webContents: page, destroyed: false, isDestroyed: () => window.destroyed };
  return { window, page, asWindow: window as unknown as WindowLike };
}

function watch(options: Partial<RecoveryOptions> = {}) {
  const { window, page, asWindow } = fakeWindow();
  const seen = { gone: 0, quits: 0, asked: 0 };
  let clock = 1_000_000;
  const tick = (ms: number) => {
    clock += ms;
  };
  watchWindowPage(asWindow, {
    askToReload: async () => {
      seen.asked += 1;
      return true;
    },
    quit: () => {
      seen.quits += 1;
    },
    quitting: () => false,
    now: () => clock,
    gone: () => {
      seen.gone += 1;
    },
    ...options,
  });
  const crash = (reason = "crashed") => page.emit("render-process-gone", {}, { reason });
  return { window, page, seen, tick, crash };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("afterCrash", () => {
  it("reloads after a first and a second crash, and asks at the third within a minute", () => {
    let state = afterCrash([], 0);
    expect(state.action).toBe("reload");
    state = afterCrash(state.crashes, 10_000);
    expect(state.action).toBe("reload");
    state = afterCrash(state.crashes, 20_000);
    expect(state).toEqual({ action: "ask", crashes: [0, 10_000, 20_000] });
  });

  it("forgets crashes older than a minute", () => {
    expect(afterCrash([0, 10_000], 70_001)).toEqual({ action: "reload", crashes: [70_001] });
  });
});

describe("the window's page", () => {
  it("stops nothing when the first page opens, and stops the work once when a page is reloaded", () => {
    const { page, seen } = watch();
    page.emit("did-navigate");
    expect(seen.gone).toBe(0);
    page.emit("did-navigate");
    expect(seen.gone).toBe(1);
    page.emit("did-navigate");
    expect(seen.gone).toBe(2);
  });

  it("brings a crashed page back, and stops its work once although the reload opens a new page", () => {
    const { page, seen, crash } = watch();
    page.emit("did-navigate");
    crash("oom");
    expect(seen.gone).toBe(1);
    expect(page.reloads).toBe(1);
    page.emit("did-navigate");
    expect(seen.gone).toBe(1);
  });

  it("leaves a page alone that ended cleanly, while the app quits or after the window closed", () => {
    for (const setup of [
      (w: ReturnType<typeof watch>) => w.crash("clean-exit"),
      (w: ReturnType<typeof watch>) => {
        w.window.destroyed = true;
        w.crash();
      },
    ]) {
      const w = watch();
      w.page.emit("did-navigate");
      setup(w);
      expect(w.page.reloads).toBe(0);
      expect(w.seen.gone).toBe(0);
    }
    const quitting = watch({ quitting: () => true });
    quitting.page.emit("did-navigate");
    quitting.crash("killed");
    expect(quitting.page.reloads).toBe(0);
  });

  it("asks at the third crash within a minute, and reloads or quits as answered", async () => {
    const again = watch();
    again.page.emit("did-navigate");
    for (let i = 0; i < 3; i += 1) {
      again.crash();
      again.page.emit("did-navigate");
      again.tick(5_000);
    }
    await settle();
    expect(again.seen.asked).toBe(1);
    expect(again.page.reloads).toBe(3);
    expect(again.seen.gone).toBe(3);

    const quit = watch({ askToReload: async () => false });
    for (let i = 0; i < 3; i += 1) quit.crash();
    await settle();
    expect(quit.page.reloads).toBe(2);
    expect(quit.seen.quits).toBe(1);
  });

  it("tells every service once per page, and one that fails does not stop the others", () => {
    const { page, asWindow } = fakeWindow();
    const told: string[] = [];
    const offs = [
      onPageGone(() => told.push("runs")),
      onPageGone(() => {
        throw new Error("already stopped");
      }),
      onPageGone(() => told.push("replies")),
    ];
    const error = console.error;
    console.error = () => {};
    try {
      watchWindowPage(asWindow, { askToReload: async () => true, quit: () => {}, quitting: () => false });
      page.emit("did-navigate");
      page.emit("did-navigate");
    } finally {
      console.error = error;
      for (const off of offs) off();
    }
    expect(told).toEqual(["runs", "replies"]);
  });
});

describe("wiring", () => {
  const read = (file: string) => readFileSync(path.join(__dirname, file), "utf8");

  it("stops team runs and chat replies when the page goes, as when the app quits", () => {
    expect(read("./team/team-ipc.ts")).toContain("onPageGone(() => service.stopAll());");
    expect(read("./chat-ipc.ts")).toContain("onPageGone(() => service?.stopAll());");
  });

  it("watches the app's window, but not in smoke mode, which reports a crash as a failure", () => {
    const main = read("./main.ts");
    expect(main.indexOf("watchWindowPage(window, {")).toBeGreaterThan(main.indexOf("runSmoke({ window"));
  });
});
