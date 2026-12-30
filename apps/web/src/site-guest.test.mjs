import { describe, expect, it } from "vitest";
import { GUEST_URL, STOP_TEXT, answerBlocks, guestChat, guestClient, renderAnswer, tokenSource } from "../site/start.mjs";
import { GUEST_PATH, guestLimits, guestSettings, startsGuest } from "./server/proxy-rules.mjs";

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

describe("guest chat limits and the stuck send button", () => {
  it("lets 20 new guests a day share a network by default, settable, with its own error", async () => {
    expect(guestLimits({})).toEqual({ perMinute: 5, newPerDay: 20 });
    expect(guestLimits({ ORQESTRA_GUEST_NEW_PER_DAY: "50" }).newPerDay).toBe(50);
    expect(guestLimits({ ORQESTRA_GUEST_NEW_PER_DAY: "0" }).newPerDay).toBe(20);
    expect(guestLimits({ ORQESTRA_GUEST_NEW_PER_DAY: "x" }).newPerDay).toBe(20);
    expect(guestLimits({ ORQESTRA_GUEST_NEW_PER_DAY: "99999" }).newPerDay).toBe(1000);
    // The network and minute limits are not "you used your questions": each has its own text, and neither spends the tab.
    for (const error of ["guest_network", "guest_slow_down"]) {
      const s = server([[429, { error }], [200, { guest: GUEST, messages_left: 3 }], [200, { reply: "ok", messages_left: 2 }]]);
      const c = guestClient({ fetch: s.fetch, turnstile: async () => "t", storage: memory() });
      expect(await c.send("hi")).toEqual({ stop: error });
      expect(STOP_TEXT[error][1]).not.toMatch(/used the free questions/);
      expect(await c.send("hi")).toEqual({ reply: "ok", last: false });
    }
    const minute = server([[200, { guest: GUEST, messages_left: 3 }], [429, { error: "guest_slow_down" }]]);
    expect(await guestClient({ fetch: minute.fetch, turnstile: async () => "t", storage: memory() }).send("hi")).toEqual({ stop: "guest_slow_down" });
  });

  it("uses one Turnstile widget: a second guest resets it, a token is used once, and a silent check times out", async () => {
    const calls = [];
    let on = null;
    const src = tokenSource({ load: async () => {}, render: (cb) => { calls.push("render"); on = cb; return "w1"; }, reset: (id) => calls.push(`reset ${id}`), timeoutMs: 50 });
    src.warm();
    await new Promise((r) => setTimeout(r, 0));
    on.token("tok1");
    expect(await src.take()).toBe("tok1");
    const second = src.take();
    await new Promise((r) => setTimeout(r, 0));
    on.token("tok2");
    expect(await second).toBe("tok2");
    expect(calls).toEqual(["render", "reset w1"]);
    // No answer from the widget: the promise fails in time instead of waiting for ever, and the next try starts again.
    await expect(src.take()).rejects.toThrow(/timeout/);
    expect(calls).toEqual(["render", "reset w1", "reset w1"]);
  });

  it("after a stop, closing the box and sending again works, and the text is back in the box", async () => {
    const doc = fakeDocument();
    const replies = [[429, { error: "guest_network" }], [200, { guest: GUEST, messages_left: 3 }], [200, { reply: "Hej", messages_left: 2 }]];
    const s = server(replies);
    const client = guestClient({ fetch: s.fetch, turnstile: async () => "t", storage: memory() });
    const box = doc.el("textarea");
    const send = guestChat(doc, { matchMedia: () => ({ matches: true }) }, doc.el("form"), box, { siteKey: "k" }, client);
    box.value = "Vad är Orqestra?";
    await send();
    expect(doc.dialog.open).toBe(true);
    expect(doc.title.textContent).toBe(STOP_TEXT.guest_network[0]);
    expect(box.value).toBe("Vad är Orqestra?");
    expect(doc.thread.children).toHaveLength(0);
    doc.close.click();
    expect(doc.dialog.open).toBe(false);
    await send();
    const said = (e) => e.textContent + e.children.map(said).join("");
    expect(doc.thread.children.map(said)).toEqual(["Vad är Orqestra?", "Hej"]);
    // A send that throws still frees the button.
    const broken = guestChat(doc, { matchMedia: () => ({ matches: true }) }, doc.el("form"), box, { siteKey: "k" }, { turns: [], needsCheck: false, send: async () => { throw new Error("x"); } });
    box.value = "again"; await broken();
    box.value = "and again"; await broken();
    expect(doc.title.textContent).toBe(STOP_TEXT.guest_busy[0]);
    expect(box.value).toBe("and again");
  });
});

