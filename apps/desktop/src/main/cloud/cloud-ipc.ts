// IPC for cloud runs (cloud-runs.ts). The window asks; the main process calls Supabase with the person's session.

import { ipcMain, type IpcMainInvokeEvent } from "electron";
import { CloudRuns, type CloudBackend } from "./cloud-runs";

export function registerCloudIpc(isTrusted: (event: IpcMainInvokeEvent) => boolean, backend: CloudBackend, opts: { web: boolean }): CloudRuns {
  const runs = new CloudRuns(backend, opts.web);
  const guard = (event: IpcMainInvokeEvent) => {
    if (!isTrusted(event)) throw new Error("Rejected IPC from an untrusted sender.");
  };
  // Where work that needs a terminal or a workspace runs when the project has not chosen: the web app has no
  // computer of its own, so it uses the cloud; the desktop app uses this computer.
  ipcMain.handle("cloud:defaults", (event) => {
    guard(event);
    return { runsOn: opts.web ? "cloud" : "local", signedIn: backend.userId() !== null };
  });
  ipcMain.handle("cloud:start", (event, input: unknown) => {
    guard(event);
    const i = (input ?? {}) as Record<string, unknown>;
    return runs.start({ projectId: i.projectId, goal: i.goal, budgetMicros: i.budgetMicros, preapproved: i.preapproved, repoUrl: i.repoUrl });
  });
  ipcMain.handle("cloud:view", (event, runId: unknown, after: unknown) => {
    guard(event);
    return runs.view(runId, typeof after === "number" ? after : 0);
  });
  ipcMain.handle("cloud:runs", (event, projectId: unknown) => {
    guard(event);
    return runs.runs(projectId);
  });
  ipcMain.handle("cloud:answer", (event, questionId: unknown, allow: unknown) => {
    guard(event);
    return runs.answer(questionId, allow);
  });
  ipcMain.handle("cloud:stop", (event, runId: unknown) => {
    guard(event);
    return runs.stop(runId);
  });
  ipcMain.handle("cloud:preview", (event, runId: unknown, token: unknown) => {
    guard(event);
    return runs.preview(runId, token);
  });
  ipcMain.handle("cloud:file", (event, runId: unknown, filePath: unknown) => {
    guard(event);
    return runs.file(runId, filePath);
  });
  return runs;
}
