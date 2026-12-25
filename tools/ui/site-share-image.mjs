// Draws the picture that a link to the website shows in chats and social media (apps/web/site/og.png, 1200 x 630):
// the site's own headline next to the tree from "How it works", taken from apps/web/site/index.html so the two match.
// Run it again after the tree or the headline changes:
//   node tools/ui/site-share-image.mjs
// It needs Playwright and its Chromium (for example `npx -y -p playwright@1.63.0 node tools/ui/site-share-image.mjs`).
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const site = path.join(root, "apps", "web", "site");
const url = (file) => pathToFileURL(path.join(site, file)).href;

const page = fs.readFileSync(path.join(site, "index.html"), "utf8");
const start = page.indexOf('<figure class="team-demo">');
if (start < 0) throw new Error("index.html has no tree (figure.team-demo).");
const tree = page
  .slice(start, page.indexOf("</figure>", start) + "</figure>".length)
  .replace(/<figcaption[\s\S]*?<\/figcaption>/, "")
  .replaceAll('src="logo.png"', `src="${url("logo.png")}"`);

// The tree is 948 px wide on the site; here it is scaled into the right column.
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="${url("site.css")}">
<style>
html,body{margin:0;width:1200px;height:630px;overflow:hidden;background:#fff;color-scheme:light}
.og{position:relative;box-sizing:border-box;width:1200px;height:630px;display:grid;grid-template-columns:400px 1fr;gap:32px;padding:56px 40px 56px 64px;align-items:center;font-family:var(--sans)}
.brand{position:absolute;left:64px;top:52px;display:flex;align-items:center;gap:14px;font-size:30px;font-weight:650;color:#141414;letter-spacing:-.01em}
.brand img{width:48px;height:48px}
h1{margin:40px 0 0;font-size:54px;line-height:1.08;letter-spacing:-.025em;font-weight:700;color:#141414}
.sub{margin:22px 0 0;font-size:24px;line-height:1.4;color:#545454}
.right{position:relative;width:664px;height:366px}
.right .team-demo{position:absolute;left:0;top:0;margin:0;width:948px;transform:scale(.7004);transform-origin:0 0}
</style></head><body><div class="og">
<div class="brand"><img src="${url("logo.png")}" alt="">Orqestra</div>
<div><h1>A team of AI models that works as one</h1><p class="sub">It plans the work, gives each part to the model best suited for it and checks the result.</p></div>
<div class="right">${tree}</div>
</div></body></html>`;

const work = fs.mkdtempSync(path.join(os.tmpdir(), "orq-share-"));
const card = path.join(work, "card.html");
fs.writeFileSync(card, html);
const { chromium } = createRequire(import.meta.url)("playwright");
const browser = await chromium.launch();
try {
  // Reduced motion shows the tree finished, as the site does for someone who asked for less motion.
  const tab = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1, reducedMotion: "reduce", colorScheme: "light" });
  await tab.goto(pathToFileURL(card).href);
  await tab.waitForTimeout(500);
  await tab.screenshot({ path: path.join(site, "og.png") });
} finally {
  await browser.close();
  fs.rmSync(work, { recursive: true, force: true });
}
console.log("Wrote apps/web/site/og.png.");
