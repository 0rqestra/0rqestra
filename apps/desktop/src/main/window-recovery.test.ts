import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { afterCrash, onPageGone, watchWindowPage, type RecoveryOptions, type WindowLike } from "./window-recovery";

type Listener = (...args: unknown[]) => void;

function emitter() {
  const listeners = new Map<string, Listener[]>();
  return {
    on(event: string, listener: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    },
    emit(event: string, ...args: unknown[]) {
      for (const listener of listeners.get(event) ?? []) listener(...args);
    },
  };
}

function fakeWindow() {
  const page = {
    ...emitter(),
    reloads: 0,
    crashed: 0,
    reload() {
      page.reloads += 1;
    },
    forcefullyCrashRenderer() {
      page.crashed += 1;
    },
  };
  const window = {
    ...emitter(),
    webContents: page,
    destroyed: false,
    isDestroyed: () => window.destroyed,
    destroy() {
      window.destroyed = true;
    },
  };
  return { window, page, asWindow: window as unknown as WindowLike };
}

function watch(options: Partial<RecoveryOptions> = {}) {
  const { window, page, asWindow } = fakeWindow();
  const seen = { gone: 0, quits: 0, asked: 0, notes: [] as string[] };
  let clock = 1_000_000;
  const tick = (ms: number) => {
    clock += ms;
  };
  watchWindowPage(asWindow, {
    askToReload: async () => {
      seen.asked += 1;
      return true;
    },
    askWhenHung: async () => false,
    quit: () => {
      seen.quits += 1;
    },
    quitting: () => false,
    now: () => clock,
    gone: () => {
      seen.gone += 1;
    },
    note: (what) => {
      seen.notes.push(what);
    },
    ...options,
  });
  const crash = (reason = "crashed", exitCode?: number) => page.emit("render-process-gone", {}, { reason, exitCode });
  return { window, page, seen, tick, crash };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// A question about a page that does not respond, which stays open until the test answers it.
function openQuestion() {
  const asked: { signal: AbortSignal; closing: boolean }[] = [];
  let answer: (act: boolean) => void = () => {};
  const askWhenHung = (signal: AbortSignal, closing: boolean) => {
    asked.push({ signal, closing });
    return new Promise<boolean>((resolve) => {
      answer = resolve;
    });
  };
  return { askWhenHung, asked, answer: (act: boolean) => answer(act) };
}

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

  it("asks once while the page does not respond, and ends the stuck page when the answer is reload", async () => {
    let asked = 0;
    const w = watch({ askWhenHung: async () => { asked += 1; return true; } });
    w.window.emit("unresponsive");
    w.window.emit("unresponsive");
    await settle();
    expect(asked).toBe(1);
    expect(w.page.crashed).toBe(1);
    w.window.emit("unresponsive");
    await settle();
    expect(asked).toBe(2);
  });

  it("waits when asked to, and closes the question when the page responds, crashes or closes", async () => {
    const waits = watch({ askWhenHung: async () => false });
    waits.window.emit("unresponsive");
    await settle();
    expect(waits.page.crashed).toBe(0);

    for (const settles of [
      (w: ReturnType<typeof watch>) => w.window.emit("responsive"),
      (w: ReturnType<typeof watch>) => w.crash(),
      (w: ReturnType<typeof watch>) => w.window.emit("closed"),
    ]) {
      const question = openQuestion();
      const w = watch({ askWhenHung: question.askWhenHung });
      w.window.emit("unresponsive");
      settles(w);
      expect(question.asked[0]?.signal.aborted).toBe(true);
      question.answer(true);
      await settle();
      expect(w.page.crashed).toBe(0);
      expect(w.window.destroyed).toBe(false);
    }
  });

  it("offers to close a window that does not close because its page is stuck, and closes it", async () => {
    const question = openQuestion();
    const w = watch({ askWhenHung: question.askWhenHung });
    w.window.emit("close");
    w.tick(5_000);
    w.window.emit("unresponsive");
    expect(question.asked.map((q) => q.closing)).toEqual([true]);
    question.answer(true);
    await settle();
    expect(w.window.destroyed).toBe(true);
    expect(w.page.crashed).toBe(0);

    const quitting = openQuestion();
    watch({ askWhenHung: quitting.askWhenHung, quitting: () => true }).window.emit("unresponsive");
    expect(quitting.asked.map((q) => q.closing)).toEqual([true]);

    const earlier = openQuestion();
    const later = watch({ askWhenHung: earlier.askWhenHung });
    later.window.emit("close");
    later.tick(20_000);
    later.window.emit("unresponsive");
    expect(earlier.asked.map((q) => q.closing)).toEqual([false]);
  });

  it("notes each crash and hang, so the report copied after the reload still names them", async () => {
    const w = watch({ askWhenHung: async () => false });
    w.page.emit("did-navigate");
    w.crash("oom", 9);
    w.crash();
    w.crash("killed");
    w.crash("clean-exit");
    w.window.emit("unresponsive");
    await settle();
    w.window.emit("unresponsive");
    w.window.emit("responsive");
    w.window.emit("close");
    w.window.emit("unresponsive");
    expect(w.seen.notes).toEqual([
      "The window stopped (oom, exit code 9) and was reloaded",
      "The window stopped (crashed) and was reloaded",
      "The window stopped (killed), for the third time in a minute: Orqestra asked whether to reload it",
      "The window stopped responding",
      "The window stopped responding",
      "The window responded again",
      "The window stopped responding while it was closing",
    ]);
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
      watchWindowPage(asWindow, { askToReload: async () => true, askWhenHung: async () => false, quit: () => {}, quitting: () => false });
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
