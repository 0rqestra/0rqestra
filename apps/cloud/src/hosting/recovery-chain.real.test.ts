// The whole way back from a broken version, with the real worker code, real containers and a real browser, and the app's own
// hosting client and watcher: the failure reaches the Manager as a report, the files are put right, and only the version that
// passed its checks is called verified. The Manager is a script here (no AI is called) and the repair claims are kept in memory
// (their SQL is tested in hosting-verification.pg.test.ts).
//   ORQ_CLOUD_DOCKER=1 npx vitest run apps/cloud/src/hosting/recovery-chain.real.test.ts
// Needs a running Docker, node:22-bookworm and the browser image. ORQ_CLOUD_RUNTIME=runsc runs everything on gVisor.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Hosting, type HostingBackend } from "../../../desktop/src/main/hosting/hosting-client";
// @ts-expect-error: the app's interface logic, plain JavaScript.
import { newMemory, watchOnce } from "../../../desktop/src/ui/verified-delivery-watch.mjs";
import { dockerCli } from "../docker";
import { BROWSER_IMAGE, browserBox } from "./browser-box";
import { HostingController, type HostStatus } from "./controller";
import { detectHosting } from "./detect";
import { hostUser } from "./host-box";
import { HostingService } from "./service";

const WORKER = "vitest-recovery";
const EXAMPLE = path.resolve(__dirname, "../../examples/lobby-game");
const SHARED = "00000000-0000-4000-8000-0000000000a1";
const KEY = "0123456789abcdef";
const PROJECT = `${SHARED}-${KEY}`;
const ME = "00000000-0000-4000-8000-0000000000b2";
const sh = (...args: string[]) => spawnSync("docker", args, { encoding: "utf8" });
const enabled = process.platform === "linux" && process.env.ORQ_CLOUD_DOCKER === "1" && sh("image", "inspect", BROWSER_IMAGE).status === 0;
const runtime = process.env.ORQ_CLOUD_RUNTIME || undefined;
const planOf = (dir: string) => detectHosting({ packageJson: JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as unknown, files: fs.readdirSync(dir) });
const hash = (data: string) => createHash("sha256").update(data).digest("hex");

interface Change { version: number; kind: "put" | "delete"; path: string; from: null; sha256: string | null; base: string | null }

// The project's shared workspace as the app sees it: the files, the history of changes and every earlier content.
function workspace(dir: string) {
  fs.cpSync(EXAMPLE, dir, { recursive: true });
  const stored = new Map<string, string>();
  const history: Change[] = [];
  const read = (rel: string): string | null => (fs.existsSync(path.join(dir, rel)) ? fs.readFileSync(path.join(dir, rel), "utf8") : null);
  const keep = (rel: string): string | null => {
    const text = read(rel);
    if (text === null) return null;
    stored.set(hash(text), text);
    return hash(text);
  };
  let version = 1;
  const write = (rel: string, text: string): void => {
    const base = keep(rel);
    fs.writeFileSync(path.join(dir, rel), text);
    stored.set(hash(text), text);
    history.unshift({ version: ++version, kind: "put", path: rel, from: null, sha256: hash(text), base });
  };
  return {
    dir,
    read: (rel: string) => read(rel)!,
    version: () => version,
    history: () => history,
    write,
    remove: (rel: string): void => {
      const base = keep(rel);
      fs.rmSync(path.join(dir, rel));
      history.unshift({ version: ++version, kind: "delete", path: rel, from: null, sha256: null, base });
    },
    restore: (rel: string, sha: string): void => write(rel, stored.get(sha)!),
  };
}

