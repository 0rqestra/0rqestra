import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Docker } from "../docker";
import { HostingController } from "./controller";
import { detectHosting } from "./detect";
import { HostingGateway, hostingGrant } from "./gateway";
import { hostFor, routeTable, type UrlConfig } from "./routing";

// Test A to H of docs/hosting-acceptance.md, as far as one machine goes: REAL projects (a page, a front end with a back end, and a
// multiplayer game server that speaks WebSocket), started as real processes, reached through the real gateway over real sockets by
// three people and an outsider. Docker is the one stand-in: it says "started" and where the project is, and what the real
// processes listen on is what the health check and the proxy talk to. What this cannot show (separate networks, gVisor, a real
// droplet, DNS and TLS) is listed in the document as the part to run on the worker.
const FIXTURES = path.resolve(__dirname, "../../../../tools/hosting-acceptance/fixtures");
const SECRET = "a".repeat(40);
const URL_CFG: UrlConfig = { mode: "domain", domain: "sites.test" };
const EDWIN = "00000000-0000-4000-8000-0000000000e1";
const KEVIN = "00000000-0000-4000-8000-0000000000e2";
const PHILIP = "00000000-0000-4000-8000-0000000000e3";
const OUTSIDER = "00000000-0000-4000-8000-0000000000ee";

