#!/usr/bin/env node
// Grades one built product of the suite, generically by its kind (no task has code of its own):
//   (a) run: a start or build command exists and the product starts (detect.mjs, serve.mjs);
//   (b) the functional probe in a browser for visual kinds (probe.mjs): errors, blank page, input, frame rate, pictures;
//   a document task: the document and its length; a task with hidden tests from the first benchmark (legacyGrader):
//   those tests (grader/tests/<name>.mjs).
// Writes grade.json, screenshots/ and frames/ into outDir, never into the product's folder (only the product's own
// install and build write there). The rubric, scope list and pairwise comparison come after (rubric.mjs, run-suite).
//
//   node grade-product.mjs --app <folder> --task <suite/tasks/id.json> --out <folder>
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BENCH_DIR, copyDir, parseGraderOutput, redact, subscriptionEnv } from "../../lib/common.mjs";
import { VISUAL_KINDS, loadTask } from "../../lib/suite.mjs";
import { detectRun, findDocument } from "./detect.mjs";
import { probeProduct } from "./probe.mjs";
import { startProduct } from "./serve.mjs";

const SKIP = new Set(["node_modules", ".git", "dist", "build", ".grader", "coverage"]);
const TEXT = /\.(html?|js|mjs|cjs|jsx|ts|tsx|css|json|md|py|txt|vue|svelte)$/i;

// The checks that decide pass or fail, by kind. Each is { id, title, pass, detail }; pass null: not measured.
export function productChecks(kind, g) {
  const c = [];
  const add = (id, title, pass, detail = "") => c.push({ id, title, pass, detail });
  if (kind === "document") {
    add("document", "A document was written", Boolean(g.document), g.document ? `${g.document.rel}, ${g.document.words} words` : "none found");
    return c;
  }
  add("start-command", "A start or build command exists", g.detect.how !== "none", g.detect.source ?? g.detect.why ?? "");
  if (g.legacy) add("hidden-tests", "Hidden acceptance tests", g.legacy.total > 0 && g.legacy.passed === g.legacy.total, `${g.legacy.passed}/${g.legacy.total}`);
  if (!VISUAL_KINDS.has(kind)) {
    if (g.start) add("starts", "The product starts and answers", g.start.ok, g.start.error ?? g.start.url ?? "");
    return c;
  }
  const p = g.probe;
  add("starts", "The product starts and the page loads", Boolean(g.start?.ok && p?.loaded), g.start?.error ?? p?.loadError ?? "");
  const measured = Boolean(p?.available && p.loaded);
  add("no-errors", "No console or page errors", measured ? !p.consoleErrors.length && !p.pageErrors.length : null, measured ? [...p.pageErrors, ...p.consoleErrors].slice(0, 3).join(" | ") : p?.why ?? "");
  add("not-blank", "The page (or its canvas) is not blank", measured ? !p.blank : null);
  // Input matters for every visual kind, but only a game must answer to keys and clicks to pass.
  add("input", "Input (keys, a click on the main button) changes the picture", measured ? p.respondsToInput : null, measured ? p.interactions.filter((i) => i.changed).map((i) => i.step).join(", ") : "");
  return kind === "game" ? c : c.map((x) => (x.id === "input" ? { ...x, informational: true } : x));
}

// Facts for the rubric judge and the report.
export function gradeFacts(kind, g) {
  return {
    visual: VISUAL_KINDS.has(kind), started: Boolean(g.start?.ok && (g.probe ? g.probe.loaded : true)) || Boolean(g.document),
    blank: g.probe?.blank ?? null, respondsToInput: g.probe?.respondsToInput ?? null, errors: (g.probe?.consoleErrors?.length ?? 0) + (g.probe?.pageErrors?.length ?? 0),
    fps: g.probe?.fps ?? null, canvases: g.probe?.page?.canvases ?? null, externalHosts: g.probe?.externalHosts ?? [], words: g.document?.words ?? null,
    hiddenTests: g.legacy ? `${g.legacy.passed}/${g.legacy.total}` : null,
  };
}

