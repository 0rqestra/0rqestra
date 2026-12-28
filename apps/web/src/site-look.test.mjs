// The start page is the app's chat for a visitor (apps/web/site): the app's greeting, ideas, conductor and message box,
// and the chat named after its first message, as the app names it.
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { greeting, guestChat } from "../site/start.mjs";
import { greeting as appGreeting } from "../../desktop/src/ui/live-chat.mjs";
import { START_IDEAS } from "../../desktop/src/ui/onboarding.mjs";

const read = (...p) => fs.readFileSync(path.join(__dirname, ...p), "utf8").replace(/\r\n/g, "\n");
const html = read("..", "site", "index.html");
const css = read("..", "site", "site.css").split("\n");

describe("the start page looks like the app's new chat", () => {
  it("greets as the app greets a person without a name", () => {
    for (const hour of [3, 9, 14, 20]) expect(greeting(hour)).toBe(appGreeting("", hour));
  });

  it("offers the app's three ideas, each putting the app's whole request in the box", () => {
    const ideas = [...html.matchAll(/<button type="button" data-example="([^"]+)">.*?<\/svg>([^<]+)<\/button>/g)].map((m) => [m[2], m[1]]);
    expect(ideas).toEqual(START_IDEAS.map((i) => [i.label, i.text]));
  });

  it("has the app's side menu: New chat, New project, the pages, and the guest's profile button", () => {
    const menu = html.slice(html.indexOf('<nav class="side-nav"'), html.indexOf("</nav>", html.indexOf('<nav class="side-nav"')));
    expect([...menu.matchAll(/<span>([^<]+)<\/span><\/a>/g)].map((m) => m[1])).toEqual(["New chat", "New project", "How it works", "Features", "Pricing", "Download"]);
    expect(html).toContain('<a class="profile-button" href="/app/">');
  });

  it("copies the conductor's rules from the app as they are", () => {
    const app = new Set(read("..", "..", "desktop", "src", "ui", "livechat.css").split("\n"));
    const copied = css.filter((l) => /^(\.conductor-figure|@keyframes cf-|@media \(max-height)/.test(l) || /^ {2}\.conductor-figure/.test(l));
    expect(copied.length).toBeGreaterThan(12);
    for (const line of copied) expect(app.has(line), line).toBe(true);
  });
});

describe("the guest chat is named as the app names a chat", () => {
  afterEach(() => vi.useRealTimers());

  const page = () => {
    const el = () => ({ children: [], parent: null, textContent: "", value: "", placeholder: "", hidden: false, open: false, classList: { add() {}, remove() {} }, setAttribute() {}, removeAttribute() {},
      append(...c) { for (const x of c) { x.parent = this; this.children.push(x); } }, remove() { if (this.parent) this.parent.children = this.parent.children.filter((x) => x !== this); },
      addEventListener() {}, focus() {}, closest() { return null; }, scrollIntoView() {}, showModal() { this.open = true; }, close() {} });
    const parts = { "[data-thread]": el(), "[data-limit]": el(), "[data-limit-title]": el(), "[data-limit-text]": el(), "[data-title]": el(), "[data-recent]": el(), "[data-recent-title]": el() };
    parts["[data-title]"].textContent = "New chat";
    parts["[data-recent]"].hidden = true;
    const named = () => [parts["[data-title]"].textContent, parts["[data-recent-title]"].textContent, parts["[data-recent]"].hidden];
    return { doc: { querySelector: (q) => parts[q] ?? null, querySelectorAll: () => [], createElement: el }, el, named };
  };
  const calm = { matchMedia: () => ({ matches: true }) };

  it("after its first message, in the title row and under Recent, and the box asks for a reply", async () => {
    const { doc, el, named } = page();
    const box = el();
    const send = guestChat(doc, calm, el(), box, { siteKey: "k" }, { turns: [], needsCheck: false, send: async () => ({ reply: "Hej", last: false }) });
    box.value = "Vad är Orqestra?";
    await send();
    box.value = "Och sen?";
    await send();
    expect(named()).toEqual(["Vad är Orqestra?", "Vad är Orqestra?", false]);
    expect(box.placeholder).toBe("Reply…");
  });

  it("is a new chat again when its first message was refused, with the message back in the box", async () => {
    const { doc, el, named } = page();
    const box = el();
    const send = guestChat(doc, calm, el(), box, { siteKey: "k" }, { turns: [], needsCheck: false, send: async () => ({ stop: "guest_limit" }) });
    box.value = "Vad är Orqestra?";
    await send();
    expect(named()).toEqual(["New chat", "", true]);
    expect([box.value, box.placeholder]).toEqual(["Vad är Orqestra?", "Describe what you want to build…"]);
  });

  it("keeps the name of a chat that was already going when the page opened", () => {
    const { doc, el, named } = page();
    guestChat(doc, calm, el(), el(), { siteKey: "k" }, { turns: [{ role: "user", content: "Hej" }, { role: "assistant", content: "Hej!" }], needsCheck: false, send: async () => ({}) });
    expect(named()).toEqual(["Hej", "Hej", false]);
  });
});