describe.skipIf(!enabled)("from a broken version back to a verified one, in real containers", () => {
  let tmp = "";
  let controller: HostingController;
  let service: HostingService;
  let ws: ReturnType<typeof workspace>;
  let row: Record<string, unknown> = {};
  let memory = newMemory();
  const sent: string[] = [];
  const claims: { attempt: number; revision: number; signature: string }[] = [];

  const backend: HostingBackend = {
    userId: () => ME,
    open: async () => { throw new Error("not used"); },
    select: async (table) => {
      if (table === "hosting_status") return [{ owner_id: ME, status: row, url: null, updated_at: "2026-01-01T00:00:00Z" }];
      if (table === "hosting_requests") return [{ action: "deploy", status: "done", message: null, requested_by: ME }];
      return table === "hosted_projects" ? [{ owner_id: ME, access: "shared" }] : [];
    },
    rpc: async (fn, a) => {
      if (fn === "hosting_repair_claim") {
        const claimed = !claims.some((c) => c.attempt === a.p_attempt && c.revision === a.p_revision);
        if (claimed) claims.unshift({ attempt: a.p_attempt as number, revision: a.p_revision as number, signature: a.p_signature as string });
        return { claimed, recent: claims.slice(0, 10) };
      }
      if (fn === "hosting_repair_reset") return void claims.splice(0);
      throw new Error(`not used here: ${fn}`);
    },
  };
  const app = new Hosting(backend, { openExternal: () => undefined });
  const api = {
    view: (id: string) => app.view(id),
    repairClaim: (id: string, shared: unknown, attempt: number, revision: number, signature: string) => app.claimRepair(id, shared, attempt, revision, signature),
    repairReset: (id: string, shared: unknown) => app.resetRepair(id, shared),
  };

  // One deploy of the workspace as it is now, told to the database the way the worker's service tells it.
  const publish = async (): Promise<HostStatus> => {
    const copy = fs.mkdtempSync(path.join(tmp, "build-"));
    fs.cpSync(ws.dir, copy, { recursive: true });
    const s = await controller.deploy(PROJECT, copy, planOf(copy));
    service["remember"](PROJECT, s.failure?.attempt ?? s.current!.version, ws.version());
    row = service["view"](s).status;
    return s;
  };
  // One look of the app's watcher, as the open app does it.
  const look = async () => {
    const seen = await watchOnce([{ id: PROJECT, name: "Lobby game", shared: { sharedProjectId: SHARED, key: KEY }, root: "" }], {
      api, live: null, memory, autoRepair: true, maxRepairs: 2, startsItself: false, canEdit: true, paid: false, canSend: true, stalled: false,
      send: (text: string) => sent.push(text),
      files: { history: async () => ws.history(), restore: async (_id: string, rel: string, sha: string) => ws.restore(rel, sha) },
    });
    return seen[PROJECT]! as { plan: { act: string; why?: string; file?: string; attempt?: number } | null; stage: { stage: string } };
  };
  const failed = (s: HostStatus) => s.verification!.checks.filter((c) => c.status === "failed").map((c) => c.id);
  const breakJoining = (): void => {
    const rooms = ws.read("rooms.mjs");
    const join = 'enter: (p, a) => enter(p, lobbies.get(a.lobby) ?? no("That lobby is gone.")),';
    expect(rooms).toContain(join);
    ws.write("rooms.mjs", rooms.replace(join, "enter: () => {},"));
  };

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-recovery-"));
    fs.chmodSync(tmp, 0o755);
    const docker = dockerCli();
    fs.mkdirSync(path.join(tmp, "checks"));
    const browser = browserBox({ docker, root: path.join(tmp, "checks"), user: hostUser(), worker: WORKER, ...(runtime ? { runtime } : {}) });
    controller = new HostingController({ docker, root: path.join(tmp, "hosting"), worker: WORKER, healthAttempts: 40, healthEveryMs: 500, browser: browser.forApp, ...(runtime ? { runtime } : {}) });
    service = new HostingService({ controller, backend: {} as never, source: {} as never, worker: WORKER, urlOf: () => null, workdir: path.join(tmp, "work") });
    ws = workspace(path.join(tmp, "workspace"));
  }, 60_000);
  afterAll(async () => {
    await controller?.purge(PROJECT).catch(() => undefined);
    const ids = sh("ps", "-aq", "--filter", `label=dev.orqestra.worker=${WORKER}`).stdout.split("\n").filter(Boolean);
    if (ids.length) sh("rm", "-f", ...ids);
    for (const n of sh("network", "ls", "-q", "--filter", `label=dev.orqestra.worker=${WORKER}`).stdout.split("\n").filter(Boolean)) sh("network", "rm", n);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("verifies the working lobby game, reports a broken round to the Manager, and verifies the repaired one", async () => {
    const first = await publish();
    expect(first.verification?.state).toBe("passed");
    expect((await look()).stage.stage).toBe("verified");

    const good = ws.read("rooms.mjs");
    breakJoining();
    const broken = await publish();
    // The broken version does not take over: the one that passed keeps serving.
    expect(broken).toMatchObject({ state: "running", current: { version: 1 }, verification: { attempt: 2, state: "failed" } });
    expect(failed(broken)).toContain("join-by-code");
    expect(await look()).toMatchObject({ plan: { act: "repair", attempt: 1 }, stage: { stage: "repairing" } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("join-by-code");
    // The app is closed and opened again: the failure is read back from the server, and not sent a second time.
    memory = newMemory();
    expect(await look()).toMatchObject({ plan: { act: "skip" }, stage: { stage: "failed" } });
    expect(sent).toHaveLength(1);

    ws.write("rooms.mjs", good);
    const repaired = await publish();
    expect(repaired).toMatchObject({ state: "running", current: { version: 3 }, verification: { attempt: 3, state: "passed" } });
    expect((await look()).stage.stage).toBe("verified");
    expect(claims).toEqual([]);
  }, 600_000);

  it("keeps what a server printed when it crashed before its port, and puts it in the report as data", async () => {
    memory = newMemory();
    sent.length = 0;
    const good = ws.read("server.mjs");
    ws.write("server.mjs", `throw new Error("boom: the lobby table is missing");\n${good}`);
    const crashed = await publish();
    expect(crashed.failure).toMatchObject({ kind: "crashed" });
    expect(crashed.state).toBe("running");
    expect(await look()).toMatchObject({ plan: { act: "repair" } });
    const lines = sent[0]!.split("\n");
    expect(lines.slice(lines.indexOf("<<<"), lines.indexOf(">>>")).join("\n")).toContain("boom: the lobby table is missing");
    ws.write("server.mjs", good);
    expect((await publish()).verification?.state).toBe("passed");
    expect((await look()).stage.stage).toBe("verified");
  }, 600_000);

  it("puts a deleted file back by itself, without asking the Manager", async () => {
    memory = newMemory();
    sent.length = 0;
    ws.remove("rooms.mjs");
    const without = await publish();
    expect(without.failure).toMatchObject({ kind: "missing_file", file: "rooms.mjs" });
    expect(without.lastError).toContain("Missing required module");
    expect(await look()).toMatchObject({ plan: { act: "restored", file: "rooms.mjs" }, stage: { stage: "repairing" } });
    expect(sent).toEqual([]);
    expect((await publish()).verification?.state).toBe("passed");
    expect((await look()).stage.stage).toBe("verified");
  }, 600_000);

  it("stops after the allowed attempts when the repairs do not help", async () => {
    memory = newMemory();
    sent.length = 0;
    breakJoining();
    await publish();
    expect(await look()).toMatchObject({ plan: { act: "repair", attempt: 1 } });
    // A repair that changes something else: the same check fails again.
    ws.write("server.mjs", `${ws.read("server.mjs")}\n// tried something\n`);
    await publish();
    expect(await look()).toMatchObject({ plan: { act: "repair", attempt: 2 } });
    expect(sent[1]).toContain("did not change this error");
    ws.write("server.mjs", `${ws.read("server.mjs")}// and again\n`);
    const last = await publish();
    expect(await look()).toMatchObject({ plan: { act: "stop", why: "attempts" }, stage: { stage: "failed" } });
    expect(sent).toHaveLength(2);
    expect(last).toMatchObject({ state: "running", verification: { state: "failed" } });
  }, 900_000);
});
