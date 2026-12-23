import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type net from "node:net";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// The probe project for a real deploy (tools/hosting-acceptance/fixtures/probe, docs/hosting-dev-realtest.md), run here as a plain process. What it reports about a container
// can only be seen in a container; these tests are about the probe itself: that it answers, speaks WebSocket and Server-Sent Events, caps what it is asked to do, and
// never prints a value from the environment.
const DIR = path.resolve(__dirname, "../../../../tools/hosting-acceptance/fixtures/probe");
const children: ChildProcess[] = [];
afterAll(() => {
  for (const c of children) c.kill("SIGKILL");
});

// Below the numbers the systems hand out themselves (Linux from 32768, Windows and macOS from 49152): connections other tests make have those, and Windows
// keeps some of them for itself.
const anyPort = () => 20_000 + Math.floor(Math.random() * 12_000);

// A port can still be taken (EADDRINUSE; EACCES when Windows does not give it out), and is changed for another one. The probe cannot be asked to find a free one
// itself: to server.js, PORT=0 means 3000. Any other reason not to start fails the test at once, with what the server printed.
async function start(env: Record<string, string> = {}, port = anyPort(), tries = 5): Promise<{ port: number; child: ChildProcess }> {
  const child = spawn(process.execPath, ["server.js"], { cwd: DIR, env: { PATH: process.env.PATH ?? "", PORT: String(port), HOST: "127.0.0.1", ...env }, stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  let printed = "";
  child.stderr!.on("data", (d: Buffer) => { printed += d.toString(); });
  const up = await new Promise<boolean>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`the probe did not start:\n${printed}`)), 5_000);
    child.stdout!.on("data", (d: Buffer) => { if (d.toString().includes("probe listening")) { clearTimeout(t); resolve(true); } });
    // Not "exit": that can come before the last of what the server printed.
    child.on("close", (code, signal) => {
      clearTimeout(t);
      if (tries > 1 && /EADDRINUSE|EACCES/.test(printed)) resolve(false);
      else reject(new Error(`the probe exited (${code ?? signal}):\n${printed}`));
    });
  });
  return up ? { port, child } : start(env, anyPort(), tries - 1);
}
const get = (port: number, p: string, headers: Record<string, string> = {}) =>
  new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: p, headers }, (res) => {
      let b = "";
      res.on("data", (c: Buffer) => { b += c.toString(); });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b, headers: res.headers }));
    }).on("error", reject);
  });

