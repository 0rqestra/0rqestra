// Sign-in with Google (oauth.ts): PKCE, the address after Google, and the account service's two steps, against the
// Supabase stand-in. No network, no Google.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { FakeSupabase } from "./fake-supabase.fixture";
import { gitRunner } from "./git-checkout";
import { LinkStore, SessionStore, type SecretBox } from "./local-store";
import { appRedirect, authorizeUrl, challengeOf, newVerifier, OAUTH_TTL_MS, oauthReturn, withoutOAuth, type OAuthWiring, type PendingOAuth } from "./oauth";
import { TeamsService } from "./teams-service";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-oauth-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
const SERVER = "https://test.supabase.co";
const box: SecretBox = { available: () => true, encrypt: (t) => Buffer.from(t), decrypt: (d) => d.toString() };

function setup(server: FakeSupabase, withOAuth = true) {
  let kept: PendingOAuth | null = null;
  const oauth: OAuthWiring = { providers: ["google"], redirectTo: () => "https://app.orqestra.se/app/", store: { save: (p) => { kept = p; }, take: () => { const p = kept; kept = null; return p; } } };
  const dir = path.join(tmp, crypto.randomUUID());
  const service = new TeamsService({
    config: () => ({ ok: true as const, config: { url: SERVER, publishableKey: "sb_publishable_test", source: "test" } }),
    fetch: server.fetch, sessions: new SessionStore(path.join(dir, "s.bin"), box), links: new LinkStore(path.join(dir, "l.json")),
    git: gitRunner(() => process.env), emit: () => {}, now: () => server.now, ...(withOAuth ? { oauth } : {}),
  });
  return { service, pending: () => kept };
}

describe("Continue with Google", () => {
  it("builds a PKCE request to Supabase that names only the app's own address", async () => {
    const v = newVerifier();
    expect(v).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await challengeOf(v)).toBe(crypto.createHash("sha256").update(v).digest("base64url"));
    const url = new URL(authorizeUrl(`${SERVER}/`, "google", "https://app.orqestra.se/app/", "abc"));
    expect(url.origin + url.pathname).toBe(`${SERVER}/auth/v1/authorize`);
    expect(Object.fromEntries(url.searchParams)).toEqual({ provider: "google", redirect_to: "https://app.orqestra.se/app/", code_challenge: "abc", code_challenge_method: "s256" });
    expect(appRedirect("https://app.orqestra.se")).toBe("https://app.orqestra.se/app/");
    expect(() => appRedirect("http://evil.example")).toThrow(/https/);
  });

  it("reads and removes what Google added to the address", () => {
    expect(oauthReturn("https://app.orqestra.se/app/?code=0123456789abcdef")).toEqual({ code: "0123456789abcdef" });
    expect(oauthReturn("https://app.orqestra.se/app/?error=access_denied&error_description=User+cancelled")).toEqual({ error: "User cancelled" });
    expect(oauthReturn("https://app.orqestra.se/app/?code=<script>")).toBeNull();
    expect(oauthReturn("https://app.orqestra.se/app/")).toBeNull();
    expect(withoutOAuth("https://app.orqestra.se/app/?code=0123456789abcdef&x=1")).toBe("https://app.orqestra.se/app/?x=1");
    expect(withoutOAuth("https://app.orqestra.se/app/#error=access_denied")).toBe("https://app.orqestra.se/app/");
  });

  it("signs in a new account without an email code, which then chooses a username", async () => {
    const server = new FakeSupabase();
    const { service, pending } = setup(server);
    expect(service.view().signInWith).toEqual(["google"]);
    const { url } = await service.startOAuth("google");
    const challenge = new URL(url).searchParams.get("code_challenge")!;
    expect(pending()?.verifier).toBeTruthy();
    const code = server.googleCode("new@example.test", challenge);
    const view = await service.finishOAuth({ code });
    expect(view).toMatchObject({ status: "signed_in", email: "new@example.test", needsUsername: true, oauthProblem: null });
    expect(pending()).toBeNull();
  });

  it("is the same account for an existing user with the same confirmed address", async () => {
    const server = new FakeSupabase();
    const first = setup(server, false).service;
    await first.sendCode("ann@example.test", { mode: "register", username: "ann" });
    const before = await first.verifyCode("123456");
    const { service } = setup(server);
    const { url } = await service.startOAuth("google");
    const view = await service.finishOAuth({ code: server.googleCode("ann@example.test", new URL(url).searchParams.get("code_challenge")!) });
    expect(view.userId).toBe(before.userId);
  });

  it("refuses a code it did not start, a stale one, a wrong verifier and a cancelled sign-in", async () => {
    const server = new FakeSupabase();
    const a = setup(server);
    // A code from someone else's sign-in (a link): this window started nothing.
    let v = await a.service.finishOAuth({ code: server.googleCode("eve@example.test", "x") });
    expect(v).toMatchObject({ status: "signed_out", oauthProblem: expect.stringMatching(/not started in this window/) });
    // Started here, but the code belongs to another challenge.
    await a.service.startOAuth("google");
    v = await a.service.finishOAuth({ code: server.googleCode("eve@example.test", "other") });
    expect(v).toMatchObject({ status: "signed_out", oauthProblem: expect.stringMatching(/did not finish/) });
    // Too late.
    const { url } = await a.service.startOAuth("google");
    server.now += OAUTH_TTL_MS + 1;
    v = await a.service.finishOAuth({ code: server.googleCode("eve@example.test", new URL(url).searchParams.get("code_challenge")!) });
    expect(v.status).toBe("signed_out");
    await a.service.startOAuth("google");
    v = await a.service.finishOAuth({ error: "access_denied" });
    expect(v.oauthProblem).toMatch(/cancelled/);
  });

  it("is not offered where it is not set up", async () => {
    const { service } = setup(new FakeSupabase(), false);
    expect(service.view().signInWith).toEqual([]);
    await expect(service.startOAuth("google")).rejects.toThrow(/not available/);
    const on = setup(new FakeSupabase()).service;
    await expect(on.startOAuth("github")).rejects.toThrow(/not available/);
  });
});
