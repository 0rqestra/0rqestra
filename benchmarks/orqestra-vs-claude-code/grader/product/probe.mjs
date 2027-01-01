// The functional probe: opens a started product in headless Chromium (Playwright) and records what a person would see
// in the first seconds. Console and page errors, whether the page or its canvas is blank, whether input changes the
// picture (Enter, Space, a click on the main button, arrow keys, WASD), an approximate frame rate, screenshots at
// fixed times and a short frame sequence. The same steps for every product of a visual kind: nothing is
// specific to one task. Playwright is loaded from BENCH_PLAYWRIGHT (a module path), then `playwright`, then
// `playwright-core`; playwright-core drives the installed Chrome or Edge (grader/cdp.mjs findBrowser).
/* global document, getComputedStyle, innerHeight, requestAnimationFrame, window -- page.evaluate() bodies run in the browser */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { findBrowser } from "../cdp.mjs";
import { decodePng, imageDiff, imageStats, isBlank } from "./png.mjs";

const require = createRequire(import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function loadPlaywright() {
  for (const name of [process.env.BENCH_PLAYWRIGHT, "playwright", "playwright-core"].filter(Boolean)) {
    try {
      const pw = require(name);
      if (pw?.chromium) return { chromium: pw.chromium, name, executablePath: /playwright-core/.test(name) ? findBrowser() : null };
    } catch { /* try the next */ }
  }
  return null;
}

export const DEFAULT_PROBE = { viewport: { width: 1280, height: 720 }, loadWaitMs: 1500, screenshotsAtMs: [1000, 4000, 8000], frames: { count: 6, everyMs: 250 }, holdKeyMs: 1200 };

// The steps that give input, the same for every product. Each returns what it did.
const MAIN_BUTTON = /start|play|spela|starta|börja|begin|race|kör|new game|nytt spel|get started|kom igång|try|prova|enter|continue|fortsätt/i;
async function clickMain(page, viewport) {
  const target = await page.evaluate((pattern) => {
    const re = new RegExp(pattern, "i");
    let best = null;
    for (const el of document.querySelectorAll("button, [role=button], a, input[type=button], input[type=submit]")) {
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      if (r.width < 8 || r.height < 8 || style.visibility === "hidden" || style.display === "none" || r.bottom < 0 || r.top > innerHeight) continue;
      const label = (el.innerText || el.value || el.getAttribute("aria-label") || "").trim();
      const score = (re.test(label) ? 1e6 : 0) + r.width * r.height;
      if (!best || score > best.score) best = { x: r.left + r.width / 2, y: r.top + r.height / 2, label: label.slice(0, 60), score };
    }
    if (best) return best;
    const c = [...document.querySelectorAll("canvas")].sort((a, b) => b.width * b.height - a.width * a.height)[0];
    if (c) { const r = c.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, label: "canvas", score: 0 }; }
    return null;
  }, MAIN_BUTTON.source);
  const at = target ?? { x: viewport.width / 2, y: viewport.height / 2, label: "page centre" };
  await page.mouse.click(at.x, at.y);
  return `click ${at.label}`;
}
async function hold(page, key, ms) { await page.keyboard.down(key); await sleep(ms); await page.keyboard.up(key); return `hold ${key}`; }
export const INTERACTIONS = [
  { name: "click-main", run: (page, o) => clickMain(page, o.viewport) },
  { name: "enter", run: async (page) => { await page.keyboard.press("Enter"); return "press Enter"; } },
  { name: "space", run: async (page) => { await page.keyboard.press("Space"); return "press Space"; } },
  { name: "arrows", run: async (page, o) => { await hold(page, "ArrowUp", o.holdKeyMs); await hold(page, "ArrowLeft", 400); return "hold ArrowUp, ArrowLeft"; } },
  { name: "wasd", run: async (page, o) => { await hold(page, "KeyW", o.holdKeyMs); await hold(page, "KeyA", 400); return "hold W, A"; } },
];