// The first benchmark's hidden tests, copied next to the product (never into it), as run-all does.
function legacyTests(appDir, name) {
  const graderDir = path.join(path.dirname(appDir), ".grader");
  copyDir(path.join(BENCH_DIR, "grader"), graderDir);
  const r = spawnSync(process.execPath, [path.join(graderDir, "grade.mjs"), "--app", appDir, "--spec", name], { cwd: path.dirname(appDir), encoding: "utf8", timeout: 20 * 60_000, maxBuffer: 64 * 2 ** 20 });
  try { fs.rmSync(graderDir, { recursive: true, force: true }); } catch { /* left for later */ }
  return parseGraderOutput(r.stdout ?? "");
}

export async function gradeProduct({ appDir, task, outDir, probe = {}, playwright, env = subscriptionEnv(), timeouts = {} }) {
  fs.mkdirSync(outDir, { recursive: true });
  const g = { task: task.id, kind: task.kind, gradedAt: new Date().toISOString(), detect: detectRun(appDir), start: null, probe: null, document: null, legacy: null };
  if (task.kind === "document") g.document = findDocument(appDir);
  if (task.legacyGrader) g.legacy = legacyTests(appDir, task.legacyGrader);
  if (task.kind !== "document" && task.kind !== "change") {
    const started = await startProduct(appDir, g.detect, { env, ...timeouts });
    g.start = { ok: started.ok, url: started.url, error: started.error ? redact(started.error).slice(0, 1500) : null, steps: started.steps.map((s) => ({ step: s.step, command: s.command, ok: s.ok, ms: s.ms, tail: redact(s.tail) })) };
    try {
      if (started.ok && VISUAL_KINDS.has(task.kind)) g.probe = await probeProduct(started.url, { outDir, options: probe, ...(playwright !== undefined ? { playwright } : {}) });
    } finally {
      g.startLog = redact(started.log?.() ?? "").slice(-3000);
      await started.stop();
    }
  }
  g.checks = productChecks(task.kind, g);
  const counted = g.checks.filter((c) => !c.informational && c.pass !== null);
  g.passed = counted.filter((c) => c.pass).length;
  g.total = counted.length;
  g.ok = g.total > 0 && g.passed === g.total;
  g.facts = gradeFacts(task.kind, g);
  fs.writeFileSync(path.join(outDir, "grade.json"), JSON.stringify(g, null, 2));
  return g;
}

// The text a judge reads for a product: its files (outside tool folders) with their first lines, at most `max` chars.
export function productText(appDir, max = 40_000) {
  const files = [];
  const walk = (d, depth) => {
    if (depth > 5 || files.length > 400) return;
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (SKIP.has(e.name) || e.name.startsWith(".") || e.name === "package-lock.json") continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else files.push(p);
    }
  };
  walk(appDir, 0);
  let out = `Files:\n${files.map((f) => path.relative(appDir, f).replaceAll("\\", "/")).join("\n")}\n`;
  for (const f of files.filter((x) => TEXT.test(x))) {
    if (out.length >= max) break;
    let body;
    try { body = fs.readFileSync(f, "utf8"); } catch { continue; }
    out += `\n--- ${path.relative(appDir, f).replaceAll("\\", "/")} ---\n${body.slice(0, Math.max(0, Math.min(8000, max - out.length)))}\n`;
  }
  return out.slice(0, max);
}

// The pictures a judge sees for a product, in time order: fixed-time screenshots, input screenshots, then frames.
export function productImages(outDir, grade, max = 8) {
  const p = grade?.probe;
  if (!p?.available) return [];
  const shots = p.screenshots ?? [];
  const fixed = shots.filter((s) => /\/t\d+ms\.png$/.test(s));
  const input = shots.filter((s) => /input-(click-main|arrows)\.png$/.test(s));
  const frames = (p.frames ?? []).filter((_, i, all) => i === 0 || i === Math.floor(all.length / 2) || i === all.length - 1);
  return [...fixed, ...input, ...frames].slice(0, max).map((f) => path.join(outDir, f)).filter((f) => fs.existsSync(f));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const get = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : null; };
  const taskFile = path.resolve(get("task"));
  const task = loadTask(path.basename(taskFile, ".json"), path.dirname(taskFile));
  const g = await gradeProduct({ appDir: path.resolve(get("app")), task, outDir: path.resolve(get("out") ?? ".") });
  console.log(`GRADE_RESULT ${JSON.stringify({ task: g.task, ok: g.ok, passed: g.passed, total: g.total })}`);
}
