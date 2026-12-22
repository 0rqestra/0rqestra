import http from "node:http";
import net from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HostingGateway, hostingGrant } from "../../../apps/cloud/src/hosting/gateway";
import { hostFor as routingHostFor, urlFor } from "../../../apps/cloud/src/hosting/routing";
import { HostingService, type HostingBackend, type HostingSource } from "../../../apps/cloud/src/hosting/service";
import { HostingController } from "../../../apps/cloud/src/hosting/controller";
import { grantFor, hostFor, labelFor, openConfig, openLink, projectKey, urlProblem } from "./core.ts";

const SECRET = "o".repeat(40);
const OWNER = "11111111-1111-4111-8111-111111111111";
const ME = "22222222-2222-4222-8222-222222222222";
const ENV = (o: Record<string, string>) => (n: string) => o[n];
const DOMAIN = { ORQ_HOSTING_SECRET: SECRET, ORQ_HOSTING_DOMAIN: "sites.test" };
const CFG = openConfig(ENV(DOMAIN))!;
const yes = () => Promise.resolve({ allow: true });
const no = () => Promise.resolve({ allow: false });

describe("settings", () => {
  it("needs a long secret and exactly one of a domain or an address, never the app's domain", () => {
    expect(openConfig(ENV({}))).toBeNull();
    expect(openConfig(ENV({ ...DOMAIN, ORQ_HOSTING_SECRET: "short" }))).toBeNull();
    expect(openConfig(ENV({ ORQ_HOSTING_SECRET: SECRET }))).toBeNull();
    expect(openConfig(ENV({ ...DOMAIN, ORQ_HOSTING_SSLIP_IP: "1.2.3.4" }))).toBeNull();
    for (const d of ["orqestra.se", "x.orqestra.se", "no_dot"]) expect(openConfig(ENV({ ...DOMAIN, ORQ_HOSTING_DOMAIN: d }))).toBeNull();
    expect(openConfig(ENV({ ORQ_HOSTING_SECRET: SECRET, ORQ_HOSTING_SSLIP_IP: "161.35.194.152" }))).toEqual({ secret: SECRET, url: { mode: "sslip", ip: "161.35.194.152" } });
    expect(urlProblem({ mode: "sslip", ip: "300.1.1.1" })).not.toBeNull();
  });
});

describe("the address is the one the worker serves", () => {
  it("makes the same name as the worker for the same owner and project, in both modes", async () => {
    const svc = new HostingService({ controller: new HostingController({ docker: { run: () => Promise.reject(new Error("no")), start: () => { throw new Error("no"); } }, root: "/tmp/x" }), backend: {} as HostingBackend, source: {} as HostingSource, worker: "w", urlOf: () => null, workdir: "/tmp/x" });
    for (const [owner, project] of [[OWNER, "padel"], [ME, "A_b-9"], [OWNER, "x".repeat(64)]] as const) {
      const key = await projectKey(owner, project);
      expect(key).toBe(svc.keyOf(owner, project));
      expect(await labelFor(key)).toBe(routingHostFor(key, { mode: "domain", domain: "d.test" }).split(".")[0]);
      expect(`https://${await hostFor(key, { mode: "domain", domain: "sites.test" })}/`).toBe(urlFor(key, { mode: "domain", domain: "sites.test" }));
      expect(`https://${await hostFor(key, { mode: "sslip", ip: "161.35.194.152" })}/`).toBe(urlFor(key, { mode: "sslip", ip: "161.35.194.152" }));
    }
  });

  it("signs the same grant the gateway checks", async () => {
    expect(await grantFor(SECRET, "p.sites.test", ME, 123456)).toBe(hostingGrant(SECRET, "p.sites.test", ME, 123456));
  });
});

