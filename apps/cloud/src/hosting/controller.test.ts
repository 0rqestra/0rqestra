import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Docker } from "../docker";
import { HostingController, HostingError, type HostEvent } from "./controller";
import { detectHosting } from "./detect";

// The controller against a scripted docker: it checks the calls and the states, not the isolation (host-box.test.ts and the
// real-docker tests do that).
interface Script {
  buildCode: number;
  runCode: number;
  ip: string;
  healthy: boolean;
}

describe("the Hosting Controller", () => {
  let tmp = "";
  let script: Script;
  let calls: string[][];
  let events: HostEvent[];
  const now = 1_000;
  const nets = new Set<string>();

  const res = (code: number, stdout = "", stderr = "") => Promise.resolve({ code, stdout, stderr });
  const docker: Docker = {
    run(args) {
      calls.push(args);
      const [c, sub] = args;
      if (c === "network" && sub === "inspect") return res(nets.has(args[2]!) ? 0 : 1);
      if (c === "network" && sub === "create") {
        nets.add(args.at(-1)!);
        return res(0);
      }
      if (c === "run" && args.includes("--rm")) return res(script.buildCode, "built ok\n", script.buildCode ? "boom\n" : "");
      if (c === "run") return res(script.runCode, "id\n", script.runCode ? "no space left\n" : "");
      if (c === "inspect") return res(0, `${script.ip}\n`);
      return res(0);
    },
    start() {
      throw new Error("not used");
    },
  };
  const make = (more: Partial<ConstructorParameters<typeof HostingController>[0]> = {}) =>
    new HostingController({
      docker, root: path.join(tmp, "hosting"), user: "1000:1000", now: () => now, sleep: () => Promise.resolve(), healthAttempts: 3,
      probe: () => Promise.resolve(script.healthy), onEvent: (e) => events.push(e), ...more,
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

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-hosting-"));
    script = { buildCode: 0, runCode: 0, ip: "172.30.0.2", healthy: true };
    calls = [];
    events = [];
    nets.clear();
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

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
    expect(s.current).toMatchObject({ kind: "files", address: null, root: path.join(tmp, "hosting", "site", "v1", ".") });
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
    await expect(c.deploy("other", src, nodePlan)).rejects.toThrow(/Only 1 projects/);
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
});
