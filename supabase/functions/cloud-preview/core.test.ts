import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { PreviewServer } from "../../../apps/cloud/src/preview";
import { grantFor, previewConfig, previewLink } from "./core.ts";

const SECRET = "s".repeat(40);
const CONFIG = { domain: "preview.example.com", secret: SECRET };
const USER = "11111111-1111-4111-8111-111111111111";
const RUN = "22222222-2222-4222-8222-222222222222";
const MEMBER = "33333333-3333-4333-8333-333333333333";
const TOKEN = "a".repeat(32);

describe("cloud preview links", () => {
  it("needs a domain and a long secret", () => {
    expect(previewConfig(() => undefined)).toBeNull();
    expect(previewConfig((n) => (n === "ORQ_PREVIEW_DOMAIN" ? "preview.example.com" : "short"))).toBeNull();
    expect(previewConfig((n) => (n === "ORQ_PREVIEW_DOMAIN" ? "preview.example.com" : SECRET))).toEqual(CONFIG);
  });

  it("never serves previews on the app's domain or under it", () => {
    for (const d of ["orqestra.se", "preview.orqestra.se", "a.b.orqestra.se"]) {
      expect(previewConfig((n) => (n === "ORQ_PREVIEW_DOMAIN" ? d : SECRET))).toBeNull();
    }
    expect(previewConfig((n) => (n === "ORQ_PREVIEW_DOMAIN" ? "orqestra-sites.se" : SECRET))).toEqual({ domain: "orqestra-sites.se", secret: SECRET });
  });

  it("gives the owner a link to their own run's preview, and no one else", async () => {
    const row = { user_id: USER, result: { previews: [{ name: "site", token: TOKEN }] } };
    const ok = await previewLink(CONFIG, { run: RUN, token: TOKEN }, USER, row, 1_000);
    expect(ok.status).toBe(200);
    expect("url" in ok.body && ok.body.url).toMatch(new RegExp(`^https://${TOKEN}\\.preview\\.example\\.com/__orq/enter\\?g=121000\\.${USER}\\.[0-9a-f]{64}$`));
    expect((await previewLink(CONFIG, { run: RUN, token: TOKEN }, MEMBER, row)).status).toBe(404);
    expect((await previewLink(CONFIG, { run: RUN, token: "b".repeat(32) }, USER, row)).status).toBe(403);
    expect((await previewLink(CONFIG, { run: RUN, token: TOKEN }, USER, null)).status).toBe(404);
    expect((await previewLink(CONFIG, { run: "x", token: TOKEN }, USER, row)).status).toBe(400);
    expect((await previewLink(null, { run: RUN, token: TOKEN }, USER, row)).status).toBe(503);
  });

  it("gives a member of the run's project a link too, signed for that member, and nobody the caller did not vouch for", async () => {
    const row = { user_id: USER, result: { previews: [{ name: "site", token: TOKEN }] } };
    const ok = await previewLink(CONFIG, { run: RUN, token: TOKEN }, MEMBER, row, 1_000, true);
    expect(ok.status).toBe(200);
    expect("url" in ok.body && ok.body.url).toContain(`g=121000.${MEMBER}.`);
    // Being a member opens only the run's own listed previews, and only a run that exists.
    expect((await previewLink(CONFIG, { run: RUN, token: "b".repeat(32) }, MEMBER, row, 1_000, true)).status).toBe(403);
    expect((await previewLink(CONFIG, { run: RUN, token: TOKEN }, MEMBER, null, 1_000, true)).status).toBe(404);
  });

  it("goes on to the preview's own page, and only to a plain page inside the project", async () => {
    const link = async (entry: unknown) => {
      const a = await previewLink(CONFIG, { run: RUN, token: TOKEN }, USER, { user_id: USER, result: { previews: [{ token: TOKEN, entry }] } });
      return "url" in a.body ? new URL(a.body.url).searchParams.get("next") : null;
    };
    expect(await link("web/index.html")).toBe("/web/index.html");
    expect(await link("index.html")).toBe("/index.html");
    for (const bad of ["../x.html", "web/../../x", "/etc/passwd", "//evil.example/x", "a b.html", "https://evil.example", "", 7]) expect(await link(bad)).toBeNull();
  });
});

describe("the grant opens the worker's preview", () => {
  let server: PreviewServer | null = null;
  afterEach(async () => {
    await server?.close();
  });

  it("is accepted by the preview server for the person it names, and refused when forged or changed", async () => {
    const now = Date.now();
    server = new PreviewServer(() => now, CONFIG);
    const port = await server.listen();
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const root = mkdtempSync(join(tmpdir(), "orq-prev-"));
    writeFileSync(join(root, "index.html"), "<p>hi</p>");
    const token = server.link({ kind: "files", root }, 60_000, USER);
    const enter = async (g: string) =>
      new Promise<number>((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port, path: `/__orq/enter?g=${encodeURIComponent(g)}`, headers: { host: `${token}.${CONFIG.domain}` } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on("error", reject);
        req.end();
      });
    expect(await enter(await grantFor(SECRET, token, USER, now + 60_000))).toBe(303);
    // A member the backend vouched for gets in; the same grant with another person's name on it, or signed with another key, does not.
    const member = await grantFor(SECRET, token, MEMBER, now + 60_000);
    expect(await enter(member)).toBe(303);
    expect(await enter(member.replace(MEMBER, USER))).toBe(403);
    expect(await enter(await grantFor("x".repeat(40), token, MEMBER, now + 60_000))).toBe(403);
    expect(await enter(await grantFor(SECRET, token, "someone-else", now + 60_000))).toBe(403);
  });
});
