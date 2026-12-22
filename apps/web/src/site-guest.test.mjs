import { describe, expect, it } from "vitest";
import { GUEST_URL, STOP_TEXT, guestClient } from "../site/start.mjs";
import { GUEST_PATH, guestSettings, startsGuest } from "./server/proxy-rules.mjs";

const GUEST = "6f1c2a4e-1b2c-4d3e-8f40-123456789abc";
function memory() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), m };
}
function server(replies) {
  const sent = [];
  const fetch = async (url, init) => {
    sent.push({ url, body: JSON.parse(init.body), headers: init.headers });
    const [status, body] = replies.shift() ?? [503, { error: "guest_busy" }];
    return new Response(JSON.stringify(body), { status });
  };
  return { fetch, sent };
}

describe("guest chat on the start page", () => {
  it("starts a guest after Turnstile, then sends the conversation", async () => {
    const s = server([[200, { guest: GUEST, messages_left: 3 }], [200, { reply: "4", messages_left: 2 }], [200, { reply: "6", messages_left: 1 }]]);
    const c = guestClient({ fetch: s.fetch, turnstile: async () => "token", storage: memory(), publishableKey: "sb_publishable_x" });
    expect(await c.send("2+2?")).toEqual({ reply: "4", last: false });
    expect(await c.send("3+3?")).toEqual({ reply: "6", last: false });
    expect(s.sent.map((r) => r.url)).toEqual([GUEST_URL, GUEST_URL, GUEST_URL]);
    expect(s.sent[0].body).toEqual({ action: "start", turnstile: "token" });
    expect(s.sent[2].body).toEqual({ action: "chat", guest: GUEST, messages: [
      { role: "user", content: "2+2?" }, { role: "assistant", content: "4" }, { role: "user", content: "3+3?" }] });
    expect(s.sent[1].headers.apikey).toBe("sb_publishable_x");
  });

  it("stops after the last free answer without asking the server again", async () => {
    const s = server([[200, { guest: GUEST, messages_left: 3 }], [200, { reply: "ok", messages_left: 0 }]]);
    const c = guestClient({ fetch: s.fetch, turnstile: async () => "token", storage: memory() });
    expect(await c.send("hi")).toEqual({ reply: "ok", last: true });
    expect(await c.send("more")).toEqual({ stop: "guest_limit" });
    expect(s.sent).toHaveLength(2);
  });

  it("turns every refusal into the log-in box, and never calls without Turnstile", async () => {
    const noCheck = server([]);
    expect(await guestClient({ fetch: noCheck.fetch, turnstile: async () => { throw new Error("x"); }, storage: memory() }).send("hi")).toEqual({ stop: "guest_check_failed" });
    expect(noCheck.sent).toEqual([]);
    for (const [status, error, stop] of [[429, "guest_limit", "guest_limit"], [503, "guest_busy", "guest_busy"], [503, "guest_closed", "guest_closed"], [404, "guest_off", "guest_busy"]]) {
      const s = server([[200, { guest: GUEST, messages_left: 3 }], [status, { error }]]);
      expect(await guestClient({ fetch: s.fetch, turnstile: async () => "t", storage: memory() }).send("hi")).toEqual({ stop });
      expect(STOP_TEXT[stop]).toBeDefined();
    }
    const offline = guestClient({ fetch: async () => { throw new Error("offline"); }, turnstile: async () => "t", storage: memory() });
    expect(await offline.send("hi")).toEqual({ stop: "guest_busy" });
  });

  it("keeps the conversation in the tab only, and picks it up after a reload", async () => {
    const storage = memory();
    const s = server([[200, { guest: GUEST, messages_left: 3 }], [200, { reply: "hello", messages_left: 2 }], [200, { reply: "again", messages_left: 1 }]]);
    await guestClient({ fetch: s.fetch, turnstile: async () => "t", storage }).send("hi");
    const again = guestClient({ fetch: s.fetch, turnstile: async () => { throw new Error("no second guest"); }, storage });
    expect(again.turns).toHaveLength(2);
    expect(await again.send("and?")).toEqual({ reply: "again", last: false });
    expect([...storage.m.keys()]).toEqual(["orqestra-guest"]);
  });

  it("is switched on by the server only with a site key, and the server counts new guests", () => {
    expect(guestSettings({})).toBeNull();
    expect(guestSettings({ ORQESTRA_GUEST_CHAT: "1" })).toBeNull();
    expect(guestSettings({ ORQESTRA_TURNSTILE_SITE_KEY: "0x4AAAAAAAsynthetic" })).toBeNull();
    expect(guestSettings({ ORQESTRA_GUEST_CHAT: "1", ORQESTRA_TURNSTILE_SITE_KEY: "0x4AAAAAAAsynthetic" })).toEqual({ siteKey: "0x4AAAAAAAsynthetic" });
    expect(GUEST_PATH.test("/functions/v1/guest-chat")).toBe(true);
    expect(GUEST_PATH.test("/functions/v1/guest-chatter")).toBe(false);
    expect(startsGuest(Buffer.from('{"action":"start","turnstile":"t"}'))).toBe(true);
    expect(startsGuest(Buffer.from('{"action":"chat"}'))).toBe(false);
    expect(startsGuest(Buffer.from("not json"))).toBe(false);
  });
});
