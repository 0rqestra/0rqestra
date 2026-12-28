import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  directory: "", handlers: new Map<string, (...args: unknown[]) => unknown>(),
  supported: true, notices: [] as { options: unknown; show: ReturnType<typeof vi.fn>; events: Map<string, () => void> }[],
}));
vi.mock("electron", () => ({
  app: { getPath: () => fake.directory },
  ipcMain: { handle: (name: string, handler: (...args: unknown[]) => unknown) => fake.handlers.set(name, handler) },
  Notification: class {
    static isSupported() { return fake.supported; }
    events = new Map<string, () => void>();
    show = vi.fn();
    constructor(public options: unknown) { fake.notices.push(this); }
    once(event: string, handler: () => void) { this.events.set(event, handler); }
  },
}));
import { readFileSync } from "node:fs";
import { noticeText, registerNotificationIpc } from "./notifications-ipc";

afterEach(() => { fs.rmSync(fake.directory, { recursive: true, force: true }); fake.handlers.clear(); fake.notices.length = 0; });
function fakeWindow() {
  const focusHandlers: (() => void)[] = [];
  return {
    isDestroyed: () => false, isFocused: () => false, isMinimized: () => true, restore: vi.fn(), show: vi.fn(), focus: vi.fn(), flashFrame: vi.fn(),
    once: vi.fn((event: string, handler: () => void) => { if (event === "focus") focusHandlers.push(handler); }),
    gainFocus: () => { for (const handler of focusHandlers.splice(0)) handler(); },
  };
}
function setup() {
  fake.directory = fs.mkdtempSync(path.join(os.tmpdir(), "orq-notification-ipc-"));
  let current = fakeWindow();
  const service = registerNotificationIpc(event => Boolean((event as unknown as { trusted: boolean }).trusted), () => current as never);
  // A new app window, as when macOS opens one again from the Dock after the last one was closed.
  const reopen = () => { current = fakeWindow(); return current; };
  return { service, window: current, reopen };
}
describe("notisernas Electron-koppling", () => {
  it("skyddar inställningskanalerna och kontrollerar värdet", () => {
    setup();
    for (const name of ["notifications:settings", "notifications:save"]) expect(() => fake.handlers.get(name)!({}, true)).toThrow(/untrusted/);
    expect(() => fake.handlers.get("notifications:save")!({ trusted: true }, "false")).toThrow(/Invalid/);
    expect(fake.handlers.get("notifications:save")!({ trusted: true }, false)).toEqual({ replies: false, supported: true });
  });
  it("visar en riktig systemnotis med fast text och återställer appen vid klick", () => {
    const { service, window } = setup();
    service.watch()({ type: "completed", text: "Privat text som inte ska läcka", usage: null, limits: [] });
    expect(fake.notices).toHaveLength(1);
    expect(JSON.stringify(fake.notices[0]!.options)).not.toContain("Privat");
    expect(fake.notices[0]!.show).toHaveBeenCalledOnce();
    fake.notices[0]!.events.get("click")!();
    expect(window.restore).toHaveBeenCalledOnce(); expect(window.show).toHaveBeenCalledOnce(); expect(window.focus).toHaveBeenCalledOnce();
  });
  it("säger vad som är klart eller väntar, aldrig vad som skrevs", () => {
    const { service } = setup();
    service.teamEvent({ type: "run-finished", status: "done", summary: "Privat sammanfattning" } as never);
    service.teamEvent({ type: "question", fresh: true, question: { text: "Privat fråga" } } as never);
    service.notice("permission");
    expect(fake.notices.map((n) => (n.options as { body: string }).body)).toEqual([
      "The team is done. Open Orqestra to see what it made.",
      "The team has a question for you. Open Orqestra to answer it.",
      "An agent is asking for your permission. Open Orqestra to answer it.",
    ]);
    expect(noticeText("team-failed", "Orqestra Dev")).toBe("The team could not finish. Open Orqestra Dev to see why.");
    expect(noticeText("reply", "Orqestra")).toBe("Your reply is ready. Open Orqestra to read it.");
  });
  it("kopplas till varje teamkörning och till agenternas frågor om lov, i appen och på webben", () => {
    // Windows checks the files out with CRLF line endings.
    const main = readFileSync(path.join(__dirname, "main.ts"), "utf8").replace(/\r\n/g, "\n");
    const web = readFileSync(path.join(__dirname, "../../../web/src/web-main.ts"), "utf8").replace(/\r\n/g, "\n");
    expect(main).toMatch(/void teams\.onRunEvent\(info, event\);\n[^\n]*\n {2}replyNotifications\.teamEvent\(event\);/);
    expect(main).toMatch(/replyNotifications\.notice\("permission"\);\n {4}const r = await dialog\.showMessageBox/);
    expect(web).toMatch(/void teams\.onRunEvent\(info, event\);\n[^\n]*\n {2}replyNotifications\.teamEvent\(event\);/);
  });
  it("markerar appen i aktivitetsfältet när ett team är klart eller väntar, tills personen kommer tillbaka", () => {
    const { service, window } = setup();
    service.watch()({ type: "completed", text: "Klart", usage: null, limits: [] });
    expect(window.flashFrame).not.toHaveBeenCalled();
    service.teamEvent({ type: "run-finished", status: "done" });
    service.notice("permission");
    expect(window.flashFrame.mock.calls).toEqual([[true]]);
    window.gainFocus();
    expect(window.flashFrame.mock.calls).toEqual([[true], [false]]);
    service.teamEvent({ type: "question", fresh: true });
    expect(window.flashFrame.mock.calls).toEqual([[true], [false], [true]]);
  });
  it("markerar ett nytt fönster även om det gamla stängdes medan det var markerat", () => {
    const { service, window, reopen } = setup();
    service.teamEvent({ type: "run-finished", status: "failed" });
    expect(window.flashFrame.mock.calls).toEqual([[true]]);
    const next = reopen();
    service.notice("permission");
    expect(next.flashFrame.mock.calls).toEqual([[true]]);
    expect(window.flashFrame.mock.calls).toEqual([[true]]);
  });
  it("visar ingen notis om appfönstret har fokus", () => {
    const { service, window } = setup(); window.isFocused = () => true; window.isMinimized = () => false;
    service.watch()({ type: "completed", text: "Klart", usage: null, limits: [] });
    expect(fake.notices).toHaveLength(0);
  });
});
