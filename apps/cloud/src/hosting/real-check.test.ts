import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Docker } from "../docker";
import { HostingController } from "./controller";
import { detectHosting } from "./detect";
import { HostingGateway } from "./gateway";
import { hostFor, routeTable, type UrlConfig } from "./routing";

// tools/hosting-acceptance/real-check.mjs, run against the REAL gateway and the REAL probe project as a process on this machine: that the checks of a real deploy do what they
// say, before they are run against the machine. The container's answers (isolation, limits) can only be right in a container, so this runs them with --local, and never runs the limits phase,
// which holds memory past a container's limit.
const TOOL = path.resolve(__dirname, "../../../../tools/hosting-acceptance/real-check.mjs");
const PROBE = path.resolve(__dirname, "../../../../tools/hosting-acceptance/fixtures/probe");
const URL_CFG: UrlConfig = { mode: "domain", domain: "sites.test" };
const KEY = "probe_1";
const LINK = randomBytes(24).toString("base64url");

const freePort = () => new Promise<number>((resolve) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); }); });

describe("the checks of a real deploy of the probe project", () => {
  let tmp = "";
  let controller: HostingController;
  let gateway: HostingGateway;
  let gatewayPort = 0;
  let probe: ChildProcess | null = null;
  const links = new Set<string>();
  const ok = (stdout = "") => Promise.resolve({ code: 0, stdout, stderr: "" });
  const docker: Docker = {
    run: (args) => (args[0] === "network" && args[1] === "inspect" ? Promise.resolve({ code: 1, stdout: "", stderr: "" }) : args[0] === "inspect" && args.includes("{{.State.Running}} {{.State.ExitCode}}") ? ok("true 0\n") : args[0] === "inspect" ? ok("127.0.0.1\n") : ok("id\n")),
    start: () => { throw new Error("not used"); },
  };

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-realcheck-"));
  });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
  afterEach(async () => {
    await gateway.close();
    probe?.kill("SIGKILL");
    probe = null;
  });

  async function deployed(): Promise<string> {
    const appPort = await freePort();
    probe = spawn(process.execPath, [path.join(PROBE, "server.js")], { env: { PATH: process.env.PATH ?? "", PORT: String(appPort), HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
    await new Promise<void>((resolve, reject) => { probe!.stdout!.on("data", (d: Buffer) => d.toString().includes("listening") && resolve()); probe!.on("exit", () => reject(new Error("the probe exited"))); });
    controller = new HostingController({ docker, root: path.join(tmp, `h-${randomBytes(3).toString("hex")}`), user: "1000:1000", sleep: () => Promise.resolve(), healthAttempts: 20, healthEveryMs: 50, maxProjects: 3 });
    const plan = detectHosting({ packageJson: JSON.parse(fs.readFileSync(path.join(PROBE, "package.json"), "utf8")), files: fs.readdirSync(PROBE), manual: { port: appPort } });
    expect(await controller.deploy(KEY, PROBE, plan)).toMatchObject({ state: "running" });
    links.clear();
    links.add(createHash("sha256").update(LINK).digest("hex"));
    gateway = new HostingGateway({
      routes: () => routeTable([controller.status(KEY)], URL_CFG),
      ownerOf: () => "00000000-0000-4000-8000-0000000000e1",
      secret: "a".repeat(40),
      cacheMs: 100,
      onUse: (k) => controller.touch(k),
      check: ({ linkHash }) => Promise.resolve({ allow: linkHash !== null && links.has(linkHash.toString("hex")), epoch: 1, reason: "scripted" }),
    });
    gatewayPort = await gateway.listen();
    return hostFor(KEY, URL_CFG);
  }
  const run = (args: string[], env: Record<string, string> = {}) =>
    new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
      const child = spawn(process.execPath, [TOOL, ...args], { env: { PATH: process.env.PATH ?? "", ...env } });
      let out = "";
      let err = "";
      child.stdout.on("data", (d: Buffer) => { out += d.toString(); });
      child.stderr.on("data", (d: Buffer) => { err += d.toString(); });
      child.on("close", (code) => resolve({ code, out, err }));
    });
  const open = (host: string, extra: string[] = []) => run(["--base", `http://127.0.0.1:${gatewayPort}`, "--host", host, "--phase", "open", "--local", ...extra], { ORQ_TEST_LINK: LINK });

  it("passes every check of the open phase for a project that is as it should be, and never prints the link", async () => {
    const host = await deployed();
    const r = await open(host);
    const fails = r.out.split("\n").filter((l) => l.startsWith("FAIL"));
    expect(fails, r.out).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("All checks passed.");
    for (const line of ["nobody without a link is let in", "the owner's link gives a cookie", "a WebSocket opens through the proxy and the gateway, and echoes", "Server-Sent Events arrive", "an attempt to widen one to a whole domain is removed", "the gateway's own cookie is not passed on", "nobody without a link can open a WebSocket"]) expect(r.out, line).toContain(line);
    expect(r.out + r.err).not.toContain(LINK);
    expect(r.out).not.toContain("orq_host=");
    // Run on this machine (--local) the container's answers are shown and not required.
    expect(r.out).toMatch(/NOTE {2}the cloud provider's metadata address/);
  });

  it("fails when the link is not accepted: nothing after the entry can pass", async () => {
    const host = await deployed();
    links.clear();
    const r = await open(host);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/FAIL {2}the owner's link gives a cookie for this name/);
    expect(r.out + r.err).not.toContain(LINK);
  });

  it("in the revoked phase passes only when the link has been revoked, and fails while it still works", async () => {
    const host = await deployed();
    const file = path.join(tmp, `cookie-${randomBytes(3).toString("hex")}`);
    // The open phase keeps the cookie the link made, in a file only its owner can read; the revoked phase reads it, and neither prints it.
    const first = await open(host, ["--save-cookie", file]);
    expect(first.code).toBe(0);
    // Windows has no owner-only file mode; the check runs on the Linux machine.
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const cookie = fs.readFileSync(file, "utf8");
    expect(first.out + first.err).not.toContain(cookie.split("=")[1]);
    const base = ["--base", `http://127.0.0.1:${gatewayPort}`, "--host", host, "--phase", "revoked", "--cookie-file", file, "--wait", "3"];
    const still = await run(base, { ORQ_TEST_LINK: LINK });
    expect(still.code).toBe(1);
    expect(still.out).toMatch(/FAIL {2}the cookie the link made stops working/);
    expect(still.out).toMatch(/FAIL {2}the revoked link gives no new cookie/);
    links.clear();
    const gone = await run(base, { ORQ_TEST_LINK: LINK });
    expect(gone.out).toMatch(/PASS {2}the cookie the link made stops working/);
    expect(gone.out).toMatch(/PASS {2}the revoked link gives no new cookie/);
    expect(gone.out + gone.err).not.toContain(cookie.split("=")[1]);
    expect(gone.code).toBe(0);
  });

  it("refuses to run against anything but this machine, with a bad name or phase, or without a link, and says how", async () => {
    const good = { ORQ_TEST_LINK: LINK };
    expect((await run(["--base", "http://203.0.113.5:8832", "--host", "a.sslip.io", "--phase", "open"], good)).code).toBe(2);
    expect((await run(["--base", "http://127.0.0.1:8832", "--host", "a b", "--phase", "open"], good)).code).toBe(2);
    expect((await run(["--base", "http://127.0.0.1:8832", "--host", "a.sslip.io", "--phase", "everything"], good)).code).toBe(2);
    const noLink = await run(["--base", "http://127.0.0.1:8832", "--host", "a.sslip.io", "--phase", "open"]);
    expect(noLink.code).toBe(2);
    expect(noLink.err).toMatch(/Usage/);
  });

  it("has a limits phase that asks for more than the container allows, and does not run it here", () => {
    const code = fs.readFileSync(TOOL, "utf8");
    expect(code).toContain('"/pids?n=1500"');
    expect(code).toContain('"/disk?mb=1500"');
    expect(code).toContain('"/memory?mb=3000"');
    expect(code).not.toContain("\r");
  });
});
