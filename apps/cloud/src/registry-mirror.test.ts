import http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bridgeName, firewallRules, RunFirewall } from "./firewall";
import { RegistryMirror, type MirrorFetch } from "./registry-mirror";
import { sweepLeftovers } from "./run-box";
import type { Docker } from "./docker";

// The read-only package mirror with a stand-in registry (no network), and the run firewall's rules.

const calls: { url: string; method: string }[] = [];
const registry: MirrorFetch = async (url, init) => {
  calls.push({ url, method: init.method });
  if (url === "https://registry.npmjs.org/left-pad") {
    return new Response(JSON.stringify({ name: "left-pad", versions: { "1.3.0": { dist: { tarball: "https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz" } } } }), { headers: { "content-type": "application/json" } });
  }
  if (url === "https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz") return new Response(new Uint8Array(5000), { headers: { "content-type": "application/octet-stream" } });
  if (url === "https://pypi.org/simple/Requests") return new Response(null, { status: 301, headers: { location: "/simple/requests/" } });
  if (url === "https://pypi.org/simple/requests/") return new Response('<a href="https://files.pythonhosted.org/packages/ab/requests-2.0.tar.gz#sha256=1">requests</a>', { headers: { "content-type": "text/html" } });
  if (url === "https://pypi.org/simple/evil") return new Response(null, { status: 302, headers: { location: "https://attacker.example/x" } });
  return new Response("nope", { status: 404 });
};