// Just enough of a DOM for the start page's guest chat.
function fakeDocument() {
  const el = (tag) => {
    const listeners = {};
    const e = { tag, children: [], textContent: "", value: "", hidden: false, open: false, attrs: {}, parent: null,
      classList: { add() {}, remove() {} }, setAttribute(k, v) { e.attrs[k] = v; }, removeAttribute(k) { delete e.attrs[k]; },
      append(...c) { for (const x of c) { x.parent = e; e.children.push(x); } }, replaceChildren(...c) { e.children = []; e.textContent = ""; e.append(...c); }, remove() { if (e.parent) e.parent.children = e.parent.children.filter((x) => x !== e); },
      addEventListener(t, f) { (listeners[t] ??= []).push(f); }, click() { for (const f of listeners.click ?? []) f(); }, fire(t) { for (const f of listeners[t] ?? []) f(); },
      focus() {}, closest() { return null }, scrollIntoView() {}, showModal() { e.open = true; }, close() { e.open = false; } };
    return e;
  };
  const doc = { el, thread: el("ol"), dialog: el("dialog"), title: el("h2"), text: el("p"), close: el("button") };
  const map = { "[data-thread]": doc.thread, "[data-limit]": doc.dialog, "[data-limit-title]": doc.title, "[data-limit-text]": doc.text, "[data-limit-close]": doc.close };
  return Object.assign(doc, { querySelector: (q) => map[q] ?? null, querySelectorAll: () => [], createElement: el });
}

