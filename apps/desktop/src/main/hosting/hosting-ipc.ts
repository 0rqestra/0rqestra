// IPC for hosted projects (hosting-client.ts). The window asks; the main process calls Supabase with the person's session.

import { ipcMain, type IpcMainInvokeEvent } from "electron";
import { Hosting, type HostingBackend } from "./hosting-client";

export function registerHostingIpc(isTrusted: (event: IpcMainInvokeEvent) => boolean, backend: HostingBackend, openExternal: (url: string) => Promise<void> | void): Hosting {
  const hosting = new Hosting(backend, { openExternal });
  const guard = (event: IpcMainInvokeEvent) => {
    if (!isTrusted(event)) throw new Error("Rejected IPC from an untrusted sender.");
  };
  ipcMain.handle("hosting:available", (event) => {
    guard(event);
    return hosting.available();
  });
  ipcMain.handle("hosting:view", (event, projectId: unknown) => {
    guard(event);
    return hosting.view(projectId);
  });
  ipcMain.handle("hosting:request", (event, projectId: unknown, action: unknown, manual: unknown) => {
    guard(event);
    return hosting.request(projectId, action, manual);
  });
  ipcMain.handle("hosting:access", (event, projectId: unknown, access: unknown, shared: unknown) => {
    guard(event);
    return hosting.setAccess(projectId, access, shared);
  });
  ipcMain.handle("hosting:link", (event, projectId: unknown, minutes: unknown) => {
    guard(event);
    return hosting.link(projectId, minutes);
  });
  ipcMain.handle("hosting:open", (event, projectId: unknown) => {
    guard(event);
    return hosting.open(projectId);
  });
  ipcMain.handle("hosting:revoke", (event, projectId: unknown) => {
    guard(event);
    return hosting.revoke(projectId);
  });
  return hosting;
}