describe("the read-only package mirror", () => {
  const mirror = new RegistryMirror({ fetch: registry, maxRequests: 50 });
  let port = 0;
  let left = 1_000_000;
  const ask = (method: string, path: string, body?: string) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, method, path, headers: body ? { "content-length": String(body.length) } : {} }, (res) => {
        let b = "";
        res.on("data", (c: Buffer) => { b += c.toString("latin1"); });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b }));
        res.on("error", reject);
      });
      req.on("error", reject);
      req.end(body);
    });

  beforeAll(async () => {
    port = (await mirror.listen("127.0.0.1")).port;
    mirror.open("r1", (n) => (left -= n) >= 0);
  });
  afterAll(async () => {
    await mirror.close();
  });

  it("gives nothing to a container without an approved command running", async () => {
    expect((await ask("GET", "/npm/left-pad")).status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("reads packages while an approved command runs, and points their links back at itself", async () => {
    const w = mirror.allow("r1", "127.0.0.1");
    const meta = await ask("GET", "/npm/left-pad");
    expect(meta.status).toBe(200);
    expect(meta.body).toContain(`"tarball":"http://127.0.0.1:${port}/npm/left-pad/-/left-pad-1.3.0.tgz"`);
    expect(meta.body).not.toContain("registry.npmjs.org");
    const tgz = await ask("GET", "/npm/left-pad/-/left-pad-1.3.0.tgz");
    expect(tgz.status).toBe(200);
    expect(tgz.body.length).toBe(5000);
    const pip = await ask("GET", "/pypi-simple/Requests");
    expect(pip.status).toBe(200);
    expect(pip.body).toContain(`http://127.0.0.1:${port}/pypi-files/packages/ab/requests-2.0.tar.gz`);
    // Every byte counts against the run's network limit.
    expect(left).toBeLessThan(1_000_000 - 5000);
    mirror.disallow(w);
    expect((await ask("GET", "/npm/left-pad")).status).toBe(403);
  });

  it("never publishes, logs in, searches, audits or follows a registry elsewhere", async () => {
    const w = mirror.allow("r1", "127.0.0.1");
    const before = calls.length;
    expect((await ask("PUT", "/npm/left-pad", "{}")).status).toBe(405);
    expect((await ask("POST", "/npm/-/npm/v1/security/audits", "{}")).status).toBe(405);
    expect((await ask("DELETE", "/npm/left-pad/-rev/1")).status).toBe(405);
    expect((await ask("GET", "/npm/-/whoami")).status).toBe(404);
    expect((await ask("GET", "/npm/-/v1/search?text=x")).status).toBe(404);
    expect((await ask("GET", "/npm/x/-/user/org.couchdb.user:me")).status).toBe(404);
    expect((await ask("GET", "/npm/../../etc/passwd")).status).toBe(404);
    expect((await ask("GET", "/elsewhere/x")).status).toBe(404);
    expect(calls.length).toBe(before);
    // A query string is dropped, never sent on.
    await ask("GET", "/npm/left-pad?secret=abc");
    expect(calls.at(-1)!.url).toBe("https://registry.npmjs.org/left-pad");
    expect((await ask("GET", "/pypi-simple/evil")).status).toBe(502);
    expect(calls.some((c) => c.url.includes("attacker"))).toBe(false);
    mirror.disallow(w);
  });

  it("stops at the run's network limit and its number of requests", async () => {
    const w = mirror.allow("r1", "127.0.0.1");
    left = 100;
    const r = await ask("GET", "/npm/left-pad").catch(() => ({ status: 0, body: "" }));
    expect(r.status).toBe(429);
    left = 1_000_000;
    let last = 0;
    for (let i = 0; i < 60; i++) last = (await ask("GET", "/npm/nothing-here")).status;
    expect(last).toBe(429);
    mirror.disallow(w);
  });

  it("gives commands the settings that send npm, pip and uv to it", () => {
    const env = RegistryMirror.env("http://172.30.0.1:8090");
    expect(env).toContain("npm_config_registry=http://172.30.0.1:8090/npm/");
    expect(env).toContain("PIP_INDEX_URL=http://172.30.0.1:8090/pypi-simple/");
    expect(env).toContain("PIP_TRUSTED_HOST=172.30.0.1");
    expect(env.some((e) => /PROXY/i.test(e))).toBe(false);
  });
});

describe("the run firewall", () => {
  it("lets the run's bridge reach the worker only on the proxy's and mirror's ports, and answers to the worker", () => {
    const b = bridgeName("run-1");
    expect(b).toMatch(/^orqb-[0-9a-f]{10}$/);
    expect(b.length).toBeLessThanOrEqual(15);
    const rules = firewallRules(b, [3128, 8090, 3128]);
    expect(rules[0]).toEqual(["INPUT", "-i", b, "-j", "DROP"]);
    expect(rules.filter((r) => r.includes("ACCEPT") && r.includes("--dport")).map((r) => r[r.indexOf("--dport") + 1])).toEqual(["3128", "8090"]);
    expect(rules.at(-1)).toContain("ESTABLISHED,RELATED");
    expect(() => firewallRules("eth0; rm -rf /", [1])).toThrow(/Invalid bridge/);
  });

  it("removes what it added, and leaves nothing behind when a rule fails", async () => {
    const ran: string[][] = [];
    const ok = new RunFirewall(async (a) => { ran.push(a); return { code: 0, stderr: "" }; }, "orqb-0123456789", [3128]);
    await ok.apply();
    await ok.remove();
    expect(ran.filter((a) => a[1] === "-I")).toHaveLength(3);
    expect(ran.filter((a) => a[1] === "-D").map((a) => a.slice(2))).toEqual(ran.filter((a) => a[1] === "-I").map((a) => a.slice(2)).reverse());
    const half: string[][] = [];
    let n = 0;
    const bad = new RunFirewall(async (a) => { half.push(a); return { code: a[1] === "-I" && ++n === 2 ? 1 : 0, stderr: "no" }; }, "orqb-0123456789", [3128]);
    await expect(bad.apply()).rejects.toThrow(/firewall/);
    expect(half.filter((a) => a[1] === "-D")).toHaveLength(1);
  });
});

describe("what a killed worker left behind", () => {
  it("clears every rule for the run's bridge, also those with ports this worker does not use", async () => {
    const b = bridgeName("run-1");
    const other = bridgeName("run-2");
    const rules = [
      "-P INPUT ACCEPT",
      `-A INPUT -i ${b} -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT`,
      `-A INPUT -i ${b} -p tcp -m tcp --dport 9999 -j ACCEPT`,
      `-A INPUT -i ${other} -j DROP`,
      `-A INPUT -i ${b} -j DROP`,
      "-A INPUT -i eth0 -p tcp -m tcp --dport 22 -j ACCEPT",
    ];
    const deleted: string[][] = [];
    const ipt = async (a: string[]) => {
      if (a[1] === "-S") return { code: 0, stderr: "", stdout: rules.join("\n") };
      deleted.push(a.slice(2));
      return { code: 0, stderr: "" };
    };
    expect(await RunFirewall.clear(ipt, b)).toBe(3);
    expect(deleted.every((d) => d[0] === "INPUT" && d[d.indexOf("-i") + 1] === b)).toBe(true);
    expect(deleted.map((d) => d.join(" "))).toContain("INPUT -i " + b + " -p tcp -m tcp --dport 9999 -j ACCEPT");
    // A new firewall for the run starts from nothing of the old one.
    const order: string[] = [];
    await new RunFirewall(async (a) => { order.push(a[1]!); return a[1] === "-S" ? { code: 0, stderr: "", stdout: rules.join("\n") } : { code: 0, stderr: "" }; }, b, [3128]).apply();
    expect(order.indexOf("-I")).toBeGreaterThan(order.lastIndexOf("-D"));
    await expect(RunFirewall.clear(ipt, "eth0 -j ACCEPT")).rejects.toThrow(/Invalid bridge/);
  });

  it("removes only this worker's own containers and networks, and their firewall rules", async () => {
    const calls: string[][] = [];
    const docker: Docker = {
      run: async (args) => {
        calls.push(args);
        if (args[0] === "ps") return { code: 0, stdout: "aaaaaaaaaaaa\nbbbbbbbbbbbb\n", stderr: "" };
        if (args[0] === "network" && args[1] === "ls") return { code: 0, stdout: "cccccccccccc\n", stderr: "" };
        if (args[0] === "network" && args[1] === "inspect") return { code: 0, stdout: "run-1\n", stderr: "" };
        return { code: 0, stdout: "", stderr: "" };
      },
      start: () => { throw new Error("not used"); },
    };
    const ipt: string[][] = [];
    const swept = await sweepLeftovers(docker, "worker-7", async (a) => { ipt.push(a); return { code: 0, stderr: "", stdout: `-A INPUT -i ${bridgeName("run-1")} -j DROP` }; });
    expect(swept).toEqual({ containers: 2, networks: 1 });
    expect(calls.filter((c) => c[0] === "ps" || c[1] === "ls").every((c) => c.includes("label=dev.orqestra.owner=worker-7"))).toBe(true);
    expect(calls).toContainEqual(["rm", "-f", "aaaaaaaaaaaa", "bbbbbbbbbbbb"]);
    expect(calls).toContainEqual(["network", "rm", "cccccccccccc"]);
    expect(ipt).toContainEqual(["-w", "-D", "INPUT", "-i", bridgeName("run-1"), "-j", "DROP"]);
  });
});
