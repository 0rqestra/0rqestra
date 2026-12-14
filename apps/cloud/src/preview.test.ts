import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PreviewServer, previewGrant } from "./preview";

// Previews on their own origins (<token>.<domain>), entered only with the owner's grant.

const SECRET = "s".repeat(40);
const DOMAIN = "preview.orqestra.test";
const OWNER = "00000000-0000-4000-8000-0000000000aa";
const OTHER = "00000000-0000-4000-8000-0000000000bb";

describe("previews on their own origins", () => {
  let now = 1_000_000;
  const server = new PreviewServer(() => now, { domain: DOMAIN, secret: SECRET });
  let port = 0;
  let root = "";
  const get = (host: string, p: string, cookie?: string) =>
    new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: p, headers: { host, ...(cookie ? { cookie } : {}) } }, (res) => {
        let b = "";
        res.on("data", (c: Buffer) => { b += c.toString(); });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b, headers: res.headers }));
      });
      req.on("error", reject);
      req.end();
    });

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "orq-preview-"));
    fs.writeFileSync(path.join(root, "index.html"), "<h1>Padel</h1>");
    port = await server.listen();
  });
  afterAll(async () => {
    await server.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("needs the owner for every link, and gives each link its own origin", () => {
    expect(() => server.link({ kind: "files", root })).toThrow(/owner/);
    const t = server.link({ kind: "files", root }, 60_000, OWNER);
    expect(server.url(t, "index.html")).toBe(`https://${t}.${DOMAIN}/index.html`);
    expect(() => new PreviewServer(Date.now, { domain: "x", secret: "short" })).toThrow();
  });

  it("opens only with the owner's grant, which becomes a cookie for that origin alone", async () => {
    const t = server.link({ kind: "files", root }, 60 * 60_000, OWNER);
    const host = `${t}.${DOMAIN}`;
    // The link alone: nothing.
    expect((await get(host, "/index.html")).status).toBe(403);
    // Another person's grant, a made-up one, or one that ran out: nothing.
    expect((await get(host, `/__orq/enter?g=${previewGrant(SECRET, t, OTHER, now + 60_000)}`)).status).toBe(403);
    expect((await get(host, `/__orq/enter?g=${now + 60_000}.${"0".repeat(64)}`)).status).toBe(403);
    expect((await get(host, `/__orq/enter?g=${previewGrant(SECRET, t, OWNER, now - 1)}`)).status).toBe(403);
    expect((await get(host, `/__orq/enter?g=${previewGrant("x".repeat(40), t, OWNER, now + 60_000)}`)).status).toBe(403);
    // The owner's grant.
    const enter = await get(host, `/__orq/enter?g=${previewGrant(SECRET, t, OWNER, now + 60_000)}&next=/index.html`);
    expect(enter.status).toBe(303);
    expect(enter.headers.location).toBe("/index.html");
    const set = String(enter.headers["set-cookie"]);
    expect(set).toMatch(/HttpOnly; Secure; SameSite=None/);
    expect(set).not.toMatch(/Domain=/i);
    const cookie = set.split(";")[0]!;
    const page = await get(host, "/index.html", cookie);
    expect(page.status).toBe(200);
    expect(page.body).toContain("Padel");
    // The cookie does not open another preview, even the same person's.
    const t2 = server.link({ kind: "files", root }, 60 * 60_000, OWNER);
    expect((await get(`${t2}.${DOMAIN}`, "/index.html", cookie)).status).toBe(403);
    // A next= elsewhere is not followed.
    const away = await get(host, `/__orq/enter?g=${previewGrant(SECRET, t, OWNER, now + 60_000)}&next=//evil.example/`);
    expect(away.headers.location).toBe("/");
    // Other hosts, and the old path form, are not previews.
    expect((await get(`${t}.evil.example`, "/index.html", cookie)).status).toBe(404);
    expect((await get(DOMAIN, `/p/${t}/index.html`, cookie)).status).toBe(404);
    // When the link ends, so does the cookie's use.
    server.revoke(t);
    expect((await get(host, "/index.html", cookie)).status).toBe(404);
  });

  it("stops letting a cookie in when it runs out", async () => {
    const t = server.link({ kind: "files", root }, 60 * 60_000, OWNER);
    const host = `${t}.${DOMAIN}`;
    const enter = await get(host, `/__orq/enter?g=${previewGrant(SECRET, t, OWNER, now + 60_000)}`);
    const cookie = String(enter.headers["set-cookie"]).split(";")[0]!;
    expect((await get(host, "/", cookie)).status).toBe(200);
    now += 61 * 60_000;
    expect((await get(host, "/", cookie)).status).toBe(404);
  });
});
