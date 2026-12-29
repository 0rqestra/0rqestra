import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { SupabaseError } from "../teams/supabase-api";
import { LiveService, type LiveContext } from "./live-service";
import { Clock, SimServer, tmpRoot } from "./live-sim.fixture";

const root = tmpRoot();
afterAll(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

// One computer whose reads of the project's mode can be made to fail, as TeamsService.managedCalls reports it.
function setup(name: string) {
  const clock = new Clock();
  const server = new SimServer(clock);
  server.mode = "watch";
  server.builders.add("a");
  const dir = path.join(root, name);
  const work = (n: string) => { const d = path.join(dir, n); fs.mkdirSync(d, { recursive: true }); return d; };
  const calls = server.calls("a");
  const o = { failure: null as SupabaseError | null };
  const ctx: LiveContext = {
    sharedProjectId: "p", userId: "a", userName: "a", builderName: "a", isBuilder: true, backend: server.backend("a"), dir, mirrorFiles: path.join(dir, "files"), workDir: work("work"), nameOf: (u) => u, workLines: () => [],
    calls: { ...calls, select: async (table, query) => { if (o.failure) throw new Error("Could not reach Orqestra.", { cause: o.failure }); return calls.select(table, query); } },
  };
  const modes: string[] = [];
  const service = new LiveService({ context: () => ctx, git: async () => ({ code: 1, out: "no git", stdout: "no git" }), now: clock.now, onMode: (_id, mode) => modes.push(mode), bridgeDebounceMs: 3600_000 });
  return { clock, server, service, ctx, o, modes, work };
}

describe("the live view when the connection drops", () => {
  it("keeps the mode and the bridge through a lost connection, and reads the mode again soon after", async () => {
    const { clock, server, service, o, modes } = setup("offline");
    expect((await service.view("p")).bridge.active).toBe(true);
    o.failure = new SupabaseError("Could not reach Orqestra.", 0, "network");
    // "off" would make a partner's read-only copy writable, and stop the builder's bridge.
    expect(await service.view("p")).toMatchObject({ mode: "watch", available: true, bridge: { active: true } });
    expect(modes).not.toContain("off");
    o.failure = null;
    server.mode = "collaborate";
    clock.t += 60_000;
    await service.attach(["p"]);
    expect(modes.at(-1)).toBe("collaborate");
    service.stopAll();
  });

  it("a server without the live view still has none", async () => {
    const { service, o } = setup("missing");
    o.failure = new SupabaseError("column shared_projects.live_mode does not exist", 400, "42703");
    expect(await service.view("p")).toMatchObject({ mode: "off", available: false });
  });

  it("follows the project to another folder on this computer", async () => {
    const { service, ctx, work } = setup("moved");
    await service.view("p");
    ctx.workDir = work("work2");
    fs.writeFileSync(path.join(ctx.workDir, "new.ts"), "new");
    await service.view("p");
    expect(service.bridgeNow("p")?.copied).toEqual(["new.ts"]);
    service.stopAll();
  });
});
