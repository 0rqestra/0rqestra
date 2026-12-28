import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

const electronQuit = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ app: { quit: electronQuit } }));

import { macAppMenuTemplate } from "./app-menu";
import { guardQuit, reportWork, requestQuit, workGoingOn, workText, type Work } from "./quit-guard";

const none: Work = { teams: 0, plans: 0, replies: 0 };

function fakeApp() {
  const app = {
    quits: 0,
    beforeQuit: [] as (() => void)[],
    quit: () => {
      app.quits += 1;
      for (const listener of app.beforeQuit) listener();
    },
    on: (_event: "before-quit", listener: () => void) => {
      app.beforeQuit.push(listener);
    },
  };
  return app;
}

function fakeWindow() {
  const window = {
    closeListeners: [] as ((event: { preventDefault(): void }) => void)[],
    on: (_event: "close", listener: (event: { preventDefault(): void }) => void) => {
      window.closeListeners.push(listener);
    },
    // Returns whether the window closes.
    close: () => {
      let prevented = false;
      for (const listener of window.closeListeners) listener({ preventDefault: () => (prevented = true) });
      return !prevented;
    },
  };
  return window;
}

// A question that is answered when the test says so.
function question() {
  const asked: string[] = [];
  let answer: (quit: boolean) => void = () => {};
  const ask = (text: string) => {
    asked.push(text);
    return new Promise<boolean>((resolve) => (answer = resolve));
  };
  return { asked, ask, answer: async (quit: boolean) => { answer(quit); await Promise.resolve(); await Promise.resolve(); } };
}

describe("what is working when the app quits", () => {
  it("says what stops, and nothing when nothing works", () => {
    expect(workText(none)).toBeNull();
    expect(workText({ ...none, teams: 1 })).toBe("A team is working.");
    expect(workText({ teams: 2, plans: 0, replies: 1 })).toBe("2 teams are working and a reply is being written.");
    expect(workText({ teams: 1, plans: 1, replies: 3 })).toBe("A team is working, a plan is being made and 3 replies are being written.");
  });

  it("adds up what the services report, and skips one that cannot answer", () => {
    const stops = [
      reportWork(() => ({ teams: 1, plans: 1 })),
      reportWork(() => ({ replies: 2 })),
      reportWork(() => {
        throw new Error("not ready");
      }),
      reportWork(() => ({ teams: Number.NaN, replies: -1 })),
    ];
    expect(workGoingOn()).toEqual({ teams: 1, plans: 1, replies: 2 });
    for (const stop of stops) stop();
    expect(workGoingOn()).toEqual(none);
  });
});

describe("closing the window while work is going on", () => {
  it("closes at once when nothing works", () => {
    const app = fakeApp();
    const window = fakeWindow();
    const q = question();
    guardQuit(app, window, q.ask, () => none);
    expect(window.close()).toBe(true);
    expect(q.asked).toEqual([]);
  });

  it("asks once, keeps working when told to, and quits when told to", async () => {
    const app = fakeApp();
    const window = fakeWindow();
    const q = question();
    guardQuit(app, window, q.ask, () => ({ ...none, teams: 1 }));
    expect(window.close()).toBe(false);
    expect(window.close()).toBe(false);
    expect(q.asked).toEqual(["A team is working."]);
    await q.answer(false);
    expect(app.quits).toBe(0);

    expect(window.close()).toBe(false);
    await q.answer(true);
    expect(app.quits).toBe(1);
    // The quit closes the window without asking again.
    expect(window.close()).toBe(true);
    expect(q.asked).toHaveLength(2);
  });

  it("lets a quit that has already started close the window (an update's restart, the Dock's Quit)", () => {
    const app = fakeApp();
    const window = fakeWindow();
    const q = question();
    guardQuit(app, window, q.ask, () => ({ ...none, replies: 1 }));
    app.quit();
    expect(window.close()).toBe(true);
    expect(q.asked).toEqual([]);
  });

  it("quits when the question cannot be shown", async () => {
    const app = fakeApp();
    const window = fakeWindow();
    guardQuit(app, window, () => Promise.reject(new Error("no dialog")), () => ({ ...none, plans: 1 }));
    expect(window.close()).toBe(false);
    await Promise.resolve();
    await Promise.resolve();
    expect(app.quits).toBe(1);
  });

  it("asks the same question from the menu's Quit (Command+Q)", async () => {
    const app = fakeApp();
    const q = question();
    let working = true;
    guardQuit(app, fakeWindow(), q.ask, () => (working ? { ...none, teams: 1 } : none));
    const quit = macAppMenuTemplate("Orqestra")[0]?.submenu as { label?: string; accelerator?: string; click?: () => void }[];
    const item = quit.find((i) => i.label === "Quit Orqestra");
    expect(item?.accelerator).toBe("Command+Q");
    item?.click?.();
    expect(q.asked).toEqual(["A team is working."]);
    await q.answer(false);
    expect(app.quits).toBe(0);
    working = false;
    requestQuit();
    expect(app.quits).toBe(1);
    expect(electronQuit).not.toHaveBeenCalled();
  });

  it("is wired in the app: the services report their work, and the window asks outside smoke mode", () => {
    // Windows checks the files out with CRLF line endings.
    const read = (file: string) => readFileSync(path.join(__dirname, file), "utf8").replace(/\r\n/g, "\n");
    expect(read("main.ts")).toMatch(/if \(!smoke\) \{\n {4}guardQuit\(app, window, async \(text\) => \{/);
    expect(read("team/team-ipc.ts")).toContain("reportWork(() => service.work());");
    expect(read("chat-ipc.ts")).toContain("reportWork(() => ({ replies: service?.runningCount ?? 0 }));");
    expect(read("team/team-service.ts")).toContain("return { teams: this.runs.size, plans: this.planning.size };");
  });
});
