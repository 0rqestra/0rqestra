// The desktop app's Google sign-in answer: a one-time loopback server (oauth-loopback.ts). Real sockets on 127.0.0.1,
// on OS-assigned ports; no browser and no Google.
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FakeSupabase } from "./fake-supabase.fixture";
import { gitRunner } from "./git-checkout";
import { LinkStore, SessionStore } from "./local-store";
import { CALLBACK_PATH, openLoopback, type Loopback } from "./oauth-loopback";
import { TeamsService } from "./teams-service";

const open: Loopback[] = [];
afterEach(() => { for (const l of open.splice(0)) l.close(); });

function get(url: string, host?: string, target?: string): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request({ host: u.hostname, port: u.port, path: target ?? (u.pathname + u.search), method: "GET", headers: host ? { host } : {} }, (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("desktop Google sign-in: the loopback answer", () => {
  it("takes the code once, on the exact callback address, and then stops listening", async () => {
    const lb = await openLoopback({ ports: [0] });
    open.push(lb);
    const base = Number(new URL(lb.redirectTo).port);
    expect(base).toBeGreaterThan(0);
    expect(lb.redirectTo).toBe(`http://127.0.0.1:${base}${CALLBACK_PATH}`);
    expect((await get(`http://127.0.0.1:${base}/other?code=abcdefgh12`)).status).toBe(404);
    expect((await get(`${lb.redirectTo}?code=abcdefgh12`, `evil.example:${base}`)).status).toBe(404);
    // A malformed absolute target must not throw from the HTTP request handler, and
    // normalized or absolute aliases must not consume the one-time callback.
    expect((await get(lb.redirectTo, undefined, "http://[")).status).toBe(404);
    expect((await get(lb.redirectTo, undefined, "/other/../auth/callback?code=abcdefgh12")).status).toBe(404);
    expect((await get(lb.redirectTo, undefined, lb.redirectTo + "?code=abcdefgh12")).status).toBe(404);
    const page = await get(`${lb.redirectTo}?code=abcdefgh12345`);
    expect(page.status).toBe(200);
    expect(page.body).toMatch(/go back to Orqestra/);
    expect(page.headers["cache-control"]).toBe("no-store");
    expect(await lb.result).toEqual({ code: "abcdefgh12345" });
    await expect(get(`${lb.redirectTo}?code=abcdefgh12345`)).rejects.toThrow();
  });

  it("passes on a cancelled sign-in, and tries the next port when one is busy", async () => {
    const first = await openLoopback({ ports: [0] });
    open.push(first);
    const busy = Number(new URL(first.redirectTo).port);
    const second = await openLoopback({ ports: [busy, 0] });
    open.push(second);
    expect(second.redirectTo).not.toBe(first.redirectTo);
    await get(`${second.redirectTo}?error=access_denied&error_description=The+user+denied`);
    expect(await second.result).toEqual({ error: "The user denied" });
    await expect(openLoopback({ ports: [busy] })).rejects.toThrow(/ports it uses on this computer are busy/);
  });

  it("gives up after its time and when closed", async () => {
    const slow = await openLoopback({ ports: [0], timeoutMs: 30 });
    expect(await slow.result).toEqual({ error: "timeout" });
    const closed = await openLoopback({ ports: [0] });
    closed.close();
    expect(await closed.result).toEqual({ error: "cancelled" });
  });
});

describe("desktop Google sign-in: from the browser to signed in", () => {
  it("signs in with the code the loopback receives, and refuses one for another sign-in's challenge", async () => {
    const server = new FakeSupabase();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-loopback-"));
    let redirect = "";
    let kept: { verifier: string; at: number } | null = null;
    const service = new TeamsService({
      config: () => ({ ok: true as const, config: { url: "https://test.supabase.co", publishableKey: "sb_publishable_test", source: "test" } }),
      fetch: server.fetch, sessions: new SessionStore(path.join(dir, "s.bin"), { available: () => true, encrypt: (t) => Buffer.from(t), decrypt: (d) => d.toString() }), links: new LinkStore(path.join(dir, "l.json")),
      git: gitRunner(() => process.env), emit: () => {}, now: () => server.now,
      oauth: { providers: ["google"], redirectTo: () => redirect, store: { save: (p) => { kept = p; }, take: () => { const p = kept; kept = null; return p; } } },
    });
    try {
      // A code made for another challenge (another sign-in) is refused.
      let lb = await openLoopback({ ports: [0] });
      open.push(lb);
      redirect = lb.redirectTo;
      let url = new URL((await service.startOAuth("google")).url);
      expect(url.searchParams.get("redirect_to")).toBe(lb.redirectTo);
      await get(`${lb.redirectTo}?code=${server.googleCode("eve@example.test", "another-challenge")}`);
      expect((await service.finishOAuth(await lb.result)).status).toBe("signed_out");
      // The browser comes back with this sign-in's own code.
      lb = await openLoopback({ ports: [0] });
      open.push(lb);
      redirect = lb.redirectTo;
      url = new URL((await service.startOAuth("google")).url);
      await get(`${lb.redirectTo}?code=${server.googleCode("ann@example.test", url.searchParams.get("code_challenge")!)}`);
      expect(await service.finishOAuth(await lb.result)).toMatchObject({ status: "signed_in", email: "ann@example.test" });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