// Opens url and probes it. outDir gets screenshots/ and frames/. Returns the probe's findings (probe.json).
export async function probeProduct(url, { outDir, options = {}, playwright = loadPlaywright() } = {}) {
  const o = { ...DEFAULT_PROBE, ...options, frames: { ...DEFAULT_PROBE.frames, ...(options.frames ?? {}) }, viewport: { ...DEFAULT_PROBE.viewport, ...(options.viewport ?? {}) } };
  if (!playwright) return { available: false, why: "Playwright is not installed (set BENCH_PLAYWRIGHT, see KORNING.md)." };
  const shotsDir = path.join(outDir, "screenshots"), framesDir = path.join(outDir, "frames");
  fs.mkdirSync(shotsDir, { recursive: true }); fs.mkdirSync(framesDir, { recursive: true });
  const out = { available: true, url, loaded: false, consoleErrors: [], pageErrors: [], failedRequests: [], externalHosts: [], page: null, fps: null, idleDiff: null, interactions: [], respondsToInput: false, screenshots: [], frames: [], frameDiffs: [], blank: null, moving: null };
  const own = new URL(url).host;
  const browser = await playwright.chromium.launch({ headless: true, ...(playwright.executablePath ? { executablePath: playwright.executablePath } : {}), args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--autoplay-policy=no-user-gesture-required", "--disable-background-networking", "--disable-component-update", "--no-first-run"] });
  try {
    const context = await browser.newContext({ viewport: o.viewport, deviceScaleFactor: 1 });
    const page = await context.newPage();
    page.on("console", (m) => { if (m.type() === "error" && out.consoleErrors.length < 50) out.consoleErrors.push(m.text().slice(0, 300)); });
    page.on("pageerror", (e) => { if (out.pageErrors.length < 50) out.pageErrors.push(String(e?.message ?? e).slice(0, 300)); });
    page.on("requestfailed", (r) => { if (out.failedRequests.length < 50) out.failedRequests.push(r.url().slice(0, 200)); });
    page.on("request", (r) => { try { const h = new URL(r.url()).host; if (h && h !== own && !out.externalHosts.includes(h)) out.externalHosts.push(h); } catch { /* data: and the like */ } });
    const shot = async () => page.screenshot({ type: "png" });
    const t0 = Date.now();
    try { await page.goto(url, { waitUntil: "load", timeout: 30_000 }); out.loaded = true; } catch (e) { out.loadError = String(e?.message ?? e).slice(0, 300); return out; }
    // Screenshots at fixed times after the load, with nothing pressed.
    for (const at of [...o.screenshotsAtMs].sort((a, b) => a - b)) {
      await sleep(Math.max(0, at - (Date.now() - t0)));
      const file = path.join(shotsDir, `t${String(at).padStart(5, "0")}ms.png`);
      fs.writeFileSync(file, await shot());
      out.screenshots.push(path.relative(outDir, file).replaceAll("\\", "/"));
    }
    out.page = await page.evaluate(() => {
      const canvases = [...document.querySelectorAll("canvas")].map((c) => ({ w: c.width, h: c.height }));
      const largest = canvases.sort((a, b) => b.w * b.h - a.w * a.h)[0] ?? null;
      return { title: document.title.slice(0, 120), canvases: canvases.length, largestCanvas: largest, buttons: document.querySelectorAll("button, [role=button]").length, textChars: (document.body?.innerText ?? "").length };
    }).catch(() => null);
    out.fps = await page.evaluate(() => new Promise((resolve) => { let n = 0; const t = performance.now(); const f = () => { n += 1; if (performance.now() - t < 1000) requestAnimationFrame(f); else resolve(n); }; requestAnimationFrame(f); })).catch(() => null);
    // How much the picture changes by itself (an animated menu), then after each input.
    const a = await shot(); await sleep(300); const b = await shot();
    out.idleDiff = imageDiff(decodePng(a), decodePng(b));
    const threshold = Math.max(2, out.idleDiff * 1.5 + 1);
    // Scrolling back first and after each step: a key that only scrolls the page is not the product answering.
    const top = () => page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
    for (const step of INTERACTIONS) {
      await top();
      const before = decodePng(await shot());
      let did;
      try { did = await step.run(page, o); } catch (e) { did = `failed: ${String(e?.message ?? e).slice(0, 120)}`; }
      await sleep(400);
      await top();
      const png = await shot();
      const file = path.join(shotsDir, `input-${step.name}.png`);
      fs.writeFileSync(file, png);
      out.screenshots.push(path.relative(outDir, file).replaceAll("\\", "/"));
      const diff = imageDiff(before, decodePng(png));
      out.interactions.push({ step: step.name, did, diff: Math.round(diff * 100) / 100, changed: diff > threshold });
    }
    out.respondsToInput = out.interactions.some((i) => i.changed);
    // A short frame sequence after the input, as a person would see play (or the page after the clicks).
    let last = null;
    for (let i = 0; i < o.frames.count; i++) {
      const png = await shot();
      const file = path.join(framesDir, `f${i}.png`);
      fs.writeFileSync(file, png);
      out.frames.push(path.relative(outDir, file).replaceAll("\\", "/"));
      const img = decodePng(png);
      if (last) out.frameDiffs.push(Math.round(imageDiff(last, img) * 100) / 100);
      last = img;
      await sleep(o.frames.everyMs);
    }
    const all = [...out.screenshots, ...out.frames].map((f) => imageStats(decodePng(fs.readFileSync(path.join(outDir, f)))));
    out.blank = all.every(isBlank);
    out.moving = out.frameDiffs.some((d) => d > 1);
    out.elapsedMs = Date.now() - t0;
    return out;
  } finally {
    await browser.close().catch(() => {});
  }
}