describe("opening a hosted project", () => {
  it("gives a link to the project's own name, signed for that person, when the database says yes", async () => {
    let asked: unknown = null;
    const a = await openLink(CFG, { owner: OWNER, project: "padel", next: "/lobby" }, ME, (q) => ((asked = q), yes()), 1_000);
    expect(asked).toEqual({ owner: OWNER, project: "padel", user: ME });
    expect(a.status).toBe(200);
    const url = new URL("body" in a && "url" in a.body ? a.body.url : "");
    expect(url.host).toBe(await hostFor(await projectKey(OWNER, "padel"), CFG.url));
    expect(url.pathname).toBe("/__orq/enter");
    expect(url.searchParams.get("g")).toBe(await grantFor(SECRET, url.host, ME, 1_000 + 120_000));
    expect(url.searchParams.get("next")).toBe("/lobby");
  });

  it("says the same thing to anyone who is not let in, and when the database fails, so nothing says whether a project exists", async () => {
    const same = await openLink(CFG, { owner: OWNER, project: "padel" }, ME, no);
    expect(same).toEqual({ status: 404, body: { error: "not_available" } });
    expect(await openLink(CFG, { owner: OWNER, project: "nope" }, ME, no)).toEqual(same);
    expect(await openLink(CFG, { owner: OWNER, project: "padel" }, ME, () => Promise.reject(new Error("db down")))).toEqual(same);
    expect(await openLink(CFG, { owner: OWNER, project: "padel" }, ME, () => Promise.resolve(null))).toEqual(same);
    expect(await openLink(CFG, { owner: OWNER, project: "padel" }, ME, () => Promise.resolve({ allow: "yes" }))).toEqual(same);
  });

  it("checks what it is asked, and only goes on to a plain page inside the project", async () => {
    for (const bad of [null, {}, { owner: "x", project: "padel" }, { owner: OWNER, project: "../x" }, { owner: OWNER, project: 5 }]) expect((await openLink(CFG, bad, ME, yes)).status).toBe(400);
    expect((await openLink(null, { owner: OWNER, project: "padel" }, ME, yes)).status).toBe(503);
    for (const next of ["//evil.example/x", "/a/../b", "https://evil.example", "x", `/${"a".repeat(300)}`, 7]) {
      const a = await openLink(CFG, { owner: OWNER, project: "padel", next }, ME, yes);
      expect(new URL((a as { body: { url: string } }).body.url).searchParams.get("next")).toBe("/");
    }
  });
});

// The link really opens the gateway: the function's grant is the gateway's grant.
describe("the link opens the gateway", () => {
  let appPort = 0;
  const app = http.createServer((_req, res) => res.end("the project"));
  let gw: HostingGateway;
  let port = 0;
  beforeAll(async () => {
    await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
    appPort = (app.address() as net.AddressInfo).port;
  });
  afterAll(async () => {
    await gw?.close();
    app.close();
  });
  it("lets the person in, and not someone else", async () => {
    const key = await projectKey(OWNER, "padel");
    const host = await hostFor(key, CFG.url);
    gw = new HostingGateway({
      routes: () => new Map([[host, { project: key, kind: "container" as const, upstream: { host: "127.0.0.1", port: appPort } }]]),
      ownerOf: () => OWNER,
      secret: SECRET,
      check: ({ user }) => Promise.resolve({ allow: user === ME, epoch: 1, reason: "member" }),
    });
    port = await gw.listen();
    const get = (p: string, cookie?: string) => new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
      http.get({ host: "127.0.0.1", port, path: p, headers: { host, ...(cookie ? { cookie } : {}) } }, (res) => {
        let b = "";
        res.on("data", (c: Buffer) => { b += c.toString(); });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: b }));
      }).on("error", reject);
    });
    const a = await openLink(CFG, { owner: OWNER, project: "padel", next: "/lobby" }, ME, yes);
    const link = new URL((a as { body: { url: string } }).body.url);
    const entered = await get(`${link.pathname}${link.search}`);
    expect(entered.status).toBe(303);
    expect(entered.headers.location).toBe("/lobby");
    expect((await get("/lobby", String(entered.headers["set-cookie"]).split(";")[0]))).toMatchObject({ status: 200, body: "the project" });
    // A link made for another person does not work for the gateway's check of that person.
    const other = await openLink(CFG, { owner: OWNER, project: "padel" }, "33333333-3333-4333-8333-333333333333", yes);
    const o = new URL((other as { body: { url: string } }).body.url);
    expect((await get(`${o.pathname}${o.search}`)).status).toBe(403);
  });
});