const freePort = () => new Promise<number>((resolve) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); }); });
const until = async (test: () => boolean | Promise<boolean>, ms = 4_000) => {
  const end = Date.now() + ms;
  while (!(await test())) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe("the acceptance tests, as far as one machine goes", () => {
  let tmp = "";
  let controller: HostingController;
  let gateway: HostingGateway;
  let port = 0;
  const procs: ChildProcess[] = [];
  const state = { running: "true 0", members: new Set([EDWIN, KEVIN, PHILIP]), links: new Set<string>(), epoch: 1 };
  const dockerCalls: string[][] = [];
  const ok = (stdout = "") => Promise.resolve({ code: 0, stdout, stderr: "" });
  const docker: Docker = {
    run: (args) => (dockerCalls.push(args), args[0] === "network" && args[1] === "inspect" ? Promise.resolve({ code: 1, stdout: "", stderr: "" }) : args[0] === "inspect" && args.includes("{{.State.Running}} {{.State.ExitCode}}") ? ok(`${state.running}\n`) : args[0] === "inspect" ? ok("127.0.0.1\n") : ok("id\n")),
    start: () => { throw new Error("not used"); },
  };

  const startProject = async (name: "fullstack" | "game", at?: number): Promise<{ proc: ChildProcess; port: number }> => {
    const p = at ?? (await freePort());
    const proc = spawn(process.execPath, [path.join(FIXTURES, name, "server.js")], { env: { ...process.env, PORT: String(p), HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
    procs.push(proc);
    await new Promise<void>((resolve, reject) => { proc.stdout!.on("data", (d: Buffer) => d.toString().includes("listening") && resolve()); proc.on("exit", () => reject(new Error("the project exited"))); });
    return { proc, port: p };
  };
  const deploy = async (key: string, folder: string, appPort?: number) => {
    const files = fs.readdirSync(path.join(FIXTURES, folder)).filter((f) => f !== "server.js" || appPort !== undefined);
    const pkg = fs.existsSync(path.join(FIXTURES, folder, "package.json")) ? JSON.parse(fs.readFileSync(path.join(FIXTURES, folder, "package.json"), "utf8")) : null;
    const plan = detectHosting({ packageJson: pkg, files, ...(appPort !== undefined ? { manual: { port: appPort } } : {}) });
    return controller.deploy(key, path.join(FIXTURES, folder), plan);
  };
  const host = (key: string) => hostFor(key, URL_CFG);
  const cookieOf = async (key: string, user: string): Promise<string> => {
    const r = await get(key, `/__orq/enter?g=${hostingGrant(SECRET, host(key), user, Date.now() + 60_000)}`);
    return String(r.headers["set-cookie"] ?? "").split(";")[0] ?? "";
  };
  const get = (key: string, p: string, cookie?: string, method = "GET", body?: string) =>
    new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
      const r = http.request({ host: "127.0.0.1", port, path: p, method, headers: { host: host(key), ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/json", "content-length": Buffer.byteLength(body) } : {}) } }, (res) => {
        let b = "";
        res.on("data", (c: Buffer) => { b += c.toString(); });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b, headers: res.headers }));
      });
      r.on("error", reject);
      r.end(body);
    });

  // A WebSocket client: the handshake through the gateway, masked frames out, the server's frames in.
  const play = (key: string, cookie?: string) =>
    new Promise<{ socket: net.Socket; messages: Record<string, unknown>[]; send(o: unknown): void; closed: boolean } | { status: number }>((resolve, reject) => {
      const r = http.request({ host: "127.0.0.1", port, path: "/play", headers: { host: host(key), connection: "Upgrade", upgrade: "websocket", "sec-websocket-key": randomBytes(16).toString("base64"), "sec-websocket-version": "13", ...(cookie ? { cookie } : {}) } });
      r.on("response", (res) => { res.resume(); resolve({ status: res.statusCode ?? 0 }); });
      r.on("error", reject);
      r.on("upgrade", (_res, socket, head: Buffer) => {
        const c = { socket, messages: [] as Record<string, unknown>[], closed: false, send(o: unknown) { const body = Buffer.from(JSON.stringify(o)); const mask = randomBytes(4); socket.write(Buffer.concat([Buffer.from([0x81, 0x80 | body.length]), mask, Buffer.from(body.map((b, i) => b ^ mask[i % 4]!))])); } };
        let buf = Buffer.alloc(0);
        // What came with the handshake (a game greets at once) is the first of the frames.
        const take = (d: Buffer) => {
          buf = Buffer.concat([buf, d]);
          while (buf.length >= 2) {
            const len = buf[1]! & 127;
            if (buf.length < 2 + len) return;
            c.messages.push(JSON.parse(buf.subarray(2, 2 + len).toString()) as Record<string, unknown>);
            buf = buf.subarray(2 + len);
          }
        };
        if (head.length) take(head);
        socket.on("data", take);
        socket.on("close", () => { c.closed = true; });
        socket.on("error", () => { c.closed = true; });
        resolve(c);
      });
      r.end();
    });

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-accept-"));
  });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
  beforeEach(async () => {
    state.running = "true 0";
    state.members = new Set([EDWIN, KEVIN, PHILIP]);
    state.links.clear();
    dockerCalls.length = 0;
    controller = new HostingController({ docker, root: path.join(tmp, `h-${randomBytes(3).toString("hex")}`), user: "1000:1000", sleep: () => Promise.resolve(), healthAttempts: 20, healthEveryMs: 50, maxProjects: 5 });
    gateway = new HostingGateway({
      routes: () => routeTable(["static_1", "shop_1", "game_1"].map((k) => controller.status(k)), URL_CFG),
      ownerOf: () => EDWIN,
      secret: SECRET,
      cacheMs: 100,
      onUse: (k) => controller.touch(k),
      check: ({ user, linkHash }) => Promise.resolve({ allow: (user !== null && state.members.has(user)) || (linkHash !== null && state.links.has(linkHash.toString("hex"))), epoch: state.epoch, reason: "scripted" }),
    });
    port = await gateway.listen();
  });
  afterEach(async () => {
    await gateway.close();
    for (const p of procs.splice(0)) p.kill("SIGKILL");
  });

  it("A: a page of files is open to the project's members, and to nobody else", async () => {
    expect(await deploy("static_1", "static")).toMatchObject({ state: "running", current: { kind: "files" } });
    expect((await get("static_1", "/")).status).toBe(403);
    expect((await get("static_1", "/", await cookieOf("static_1", OUTSIDER))).status).toBe(403);
    const page = await get("static_1", "/", await cookieOf("static_1", KEVIN));
    expect(page.status).toBe(200);
    expect(page.body).toContain("version 1");
  });

  it("B: a front end with a back end works through the address, with the project's own cookies and sign-in intact", async () => {
    const { port: appPort } = await startProject("fullstack");
    expect(await deploy("shop_1", "fullstack", appPort)).toMatchObject({ state: "running", current: { kind: "container" } });
    const kevin = await cookieOf("shop_1", KEVIN);
    expect((await get("shop_1", "/", kevin)).body).toContain("<title>Todos</title>");
    expect((await get("shop_1", "/api/todos", kevin, "POST", JSON.stringify({ text: "buy balls" }))).status).toBe(201);
    // Another member sees the same data: one running project for everyone.
    const philip = await cookieOf("shop_1", PHILIP);
    expect(JSON.parse((await get("shop_1", "/api/todos", philip)).body)).toMatchObject({ todos: ["buy balls"], forwardedProto: "https", forwardedHost: host("shop_1") });
    // The project's own sign-in: its cookie arrives without a wider domain, and comes back to it, without ours.
    const login = await get("shop_1", "/login", kevin);
    const set = [login.headers["set-cookie"]].flat().join("|");
    expect(set).toContain("sid=abc123; Path=/; HttpOnly");
    expect(set).not.toMatch(/Domain=/i);
    const again = JSON.parse((await get("shop_1", "/api/todos", `${kevin}; sid=abc123; theme=dark`)).body) as { cookie: string };
    expect(again.cookie).toBe("sid=abc123; theme=dark");
  });

  it("C: three players on one game server see each other, through one running instance, and a fourth person is refused", async () => {
    const { port: appPort } = await startProject("game");
    await deploy("game_1", "game", appPort);
    const serves = () => dockerCalls.filter((a) => a[0] === "run" && !a.includes("--rm")).length;
    const players = [];
    for (const user of [EDWIN, KEVIN, PHILIP]) players.push(await play("game_1", await cookieOf("game_1", user)));
    const [edwin, kevin, philip] = players as Exclude<(typeof players)[number], { status: number }>[];
    expect(players.every((p) => "socket" in p)).toBe(true);
    await until(() => kevin!.messages.length >= 1 && philip!.messages.length >= 1);
    edwin!.send({ x: 10, y: 20 });
    await until(() => kevin!.messages.some((m) => m.move) && philip!.messages.some((m) => m.move));
    expect(kevin!.messages.find((m) => m.move)).toMatchObject({ move: { x: 10, y: 20 } });
    expect(edwin!.messages.some((m) => m.move)).toBe(false);
    expect(JSON.parse((await get("game_1", "/players", await cookieOf("game_1", KEVIN))).body)).toEqual({ players: 3 });
    // One instance serves everyone: opening it three times did not start it three times.
    expect(serves()).toBe(1);
    expect(await play("game_1")).toEqual({ status: 403 });
    expect(await play("game_1", await cookieOf("game_1", OUTSIDER))).toEqual({ status: 403 });
    for (const p of [edwin, kevin, philip]) p!.socket.destroy();
  });

  it("E: a new version reaches everyone, and going back does too", async () => {
    const src = path.join(tmp, "page");
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, "index.html"), "<h1>version 1</h1>");
    const plan = detectHosting({ packageJson: null, files: ["index.html"] });
    await controller.deploy("static_1", src, plan);
    const kevin = await cookieOf("static_1", KEVIN);
    expect((await get("static_1", "/", kevin)).body).toContain("version 1");
    fs.writeFileSync(path.join(src, "index.html"), "<h1>version 2</h1>");
    expect(await controller.deploy("static_1", src, plan)).toMatchObject({ state: "running", versions: [1, 2] });
    expect((await get("static_1", "/", await cookieOf("static_1", PHILIP))).body).toContain("version 2");
    await controller.rollback("static_1");
    expect((await get("static_1", "/", kevin)).body).toContain("version 1");
  });

  it("F: nothing in the way to the project goes through the maker's computer; a worker that restarts takes the project back", async () => {
    const src = path.join(tmp, "page2");
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, "index.html"), "<h1>still here</h1>");
    await controller.deploy("static_1", src, detectHosting({ packageJson: null, files: ["index.html"] }));
    // Edwin is not in the picture at all: no grant of his is used, and the members get in.
    state.members.delete(EDWIN);
    const kevin = await cookieOf("static_1", KEVIN);
    expect((await get("static_1", "/", kevin)).body).toContain("still here");
    // The worker restarts: a new controller and a new gateway, from the saved state.
    const snapshot = JSON.parse(JSON.stringify(controller.snapshot())) as unknown;
    await gateway.close();
    controller = new HostingController({ docker, root: (controller as unknown as { o: { root: string } }).o.root, user: "1000:1000", sleep: () => Promise.resolve() });
    expect(controller.restore(snapshot)).toBe(1);
    gateway = new HostingGateway({ routes: () => routeTable([controller.status("static_1")], URL_CFG), ownerOf: () => EDWIN, secret: SECRET, cacheMs: 100, check: ({ user }) => Promise.resolve({ allow: user === KEVIN, epoch: 1, reason: "scripted" }) });
    port = await gateway.listen();
    expect((await get("static_1", "/", await cookieOf("static_1", KEVIN))).body).toContain("still here");
  });

  it("G: a person who is shut out is shut out of what is already open, a link that is revoked stops, and nothing crosses between projects", async () => {
    const { port: appPort } = await startProject("game");
    await deploy("game_1", "game", appPort);
    const kevinCookie = await cookieOf("game_1", KEVIN);
    const kevin = (await play("game_1", kevinCookie)) as Exclude<Awaited<ReturnType<typeof play>>, { status: number }>;
    expect(kevin.socket).toBeDefined();
    // Kevin is removed from the project. His open connection is closed by the next look, and a new request is refused.
    state.members.delete(KEVIN);
    await new Promise((r) => setTimeout(r, 150));
    expect(await gateway.sweep()).toBe(1);
    await until(() => kevin.closed);
    expect((await get("game_1", "/players", kevinCookie)).status).toBe(403);
    // A link works until it is revoked.
    const secret = "a-link-secret-for-the-acceptance-test";
    state.links.add((await import("node:crypto")).createHash("sha256").update(secret).digest("hex"));
    const entered = await get("game_1", `/__orq/link?k=${secret}`);
    expect(entered.status).toBe(303);
    const linkCookie = String(entered.headers["set-cookie"]).split(";")[0]!;
    expect((await get("game_1", "/players", linkCookie)).status).toBe(200);
    state.links.clear();
    await new Promise((r) => setTimeout(r, 150));
    expect((await get("game_1", "/players", linkCookie)).status).toBe(403);
    // Another project's cookie is nothing here.
    expect((await get("static_1", "/", kevinCookie)).status).toBe(404);
    expect(dockerCalls.some((a) => a.join(" ").match(/--privileged|--publish|-p |docker\.sock/))).toBe(false);
  });

  it("H: a project that crashes is started again, players come back, and the status says what happened", async () => {
    const first = await startProject("game");
    await deploy("game_1", "game", first.port);
    const philip = await cookieOf("game_1", PHILIP);
    const before = (await play("game_1", philip)) as Exclude<Awaited<ReturnType<typeof play>>, { status: number }>;
    await until(() => before.messages.length >= 1);
    // The game server dies.
    first.proc.kill("SIGKILL");
    await until(() => before.closed);
    state.running = "false 137";
    await controller.tick();
    expect(controller.status("game_1")).toMatchObject({ state: "starting" });
    expect(controller.status("game_1").lastError).toMatch(/stopped on its own \(exit 137\)/);
    expect(await get("game_1", "/players", philip)).toMatchObject({ status: 502, body: expect.stringContaining("not answering") as string });
    // It comes back (the container is started again; here, the same port is listened on again), and the player reconnects.
    await startProject("game", first.port);
    state.running = "true 0";
    await new Promise((r) => setTimeout(r, 2_100));
    await controller.tick();
    expect(controller.status("game_1")).toMatchObject({ state: "running", lastError: null });
    const after = (await play("game_1", philip)) as Exclude<Awaited<ReturnType<typeof play>>, { status: number }>;
    expect(after.socket).toBeDefined();
    await until(() => after.messages.length >= 1);
    expect(after.messages[0]).toMatchObject({ hello: 1 });
  });
});
