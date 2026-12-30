// The website's start page (apps/web/site/start.mjs): a message typed before signing in reaches the app's message box,
// and never a URL, a cookie or a request.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { adoptDraft, takeDraft } from "../../desktop/src/ui/start-draft.mjs";
import { DRAFT_MARK as SITE_MARK, TOUCH_ONLY, packDraft, startPage, treeToggle } from "../site/start.mjs";
import { DRAFT_MARK as APP_MARK } from "../../desktop/src/ui/start-draft.mjs";

const memory = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };

function fakePage({ touch = false } = {}) {
  const on = {};
  const box = { value: "", focus() {}, addEventListener: (t, f) => { on[`box:${t}`] = f; } };
  const form = { getAttribute: () => "/app/", querySelector: () => box, addEventListener: (t, f) => { on[`form:${t}`] = f; } };
  const example = { textContent: " Build a website for my padel club ", addEventListener: (t, f) => { on[`ex:${t}`] = f; } };
  const doc = { querySelector: () => form, querySelectorAll: () => [example] };
  const went = [];
  const win = { name: "", location: { assign: (u) => went.push(u) }, matchMedia: (q) => ({ matches: touch && q === TOUCH_ONLY }) };
  startPage(doc, win);
  return { on, box, win, went };
}

describe("the start page", () => {
  it("hands the message to the app in the app's own format", () => {
    expect(SITE_MARK).toBe(APP_MARK);
    const win = { name: packDraft("Plan a launch\r\nfor my app", 5) };
    const s = memory();
    adoptDraft(win, s, 10);
    expect(takeDraft(s, 10)).toBe("Plan a launch\nfor my app");
  });

  it("opens the app without the message in the address, on Send and on Enter", () => {
    const p = fakePage();
    p.on["ex:click"]();
    expect(p.box.value).toBe("Build a website for my padel club");
    p.on["form:submit"]({ preventDefault() {} });
    expect(p.went).toEqual(["/app/"]);
    expect(JSON.parse(p.win.name).text).toBe("Build a website for my padel club");
    let prevented = false;
    p.on["box:keydown"]({ key: "Enter", shiftKey: false, isComposing: false, preventDefault: () => { prevented = true; } });
    expect(prevented).toBe(true);
    expect(p.went).toEqual(["/app/", "/app/"]);
    p.on["box:keydown"]({ key: "Enter", shiftKey: true, preventDefault: () => { throw new Error("Shift+Enter is a new line"); } });
  });

  it("starts a new line with a phone's return key, as the app does, and sends with Ctrl or Cmd+Enter", () => {
    // The same query as the app's message box (apps/desktop/src/ui/shortcuts.mjs: TOUCH_ONLY).
    expect(TOUCH_ONLY).toBe("(hover: none) and (pointer: coarse)");
    const p = fakePage({ touch: true });
    p.box.value = "Build a website";
    p.on["box:keydown"]({ key: "Enter", shiftKey: false, isComposing: false, preventDefault: () => { throw new Error("Return is a new line on a phone"); } });
    expect(p.went).toEqual([]);
    let prevented = false;
    p.on["box:keydown"]({ key: "Enter", shiftKey: false, metaKey: true, isComposing: false, preventDefault: () => { prevented = true; } });
    expect(prevented).toBe(true);
    expect(p.went).toEqual(["/app/"]);
  });

  it("never sends while an input method is still finishing a word", () => {
    const p = fakePage();
    p.box.value = "こんにちは";
    p.on["box:keydown"]({ key: "Enter", shiftKey: false, isComposing: true, preventDefault: () => { throw new Error("composing"); } });
    expect(p.went).toEqual([]);
  });

  it("has no field that a form without scripts would put in the address", () => {
    const html = fs.readFileSync(path.join(__dirname, "..", "site", "index.html"), "utf8");
    const form = /<form[^>]*data-start[\s\S]*?<\/form>/.exec(html)?.[0] ?? "";
    expect(form).toContain("<textarea");
    expect(form).not.toMatch(/\sname=/);
    // The landing and pricing parts stay.
    for (const id of ["how", "features", "desktop", "pricing"]) expect(html).toContain(`id="${id}"`);
  });

  // Philip, 30 December 2026: the side menu said only "Orqestra"; the mascot tile (logo.png, PR 608) stands beside it.
  it("shows the current logo beside the name in the side menu", () => {
    const html = fs.readFileSync(path.join(__dirname, "..", "site", "index.html"), "utf8");
    expect(/<div class="nav-brand">[\s\S]*?<\/div>/.exec(html)?.[0]).toContain('<img src="logo.png"');
  });

  // Philip, 30 December 2026: on a phone the tree never showed (site.css hides it under 1024 px). The Team button shows it
  // in the chat's place, and Chat brings the chat back.
  it("shows the tree in the chat's place with the Team button on a narrow screen", () => {
    const classes = new Set();
    const attrs = {};
    let click;
    const button = { hidden: true, textContent: "Team", setAttribute: (k, v) => { attrs[k] = v; }, addEventListener: (t, f) => { click = f; } };
    const view = { classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), contains: (c) => classes.has(c) } };
    const doc = { querySelector: (q) => ({ "[data-tree-toggle]": button, ".chat-view": view, "[data-tree]": {} })[q] ?? null };
    expect(treeToggle(doc)).toBeTypeOf("function");
    expect(button.hidden).toBe(false);
    click();
    expect([classes.has("show-tree"), button.textContent, attrs["aria-pressed"]]).toEqual([true, "Chat", "true"]);
    click();
    expect([classes.has("show-tree"), button.textContent, attrs["aria-pressed"]]).toEqual([false, "Team", "false"]);
    expect(treeToggle({ querySelector: (q) => (q === "[data-tree]" ? null : button) })).toBeNull();
    const css = fs.readFileSync(path.join(__dirname, "..", "site", "site.css"), "utf8");
    expect(css).toContain(".chat-view.show-tree .tree-panel{display:flex!important");
  });

  it("puts the production website on the app origin before a draft is typed, keeping the beta gate scoped", () => {
    const domain = fs.readFileSync(path.join(__dirname, "..", "deploy", "domain.sh"), "utf8");
    expect(domain).toContain("redir https://app.$domain/start{uri} 302");
    expect(domain).toContain("redir / /start/ 302");
    const publicPaths = domain.split("\n").find(l => l.includes("@guarded not path"));
    expect(publicPaths).toBe("\t@guarded not path /supabase/* /start /start/ /start/config.js /start/start.mjs /start/pricing.mjs /start/site.css /start/favicon.png /start/logo.png");
    expect(domain).toContain("basicauth @guarded");
    const html = fs.readFileSync(path.join(__dirname, "..", "site", "index.html"), "utf8");
    expect(html).toContain('src="/start/config.js"');
  });
});