describe("the first answer waits only for the model", () => {
  it("starts the guest while the visitor types, and the first message then only chats", async () => {
    const s = server([[200, { guest: GUEST, messages_left: 3 }], [200, { reply: "4", messages_left: 2 }]]);
    const c = guestClient({ fetch: s.fetch, turnstile: async () => "t", storage: memory() });
    c.prepare();
    c.prepare();
    await new Promise((r) => setTimeout(r, 0));
    expect(s.sent.map((r) => r.body.action)).toEqual(["start"]);
    expect(await c.send("2+2?")).toEqual({ reply: "4", last: false });
    expect(s.sent.map((r) => r.body.action)).toEqual(["start", "chat"]);
  });

  it("a start that fails while typing shows nothing and is made again on Enter", async () => {
    const s = server([[503, { error: "guest_busy" }], [200, { guest: GUEST, messages_left: 3 }], [200, { reply: "ok", messages_left: 2 }]]);
    const c = guestClient({ fetch: s.fetch, turnstile: async () => "t", storage: memory() });
    c.prepare();
    await new Promise((r) => setTimeout(r, 0));
    expect(await c.send("hi")).toEqual({ reply: "ok", last: false });
    expect(s.sent.map((r) => r.body.action)).toEqual(["start", "start", "chat"]);
  });

  it("Enter before the start is done waits for it: one guest per tab, however the visitor types and sends", async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const sent = [];
    const fetch = async (url, init) => {
      const body = JSON.parse(init.body);
      sent.push(body.action);
      if (body.action === "start") { await gate; return new Response(JSON.stringify({ guest: GUEST, messages_left: 3 }), { status: 200 }); }
      return new Response(JSON.stringify({ reply: "ok", messages_left: 2 }), { status: 200 });
    };
    let tokens = 0;
    const c = guestClient({ fetch, turnstile: async () => { tokens += 1; return "t"; }, storage: memory() });
    c.prepare();
    const first = c.send("hi");
    c.prepare();
    await new Promise((r) => setTimeout(r, 0));
    release();
    expect(await first).toEqual({ reply: "ok", last: false });
    c.prepare();
    expect(await c.send("again")).toEqual({ reply: "ok", last: false });
    expect(sent).toEqual(["start", "chat", "chat"]);
    expect(tokens).toBe(1);
  });

  it("the page fetches a Turnstile token on load but starts no guest until the visitor types", async () => {
    const doc = fakeDocument();
    const s = server([[200, { guest: GUEST, messages_left: 3 }]]);
    let warmed = 0;
    const turnstile = Object.assign(async () => "t", { warm: () => { warmed += 1; } });
    const client = guestClient({ fetch: s.fetch, turnstile, storage: memory() });
    const box = doc.el("textarea");
    guestChat(doc, { matchMedia: () => ({ matches: true }) }, doc.el("form"), box, { siteKey: "k" }, client);
    expect(warmed).toBe(1);
    expect(s.sent).toEqual([]);
    box.value = "H";
    box.fire("input");
    await new Promise((r) => setTimeout(r, 0));
    expect(s.sent.map((r) => r.body.action)).toEqual(["start"]);
  });

  it("keeps a token that came before it was asked for, and drops one that expired", async () => {
    let on = null;
    const calls = [];
    const src = tokenSource({ load: async () => {}, render: (cb) => { calls.push("render"); on = cb; return "w"; }, reset: () => calls.push("reset"), timeoutMs: 50 });
    src.warm();
    await new Promise((r) => setTimeout(r, 0));
    on.token("old");
    on.expired();
    on.token("refreshed");
    expect(await src.take()).toBe("refreshed");
    expect(calls).toEqual(["render"]);
  });
});

// Philip, 30 December 2026: "Build a snake game" got "### HTML" and "```html" as plain text on orqestra.se.
describe("a guest answer is drawn, not shown as Markdown", () => {
  const reply = "Here is the plan:\n\n### HTML\n```html\n<!DOCTYPE html>\n<p>hi</p>\n```\n- **Score** counts apples\n- Arrow keys steer\n\n1. Open\n2. Play";
  it("splits headings, code, lists and paragraphs", () => {
    expect(answerBlocks(reply)).toEqual([
      { kind: "p", text: "Here is the plan:" },
      { kind: "h", text: "HTML" },
      { kind: "code", text: "<!DOCTYPE html>\n<p>hi</p>" },
      { kind: "list", ordered: false, items: ["**Score** counts apples", "Arrow keys steer"] },
      { kind: "list", ordered: true, items: ["Open", "Play"] },
    ]);
  });
  it("shows a code block that is still arriving as code", () => {
    expect(answerBlocks("Look:\n```js\nlet a = 1;")).toEqual([{ kind: "p", text: "Look:" }, { kind: "code", text: "let a = 1;" }]);
  });
  it("draws with elements and text only: no Markdown marks and no HTML from the model", () => {
    const doc = fakeDocument();
    const li = doc.el("li");
    renderAnswer(doc, li, reply);
    expect(li.children.map((c) => c.tag)).toEqual(["p", "strong", "pre", "ul", "ol"]);
    const flat = (e) => e.textContent + e.children.map(flat).join("");
    const all = flat(li);
    expect(all).not.toMatch(/###|```|\*\*/);
    expect(li.children[2].children[0].textContent).toBe("<!DOCTYPE html>\n<p>hi</p>");
    expect(li.children[3].children[0].children.map((c) => c.tag)).toEqual(["strong", "span"]);
  });
});
