import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Docker } from "../docker";
import { HostingController, parseStats, HostingError, type HostEvent } from "./controller";
import { detectHosting } from "./detect";
import type { Verification } from "./app-checks";

// The controller against a scripted docker: it checks the calls and the states, not the isolation (host-box.test.ts and the
// real-docker tests do that).
interface Script {
  buildCode: number;
  runCode: number;
  ip: string;
  healthy: boolean;
  // What `docker inspect` says about the running container ("true 0", "false 137"), and what `docker logs` prints.
  running: string;
  logs: string;
}

describe("the Hosting Controller", () => {
  let tmp = "";
  let script: Script;
  let calls: string[][];
  let events: HostEvent[];
  let now = 1_000;
  const nets = new Set<string>();
  let envLog: { args: string[]; env: Record<string, string> | undefined }[] = [];

  const res = (code: number, stdout = "", stderr = "") => Promise.resolve({ code, stdout, stderr });
  const docker: Docker = {
    run(args, opts) {
      calls.push(args);
      envLog.push({ args, env: opts?.env });
      const [c, sub] = args;
      if (c === "network" && sub === "inspect") return res(nets.has(args[2]!) ? 0 : 1);
      if (c === "network" && sub === "create") {
        nets.add(args.at(-1)!);
        return res(0);
      }
      if (c === "run" && args.includes("--rm")) return res(script.buildCode, "built ok\n", script.buildCode ? "boom\n" : "");
      if (c === "run") return res(script.runCode, "id\n", script.runCode ? "no space left\n" : "");
      if (c === "inspect" && args.includes("{{.State.Running}} {{.State.ExitCode}}")) return res(0, `${script.running}\n`);
      if (c === "inspect") return res(0, `${script.ip}\n`);
      if (c === "logs") return res(0, script.logs, "");
      return res(0);
    },
    start() {
      throw new Error("not used");
    },
  };
  const make = (more: Partial<ConstructorParameters<typeof HostingController>[0]> = {}) =>
    new HostingController({
      docker, root: path.join(tmp, "hosting"), user: "1000:1000", now: () => now, sleep: () => Promise.resolve(), healthAttempts: 3,
      probe: () => Promise.resolve(script.healthy), onEvent: (e) => events.push(e),
      // The real checks talk to the started app; there is none here (app-checks.test.ts covers them).
      check: () => Promise.resolve({ state: "basic", checks: [] }), ...more,
    });
  const project = (name: string, files: Record<string, string>): string => {
    const dir = path.join(tmp, "src", name);
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
    }
    return dir;
  };
  const nodePlan = detectHosting({ packageJson: { scripts: { start: "node server.js", build: "echo" } }, files: ["package.json", "server.js"] });
  const names = (verb: string) => calls.filter((c) => c[0] === verb).map((c) => c[c.indexOf("--name") + 1] ?? c.at(-1));

  it("builds once more when the server's network failed it, and says it was the server when it fails again", async () => {
    let builds = 0;
    const flaky = make({ builder: () => Promise.resolve(++builds === 1 ? { ok: false, error: "npm ci failed (exit 1).", log: ["npm error code EAI_AGAIN"] } : { ok: true, error: null, log: ["built"] }) });
    expect(await flaky.deploy("padel", project("padel", { "package.json": "{}", "server.js": "x" }), nodePlan)).toMatchObject({ state: "running", current: { version: 1 } });
    expect(builds).toBe(2);
    builds = 0;
    const down = make({ builder: () => { builds++; return Promise.resolve({ ok: false, error: "npm ci failed (exit 1).", log: ["npm error code EAI_AGAIN"] }); } });
    expect(await down.deploy("lobby", project("lobby", { "package.json": "{}", "server.js": "x" }), nodePlan)).toMatchObject({ failure: { kind: "start" } });
    expect(builds).toBe(2);
    // The project's own error is not tried again.
    builds = 0;
    const broken = make({ builder: () => { builds++; return Promise.resolve({ ok: false, error: "npm run build failed (exit 1).", log: ["SyntaxError: Unexpected token"] }); } });
    await broken.deploy("golf", project("golf", { "package.json": "{}", "server.js": "x" }), nodePlan);
    expect(builds).toBe(1);
  });

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-hosting-"));
    script = { buildCode: 0, runCode: 0, ip: "172.30.0.2", healthy: true, running: "true 0", logs: "" };
    now = 1_000;
    calls = [];
    envLog = [];
    events = [];
    nets.clear();
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const crash = "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/app/match.js' imported from /app/server.js\n    at finalizeResolution (node:internal/modules/esm/resolve:275:11)";

  it("says only known causes when a deploy breaks, never a path on the server or an error's own text", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const errors: [Error, string][] = [
      [Object.assign(new Error(`ENOSPC: no space left on device, copyfile '${tmp}/a'`), { code: "ENOSPC" }), "The deploy failed: the hosting server's disk is full."],
      [Object.assign(new Error(`EACCES: permission denied, open '${tmp}/b'`), { code: "EACCES" }), "The deploy failed: the hosting server could not write or read its files (EACCES)."],
      [new Error(`bad mount ${tmp} token=supersecretvalue`), "Something went wrong on the hosting worker while deploying. Try again."],
    ];
    const logged: unknown[] = [];
    for (const [error, told] of errors) {
      const s = await make({ builder: () => Promise.reject(error), onError: (_w, e) => logged.push(e) }).deploy("padel", src, nodePlan);
      expect(s).toMatchObject({ state: "failed", lastError: told });
      expect(JSON.stringify([s, events])).not.toMatch(/supersecretvalue|orq-hosting-/);
    }
    // The worker's own log keeps the whole error.
    expect(logged).toEqual(errors.map(([e]) => e));
  });

  it("keeps the cause of a start that docker refused, without the server's paths or secrets, and logs it whole on the worker", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const host = "/var/lib/orqestra/hosting/padel/v1";
    const raw = `invalid mount config for type "bind": bind source path does not exist: ${host} (src=${host}:/app:ro, token=supersecretvalue)`;
    const told = 'invalid mount config for type "bind": bind source path does not exist: <path> (src=<path>:/app:ro, token=***';
    for (const broken of ["run", "network", "throws"]) {
      let failing = true;
      const logged: string[] = [];
      const wrapped: Docker = {
        ...docker,
        run: (args, opts) => {
          const hit = args[0] === "run" && !args.includes("--rm");
          if (failing && broken === "run" && hit) return res(1, "", raw);
          if (failing && broken === "network" && args[0] === "network") return res(1, "", raw);
          if (failing && broken === "throws" && hit) return Promise.reject(new Error(raw));
          return docker.run(args, opts);
        },
      };
      const c = make({ docker: wrapped, root: path.join(tmp, broken), onError: (_w, e) => logged.push((e as Error).message) });
      nets.clear();
      failing = broken === "throws" ? false : true;
      let s = await c.deploy("padel", src, nodePlan);
      if (broken === "throws") {
        // A start of a kept version takes the same road.
        await c.stop("padel");
        failing = true;
        s = await c.start("padel");
      }
      expect(s.lastError, broken).toContain(told);
      expect(JSON.stringify([s, events]), broken).not.toMatch(/supersecretvalue|var\/lib/);
      expect(logged.join(), broken).toContain(host);
    }
  });

  it("says that the folder to serve has too many files", async () => {
    const src = project("many", { "dist/index.html": "<h1>" });
    for (let i = 0; i < 20_001; i++) fs.writeFileSync(path.join(src, "dist", `${i}.txt`), "");
    const s = await make().deploy("many", src, detectHosting({ packageJson: null, files: ["dist/index.html"], manual: { dir: "dist" } }));
    expect(s.lastError).toBe("The folder to serve has too many files or could not be read.");
  }, 60_000);

  it("reads a container's log before removing it, and reports the cause before the closed port", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    script.healthy = false;
    script.running = "false 1";
    script.logs = crash;
    const s = await make().deploy("padel", src, nodePlan);
    expect(s.state).toBe("failed");
    expect(s.lastError).toMatch(/^Missing required module: match\.js, imported by server\.js\. The project did not answer on port 3000\./);
    expect(s.failure).toMatchObject({ kind: "missing_file", file: "match.js", attempt: 1 });
    // The server's own output is kept with the build log of that attempt.
    expect(s.buildLog).toEqual(expect.arrayContaining(["built ok", "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/app/match.js' imported from /app/server.js"]));
    const read = calls.findIndex((a) => a[0] === "logs");
    const removed = calls.findIndex((a, i) => i > calls.findIndex((x) => x[0] === "run" && !x.includes("--rm")) && a[0] === "rm");
    expect(read).toBeGreaterThan(-1);
    expect(read).toBeLessThan(removed);
  });

  it("keeps why the latest attempt failed across a restart of the worker", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const restarted = (c: HostingController) => {
      const next = make();
      next.restore(JSON.parse(JSON.stringify(c.snapshot())));
      return next.status("padel");
    };
    const starts = (works: boolean) => {
      script.healthy = works;
      script.running = works ? "true 0" : "false 1";
      script.logs = works ? "" : crash;
    };
    // A project that never got a version running is still failed afterwards, with its cause.
    const first = make();
    starts(false);
    const never = await first.deploy("padel", src, nodePlan);
    expect(restarted(first)).toMatchObject({ state: "failed", versions: [], lastError: never.lastError, failure: never.failure });
    // So is a newer version that did not take over: the old one runs, and why the new one failed is still told.
    starts(true);
    await first.deploy("padel", src, nodePlan);
    starts(false);
    const kept = await first.deploy("padel", src, nodePlan);
    expect(kept).toMatchObject({ state: "running", failure: { kind: "missing_file", attempt: 3 } });
    starts(true);
    expect(restarted(first)).toMatchObject({ state: "running", versions: [2], lastError: kept.lastError, failure: kept.failure });
  });

  it("stops waiting for an answer once the container has ended", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    let probes = 0;
    script.running = "false 1";
    await make({ healthAttempts: 30, probe: () => { probes += 1; return Promise.resolve(false); } }).deploy("padel", src, nodePlan);
    expect(probes).toBe(1);
  });

  it("keeps the build log when a start fails, shows the server's output, and clears the failure when it works again", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const c = make();
    await c.deploy("padel", src, nodePlan);
    await c.stop("padel");
    script.healthy = false;
    script.running = "false 1";
    script.logs = crash;
    const failed = await c.start("padel");
    expect(failed.failure).toMatchObject({ kind: "missing_file", file: "match.js" });
    expect(failed.buildLog).toEqual(expect.arrayContaining(["built ok"]));
    expect((await c.logs("padel")).join("\n")).toContain("Cannot find module");
    script.healthy = true;
    script.running = "true 0";
    const again = await c.start("padel");
    expect(again).toMatchObject({ state: "running", lastError: null });
    expect(again.failure).toBeUndefined();
  });

  it("says why a running project stopped on its own", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const c = make();
    await c.deploy("padel", src, nodePlan);
    script.running = "false 1";
    script.logs = "listening\nError: EROFS: read-only file system, open '/app/scores.json'";
    await c.tick();
    expect(c.status("padel").lastError).toMatch(/stopped on its own \(exit 1\).*scores\.json.*again in/);
    expect(c.status("padel").failure).toMatchObject({ kind: "read_only" });
  });

  it("never starts a version that lacks a file its server imports, and keeps the one running", async () => {
    const pkg = JSON.stringify({ type: "module", scripts: { start: "node server.js" } });
    const c = make();
    await c.deploy("padel", project("padel", { "package.json": pkg, "server.js": "" }), nodePlan);
    calls.length = 0;
    const s = await c.deploy("padel", project("broken", { "package.json": pkg, "server.js": 'import "./match.js";\n' }), nodePlan);
    expect(s).toMatchObject({ state: "running", versions: [1] });
    expect(s.lastError).toMatch(/^Missing required module: match\.js, imported by server\.js\./);
    expect(s.failure).toMatchObject({ kind: "missing_file", file: "match.js", attempt: 2 });
    expect(s.buildLog.join("\n")).toContain("Missing required module: match.js, imported by server.js.");
    expect(calls.some((a) => a[0] === "run" && !a.includes("--rm"))).toBe(false);
  });

  describe("checking what was started, before it takes over", () => {
    const own = (status: "passed" | "failed", id = "two-players"): Verification => ({ state: status, checks: [{ id, title: "Two players meet", required: true, status, detail: status === "failed" ? "Step 3 (bo POST /api/act): status 500" : "3 steps." }] });
    const src = () => project("padel", { "package.json": "{}", "server.js": "x" });
    const serves = () => calls.filter((a) => a[0] === "run" && !a.includes("--rm")).length;

    it("asks about the started version, at its own address and folder", async () => {
      const seen: unknown[] = [];
      const s = await make({ check: (o) => (seen.push([o.target, fs.existsSync(path.join(o.dir, "server.js"))]), Promise.resolve(own("passed"))) }).deploy("padel", src(), nodePlan);
      expect(seen).toEqual([[{ kind: "container", host: "172.30.0.2", port: 3000 }, true]]);
      expect(s).toMatchObject({ state: "running", lastError: null, verification: { attempt: 1, state: "passed" } });
      expect(s.buildLog).toEqual(expect.arrayContaining(["--- checks of the started app ---", "passed two-players: 3 steps."]));
    });

    it("gives the check a browser that looks at the started version on its own network, or at a page of files without one", async () => {
      const targets: unknown[] = [];
      const c = make({
        browser: (app) => { targets.push(app); return async () => null; },
        check: async (o) => { await o.browser?.({ console: true, criteria: [] }); return own("passed"); },
      });
      await c.deploy("padel", src(), nodePlan);
      const page = project("page", { "index.html": "<h1>hi</h1>" });
      await c.deploy("page", page, detectHosting({ packageJson: null, files: ["index.html"] }));
      expect(targets).toEqual([
        { project: "padel", version: 1, network: "orq-hnet-padel", origin: "http://172.30.0.2:3000", root: null },
        { project: "page", version: 1, network: null, origin: null, root: expect.stringContaining("page") },
      ]);
    });

    it("tells the check which checks the running version required", async () => {
      const seen: unknown[] = [];
      const c = make({ check: (o) => (seen.push(o.requiredBefore), Promise.resolve(own("passed"))) });
      const criteria = JSON.stringify({ criteria: [{ id: "join", title: "Join", steps: [{ client: "a", request: "GET /" }] }, { id: "nice", title: "Nice", required: false, manual: true }] });
      await c.deploy("padel", project("v1", { "package.json": "{}", "server.js": "x", "orqestra.verify.json": criteria }), nodePlan);
      await c.deploy("padel", src(), nodePlan);
      expect(seen).toEqual([[], ["join"]]);
    });

    it("keeps asking for removed checks until a person accepts what the running version removed, also after a restart", async () => {
      const seen: unknown[] = [];
      const check = (o: { requiredBefore?: string[] }) => (seen.push(o.requiredBefore), Promise.resolve<Verification>({ state: "waiting", checks: [] }));
      const files = (name: string, ids: string[]) => project(name, { "package.json": "{}", "server.js": "x", "orqestra.verify.json": JSON.stringify({ criteria: ids.map((id) => ({ id, title: id, steps: [{ client: "a", request: "GET /" }] })) }) });
      const first = make({ check });
      await first.deploy("padel", files("a", ["join", "home"]), nodePlan);
      await first.deploy("padel", files("b", ["home"]), nodePlan);
      const second = make({ check });
      expect(second.restore(JSON.parse(JSON.stringify(first.snapshot())))).toBe(1);
      await second.deploy("padel", files("c", ["home"]), nodePlan, undefined, { acceptChecks: 1 });
      await second.deploy("padel", files("d", ["home"]), nodePlan, undefined, { acceptChecks: 3 });
      expect(seen).toEqual([[], ["join", "home"], ["home", "join"], ["home"]]);
    });

    it("keeps the last version that passed, however many unverified ones came after it, and says which it is", async () => {
      let next = own("passed");
      const c = make({ keepVersions: 1, check: () => Promise.resolve(next) });
      await c.deploy("padel", src(), nodePlan);
      next = { state: "waiting", checks: [] };
      await c.deploy("padel", src(), nodePlan);
      const s = await c.deploy("padel", src(), nodePlan);
      expect(s).toMatchObject({ versions: [1, 3], current: { version: 3 }, verifiedVersion: 1 });
      expect(fs.existsSync(path.join(tmp, "hosting", "padel", "v1"))).toBe(true);
    });

    it("keeps the version that passed when the next one fails its checks, and says what failed", async () => {
      let next = own("passed");
      const c = make({ check: () => Promise.resolve(next) });
      await c.deploy("padel", src(), nodePlan);
      next = own("failed");
      calls.length = 0;
      const s = await c.deploy("padel", src(), nodePlan);
      expect(s).toMatchObject({ state: "running", versions: [1], current: { version: 1 }, verification: { attempt: 2, state: "failed" }, failure: { kind: "checks", attempt: 2 } });
      expect(s.lastError).toBe("Version 2 failed its checks, so version 1 keeps running. Two players meet: Step 3 (bo POST /api/act): status 500");
      expect(calls).toContainEqual(["rm", "-f", "orq-host-padel-v2"]);
      expect(calls).not.toContainEqual(["rm", "-f", "orq-host-padel-v1"]);
    });

    it("puts a first version in place although it fails, and never calls it verified", async () => {
      const s = await make({ check: () => Promise.resolve(own("failed")) }).deploy("padel", src(), nodePlan);
      expect(s).toMatchObject({ state: "running", current: { version: 1 }, verification: { attempt: 1, state: "failed" } });
      expect(s.lastError).toBe("Version 1 is running, but it failed its checks. Two players meet: Step 3 (bo POST /api/act): status 500");
    });

    it("keeps the warning when a version that failed its checks is restarted, rolled back to or started again", async () => {
      let next = own("failed");
      const c = make({ check: () => Promise.resolve(next), restart: { maxRestarts: 3, windowMs: 60_000, baseDelayMs: 0, maxDelayMs: 0 } });
      const first = await c.deploy("padel", src(), nodePlan);
      const warned = { state: "running", current: { version: 1 }, lastError: first.lastError, failure: { kind: "checks", attempt: 1, summary: first.failure!.summary } };
      // Failed as deployed: the team may repair it. Run again by a person: only the person asks for that.
      expect(first.failure).not.toHaveProperty("byHand");
      expect(await c.restart("padel")).toMatchObject({ ...warned, failure: { byHand: true } });
      await c.stop("padel");
      expect(await c.start("padel")).toMatchObject({ ...warned, failure: { byHand: true } });
      // Started again by itself after a crash.
      script.running = "false 1";
      await c.tick();
      script.running = "true 0";
      await c.tick();
      expect(c.status("padel")).toMatchObject(warned);
      // The warning goes with a version that passed, and comes back with the one that did not.
      next = own("passed");
      expect(await c.deploy("padel", src(), nodePlan)).toMatchObject({ current: { version: 2 }, lastError: null });
      expect(await c.restart("padel")).toMatchObject({ lastError: null });
      const after = make();
      expect(after.restore(JSON.parse(JSON.stringify(c.snapshot())))).toBe(1);
      expect(await after.rollback("padel")).toMatchObject({ ...warned, failure: { byHand: true } });
      const again = make();
      again.restore(JSON.parse(JSON.stringify(after.snapshot())));
      expect(again.status("padel").failure).toMatchObject({ byHand: true });
    });

    it("never says that a paused or stopped version is running, and still says which version it is", async () => {
      let at = 1_000;
      const c = make({ check: () => Promise.resolve(own("failed")), idleStopMs: 60_000, now: () => at });
      await c.deploy("padel", src(), nodePlan);
      at += 61_000;
      await c.tick();
      const why = "Version 1 failed its checks. Two players meet: Step 3 (bo POST /api/act): status 500";
      expect(c.status("padel")).toMatchObject({ state: "stopped", asleep: true, lastError: why, paused: { version: 1, kind: "container" } });
      await c.wake("padel");
      expect(c.status("padel")).toMatchObject({ lastError: "Version 1 is running, but it failed its checks. Two players meet: Step 3 (bo POST /api/act): status 500" });
      expect(c.status("padel")).not.toHaveProperty("paused");
      await c.stop("padel");
      expect(c.status("padel").lastError).toBe(why);
    });

    it("keeps what the checks of a version found when it is rolled back to, also after a restart of the worker", async () => {
      const c = make({ check: () => Promise.resolve(own("failed")) });
      const first = await c.deploy("padel", src(), nodePlan);
      await make({ check: () => Promise.resolve(own("passed")) }).deploy("other", src(), nodePlan);
      const saved = JSON.parse(JSON.stringify(c.snapshot())) as unknown;
      const after = make({ check: () => Promise.resolve(own("passed")) });
      after.restore(saved);
      await after.deploy("padel", src(), nodePlan);
      const back = await after.rollback("padel");
      expect(back.verification).toMatchObject({ attempt: 1, state: "failed", checks: first.verification!.checks });
    });

    it("says that a version failed its checks also when a saved state does not say why", async () => {
      const first = make({ check: () => Promise.resolve(own("failed")) });
      await first.deploy("padel", src(), nodePlan);
      const saved = JSON.parse(JSON.stringify(first.snapshot())) as { entries: { versions: Record<string, unknown>[] }[] };
      delete saved.entries[0]!.versions[0]!.failedCheck;
      const second = make();
      second.restore(saved);
      expect(await second.restart("padel")).toMatchObject({ lastError: "Version 1 is running, but it failed its checks.", failure: { kind: "checks", attempt: 1 } });
    });

    it("says again that the running version failed its checks when a saved state had lost the warning", async () => {
      const first = make({ check: () => Promise.resolve(own("failed")) });
      const s = await first.deploy("padel", src(), nodePlan);
      const saved = JSON.parse(JSON.stringify(first.snapshot())) as { entries: Record<string, unknown>[] };
      const read = () => {
        const next = make();
        next.restore(saved);
        return next.status("padel");
      };
      expect(read()).toMatchObject({ lastError: s.lastError, failure: s.failure });
      // What a worker saved after a restart or rollback had cleared the warning. How it came to run is not known, so nothing repairs it unasked.
      delete saved.entries[0]!.trouble;
      expect(read()).toMatchObject({ state: "running", lastError: s.lastError, failure: { kind: "checks", attempt: 1, byHand: true } });
    });

    it("starts a version afresh after the project's own criteria have played with it, and only then", async () => {
      await make({ check: () => Promise.resolve({ state: "basic", checks: [own("passed", "app-home").checks[0]!] }) }).deploy("padel", src(), nodePlan);
      expect(serves()).toBe(1);
      calls.length = 0;
      const s = await make({ check: () => Promise.resolve(own("passed")) }).deploy("other", src(), nodePlan);
      expect(serves()).toBe(2);
      expect(s.state).toBe("running");
    });

    it("stops calling it verified when it keeps stopping by itself", async () => {
      const c = make({ check: () => Promise.resolve(own("passed")), restart: { maxRestarts: 1, windowMs: 60_000, baseDelayMs: 0, maxDelayMs: 0 } });
      await c.deploy("padel", src(), nodePlan);
      script.running = "false 1";
      for (let i = 0; i < 4 && c.status("padel").state !== "failed"; i++) await c.tick();
      expect(c.status("padel")).toMatchObject({ state: "failed", verification: { attempt: 1, state: "failed" } });
    });

    it("keeps what was checked across a restart of the worker", async () => {
      let next = own("passed");
      const first = make({ check: () => Promise.resolve(next) });
      await first.deploy("padel", src(), nodePlan);
      next = own("failed");
      await first.deploy("padel", src(), nodePlan);
      const second = make({ check: () => Promise.resolve(own("failed")) });
      expect(second.restore(JSON.parse(JSON.stringify(first.snapshot())))).toBe(1);
      expect(second.status("padel").verification).toMatchObject({ attempt: 2, state: "failed", checks: [{ id: "two-players", status: "failed" }] });
      // The restored version still counts as one that passed, so a failing one does not replace it.
      expect(await second.deploy("padel", src(), nodePlan)).toMatchObject({ current: { version: 1 }, versions: [1] });
    });
  });

  it("is not deployed until it is", () => {
    expect(make().status("padel")).toMatchObject({ state: "not_deployed", current: null, versions: [] });
  });

  it("deploys: copies the files, builds, starts, waits until it answers, and reports its address", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x", "node_modules/big/x.js": "x", ".git/config": "x" });
    const c = make();
    const s = await c.deploy("padel", src, nodePlan);
    expect(s).toMatchObject({ state: "running", versions: [1], lastError: null });
    expect(s.current).toMatchObject({ version: 1, kind: "container", address: "172.30.0.2", port: 3000 });
    // The version folder has the project's files but neither node_modules nor .git.
    const dir = path.join(tmp, "hosting", "padel", "v1");
    expect(fs.existsSync(path.join(dir, "server.js"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "node_modules"))).toBe(false);
    expect(fs.existsSync(path.join(dir, ".git"))).toBe(false);
    // The build ran before the start, and the network was made once.
    const kinds = calls.map((a) => (a[0] === "run" ? (a.includes("--rm") ? "build" : "serve") : a.slice(0, 2).join(" ")));
    expect(kinds.indexOf("build")).toBeLessThan(kinds.indexOf("serve"));
    expect(kinds.filter((k) => k === "network create")).toHaveLength(1);
    expect(s.buildLog).toEqual(expect.arrayContaining(["$ npm run build", "built ok"]));
    expect(events.map((e) => e.type)).toEqual(["deploy_started", "deploy_ok"]);
  });

  it("starts the new version next to the old one and stops the old one only after the new one answers", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const c = make();
    await c.deploy("padel", src, nodePlan);
    calls.length = 0;
    const s = await c.deploy("padel", src, nodePlan);
    expect(s).toMatchObject({ state: "running", versions: [1, 2] });
    expect(s.current?.version).toBe(2);
    const serve = calls.findIndex((a) => a[0] === "run" && !a.includes("--rm"));
    const stopOld = calls.findIndex((a) => a[0] === "rm" && a.at(-1) === "orq-host-padel-v1");
    expect(serve).toBeGreaterThan(-1);
    expect(stopOld).toBeGreaterThan(serve);
  });

  it("keeps the old version running when the new build fails, and removes what failed", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const c = make();
    await c.deploy("padel", src, nodePlan);
    script.buildCode = 1;
    calls.length = 0;
    const s = await c.deploy("padel", src, nodePlan);
    expect(s.state).toBe("running");
    expect(s.current?.version).toBe(1);
    // The scripted docker fails every build step, so the first one (install) is the one reported.
    expect(s.lastError).toMatch(/npm install failed \(exit 1\)/);
    expect(s.buildLog).toEqual(expect.arrayContaining(["boom"]));
    expect(fs.existsSync(path.join(tmp, "hosting", "padel", "v2"))).toBe(false);
    expect(calls.some((a) => a[0] === "run" && !a.includes("--rm"))).toBe(false);
    expect(names("rm")).not.toContain("orq-host-padel-v1");
    expect(events.at(-1)).toMatchObject({ type: "deploy_failed", version: 2 });
  });

  it("keeps the old version when the new one never answers, and removes the new container", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const c = make();
    await c.deploy("padel", src, nodePlan);
    script.healthy = false;
    calls.length = 0;
    const s = await c.deploy("padel", src, nodePlan);
    expect(s).toMatchObject({ state: "running" });
    expect(s.current?.version).toBe(1);
    expect(s.lastError).toMatch(/did not answer on port 3000/);
    expect(calls.some((a) => a[0] === "rm" && a.at(-1) === "orq-host-padel-v2")).toBe(true);
    expect(calls.some((a) => a[0] === "rm" && a.at(-1) === "orq-host-padel-v1")).toBe(false);
  });

  it("is failed, not running, when the first deploy cannot start", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    script.runCode = 125;
    const s = await make().deploy("padel", src, nodePlan);
    expect(s).toMatchObject({ state: "failed", current: null, versions: [] });
    expect(s.lastError).toMatch(/no space left/);
  });

  it("goes back to an earlier version, and stops the one it leaves", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const c = make();
    await c.deploy("padel", src, nodePlan);
    await c.deploy("padel", src, nodePlan);
    calls.length = 0;
    const s = await c.rollback("padel");
    expect(s).toMatchObject({ state: "running" });
    expect(s.current?.version).toBe(1);
    expect(calls.some((a) => a[0] === "rm" && a.at(-1) === "orq-host-padel-v2")).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "rolled_back", version: 1 });
    await expect(c.rollback("padel")).rejects.toThrow(/no earlier version/);
  });

  it("serves a page of files without any container", async () => {
    const src = project("site", { "index.html": "<h1>hi</h1>" });
    const plan = detectHosting({ packageJson: null, files: ["index.html"] });
    const s = await make().deploy("site", src, plan);
    expect(s).toMatchObject({ state: "running" });
    expect(s.current).toMatchObject({ kind: "files", address: null, root: path.join(tmp, "hosting", "site", "v1", ".orq-public") });
    expect(calls.some((a) => a[0] === "run")).toBe(false);
  });

  it("stops and starts again from the last version that ran", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const c = make();
    await c.deploy("padel", src, nodePlan);
    expect(await c.stop("padel")).toMatchObject({ state: "stopped", current: null });
    expect(calls.some((a) => a[0] === "rm" && a.at(-1) === "orq-host-padel-v1")).toBe(true);
    const s = await c.start("padel");
    expect(s).toMatchObject({ state: "running" });
    expect(s.current?.version).toBe(1);
    expect((await c.start("padel")).current?.version).toBe(1);
  });

  it("keeps only the newest versions on disk", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const c = make({ keepVersions: 2 });
    for (let i = 0; i < 4; i++) await c.deploy("padel", src, nodePlan);
    expect(c.status("padel").versions).toEqual([3, 4]);
    expect(fs.readdirSync(path.join(tmp, "hosting", "padel")).sort()).toEqual(["v3", "v4"]);
  });

  it("refuses without changing anything: bad id, unknown plan, too big, too many projects, and a second deploy at once", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const c = make({ maxProjects: 1 });
    await expect(c.deploy("../x", src, nodePlan)).rejects.toThrow(HostingError);
    await expect(c.deploy("a", src, detectHosting({ packageJson: null, files: ["notes.txt"] }))).rejects.toThrow(/start command/);
    await expect(c.deploy("a", src, nodePlan, { diskMb: 0.000001 })).rejects.toThrow(/over its/);
    await c.deploy("padel", src, nodePlan);
    await expect(c.deploy("other", src, nodePlan)).rejects.toThrow("The hosting server is full: 1 of 1 server app is running. Stop one of yours, or try again later.");
    expect(c.status("other").state).toBe("not_deployed");
    // A project may redeploy itself even when the machine is full.
    await expect(c.deploy("padel", src, nodePlan)).resolves.toMatchObject({ state: "running" });
    // A second deploy while one is running is refused.
    const first = c.deploy("padel", src, nodePlan);
    await expect(c.deploy("padel", src, nodePlan)).rejects.toThrow(/already running/);
    await first;
    // An invalid id is thrown without an event (it is not a project name to log); the other four are logged.
    expect(events.filter((e) => e.type === "refused")).toHaveLength(4);
  });

  it("is not left half-way when something unexpected breaks", async () => {
    const c = make();
    const s = await c.deploy("padel", path.join(tmp, "does-not-exist"), nodePlan);
    expect(s.state).toBe("failed");
    expect(s.lastError).toBeTruthy();
    expect(await make().deploy("x", project("x", { "package.json": "{}", "server.js": "x" }), nodePlan)).toMatchObject({ state: "running" });
  });

  it("starts a project again when it stops on its own, after the policy's wait, and keeps what it printed", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const c = make();
    await c.deploy("padel", src, nodePlan);
    await c.tick();
    expect(c.status("padel").state).toBe("running");
    script.running = "false 137";
    script.logs = "listening\nTypeError: x is not a function\n";
    await c.tick();
    expect(c.status("padel")).toMatchObject({ state: "starting" });
    expect(c.status("padel").lastError).toMatch(/exit 137.*again in 2 s/);
    expect(await c.logs("padel")).toEqual(["listening", "TypeError: x is not a function"]);
    // Not yet due: nothing happens.
    calls.length = 0;
    now += 1_000;
    await c.tick();
    expect(calls.some((a) => a[0] === "run")).toBe(false);
    // Due: it starts again and is running.
    script.running = "true 0";
    now += 1_500;
    await c.tick();
    expect(c.status("padel")).toMatchObject({ state: "running", lastError: null });
    expect(calls.some((a) => a[0] === "run" && !a.includes("--rm"))).toBe(true);
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(["crashed", "restarting", "restarted"]));
  });

  it("gives up after too many crashes in a short time, and says why; a manual start works afterwards", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const c = make({ restart: { maxRestarts: 2, windowMs: 60_000, baseDelayMs: 1_000, maxDelayMs: 4_000 } });
    await c.deploy("padel", src, nodePlan);
    script.running = "false 1";
    script.logs = "boom\n";
    for (let i = 0; i < 3; i++) {
      await c.tick();
      now += 5_000;
      await c.tick();
    }
    const s = c.status("padel");
    expect(s).toMatchObject({ state: "failed", current: null });
    expect(s.lastError).toMatch(/left stopped/);
    expect(events.at(-1)).toMatchObject({ type: "gave_up" });
    expect(await c.logs("padel")).toEqual(["boom"]);
    // Fixed, and started by hand.
    script.running = "true 0";
    expect((await c.start("padel")).state).toBe("running");
  });

  it("counts a failed restart as another crash", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const c = make();
    await c.deploy("padel", src, nodePlan);
    script.running = "false 1";
    await c.tick();
    script.runCode = 125;
    now += 3_000;
    await c.tick();
    expect(c.status("padel").lastError).toMatch(/Could not start/);
    expect(events.filter((e) => e.type === "crashed")).toHaveLength(2);
  });

  it("reads the project's log with a cap, without control characters, and returns nothing for an unknown project", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const c = make();
    expect(await c.logs("nobody")).toEqual([]);
    await c.deploy("padel", src, nodePlan);
    script.logs = `${Array.from({ length: 5 }, (_, i) => `line ${i}`).join("\n")}\n\u001b[31mred\u0000\n`;
    expect((await c.logs("padel", 3)).length).toBe(3);
    // eslint-disable-next-line no-control-regex
    expect((await c.logs("padel", 1_000_000)).join("\n")).not.toMatch(/[\u0000-\u0008\u001b]/);
    expect((await c.logs("padel", Number.NaN)).length).toBeGreaterThan(0);
    await expect(c.logs("../x")).rejects.toThrow(HostingError);
    const calls1 = calls.filter((a) => a[0] === "logs").at(-1)!;
    expect(calls1).toContain("200");
  });

  it("does not look at a project while it is being deployed, and does nothing for pages of files", async () => {
    const c = make();
    await c.deploy("site", project("site", { "index.html": "x" }), detectHosting({ packageJson: null, files: ["index.html"] }));
    calls.length = 0;
    await c.tick();
    expect(calls).toEqual([]);
  });

  it("stops a project nobody has opened for a while, and not one that is being used", async () => {
    const c = make({ idleStopMs: 10 * 60_000 });
    await c.deploy("busy", project("busy", { "package.json": "{}", "server.js": "x" }), nodePlan);
    await c.deploy("idle", project("idle", { "package.json": "{}", "server.js": "x" }), nodePlan);
    now += 9 * 60_000;
    c.touch("busy");
    now += 2 * 60_000;
    await c.tick();
    expect(c.status("busy").state).toBe("running");
    expect(c.status("idle")).toMatchObject({ state: "stopped" });
    expect(c.status("idle")).toMatchObject({ asleep: true, lastError: null });
    expect(calls.some((a) => a[0] === "rm" && a.at(-1) === "orq-host-idle-v1")).toBe(true);
    // A visit starts it again, once however many come at the same time, and the idle clock starts from then.
    calls.length = 0;
    expect(await Promise.all([c.wake("idle"), c.wake("idle")])).toEqual([true, true]);
    expect(calls.filter((a) => a[0] === "run")).toHaveLength(1);
    expect(c.status("idle")).not.toHaveProperty("asleep");
    now += 60_000;
    await c.tick();
    expect(c.status("idle").state).toBe("running");
    // Without a limit nothing is ever stopped for being idle.
    const never = make();
    await never.deploy("old", project("old", { "package.json": "{}", "server.js": "x" }), nodePlan);
    now += 365 * 24 * 3_600_000;
    await never.tick();
    expect(never.status("old").state).toBe("running");
  });

  it("wakes only what was paused for being idle, also after a restart of the worker", async () => {
    const c = make({ idleStopMs: 60_000, maxProjects: 1 });
    await c.deploy("padel", project("padel", { "package.json": "{}", "server.js": "x" }), nodePlan);
    now += 61_000;
    await c.tick();
    const after = make({ idleStopMs: 60_000, maxProjects: 1 });
    after.restore(JSON.parse(JSON.stringify(c.snapshot())));
    expect(after.status("padel")).toMatchObject({ state: "stopped", asleep: true });
    // No room on the machine: it stays paused, to be woken later.
    await after.deploy("other", project("other", { "package.json": "{}", "server.js": "x" }), nodePlan);
    expect(await after.wake("padel")).toBe(false);
    expect(after.status("padel").asleep).toBe(true);
    await after.stop("other");
    expect(await after.wake("padel")).toBe(true);
    // Stopped by a person: a visit does not start it.
    await after.stop("padel");
    expect(await after.wake("padel")).toBe(false);
    expect(await after.wake("never")).toBe(false);
  });

  it("tells the owner why a visit did not wake it when the server is full, and clears that once it starts", async () => {
    const c = make({ idleStopMs: 60_000, maxProjects: 1 });
    const app = (name: string) => project(name, { "package.json": "{}", "server.js": "x" });
    await c.deploy("padel", app("padel"), nodePlan);
    now += 61_000;
    await c.tick();
    await c.deploy("secret-other", app("secret-other"), nodePlan);
    expect(c.noRoom("padel")).toBe(true);
    expect(await c.wake("padel")).toBe(false);
    const full = "Not started when someone opened it. The hosting server is full: 1 of 1 server app is running. Stop one of yours, or try again later.";
    expect(c.status("padel")).toMatchObject({ state: "stopped", asleep: true, lastError: full });
    // Still told after a restart of the worker, and it is still only paused.
    const after = make({ idleStopMs: 60_000, maxProjects: 1 });
    after.restore(JSON.parse(JSON.stringify(c.snapshot())));
    expect(after.status("padel")).toMatchObject({ state: "stopped", asleep: true, lastError: full });
    await c.stop("secret-other");
    expect(c.noRoom("padel")).toBe(false);
    expect(await c.wake("padel")).toBe(true);
    expect(c.status("padel")).toMatchObject({ state: "running", lastError: null });
  });

  it("drops the full-server message when a person stops the paused project", async () => {
    const c = make({ idleStopMs: 60_000, maxProjects: 1 });
    const app = (name: string) => project(name, { "package.json": "{}", "server.js": "x" });
    await c.deploy("padel", app("padel"), nodePlan);
    now += 61_000;
    await c.tick();
    await c.deploy("other", app("other"), nodePlan);
    await c.wake("padel");
    expect(await c.stop("padel")).toMatchObject({ state: "stopped", lastError: null });
    expect(c.noRoom("padel")).toBe(false);
  });

  it("says what a running project takes, and leaves out what it cannot read", async () => {
    expect(parseStats("0.60%;12.3MiB / 512MiB\n")).toEqual({ cpuPercent: 1, memoryMb: 12 });
    expect(parseStats("134.00%;1.5GiB / 2GiB")).toEqual({ cpuPercent: 134, memoryMb: 1536 });
    expect(parseStats("--;-- / --")).toEqual({});
    const c = make();
    await c.deploy("padel", project("padel", { "package.json": "{}", "server.js": "x" }), nodePlan);
    const real = docker.run;
    docker.run = (args, o) => (args[0] === "stats" ? res(1) : real(args, o));
    const unread = await c.usage("padel");
    expect(unread).toMatchObject({ diskMb: 1 });
    expect(unread).not.toHaveProperty("cpuPercent");
    await c.stop("padel");
    expect(await c.usage("padel")).toBeNull();
    expect(await c.usage("never")).toBeNull();
  });

  it("removes hosting containers it does not know, and only those", async () => {
    const c = make();
    await c.deploy("padel", project("padel", { "package.json": "{}", "server.js": "x" }), nodePlan);
    const listed = "orq-host-padel-v1\norq-host-ghost-v4\nsome-other-container\norq-host-$(rm -rf)-v1\n";
    const real = docker.run;
    docker.run = (args, o) => (args[0] === "ps" ? res(0, listed) : real(args, o));
    calls.length = 0;
    expect(await c.cleanup()).toBe(1);
    docker.run = real;
    expect(calls.filter((a) => a[0] === "rm").map((a) => a.at(-1))).toEqual(["orq-host-ghost-v4"]);
  });

  it("labels everything with its own worker, and cleans up only what carries that label, so two workers on one machine leave each other alone", async () => {
    const dev = make({ worker: "dev-hosting-1" });
    await dev.deploy("padel", project("padel", { "package.json": "{}", "server.js": "x" }), nodePlan);
    const made = calls.filter((a) => a[0] === "network" && a[1] === "create" || a[0] === "run");
    expect(made.length).toBeGreaterThan(1);
    for (const args of made) {
      expect(args).toContain("dev.orqestra.worker=dev-hosting-1");
      expect(args).toContain("dev.orqestra.host=1");
    }
    calls.length = 0;
    await dev.cleanup();
    const listing = calls.find((a) => a[0] === "ps")!;
    expect(listing).toContain("label=dev.orqestra.host=1");
    expect(listing).toContain("label=dev.orqestra.worker=dev-hosting-1");
    // A worker without an id (the way it was) still lists by the host label only, and never claims another worker's label.
    calls.length = 0;
    await make().cleanup();
    expect(calls.find((a) => a[0] === "ps")!.some((x) => x.startsWith("label=dev.orqestra.worker="))).toBe(false);
    // An id that is not a plain name is not put on a label.
    calls.length = 0;
    const odd = make({ worker: "a b;c" });
    await odd.deploy("odd", project("odd", { "package.json": "{}", "server.js": "x" }), nodePlan);
    expect(calls.flat().some((x) => x.startsWith("dev.orqestra.worker="))).toBe(false);
  });

  describe("a project's own secrets", () => {
    const VALUE = "sk_live_THE-SECRET-VALUE-1234567890";
    const withSecrets = (more: Partial<ConstructorParameters<typeof HostingController>[0]> = {}) => make({ secretsFor: () => Promise.resolve({ STRIPE_KEY: VALUE, DATABASE_URL: "postgres://user:pw-12345@db/app" }), ...more });
    const deployIt = (c: HostingController) => c.deploy("padel", project("padel", { "package.json": "{}", "server.js": "x" }), nodePlan);

    it("hands them to the container as environment by name, with the value in docker's environment and in no argument anywhere", async () => {
      const c = withSecrets();
      await deployIt(c);
      const started = envLog.find((x) => x.args[0] === "run" && !x.args.includes("--rm"))!;
      expect(started.args).toEqual(expect.arrayContaining(["-e", "STRIPE_KEY", "-e", "DATABASE_URL"]));
      expect(started.env).toEqual({ STRIPE_KEY: VALUE, DATABASE_URL: "postgres://user:pw-12345@db/app" });
      // Not in one argument of any docker call (a command line can be read by every process on the machine), nor in any event or the status.
      expect(JSON.stringify(calls)).not.toContain("THE-SECRET-VALUE");
      expect(JSON.stringify(calls)).not.toContain("pw-12345");
      expect(JSON.stringify([events, c.status("padel"), c.snapshot()])).not.toContain("THE-SECRET-VALUE");
      // The build never gets them: it runs third-party install scripts.
      for (const b of envLog.filter((x) => x.args.includes("--rm"))) expect(b.env).toBeUndefined();
    });

    it("never writes them into the state it keeps for a restart", async () => {
      const c = withSecrets();
      await deployIt(c);
      expect(JSON.stringify(c.snapshot())).not.toMatch(/THE-SECRET-VALUE|pw-12345|STRIPE_KEY/);
    });

    it("takes them out of why a deploy failed before keeping it for a restart", async () => {
      const c = withSecrets();
      script.healthy = false;
      script.running = "false 1";
      script.logs = `Error: the key ${VALUE} was refused`;
      const s = await deployIt(c);
      expect(s.failure).not.toBeNull();
      expect(JSON.stringify(c.snapshot())).not.toContain(VALUE);
    });

    it("takes them out of what the project prints, of the crash log, of the status and of the events", async () => {
      const c = withSecrets();
      await deployIt(c);
      script.logs = `listening\nusing key ${VALUE} to charge\nconnect postgres://user:pw-12345@db/app failed\n`;
      const logs = (await c.logs("padel")).join("\n");
      expect(logs).toContain("listening");
      expect(logs).not.toMatch(/THE-SECRET-VALUE|pw-12345/);
      expect(logs).toContain("using key *** to charge");
      // A start that fails and quotes a value in its error says nothing of it.
      const d = withSecrets();
      const real = docker.run;
      docker.run = (args, o) => (args[0] === "run" && !args.includes("--rm") ? res(1, "", `could not start with ${VALUE}`) : real(args, o));
      try {
        const failed = await d.deploy("other", project("other", { "package.json": "{}", "server.js": "x" }), nodePlan);
        expect(failed.lastError).toMatch(/Could not start the project: could not start with \*\*\*/);
        expect(JSON.stringify([failed, events])).not.toContain("THE-SECRET-VALUE");
      } finally {
        docker.run = real;
      }
    });

    it("asks again at every start, so a changed or removed secret is what the next start gets", async () => {
      let current: Record<string, string> = { A_KEY: "first-value-1" };
      const c = make({ secretsFor: () => Promise.resolve(current) });
      await deployIt(c);
      await c.stop("padel");
      current = { A_KEY: "second-value-2" };
      await c.start("padel");
      const runs = envLog.filter((x) => x.args[0] === "run" && !x.args.includes("--rm"));
      expect(runs.map((r) => r.env)).toEqual([{ A_KEY: "first-value-1" }, { A_KEY: "second-value-2" }]);
      await c.stop("padel");
      current = {};
      await c.start("padel");
      expect(envLog.filter((x) => x.args[0] === "run" && !x.args.includes("--rm")).at(-1)!.env).toBeUndefined();
    });

    it("does not start a project whose secrets cannot be read, and does not start it without them", async () => {
      const c = make({ secretsFor: () => Promise.reject(new Error("db down")) });
      const s = await deployIt(c);
      expect(s.lastError).toMatch(/secrets could not be read/);
      expect(calls.filter((x) => x[0] === "run" && !x.includes("--rm"))).toEqual([]);
    });

    it("gives a container only names that are plain and not ones that change how the box behaves", async () => {
      const c = make({ secretsFor: () => Promise.resolve({ OK_NAME: "value-1234", PATH: "/evil", NODE_OPTIONS: "--require /x", LD_PRELOAD: "/x.so", HTTPS_PROXY: "http://x", lower: "x", "A-B": "y", NPM_CONFIG_REGISTRY: "http://evil" }) });
      await deployIt(c);
      const started = envLog.find((x) => x.args[0] === "run" && !x.args.includes("--rm"))!;
      expect(started.env).toEqual({ OK_NAME: "value-1234" });
      expect(started.args.filter((a, i) => started.args[i - 1] === "-e" && !a.includes("="))).toEqual(["OK_NAME"]);
    });
  });

  it("says which attempt its build log is of and whether that build worked, so each build's log can be kept under its own number", async () => {
    const c = make();
    expect(c.status("padel").build ?? null).toBeNull();
    await c.deploy("padel", project("padel", { "package.json": "{}", "server.js": "x" }), nodePlan);
    expect(c.status("padel").build).toEqual({ attempt: 1, ok: true });
    script.buildCode = 1;
    await c.deploy("padel", project("padel", { "package.json": "{}", "server.js": "y" }), nodePlan);
    expect(c.status("padel").build).toEqual({ attempt: 2, ok: false });
    expect(c.status("padel").buildLog.join("\n")).toMatch(/boom|failed/);
    // The version that worked still runs, and the next attempt is the next number.
    expect(c.status("padel").current?.version).toBe(1);
    script.buildCode = 0;
    await c.deploy("padel", project("padel", { "package.json": "{}", "server.js": "z" }), nodePlan);
    expect(c.status("padel").build).toEqual({ attempt: 3, ok: true });
  });

  describe("capacity", () => {
    // The owner is what stands before the dash in the project's name.
    const ownerOf = (p: string) => p.split("-")[0]!;
    const app = (name: string) => project(name, { "package.json": "{}", "server.js": "x" });
    const page = (name: string) => project(name, { "index.html": "<h1>hi</h1>" });
    const pagePlan = detectHosting({ packageJson: null, files: ["index.html"] });
    const later = (c: HostingController, more: Parameters<typeof make>[0]) => {
      const next = make(more);
      next.restore(JSON.parse(JSON.stringify(c.snapshot())));
      return next;
    };
    // Holds back every start of a container until let go.
    const gate = () => {
      let go!: () => void;
      const open = new Promise<void>((r) => (go = r));
      const real = docker.run;
      docker.run = async (args, o) => {
        if (args[0] === "run" && !args.includes("--rm")) await open;
        return real(args, o);
      };
      return { go: () => go(), done: () => { docker.run = real; } };
    };

    it("counts server apps for each person and for the whole machine, and says which limit it is without naming anyone", async () => {
      const c = make({ ownerOf, maxProjects: 3, maxPerUser: 2 });
      await c.deploy("ann-1", app("a"), nodePlan);
      await c.deploy("ann-2", app("a"), nodePlan);
      await expect(c.deploy("ann-3", app("a"), nodePlan)).rejects.toThrow("You already run 2 server apps, which is your limit. Stop one of yours first.");
      await c.deploy("bo-1", app("a"), nodePlan);
      await expect(c.deploy("cy-1", app("a"), nodePlan)).rejects.toThrow("The hosting server is full: 3 of 3 server apps are running. Stop one of yours, or try again later.");
      const one = make({ ownerOf, maxPerUser: 1 });
      await one.deploy("ann-1", app("a"), nodePlan);
      await expect(one.deploy("ann-2", app("a"), nodePlan)).rejects.toThrow("You already run 1 server app, which is your limit. Stop one of yours first.");
    });

    it("gives a static site no container slot, and static sites their own limits", async () => {
      const c = make({ ownerOf, maxProjects: 1, maxSites: 2, maxSitesPerUser: 1 });
      await c.deploy("ann-site", page("p"), pagePlan);
      await expect(c.deploy("ann-app", app("a"), nodePlan)).resolves.toMatchObject({ state: "running" });
      await expect(c.deploy("ann-two", page("p"), pagePlan)).rejects.toThrow("You already run 1 static site, which is your limit. Stop one of yours first.");
      await c.deploy("bo-site", page("p"), pagePlan);
      await expect(c.deploy("cy-site", page("p"), pagePlan)).rejects.toThrow("The hosting server is full: 2 of 2 static sites are published. Stop one of yours, or try again later.");
    });

    it("counts neither what sleeps, is stopped nor failed", async () => {
      const c = make({ maxProjects: 1, idleStopMs: 60_000 });
      await c.deploy("sleepy", app("a"), nodePlan);
      now += 61_000;
      await c.tick();
      await c.deploy("stopped", app("a"), nodePlan);
      await c.stop("stopped");
      script.runCode = 1;
      expect((await c.deploy("broken", app("a"), nodePlan)).state).toBe("failed");
      script.runCode = 0;
      await expect(c.deploy("next", app("a"), nodePlan)).resolves.toMatchObject({ state: "running" });
    });

    it("checks a redeploy that changes kind against the new kind, and counts the old container while it still serves", async () => {
      const full = make({ maxSites: 1 });
      await full.deploy("site", page("p"), pagePlan);
      await full.deploy("app", app("a"), nodePlan);
      await expect(full.deploy("app", page("p"), pagePlan)).rejects.toThrow(/static site is published/);
      const c = make({ maxProjects: 1 });
      await c.deploy("app", app("a"), nodePlan);
      let during: Promise<unknown> | null = null;
      const d = make({ maxProjects: 1, check: () => { during ??= d.deploy("other", app("a"), nodePlan).catch((e: Error) => e.message); return Promise.resolve({ state: "basic", checks: [] }); } });
      d.restore(JSON.parse(JSON.stringify(c.snapshot())));
      await d.deploy("app", page("p"), pagePlan);
      expect(await during).toMatch(/hosting server is full/);
      await expect(d.deploy("other", app("a"), nodePlan)).resolves.toMatchObject({ state: "running" });
    });

    it("cannot be overrun by deploys, starts, restarts, rollbacks or wakes that arrive at the same time", async () => {
      const c = make({ maxProjects: 1, idleStopMs: 60_000 });
      await c.deploy("sleeps", app("a"), nodePlan);
      await c.deploy("sleeps", app("a"), nodePlan);
      now += 61_000;
      await c.tick();
      await c.deploy("off", app("a"), nodePlan);
      await c.stop("off");
      const g = gate();
      try {
        const first = c.deploy("first", app("a"), nodePlan);
        await expect(c.deploy("second", app("a"), nodePlan)).rejects.toThrow(/hosting server is full/);
        await expect(c.start("off")).rejects.toThrow(/hosting server is full/);
        await expect(c.restart("off")).rejects.toThrow(/hosting server is full/);
        await expect(c.rollback("sleeps")).rejects.toThrow(/hosting server is full/);
        expect(await c.wake("sleeps")).toBe(false);
        g.go();
        await first;
      } finally {
        g.done();
      }
    });

    it("restarts in place: the slot is never free while it restarts", async () => {
      const c = make({ maxProjects: 1 });
      await c.deploy("padel", app("a"), nodePlan);
      const g = gate();
      try {
        const again = c.restart("padel");
        await expect(c.deploy("other", app("a"), nodePlan)).rejects.toThrow(/hosting server is full/);
        g.go();
        expect(await again).toMatchObject({ state: "running", current: { version: 1 }, lastError: null });
      } finally {
        g.done();
      }
      await c.stop("padel");
      expect(await c.restart("padel")).toMatchObject({ state: "running", current: { version: 1 } });
      await expect(c.restart("never")).rejects.toThrow(/nothing to start/);
    });

    it("keeps its slot while it is started again after a crash", async () => {
      const c = make({ maxProjects: 1 });
      await c.deploy("padel", app("a"), nodePlan);
      script.running = "false 1";
      await c.tick();
      script.running = "true 0";
      await expect(c.deploy("other", app("a"), nodePlan)).rejects.toThrow(/hosting server is full/);
      now += 3_000;
      await c.tick();
      expect(c.status("padel").state).toBe("running");
    });

    it("does not bring back more than the limits after a restart of the worker: the rest sleep", async () => {
      const c = make({ ownerOf });
      await c.deploy("ann-1", app("a"), nodePlan);
      await c.deploy("ann-2", app("a"), nodePlan);
      await c.deploy("bo-1", app("a"), nodePlan);
      await c.deploy("ann-s1", page("p"), pagePlan);
      await c.deploy("ann-s2", page("p"), pagePlan);
      const next = later(c, { ownerOf, maxProjects: 2, maxPerUser: 1, maxSitesPerUser: 1 });
      expect(["ann-1", "bo-1", "ann-s1"].map((p) => next.status(p).state)).toEqual(["running", "running", "running"]);
      for (const p of ["ann-2", "ann-s2"]) expect(next.status(p)).toMatchObject({ state: "stopped", asleep: true, current: null });
      const listed = "orq-host-ann-1-v1\norq-host-ann-2-v1\norq-host-bo-1-v1\n";
      const real = docker.run;
      docker.run = (args, o) => (args[0] === "ps" ? res(0, listed) : real(args, o));
      calls.length = 0;
      expect(await next.cleanup()).toBe(1);
      docker.run = real;
      expect(calls.filter((a) => a[0] === "rm").map((a) => a.at(-1))).toEqual(["orq-host-ann-2-v1"]);
    });

    it("says what is taken, and which projects have a kept version", async () => {
      const c = make({ ownerOf, maxProjects: 4, maxPerUser: 2, maxSites: 9, maxSitesPerUser: 5 });
      await c.deploy("ann-1", app("a"), nodePlan);
      await c.deploy("ann-s", page("p"), pagePlan);
      await c.deploy("bo-1", app("a"), nodePlan);
      await c.stop("bo-1");
      expect(c.capacity()).toEqual({
        containers: { used: 1, max: 4, perUser: 2 },
        sites: { used: 1, max: 9, perUser: 5 },
        projects: [{ project: "ann-1", containers: 1, sites: 0, held: true }, { project: "ann-s", containers: 0, sites: 1, held: true }, { project: "bo-1", containers: 0, sites: 0, held: true }],
      });
    });
  });

  describe("stability", () => {
    const app = (name = "a") => project(name, { "package.json": "{}", "server.js": "x" });
    const crashed = async (c: HostingController) => {
      await c.deploy("padel", app(), nodePlan);
      script.running = "false 1";
      await c.tick();
      script.running = "true 0";
    };

    it("stops a project that waits to be started again after a crash, and it stays stopped", async () => {
      const c = make();
      await crashed(c);
      expect(await c.stop("padel")).toMatchObject({ state: "stopped", lastError: null });
      now += 10_000;
      calls.length = 0;
      await c.tick();
      expect(c.status("padel").state).toBe("stopped");
      expect(calls).toEqual([]);
    });

    it("respects a stop that arrives while it is being started again", async () => {
      const c = make();
      await crashed(c);
      now += 3_000;
      const real = docker.run;
      let go!: () => void;
      const open = new Promise<void>((r) => (go = r));
      docker.run = async (args, o) => {
        if (args[0] === "run") await open;
        return real(args, o);
      };
      const ticking = c.tick();
      const stopping = c.stop("padel");
      go();
      await Promise.all([ticking, stopping]);
      docker.run = real;
      expect(c.status("padel")).toMatchObject({ state: "stopped", current: null });
    });

    it("handles one project's trouble without leaving the others unwatched", async () => {
      const errors: string[] = [];
      const c = make({ onError: (what) => errors.push(what) });
      await c.deploy("bad", app(), nodePlan);
      await c.deploy("good", app(), nodePlan);
      const real = docker.run;
      docker.run = (args, o) => (args.some((a) => a === "orq-host-bad-v1") ? Promise.reject(new Error("docker broke")) : real(args, o));
      script.running = "false 1";
      await expect(c.tick()).resolves.toBeUndefined();
      docker.run = real;
      expect(errors).toEqual(["project bad"]);
      expect(c.status("good").state).toBe("starting");
    });

    it("never leaves a start half-way when docker throws", async () => {
      const c = make();
      await c.deploy("padel", app(), nodePlan);
      await c.stop("padel");
      const real = docker.run;
      docker.run = () => Promise.reject(new Error("docker broke"));
      const s = await c.start("padel");
      docker.run = real;
      expect(s).toMatchObject({ state: "failed", lastError: "docker broke" });
    });

    it("does not start a project while it is being deployed", async () => {
      const c = make();
      await c.deploy("padel", app(), nodePlan);
      await c.stop("padel");
      const deploying = c.deploy("padel", app(), nodePlan);
      await expect(c.start("padel")).rejects.toThrow(/already running/);
      await deploying;
    });

    it("is not asleep once rolled back or when it could not be woken, and stays asleep when a new deploy of it fails", async () => {
      const c = make({ idleStopMs: 60_000 });
      await c.deploy("padel", app(), nodePlan);
      await c.deploy("padel", app(), nodePlan);
      const sleep = async () => { now += 61_000; await c.tick(); };
      await sleep();
      script.buildCode = 1;
      expect(await c.deploy("padel", app(), nodePlan)).toMatchObject({ state: "stopped", asleep: true });
      script.buildCode = 0;
      expect(await c.rollback("padel")).not.toHaveProperty("asleep");
      await sleep();
      // The server's own trouble passes, so it stays asleep and the next visit tries again.
      script.runCode = 1;
      expect(await c.wake("padel")).toBe(false);
      expect(c.status("padel")).toMatchObject({ state: "stopped", asleep: true });
      script.runCode = 0;
      expect(await c.wake("padel")).toBe(true);
    });
  });
});
