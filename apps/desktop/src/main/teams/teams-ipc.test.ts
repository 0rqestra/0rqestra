import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Plan } from "../team/plan";
import { FakeSupabase } from "./fake-supabase.fixture";
import type { FetchLike } from "./supabase-api";
import type { TeamsWiring } from "./teams-ipc";

// What the app reads again after a coordination write, through its own wiring (teams-ipc.ts): the shared project that
// was written, not every shared project. Electron and the Realtime socket are stand-ins; nothing leaves the computer.

const handlers = new Map<string, (event: unknown, payload: unknown) => unknown>();
const beforeQuit: (() => void)[] = [];
let userData = "";
let fetch: FetchLike;
vi.mock("electron", () => ({
  app: { getPath: () => userData, getAppPath: () => userData, isPackaged: false, on: (_name: string, fn: () => void) => beforeQuit.push(fn), whenReady: () => new Promise(() => {}) },
  ipcMain: { handle: (channel: string, fn: (event: unknown, payload: unknown) => unknown) => handlers.set(channel, fn) },
  net: { fetch: (url: string, init: Parameters<FetchLike>[1]) => fetch(url, init) },
  powerMonitor: { getSystemIdleTime: () => 0, on: () => {} },
  safeStorage: { isEncryptionAvailable: () => true, encryptString: (text: string) => Buffer.from(text), decryptString: (data: Buffer) => data.toString() },
  clipboard: {},
  shell: {},
}));

// The coordination functions the stand-in does not have, each answering that the write went through.
function coordination(fn: string): unknown {
  const now = new Date().toISOString();
  const later = new Date(Date.now() + 120_000).toISOString();
  if (fn === "register_planned_work") return { blocking: [], warnings: [], server_now: now };
  if (fn === "acquire_reservation") return { status: "granted", reservation_id: "res1", lease_token: "lease1", paths: ["src/a.ts"], expires_at: later, server_now: now };
  if (fn === "publish_shared_tasks") return { status: "published" };
  if (fn === "claim_shared_task") return { status: "claimed", claim_token: "claim1", expires_at: later, server_now: now };
  return undefined;
}

const plan: Plan = { goal: "g", tasks: [{ id: "t1", title: "x", role: "Builder", goal: "y", dependsOn: [], deliverables: ["src/a.ts"] }] };
let wiring: TeamsWiring;
let mine = ""; // the shared project "local-a" is linked to
let asked: string[] = []; // the project of each shared_task_view call

beforeEach(async () => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), "orq-teams-ipc-"));
  vi.stubEnv("ORQESTRA_SUPABASE_URL", "https://test.supabase.co");
  vi.stubEnv("ORQESTRA_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
  vi.stubEnv("ORQESTRA_LIVE_URL", "");
  // A run's start updates from origin first: against a folder that does not exist that fails at once, offline.
  vi.stubEnv("ORQESTRA_GIT_URL_BASE", `${path.join(userData, "no-remote").split(path.sep).join("/")}/`);
  vi.stubGlobal("WebSocket", class { send() {} close() {} });
  const server = new FakeSupabase();
  fetch = async (url, init) => {
    const fn = url.split("/rest/v1/rpc/")[1];
    if (fn === "shared_task_view") asked.push((JSON.parse(String(init.body)) as { p_project_id: string }).p_project_id);
    const answer = fn ? coordination(fn) : undefined;
    return answer === undefined ? server.fetch(url, init) : { ok: true, status: 200, text: async () => JSON.stringify(answer) };
  };
  const { registerTeamsIpc } = await import("./teams-ipc.js");
  wiring = registerTeamsIpc(() => true, () => null);
  await wiring.service.sendCode("a@example.test", { mode: "register", username: "a_user" });
  await wiring.service.verifyCode("123456");
  const teamId = (await wiring.service.createTeam("T")).teams[0]!.id;
  const folder = path.join(userData, "checkout");
  execFileSync("git", ["init", "-q", folder]);
  execFileSync("git", ["-C", folder, "remote", "add", "origin", "https://github.com/seastick/orq-ipc.git"]);
  const pick = await wiring.service.inspectFolder(folder);
  mine = (await wiring.service.registerProject({ teamId, selectionId: pick.id, localProjectId: "local-a", name: "Mine" })).teams[0]!.projects[0]!.id;
  // Two more shared projects of the same team, which nothing here writes to.
  for (const name of ["Other", "Third"]) server.projects.push({ id: crypto.randomUUID(), team_id: teamId, name, repo_owner: null, repo_name: null, repo_key: null });
  await wiring.service.refresh();
  asked = [];
});

afterEach(() => {
  for (const stop of beforeQuit.splice(0)) stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(userData, { recursive: true, force: true });
});

// The refreshes are started and not awaited by the app: wait for every one that was started.
async function refreshed(start: () => unknown): Promise<void> {
  const refresh = vi.spyOn(wiring.service, "refreshBriefs");
  await start();
  await Promise.all(refresh.mock.results.map((r) => r.value));
}

describe("after a coordination write with several shared projects", () => {
  it("a plan check reads only its own project's shared tasks again", async () => {
    await refreshed(() => handlers.get("teams:check-plan")!({}, { runId: "run1", projectId: "local-a", plan }));
    expect(asked).toEqual([mine]);
  });

  it("a run's start reads only its own project again: once for the reserved files, once for the claimed task", async () => {
    await refreshed(async () => expect((await wiring.beforeStart({ runId: "run1", localProjectId: "local-a", plan })).kind).toBe("granted"));
    expect(asked).toEqual([mine, mine]);
  });
});
