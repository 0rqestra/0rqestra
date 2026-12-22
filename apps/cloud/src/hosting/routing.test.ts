import { describe, expect, it } from "vitest";
import type { HostStatus } from "./controller";
import { caddyfile, checkUrlConfig, hostFor, labelFor, routeTable, urlFor } from "./routing";

const DOMAIN = { mode: "domain", domain: "orqestra-sites.se" } as const;
const SSLIP = { mode: "sslip", ip: "161.35.194.152" } as const;

describe("project addresses", () => {
  it("gives each project a stable, unique, valid DNS name from its id", () => {
    expect(labelFor("padel")).toBe(labelFor("padel"));
    expect(labelFor("padel")).toMatch(/^padel-[0-9a-f]{8}$/);
    expect(labelFor("A_b")).not.toBe(labelFor("a-b"));
    for (const id of ["A_b", "x".repeat(64), "_-_", "9"]) expect(labelFor(id)).toMatch(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])$/);
    expect(labelFor("_-_")).toMatch(/^p-[0-9a-f]{8}$/);
  });

  it("builds the address from the setting, so a domain can replace sslip.io without other changes", () => {
    expect(urlFor("padel", DOMAIN)).toBe(`https://${labelFor("padel")}.orqestra-sites.se/`);
    expect(urlFor("padel", SSLIP)).toBe(`https://${labelFor("padel")}.161-35-194-152.sslip.io/`);
  });

  it("refuses the app's own domain, bad domains and bad addresses", () => {
    for (const bad of [{ mode: "domain", domain: "orqestra.se" }, { mode: "domain", domain: "x.orqestra.se" }, { mode: "domain", domain: "no_dot" }, { mode: "domain", domain: "a b.se" }, { mode: "sslip", ip: "300.1.1.1" }, { mode: "sslip", ip: "1.2.3" }, { mode: "sslip", ip: "1.2.3.4.evil.com" }] as const) {
      expect(checkUrlConfig(bad)).not.toBeNull();
      expect(() => hostFor("padel", bad)).toThrow();
    }
    expect(checkUrlConfig(DOMAIN)).toBeNull();
  });
});

const status = (project: string, state: HostStatus["state"], current: HostStatus["current"]): HostStatus => ({ project, state, current, lastError: null, versions: [1], buildLog: [] });

describe("the route table", () => {
  it("has a route for projects that are running, updating or starting again, and none for stopped, failed or never started ones", () => {
    const t = routeTable([
      status("api", "running", { version: 1, kind: "container", address: "172.30.0.2", port: 3000, root: null, since: 1 }),
      status("site", "updating", { version: 2, kind: "files", address: null, port: 8080, root: "/srv/site/v2/dist", since: 1 }),
      status("off", "stopped", null),
      status("bad", "failed", null),
      // Starting again after a crash it still has an address; starting for the first time it has none yet.
      status("again", "starting", { version: 1, kind: "container", address: "172.30.0.3", port: 3000, root: null, since: 1 }),
      status("first", "starting", null),
    ], DOMAIN);
    expect([...t.values()].map((r) => r.project).sort()).toEqual(["again", "api", "site"]);
    expect(t.get(hostFor("api", DOMAIN))).toEqual({ project: "api", kind: "container", upstream: { host: "172.30.0.2", port: 3000 } });
    expect(t.get(hostFor("site", DOMAIN))).toMatchObject({ kind: "files", root: "/srv/site/v2/dist" });
  });
});

describe("the reverse proxy's configuration", () => {
  it("sends every hosted name to the local gateway and never to a project", () => {
    const text = caddyfile(DOMAIN, { gatewayPort: 8830, tls: { cert: "/etc/orqestra/sites.pem", key: "/etc/orqestra/sites.key" } });
    expect(text).toContain("*.orqestra-sites.se {");
    expect(text).toContain("tls /etc/orqestra/sites.pem /etc/orqestra/sites.key");
    expect(text).toContain("reverse_proxy 127.0.0.1:8830");
    expect(text).not.toMatch(/172\.|:3000|file_server/);
  });

  it("lists the names one by one in sslip mode, and says so when there are none", () => {
    const hosts = [hostFor("b", SSLIP), hostFor("a", SSLIP), hostFor("a", SSLIP)];
    const text = caddyfile(SSLIP, { gatewayPort: 8830, hosts });
    expect(text.split("\n")[1]).toBe(`${[...new Set(hosts)].sort().join(", ")} {`);
    expect(text).not.toContain("tls ");
    expect(caddyfile(SSLIP, { gatewayPort: 8830, hosts: [] })).toMatch(/^# No hosted project/);
  });

  it("cannot be made to add a line, a directive or another site", () => {
    const evil = ["a.161-35-194-152.sslip.io {\nrespond hi", "a.sslip.io\nimport x", "evil.com", "a b.sslip.io", "a;b.sslip.io", "{env.SECRET}.sslip.io"];
    for (const h of evil) expect(() => caddyfile(SSLIP, { gatewayPort: 8830, hosts: [h] })).toThrow(/Invalid host/);
    for (const p of ["/etc/x.pem\nimport /etc/passwd", "relative.pem", "/etc/../shadow", "/a b.pem", "/a{b}.pem"]) {
      expect(() => caddyfile(DOMAIN, { gatewayPort: 8830, tls: { cert: p, key: "/etc/k.key" } })).toThrow(/certificate path/);
    }
    for (const port of [0, 80, 70000, 1.5, Number.NaN]) expect(() => caddyfile(DOMAIN, { gatewayPort: port })).toThrow(/gateway port/);
    expect(() => caddyfile({ mode: "domain", domain: "x.orqestra.se" }, { gatewayPort: 8830 })).toThrow(/never run/);
  });
});
