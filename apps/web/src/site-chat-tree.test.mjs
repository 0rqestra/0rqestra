// The start page is the app's chat for a visitor (apps/web/site): the team tree beside it must be the app's own tree,
// with the same layout, lines and rules, and only what really happens in the guest chat moves it.
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TREE_LOGOS, TREE_MODELS, guestChat, guestClient, treeCamera, treeLayout, treeView } from "../site/start.mjs";
import { AI_LOGOS } from "../../desktop/src/ui/ai-logos.mjs";
import { treeLayout as appLayout } from "../../desktop/src/ui/project-tree.mjs";
import { GUEST_MODEL_BOX, GUEST_MODELS } from "../../../supabase/functions/guest-chat/core.ts";

const read = (...p) => fs.readFileSync(path.join(__dirname, ...p), "utf8").replace(/\r\n/g, "\n");
const siteCss = read("..", "site", "site.css").split("\n");

describe("the tree beside the start page's chat", () => {
  it("is one image for a screen reader, with the zoom buttons beside the image and not inside it", () => {
    const start = read("..", "site", "start.mjs");
    const built = start.slice(start.indexOf("export function chatTree("), start.indexOf("const boxes = {};"));
    expect(built).toContain('world.setAttribute("role", "img");');
    expect(built).toContain('world.setAttribute("aria-label", "Your team: you, Orqestra and nine AI models.');
    expect(built).not.toContain('stage.setAttribute("role"');
    // The zoom buttons are added to the stage, next to the world, never into it.
    expect(start).toContain("stage.append(world, zoom);");
    expect(start).not.toMatch(/world\.append\([^)]*zoom/);
  });

  it("has its place in the page from the first paint, so the chat does not jump aside when the tree is drawn", () => {
    // Measured in Chromium before: once start.mjs had drawn the tree, the chat box moved from the middle of the page to
    // the left column, in 4 to 8 of 8 loads at 1024 to 1920 px wide (a layout shift of up to 0.16).
    const html = read("..", "site", "index.html");
    expect(html).toContain('<section class="chat-view start with-tree"');
    const panel = html.match(/<aside class="tree-panel"[^>]*>/)?.[0] ?? "";
    expect(panel).toContain("data-tree");
    expect(panel).not.toMatch(/\shidden[\s>]/);
    // Without scripts nothing draws the tree: the empty panel goes, and the chat has the whole width.
    expect(siteCss.join("\n")).toMatch(/@media \(scripting:none\)\{\n\s*\.tree-panel\{display:none\}\n\s*\.chat-view\.with-tree \.chat-col\{flex:1;border-right:0\}/);
  });

  it("has the app's five AI boxes and four below, and only the models chosen for guests can answer a guest", () => {
    expect(TREE_MODELS.map((m) => m.name)).toEqual(["Claude", "OpenAI", "Gemini", "DeepSeek", "Kimi", "Mistral", "Grok", "Llama", "GLM"]);
    expect(TREE_MODELS.filter((m) => m.free).map((m) => m.id).sort()).toEqual(GUEST_MODELS.map((id) => GUEST_MODEL_BOX[id]).sort());
  });

  it("uses the app's own logos", () => {
    const app = { claude: "claude", openai: "openai", gemini: "gemini", deepseek: "deepseek", kimi: "kimi", mistral: "mistral", grok: "grok", llama: "meta", glm: "zai" };
    for (const m of TREE_MODELS) expect(TREE_LOGOS[m.id]).toEqual([AI_LOGOS[app[m.id]].mono, AI_LOGOS[app[m.id]].url]);
  });

  it("lays the tree out exactly as the app does, in a narrow panel and a wide one", () => {
    // All nine are shown as connected AIs are in the app: none is dimmed for a guest.
    const tree = { people: [{ id: "you" }], families: TREE_MODELS.map((m) => ({ id: m.id, connected: true })), allFamilies: TREE_MODELS.map((m) => m.id), firstRow: 5, work: [], products: [] };
    for (const compact of [true, false]) {
      const site = treeLayout({ compact });
      const app = appLayout(tree, { compact });
      const appId = (id) => (id.startsWith("fam:") ? id : id === "you" ? "you" : id);
      expect(Object.fromEntries(Object.entries(site.pos).map(([id, p]) => [appId(id), p]))).toEqual(app.pos);
      expect(site.edges.map((e) => [e.from, e.to, e.kind, e.d])).toEqual(app.edges.map((e) => [e.from, e.to, e.kind, e.d]));
      expect(site.bounds).toEqual(app.bounds);
      expect(site.edges.slice(1).every((e) => e.kind === "rail")).toBe(true);
    }
  });

  it("fits the panel as the app's camera does (measured in the app: a 707 × 834 panel shows the tree at 99 %)", () => {
    const cam = treeCamera(707, 834, treeLayout({ compact: true }).bounds);
    expect(cam.z).toBeCloseTo(0.992816, 5);
    expect(cam.x).toBeCloseTo(-361.328, 2);
    expect(cam.y).toBeCloseTo(2.07184, 4);
    // Never more than a little larger than life, never smaller than a quarter.
    expect(treeCamera(4000, 3000, treeLayout().bounds).z).toBe(1.15);
    expect(treeCamera(100, 100, treeLayout().bounds).z).toBe(0.25);
  });

  it("shows a question as the app shows a chat with Orqestra: thinking, a gold light from you, then the answer", () => {
    expect(treeView()).toEqual({ orq: { line: "Ready", thinking: false, busy: false, waiting: false }, asked: false, used: null, lights: [] });
    const asked = treeView({ phase: "asked" });
    expect([asked.orq.line, asked.orq.thinking, asked.orq.busy]).toEqual(["Thinking", true, true]);
    expect(asked.lights).toEqual([["you", "orq", "g", "stream"]]);
    expect(treeView({ phase: "slow" }).orq.line).toBe("Still thinking");
    // The free model that answered works in violet, as a model at work does in the app.
    const answering = treeView({ phase: "answering", model: "glm" });
    expect([answering.orq.line, answering.used]).toEqual(["Answering", "glm"]);
    expect(answering.lights).toEqual([["you", "orq", "g", "stream"], ["orq", "fam:glm", "v", "stream"]]);
    expect(treeView({ phase: "idle", model: "glm" })).toEqual(treeView());
  });

  it("never lights a box the server did not name, or one a guest cannot use", () => {
    for (const model of [null, "claude", "grok", "gpt", "<b>x</b>"]) {
      const v = treeView({ phase: "answering", model });
      expect([v.used, v.lights]).toEqual([null, [["you", "orq", "g", "stream"]]]);
    }
  });

  it("waits for the visitor in gold when the free questions are used up, as Orqestra waits for an answer in the app", () => {
    const v = treeView({ phase: "stopped" });
    expect([v.orq.line, v.orq.waiting, v.orq.busy, v.asked]).toEqual(["Waiting for you", true, false, true]);
    expect(v.lights).toEqual([["you", "orq", "g", "ask"]]);
  });

});

describe("the start page's styles are the app's", () => {
  // Each rule of the tree and the logos on the website is a line of the app's own stylesheet.
  const app = new Set(["tree.css", "add-ai.css"].flatMap((f) => read("..", "..", "desktop", "src", "ui", f).split("\n")));
  it("copies the tree's rules from the app as they are", () => {
    const copied = siteCss.filter((l) => /^(\.pt-|\.project-tree|\.is-compact \.pt-|@keyframes pt-|\.ai-logo)/.test(l) || /^ {2}(position:relative;flex:1;min-height:420px|animation:pt-in)/.test(l));
    expect(copied.length).toBeGreaterThan(60);
    for (const line of copied) expect(app.has(line), line).toBe(true);
  });

  it("keeps the app's reduced-motion rules for the tree", () => {
    const tree = read("..", "..", "desktop", "src", "ui", "tree.css").split("\n");
    const at = tree.indexOf("@media (prefers-reduced-motion:reduce){");
    const block = tree.slice(at, at + 6).join("\n");
    expect(siteCss.join("\n")).toContain(block);
  });
});

describe("the guest chat moves the tree", () => {
  afterEach(() => vi.useRealTimers());

  const page = () => {
    const el = () => ({ children: [], textContent: "", value: "", hidden: false, open: false, style: { setProperty() {} }, classList: { add() {}, remove() {} }, setAttribute() {}, removeAttribute() {},
      append(...c) { this.children.push(...c); }, remove() {}, addEventListener() {}, focus() {}, closest() { return null; }, scrollIntoView() {}, showModal() { this.open = true; }, close() {} });
    const parts = { "[data-thread]": el(), "[data-limit]": el(), "[data-limit-title]": el(), "[data-limit-text]": el(), "[data-title]": el(), "[data-recent]": el(), "[data-recent-title]": el() };
    parts["[data-recent]"].hidden = true;
    return { doc: { querySelector: (q) => parts[q] ?? null, querySelectorAll: () => [], createElement: el }, el, parts };
  };
  const tree = () => { const shown = []; return { shown, show: (v) => shown.push(v), phases: () => shown.map((v) => v.orq.line) }; };
  const calm = { matchMedia: () => ({ matches: true }) };

  it("question, thinking, the answer from Mistral, then ready again; the chat is named after the question", async () => {
    vi.useFakeTimers();
    const { doc, el, parts } = page();
    const t = tree();
    const client = { turns: [], needsCheck: false, send: async () => ({ reply: "Hej", last: false, model: "mistral" }) };
    const box = el();
    const send = guestChat(doc, calm, el(), box, { siteKey: "k" }, client, t);
    box.value = "Vad är Orqestra?";
    await send();
    expect(t.phases()).toEqual(["Thinking", "Answering"]);
    expect(t.shown.at(-1).used).toBe("mistral");
    vi.advanceTimersByTime(1500);
    expect(t.phases().at(-1)).toBe("Ready");
    expect([parts["[data-title]"].textContent, parts["[data-recent-title]"].textContent, parts["[data-recent]"].hidden]).toEqual(["Vad är Orqestra?", "Vad är Orqestra?", false]);
    // Under the answer: which free model gave it.
    const answer = parts["[data-thread]"].children[1];
    expect(answer.children.at(-1).className).toBe("who");
    expect(answer.children.at(-1).children[1].textContent).toBe("Mistral · Free");
  });

  it("the last free answer, and a refusal, leave the tree waiting for the visitor to log in", async () => {
    vi.useFakeTimers();
    const { doc, el } = page();
    const last = tree();
    const box = el();
    box.value = "hi";
    await guestChat(doc, calm, el(), box, { siteKey: "k" }, { turns: [], needsCheck: false, send: async () => ({ reply: "ok", last: true }) }, last)();
    vi.advanceTimersByTime(1500);
    expect(last.phases()).toEqual(["Thinking", "Answering", "Waiting for you"]);
    const refused = tree();
    box.value = "more";
    await guestChat(doc, calm, el(), box, { siteKey: "k" }, { turns: [], needsCheck: false, send: async () => ({ stop: "guest_limit" }) }, refused)();
    expect(refused.phases()).toEqual(["Thinking", "Waiting for you"]);
  });

  it("the guest client passes on which free model answered, and nothing else", async () => {
    const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };
    for (const [model, expected] of [["llama", { model: "llama" }], ["claude", {}], [undefined, {}], [{ x: 1 }, {}]]) {
      const replies = [{ guest: "6f1c2a4e-1b2c-4d3e-8f40-123456789abc", messages_left: 3 }, { reply: "4", messages_left: 2, model }];
      const fetch = async () => new Response(JSON.stringify(replies.shift()), { status: 200 });
      const c = guestClient({ fetch, turnstile: async () => "t", storage: memory() });
      expect(await c.send("2+2?")).toStrictEqual({ reply: "4", last: false, ...expected });
    }
  });
});