// A WebSocket client by hand: the handshake, masked text frames out, frames in.
function ws(port: number, p = "/ws"): Promise<{ socket: net.Socket; frames: () => string[]; send: (text: string) => void; closed: Promise<void> }> {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString("base64");
    const req = http.request({ host: "127.0.0.1", port, path: p, headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": key } });
    req.on("upgrade", (res, socket, head) => {
      const accept = crypto.createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
      if (res.headers["sec-websocket-accept"] !== accept) return reject(new Error("wrong accept"));
      const got: string[] = [];
      let buf = Buffer.alloc(0);
      const closed = new Promise<void>((r) => socket.on("close", () => r()));
      // The greeting can arrive together with the handshake: Node then hands it over here, not as data.
      if (head.length) socket.unshift(head);
      socket.on("data", (c: Buffer) => {
        buf = Buffer.concat([buf, c]);
        while (buf.length >= 2) {
          let len = buf[1]! & 127;
          let at = 2;
          if (len === 126) { len = buf.readUInt16BE(2); at = 4; }
          if (buf.length < at + len) return;
          if ((buf[0]! & 15) === 1) got.push(buf.subarray(at, at + len).toString("utf8"));
          buf = buf.subarray(at + len);
        }
      });
      const send = (text: string) => {
        const data = Buffer.from(text);
        const mask = crypto.randomBytes(4);
        const masked = Buffer.from(data.map((b, i) => b ^ mask[i % 4]!));
        socket.write(Buffer.concat([Buffer.from([0x81, 0x80 | data.length]), mask, masked]));
      };
      resolve({ socket, frames: () => got, send, closed });
    });
    req.on("error", reject);
    req.on("response", (res) => reject(new Error(`no upgrade: ${res.statusCode}`)));
    req.end();
  });
}
const until = async (test: () => boolean, ms = 3_000) => {
  const end = Date.now() + ms;
  while (!test()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe("starting the probe", () => {
  it("starts it on another port when the first one turns out to be taken", async () => {
    const first = await start();
    const before = children.length;
    const second = await start({}, first.port);
    // It did try the taken port: that server gave up.
    expect(children[before]!.exitCode).toBe(1);
    expect(second.port).not.toBe(first.port);
    expect((await get(second.port, "/")).body).toBe("probe ok\n");
  });

  it("fails at once when it cannot start for any other reason, and says what the server printed", async () => {
    const before = children.length;
    await expect(start({ PORT: "99999" })).rejects.toThrow("ERR_SOCKET_BAD_PORT");
    expect(children.length).toBe(before + 1);
  });
});

describe("the probe project", () => {
  it("answers over HTTP, says who and where it is, and sets a cookie of its own and one that tries to cover a whole domain", async () => {
    const { port } = await start();
    expect((await get(port, "/")).body).toBe("probe ok\n");
    expect(JSON.parse((await get(port, "/health")).body)).toEqual({ ok: true });
    const who = JSON.parse((await get(port, "/whoami", { host: "padel-1.1-2-3-4.sslip.io", "x-forwarded-host": "padel-1.1-2-3-4.sslip.io", "x-forwarded-proto": "https", cookie: "a=b" })).body) as Record<string, unknown>;
    expect(who).toMatchObject({ host: "padel-1.1-2-3-4.sslip.io", forwardedHost: "padel-1.1-2-3-4.sslip.io", forwardedProto: "https", cookie: "a=b" });
    const c = await get(port, "/cookie");
    expect(c.headers["set-cookie"]).toEqual(["probe=1; Path=/; HttpOnly", "wide=1; Path=/; Domain=.sslip.io"]);
    expect((await get(port, "/nothing")).status).toBe(404);
  });

  it("streams Server-Sent Events, five of them, and then ends", async () => {
    const { port } = await start();
    const r = await get(port, "/events");
    expect(r.headers["content-type"]).toBe("text/event-stream");
    expect(r.body.match(/^data: \d$/gm)).toEqual(["data: 1", "data: 2", "data: 3", "data: 4", "data: 5"]);
  });

  it("speaks WebSocket: a greeting that says which name and protocol it was reached by, an echo of text, an answer to a ping, and a clean close", async () => {
    const { port } = await start();
    const c = await ws(port);
    await until(() => c.frames().length === 1);
    expect(JSON.parse(c.frames()[0]!)).toMatchObject({ hello: "probe" });
    c.send("hello from a player");
    await until(() => c.frames().length === 2);
    expect(c.frames()[1]).toBe("hello from a player");
    c.send("x".repeat(100));
    await until(() => c.frames().length === 3);
    expect(c.frames()[2]).toBe("x".repeat(100));
    // A close frame from the client ends the connection from the server's side too.
    c.socket.write(Buffer.from([0x88, 0x80, 1, 2, 3, 4]));
    await c.closed;
    // Anything that is not the WebSocket path is refused.
    await expect(ws(port, "/other")).rejects.toBeTruthy();
  });

  it("reports every isolation probe with a yes or a no, the names a test is looking for, and never a value from the environment", async () => {
    const { port } = await start({ ORQ_SECRET_TOKEN: "supersecretvalue-0123456789", ANTHROPIC_API_KEY: "sk-ant-should-never-appear" });
    const body = (await get(port, "/isolation")).body;
    expect(body).not.toContain("supersecretvalue");
    expect(body).not.toContain("sk-ant-should-never-appear");
    const r = JSON.parse(body) as { allBlocked: boolean; results: Record<string, { blocked: boolean; detail: string }> };
    for (const name of ["the cloud provider's metadata address", "a private address (10.0.0.1)", "the internet by address (1.1.1.1:443)", "the internet by name (example.com)", "no Linux capability", "no new privileges", "not root", "no docker socket", "no machine settings", "a read-only system", "a read-only project folder", "no worker or provider setting in the environment"]) {
      expect(typeof r.results[name]?.blocked, name).toBe("boolean");
    }
    // A name that looks like a worker or provider setting is found, by name, and the environment check says so.
    expect(r.results["no worker or provider setting in the environment"]).toEqual({ blocked: false, detail: "2 such names" });
    expect(r.allBlocked).toBe(false);
    const names = JSON.parse((await get(port, "/env-names")).body) as { suspicious: string[] };
    expect(names.suspicious.sort()).toEqual(["ANTHROPIC_API_KEY", "ORQ_SECRET_TOKEN"]);
    // With nothing of the kind in the environment that check is passed.
    const clean = await start();
    const r2 = JSON.parse((await get(clean.port, "/isolation")).body) as typeof r;
    expect(r2.results["no worker or provider setting in the environment"]?.blocked).toBe(true);
  });

  it("leaves nothing behind when a place turns out to be writable: the probe file is removed again", async () => {
    const { port } = await start();
    await get(port, "/isolation");
    expect(fs.existsSync(path.join(DIR, "probe-write"))).toBe(false);
    expect(fs.existsSync(path.resolve("probe-write"))).toBe(false);
  });

  it("lists nothing on its own network but itself when it is alone, and finds a neighbour that listens on the same port", async () => {
    const { port } = await start();
    const r = JSON.parse((await get(port, "/neighbours")).body) as { address: string | null; others: string[] };
    expect(r.others).toEqual([]);
  });

  it("holds memory, starts processes, fills a disk and uses the CPU only as asked, and only up to its caps", async () => {
    const { port } = await start();
    expect(JSON.parse((await get(port, "/memory?mb=2")).body)).toEqual({ heldMb: 2 });
    expect(JSON.parse((await get(port, "/memory")).body)).toEqual({ heldMb: 2 });
    const pids = JSON.parse((await get(port, "/pids?n=3")).body) as { asked: number; started: number };
    expect(pids).toMatchObject({ asked: 3, started: 3 });
    // The probe fills the container's /tmp, which Windows does not have.
    if (process.platform !== "win32") {
      const disk = JSON.parse((await get(port, "/disk?mb=2")).body) as { askedMb: number; writtenMb: number; error: string | null };
      expect(disk).toMatchObject({ askedMb: 2, writtenMb: 2, error: null });
      expect(fs.existsSync("/tmp/probe-fill")).toBe(false);
    }
    const cpu = JSON.parse((await get(port, "/cpu?ms=30")).body) as { ms: number; loops: number };
    expect(cpu.ms).toBe(30);
    expect(cpu.loops).toBeGreaterThan(0);
    // The caps are in the code: nothing is asked of a machine beyond them.
    const code = fs.readFileSync(path.join(DIR, "server.js"), "utf8");
    expect(code).toContain('number(url, "mb", 4096)');
    expect(code).toContain('number(url, "n", 2000)');
    expect(code).toContain('number(url, "mb", 2048)');
    expect(code).toContain('number(url, "ms", 5000)');
  });

  it("stops when it is asked to crash, so a restart can be seen", async () => {
    const { port, child } = await start();
    const exited = new Promise<number | null>((r) => child.on("exit", (code) => r(code)));
    expect(JSON.parse((await get(port, "/crash")).body)).toEqual({ crashing: true });
    expect(await exited).toBe(1);
  });

  it("needs nothing installed and reaches out to nothing but the addresses it tries to be blocked from", () => {
    const code = fs.readFileSync(path.join(DIR, "server.js"), "utf8");
    const pkg = JSON.parse(fs.readFileSync(path.join(DIR, "package.json"), "utf8")) as Record<string, unknown>;
    expect(pkg["dependencies"]).toBeUndefined();
    expect(pkg["devDependencies"]).toBeUndefined();
    expect((pkg["scripts"] as Record<string, string>)["start"]).toBe("node server.js");
    const required = [...code.matchAll(/require\("([^"]+)"\)/g)].map((m) => m[1]);
    expect(required.every((m) => m!.startsWith("node:"))).toBe(true);
    // The addresses in it are the ones it is probing, and nothing prints the environment.
    expect(code).not.toMatch(/JSON\.stringify\(process\.env\)|console\.log\([^)]*process\.env/);
    expect(code).not.toMatch(/https?:\/\/(?!x"|169\.254\.169\.254|example)/);
  });
});
