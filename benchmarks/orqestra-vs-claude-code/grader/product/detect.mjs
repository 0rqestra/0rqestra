// How a built product is started, found the way the app finds it: the product's own orqestra.json (its run: install,
// build, start or a static folder), then package.json (start, dev, or build plus the folder it writes), then a static
// index.html (at the top, or in public/, dist/, build/, docs/, site/, www/). A document is the largest Markdown, HTML,
// text or PDF file. Nothing here runs anything; grade-product.mjs does.
import fs from "node:fs";
import path from "node:path";

const STATIC_DIRS = [".", "public", "dist", "build", "out", "docs", "site", "www", "app"];
const BUILD_OUTPUTS = ["dist", "build", "out", "public", "docs"];
const DOC = /\.(md|markdown|html?|txt|pdf|docx)$/i;
const SKIP = new Set(["node_modules", ".git", ".grader"]);

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
const rel = (dir, p) => path.relative(dir, p).replaceAll("\\", "/") || ".";

// A command from a product's own file: a string, never run through a shell by us without the product's folder as cwd.
const cmd = (v) => (typeof v === "string" && v.trim() && v.length < 500 ? v.trim() : null);

export function detectRun(dir) {
  const orq = readJson(path.join(dir, "orqestra.json"));
  const run = orq?.run ?? orq?.products?.[0]?.run ?? null;
  if (run && typeof run === "object") {
    const folder = typeof run.static === "string" ? run.static : typeof run.staticDir === "string" ? run.staticDir : null;
    const start = cmd(run.start);
    if (start || folder) {
      return { how: start ? "command" : "static", source: "orqestra.json", install: cmd(run.install), build: cmd(run.build), start, staticDir: folder ? path.resolve(dir, folder) : null, port: Number(run.port) || null };
    }
  }
  const pkg = readJson(path.join(dir, "package.json"));
  const scripts = pkg?.scripts ?? {};
  const install = pkg && (Object.keys(pkg.dependencies ?? {}).length || Object.keys(pkg.devDependencies ?? {}).length) ? "npm install --no-audit --no-fund" : null;
  if (scripts.start) return { how: "command", source: "package.json start", install, build: scripts.build ? "npm run build" : null, start: "npm start", staticDir: null, port: null };
  if (scripts.dev) return { how: "command", source: "package.json dev", install, build: null, start: "npm run dev", staticDir: null, port: null };
  if (scripts.build) {
    // Built, then served as a static folder: the first output folder that holds an index.html after the build.
    return { how: "static", source: "package.json build", install, build: "npm run build", start: null, staticDir: null, staticCandidates: BUILD_OUTPUTS.map((d) => path.join(dir, d)), port: null };
  }
  for (const d of STATIC_DIRS) {
    const index = path.join(dir, d, "index.html");
    if (isFile(index)) return { how: "static", source: `${rel(dir, path.join(dir, d))}/index.html`, install: null, build: null, start: null, staticDir: path.join(dir, d), port: null };
  }
  if (pkg?.bin) return { how: "cli", source: "package.json bin", install, build: scripts.build ? "npm run build" : null, start: null, staticDir: null, port: null, bin: pkg.bin };
  return { how: "none", source: null, why: "No start command: no orqestra.json run, no start, dev or build script, and no index.html." };
}

// After a build: the static folder it wrote (the first candidate with an index.html), or null.
export function builtStaticDir(detected) {
  if (detected.staticDir) return detected.staticDir;
  return (detected.staticCandidates ?? []).find((d) => isFile(path.join(d, "index.html"))) ?? null;
}

// The document a document task produced: the largest file of a document type outside tool folders, with its words.
export function findDocument(dir) {
  let best = null;
  const walk = (d, depth) => {
    if (depth > 4) return;
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (SKIP.has(e.name) || e.name.startsWith(".")) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (DOC.test(e.name) && e.name !== "PROMPT.md" && e.name !== "SPEC.md") {
        const size = fs.statSync(p).size;
        if (!best || size > best.size) best = { file: p, rel: rel(dir, p), size };
      }
    }
  };
  walk(dir, 0);
  if (!best) return null;
  const text = /\.(md|markdown|txt|html?)$/i.test(best.file) ? fs.readFileSync(best.file, "utf8") : "";
  const plain = text.replace(/<[^>]+>/g, " ");
  return { ...best, words: plain.split(/\s+/).filter((w) => /\p{L}/u.test(w)).length, headings: (text.match(/^#{1,6} .+$/gm) ?? []).length };
}
