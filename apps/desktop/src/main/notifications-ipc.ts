import path from "node:path";
import { app, ipcMain, Notification, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { ReplyNotifications, type NoticeKind } from "./notifications";

// The words of each notification: they say that something is ready or waits, never what was written.
export function noticeText(kind: NoticeKind, appName: string): string {
  switch (kind) {
    case "team-done": return `The team is done. Open ${appName} to see what it made.`;
    case "team-failed": return `The team could not finish. Open ${appName} to see why.`;
    case "team-question": return `The team has a question for you. Open ${appName} to answer it.`;
    case "permission": return `An agent is asking for your permission. Open ${appName} to answer it.`;
    default: return `Your reply is ready. Open ${appName} to read it.`;
  }
}

export function registerNotificationIpc(isTrusted: (event: IpcMainInvokeEvent) => boolean, getWindow: () => BrowserWindow | null, appName = "Orqestra"): ReplyNotifications {
  const notices = new Set<Notification>();
  // The window that is marked in the taskbar now, so that one mark is set once and a new window can be marked.
  let flashing: BrowserWindow | null = null;
  const service = new ReplyNotifications(path.join(app.getPath("userData"), "notifications.json"), {
    supported: () => Notification.isSupported(),
    focused: () => {
      const window = getWindow();
      return !window || window.isDestroyed() || (window.isFocused() && !window.isMinimized());
    },
    show: (kind) => {
      const notice = new Notification({ title: appName, body: noticeText(kind, appName) });
      notices.add(notice);
      const release = () => notices.delete(notice);
      notice.once("close", release);
      notice.once("failed", release);
      notice.once("click", () => {
        release();
        const window = getWindow();
        if (!window || window.isDestroyed()) return;
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
      });
      try { notice.show(); } catch { release(); }
      // A team that is done or waits for an answer, and an agent asking for permission, also mark the app in the
      // taskbar (Windows) or bounce its Dock icon (macOS) until the person comes back. A reply only notifies.
      const window = getWindow();
      if (kind === "reply" || !window || window.isDestroyed() || flashing === window) return;
      flashing = window;
      window.flashFrame(true);
      window.once("focus", () => {
        if (flashing === window) flashing = null;
        if (!window.isDestroyed()) window.flashFrame(false);
      });
    },
  });
  const guard = (event: IpcMainInvokeEvent) => { if (!isTrusted(event)) throw new Error("Rejected IPC from an untrusted sender."); };
  ipcMain.handle("notifications:settings", event => { guard(event); return service.settings(); });
  ipcMain.handle("notifications:save", (event, replies: unknown) => { guard(event); return service.save(replies); });
  return service;
}
