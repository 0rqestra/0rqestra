import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Docker } from "../docker";
import { EgressProxy } from "../egress-proxy";
import { fakeDocker } from "../fake-docker";
import { RegistryMirror } from "../registry-mirror";
import { boxBuilder, needsNetwork, type BuildRequest } from "./builder";
import { HostingController } from "./controller";
import { detectHosting } from "./detect";
import { HOST_DEFAULTS } from "./host-box";

// The box is the same one a run's commands use (run-box.ts); here docker is the stand-in that runs a command on this machine in the
// folder, so what is checked is what the builder asks of the box, and what it reports.
describe("where a hosted project's install and build run", () => {
  let dir = "";
  let docker: ReturnType<typeof fakeDocker>;
  let proxy: EgressProxy;
  let mirror: RegistryMirror;
  const req = (steps: string[][], over: Partial<BuildRequest> = {}): BuildRequest => ({ project: "padel_abc123def456", version: 2, dir, steps, limits: HOST_DEFAULTS, timeoutMs: 20_000, ...over });
  const env = (): string[] => docker.calls.filter((a) => a[0] === "exec" && a.includes("setsid")).flatMap((a) => a.filter((_, i) => a[i - 1] === "-e"));

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-build-"));
    docker = fakeDocker(() => dir);
    proxy = new EgressProxy();
    mirror = new RegistryMirror();
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("runs each step in the version's folder, in order, and reports what they printed", async () => {
    const b = boxBuilder({ docker, egress: { proxy, port: 3128 }, owner: "w1" });
    const r = await b(req([["echo", "installing"], ["touch", "built.txt"], ["echo", "done"]]));
    expect(r).toMatchObject({ ok: true, error: null });
    expect(r.log).toEqual(["$ echo installing", "installing", "$ touch built.txt", "$ echo done", "done"]);
    expect(fs.existsSync(path.join(dir, "built.txt"))).toBe(true);
  });

  it("stops at the first step that fails, and says which, without running the rest", async () => {
    const r = await boxBuilder({ docker, egress: { proxy, port: 3128 } })(req([["echo", "one"], ["false"], ["touch", "never.txt"]]));
    expect(r).toMatchObject({ ok: false, error: "false failed (exit 1)." });
    expect(r.log).toEqual(["$ echo one", "one", "$ false"]);
    expect(fs.existsSync(path.join(dir, "never.txt"))).toBe(false);
  });

  it("gives an install the package mirror and no other step any network", async () => {
    const b = boxBuilder({ docker, egress: { proxy, port: 3128 }, mirror: { mirror, port: 3129 } });
    await b(req([["echo", "build step"]]));
    expect(env().join(" ")).not.toMatch(/npm_config_registry|PIP_INDEX_URL|HTTPS_PROXY/);
    docker.calls.length = 0;
    await boxBuilder({ docker, egress: { proxy, port: 3128 }, mirror: { mirror, port: 3129 }, needsNetwork: () => true })(req([["echo", "install step"]]));
    expect(env().join(" ")).toMatch(/npm_config_registry=http:\/\/172\.30\.0\.1:3129\/npm\//);
    expect(env().join(" ")).not.toMatch(/HTTPS_PROXY/);
    // Only the install commands of npm are given the network.
    expect([["npm", "ci"], ["npm", "install"]].map(needsNetwork)).toEqual([true, true]);
    for (const step of [["npm", "run", "build"], ["npx", "vite", "build"], ["node", "x.js"], ["pip", "install", "x"], ["npm"], []]) expect(needsNetwork(step), step.join(" ")).toBe(false);
  });

  it("makes the box with the project's limits, on its own network, and removes it afterwards, also when a step fails", async () => {
    await boxBuilder({ docker, egress: { proxy, port: 3128 }, runtime: "runsc", owner: "w1" })(req([["false"]], { limits: { ...HOST_DEFAULTS, memoryMb: 256 } }));
    const run = docker.calls.find((a) => a[0] === "run")!;
    expect(run).toEqual(expect.arrayContaining(["--read-only", "--cap-drop", "ALL", "--runtime", "runsc", "--network"]));
    expect(run.join(" ")).toMatch(/--memory 1024m/);
    expect(run.join(" ")).toMatch(/orq-net-hb-padel-abc123def456-v2/);
    // After the box was made (the box also clears a leftover before it starts), it and its network are removed.
    const after = docker.calls.slice(docker.calls.findIndex((a) => a[0] === "run") + 1);
    expect(after.some((a) => a[0] === "rm" && a.at(-1) === "orq-run-hb-padel-abc123def456-v2")).toBe(true);
    expect(after.some((a) => a[0] === "network" && a[1] === "rm")).toBe(true);
    // The byte account of the build is closed: nothing more can be spent on it.
    expect(proxy.spend("hb-padel-abc123def456-v2", 1)).toBe(false);
  });

  it("says plainly when the box cannot start, and cleans up", async () => {
    const broken: Docker = { run: (args) => Promise.resolve(args[0] === "run" ? { code: 125, stdout: "", stderr: "no space left on device" } : { code: 0, stdout: "172.30.0.1\n", stderr: "" }), start: () => { throw new Error("no"); } };
    const r = await boxBuilder({ docker: broken, egress: { proxy, port: 3128 } })(req([["echo", "x"]]));
    expect(r).toMatchObject({ ok: false });
    expect(r.error).toMatch(/The build box could not start: .*no space left/);
  });

  it("keeps the cause when the box cannot start, without the server's paths or secrets, and logs it whole on the worker", async () => {
    const raw = "bind source path does not exist: /var/lib/orqestra/hosting/padel/v2 token=supersecretvalue";
    const broken: Docker = { run: (args) => Promise.resolve(args[0] === "run" ? { code: 125, stdout: "", stderr: raw } : { code: 0, stdout: "172.30.0.1\n", stderr: "" }), start: () => { throw new Error("no"); } };
    const logged: string[] = [];
    const r = await boxBuilder({ docker: broken, egress: { proxy, port: 3128 }, onError: (_w, e) => logged.push((e as Error).message) })(req([["echo", "x"]]));
    expect(r.error).toMatch(/^The build box could not start: .*bind source path does not exist: <path> token=\*\*\*/);
    expect(r.error).not.toMatch(/var\/lib|supersecretvalue/);
    expect(logged.join()).toContain("/var/lib/orqestra/hosting/padel/v2");
  });

  it("is what the controller builds with, when it has one, and a failed build leaves the running version alone", async () => {
    const seen: BuildRequest[] = [];
    let ok = true;
    const docker2: Docker = {
      run: (args) => Promise.resolve({ code: 0, stdout: args[0] === "inspect" ? "172.30.0.2\n" : "", stderr: "" }),
      start: () => { throw new Error("no"); },
    };
    const c = new HostingController({
      docker: docker2, root: path.join(dir, "hosting"), user: "1000:1000", sleep: () => Promise.resolve(), healthAttempts: 1, probe: () => Promise.resolve(true), check: () => Promise.resolve({ state: "basic", checks: [] }),
      builder: (r) => (seen.push(r), Promise.resolve(ok ? { ok: true, error: null, log: ["$ npm ci", "added 3 packages"] } : { ok: false, error: "npm ci failed (exit 1).", log: ["$ npm ci", "boom"] })),
    });
    const src = path.join(dir, "src");
    fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, "server.js"), "x");
    fs.writeFileSync(path.join(src, "package.json"), "{}");
    const plan = detectHosting({ packageJson: { scripts: { start: "node server.js", build: "echo" } }, files: ["package.json", "server.js"] });
    const first = await c.deploy("padel", src, plan);
    expect(first).toMatchObject({ state: "running" });
    expect(first.buildLog).toEqual(["$ npm ci", "added 3 packages"]);
    expect(seen[0]).toMatchObject({ project: "padel", version: 1, steps: [["npm", "install"], ["npm", "run", "build"]], timeoutMs: 600_000 });
    expect(seen[0]!.dir).toBe(path.join(dir, "hosting", "padel", "v1"));
    ok = false;
    const second = await c.deploy("padel", src, plan);
    expect(second).toMatchObject({ state: "running", lastError: "npm ci failed (exit 1)." });
    expect(second.current?.version).toBe(1);
    expect(second.buildLog).toEqual(["$ npm ci", "boom"]);
  });
});
