// The start page's guest chat and a screen reader: the thread is not a live region (it would read the answer from the
// start again for every few words that arrive); one status line says that Orqestra is thinking, and then the answer.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { guestChat } from "../site/start.mjs";

function page() {
  const el = (tag) => {
    const e = { tag, children: [], textContent: "", value: "", hidden: false, open: false, attrs: {}, parent: null,
      classList: { add() {}, remove() {} }, setAttribute(k, v) { e.attrs[k] = v; }, removeAttribute(k) { delete e.attrs[k]; },
      append(...c) { for (const x of c) { x.parent = e; e.children.push(x); } }, replaceChildren(...c) { e.children = []; e.textContent = ""; e.append(...c); }, remove() { if (e.parent) e.parent.children = e.parent.children.filter((x) => x !== e); },
      addEventListener() {}, focus() {}, closest() { return null; }, scrollIntoView() {}, showModal() { e.open = true; }, close() { e.open = false; } };
    return e;
  };
  const heard = [];
  let text = "";
  const said = { get textContent() { return text; }, set textContent(v) { text = v; heard.push(v); } };
  const parts = { "[data-thread]": el("ol"), "[data-limit]": el("dialog"), "[data-limit-title]": el("h2"), "[data-limit-text]": el("p"), "[data-said]": said };
  return { heard, el, doc: { querySelector: (q) => parts[q] ?? null, querySelectorAll: () => [], createElement: el } };
}
const client = (reply) => ({ turns: [], needsCheck: false, send: async () => reply });

describe("the start page's chat and a screen reader", () => {
  it("says that Orqestra is thinking, then the whole answer once, also when it appears a few words at a time", async () => {
    for (const calm of [true, false]) {
      const { heard, doc, el } = page();
      const box = el("textarea");
      const send = guestChat(doc, { matchMedia: () => ({ matches: calm }) }, el("form"), box, { siteKey: "k" }, client({ reply: "Orqestra is a team of AI models that works as one, and it plans the work.", last: false }));
      box.value = "What is Orqestra?";
      await send();
      expect(heard).toEqual(["Orqestra is thinking", "Orqestra is a team of AI models that works as one, and it plans the work."]);
    }
  });

  it("goes quiet when the question was not answered (the box that opens says why)", async () => {
    const { heard, doc, el } = page();
    const box = el("textarea");
    const send = guestChat(doc, { matchMedia: () => ({ matches: true }) }, el("form"), box, { siteKey: "k" }, client({ stop: "guest_limit" }));
    box.value = "Hello";
    await send();
    expect(heard).toEqual(["Orqestra is thinking", ""]);
  });

  it("has the status line in the page, and the thread is not live", () => {
    const html = readFileSync(new URL("../site/index.html", import.meta.url), "utf8");
    expect(html).toContain('<ol class="thread" data-thread hidden></ol>');
    expect(html).toContain('<p class="sr-only" data-said role="status"></p>');
    expect(html).not.toMatch(/data-thread[^>]*aria-live/);
  });
});
