import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Docker } from "../docker";
import { HostingController } from "./controller";
import { detectHosting } from "./detect";
import { HostingGateway, hostingGrant } from "./gateway";
import { hostFor, routeTable, urlFor, type UrlConfig } from "./routing";

// The parts wired together: a deploy through the controller, its address into the route table, and a real request through the
// gateway to a real server that plays the project. Only docker is scripted (it is the one thing a test machine may not have).
const SECRET = "i".repeat(40);
const OWNER = "00000000-0000-4000-8000-0000000000aa";
const OTHER = "00000000-0000-4000-8000-0000000000bb";
const CFG: UrlConfig = { mode: "domain", domain: "sites.test" };

describe("a project from deploy to a visitor", () => {
  let tmp = "";
  let gw: HostingGateway | null = null;
  let gwPort = 0;
  let controller: HostingController;
  const server = http.createServer((req, res) => res.end(`project says hi to ${req.headers["x-forwarded-host"]}${req.url}`));
  let appPort = 0;
  const allowed = new Set<string>();
  const ok = (stdout = "") => Promise.resolve({ code: 0, stdout, stderr: "" });
  const docker: Docker = {
    run: (args) => (args[0] === "network" && args[1] === "inspect" ? Promise.resolve({ code: 1, stdout: "", stderr: "" }) : args[0] === "inspect" ? ok("127.0.0.1\n") : ok("id\n")),
    start: () => {
      throw new Error("not used");
    },
  };
  const get = (host: string, p: string, cookie?: string) =>
    new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
      http.get({ host: "127.0.0.1", port: gwPort, path: p, headers: { host, ...(cookie ? { cookie } : {}) } }, (res) => {
        let b = "";
        res.on("data", (c: Buffer) => { b += c.toString(); });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b, headers: res.headers }));
      }).on("error", reject);
    });

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-hosting-int-"));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    appPort = (server.address() as net.AddressInfo).port;
    controller = new HostingController({ docker, root: path.join(tmp, "hosting"), user: "1000:1000", healthAttempts: 3, sleep: () => Promise.resolve() });
    gw = new HostingGateway({
      routes: () => routeTable(["padel", "site"].map((p) => controller.status(p)), CFG),
      ownerOf: () => OWNER,
      secret: SECRET,
      onUse: (p) => controller.touch(p),
      check: ({ user }) => Promise.resolve({ allow: user === OWNER || (user !== null && allowed.has(user)), epoch: 1, reason: "scripted" }),
    });
    gwPort = await gw.listen();
  });
  afterAll(async () => {
    await gw?.close();
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("is reachable at its address only after a deploy, only for people let in, and not after it is stopped", async () => {
    const host = hostFor("padel", CFG);
    expect(urlFor("padel", CFG)).toBe(`https://${host}/`);
    const src = path.join(tmp, "src");
    fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, "package.json"), JSON.stringify({ scripts: { start: "node server.js" } }));
    fs.writeFileSync(path.join(src, "server.js"), "x");
    const plan = detectHosting({ packageJson: { scripts: { start: "node server.js" } }, files: ["package.json", "server.js"], manual: { port: appPort } });
    expect(plan).toMatchObject({ source: "manual", port: appPort });

    expect((await get(host, "/")).status).toBe(404);
    // The health check is the real one: it asks the real server.
    expect(await controller.deploy("padel", src, plan)).toMatchObject({ state: "running", current: { address: "127.0.0.1", port: appPort } });

    expect((await get(host, "/")).status).toBe(403);
    const entered = await get(host, `/__orq/enter?g=${hostingGrant(SECRET, host, OWNER, Date.now() + 60_000)}`);
    const cookie = String(entered.headers["set-cookie"]).split(";")[0]!;
    expect(await get(host, "/lobby?x=1", cookie)).toMatchObject({ status: 200, body: `project says hi to ${host}/lobby?x=1` });
    const other = await get(host, `/__orq/enter?g=${hostingGrant(SECRET, host, OTHER, Date.now() + 60_000)}`);
    expect(other.status).toBe(403);
    allowed.add(OTHER);
    const otherCookie = String((await get(host, `/__orq/enter?g=${hostingGrant(SECRET, host, OTHER, Date.now() + 60_000)}`)).headers["set-cookie"]).split(";")[0]!;
    expect((await get(host, "/", otherCookie)).status).toBe(200);

    await controller.stop("padel");
    expect((await get(host, "/", cookie)).status).toBe(404);
    expect((await controller.start("padel")).state).toBe("running");
    expect((await get(host, "/", cookie)).status).toBe(200);
  });
});
