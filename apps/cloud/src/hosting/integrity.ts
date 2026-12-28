// Before a version starts, on its built folder: does the project hold every file and package its server needs at startup? Plain code,
// no AI, and only what would certainly fail: the start command's file, the local imports reached from it (with the exact letter case
// Linux reads, and the file extension an ES module needs) and the packages they import. A version that fails this is never started, and
// the one running stays. What may or may not run (an optional package in try/catch, import() later on) is left alone.

import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import type { HostingPlan } from "./detect";
import type { Failure } from "./failure";

const MAX_FILES = 2_000;
const MAX_SOURCE = 1_000_000;
const CODE = /\.[cm]?js$/;
const posix = path.posix;

// The source with comments and template literals blanked (line breaks kept), and a second copy with string contents blanked too, to
// match braces in. Regular expression literals are stepped over, so a quote inside one does not start a string.
function scan(source: string): { code: string; mask: string } {
  const code = source.split("");
  const mask = source.split("");
  const blank = (from: number, to: number, target: string[]) => { for (let k = from; k < to && k < target.length; k++) if (target[k] !== "\n") target[k] = " "; };
  const after = (i: number, end: string): number => { const at = source.indexOf(end, i); return at < 0 ? source.length : at + end.length; };
  let last = "";
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    const two = source.slice(i, i + 2);
    if (two === "//" || two === "/*") {
      const end = two === "//" ? (source.indexOf("\n", i) < 0 ? source.length : source.indexOf("\n", i)) : after(i + 2, "*/");
      blank(i, end, code);
      blank(i, end, mask);
      i = end - 1;
      continue;
    }
    if (c === '"' || c === "'" || c === "`" || (c === "/" && /^$|[(=,:[!&|?{};+*<>~^%-]$|\breturn$/.test(last))) {
      let j = i + 1;
      let group = false;
      for (; j < source.length; j++) {
        const d = source[j]!;
        if (d === "\\") { j++; continue; }
        if (c === "/") {
          if (d === "[") group = true;
          else if (d === "]") group = false;
          else if (d === "/" && !group) break;
          if (d === "\n") break;
        } else if (d === c || (c !== "`" && d === "\n")) break;
      }
      blank(i + 1, j, mask);
      if (c === "`" || c === "/") blank(i + 1, j, code);
      i = j;
      last = c;
      continue;
    }
    if (!/\s/.test(c)) last = /[\w$]/.test(c) ? (/[\w$]/.test(last.at(-1) ?? "") && /[\w$]/.test(source[i - 1] ?? "") ? last + c : c) : c;
  }
  return { code: code.join(""), mask: mask.join("") };
}

// The code without its try blocks: what is loaded inside one may be missing on purpose.
function withoutTry({ code, mask }: { code: string; mask: string }): string {
  const out = code.split("");
  for (const m of mask.matchAll(/\btry\s*\{/g)) {
    let depth = 0;
    for (let i = m.index! + m[0].length - 1; i < mask.length; i++) {
      if (mask[i] === "{") depth++;
      else if (mask[i] === "}" && --depth === 0) { for (let k = m.index!; k <= i; k++) if (out[k] !== "\n") out[k] = " "; break; }
    }
  }
  return out.join("");
}

const STATIC = /^[ \t]*(?:import|export)\b(?![ \t]+type\b)(?:[^'";]*?\bfrom\b)?[ \t\r\n]*["']([^"'\n]+)["']/gm;
// ES module syntax in a plain .js file makes Node load it as one. Not global: a global pattern would remember where it last matched.
const ESM_SYNTAX = /^[ \t]*(?:import\b[ \t\r\n]*[\w$*{"']|export\b)/m;
const REQUIRE_LOCAL = /(?<![\w$.])require\s*\(\s*["'](\.{1,2}(?:\/[^"'\n]*)?)["']\s*\)/g;
// A package is only certain to load at startup when the require is at the start of a line, outside any block.
const REQUIRE_TOP = /^(?:(?:const|let|var)\s+[^=\n]+=\s*)?require\s*\(\s*["']([^"'\n]+)["']\s*\)/gm;

// The files the start command runs with node: "node x.js", or what npm start would run.
function entries(dir: string, plan: HostingPlan): string[] {
  const s = plan.start;
  if (!s) return [];
  let commands: string[][] = s[0] === "node" ? [s] : [];
  if (s[0] === "npm" && s.at(-1) === "start") {
    const script = (readJson(path.join(dir, "package.json"))?.scripts as { start?: unknown } | undefined)?.start;
    commands = typeof script === "string" ? script.split(/&&|;|\|\|/).map((part) => part.trim().split(/\s+/)) : [["node", "server.js"]];
  }
  const out: string[] = [];
  for (let words of commands) {
    while (/^[A-Za-z_]\w*=/.test(words[0] ?? "")) words = words.slice(1);
    if (words[0] !== "node") continue;
    for (let i = 1; i < words.length; i++) {
      const w = words[i]!.replace(/^["']|["']$/g, "");
      if (/^(?:-e|-p|--eval|--print)$/.test(w)) break;
      if (/^(?:-r|--require|--import|--loader|--experimental-loader)$/.test(w)) { i++; continue; }
      if (w.startsWith("-")) continue;
      out.push(w);
      break;
    }
  }
  return out;
}

function readJson(file: string): Record<string, unknown> | null {
  try {
    const v = fs.statSync(file).size <= 500_000 ? (JSON.parse(fs.readFileSync(file, "utf8")) as unknown) : null;
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

interface Found { kind: "file" | "dir" | null; actual: string | null }

// A path in the project with exact names, as a Linux server reads it. `actual`: where a name differs only in letter case.
function looker(dir: string): (rel: string) => Found {
  const listed = new Map<string, string[]>();
  const names = (folder: string): string[] => {
    let n = listed.get(folder);
    if (!n) {
      try { n = fs.readdirSync(path.join(dir, folder)); } catch { n = []; }
      listed.set(folder, n);
    }
    return n;
  };
  return (rel) => {
    const at: string[] = [];
    let same = true;
    for (const part of rel.split("/").filter((p) => p && p !== ".")) {
      const here = names(at.join("/"));
      const name = here.includes(part) ? part : here.find((n) => n.toLowerCase() === part.toLowerCase());
      if (!name) return { kind: null, actual: null };
      if (name !== part) same = false;
      at.push(name);
    }
    const stat = fs.statSync(path.join(dir, ...at), { throwIfNoEntry: false });
    const kind = !stat ? null : stat.isDirectory() ? "dir" : "file";
    return same ? { kind, actual: null } : { kind: null, actual: kind ? at.join("/") : null };
  };
}

export function checkIntegrity(dir: string, plan: HostingPlan): { failure: Failure; problems: string[] } | null {
  const look = looker(dir);
  const root = readJson(path.join(dir, "package.json"));
  const listed = new Set(["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].flatMap((k) => Object.keys((root?.[k] as object | undefined) ?? {})));
  const problems: Failure[] = [];
  const add = (kind: Failure["kind"], file: string | null, summary: string, action = "Add the file or fix the import, then deploy again.") => {
    if (!problems.some((p) => p.summary === summary)) problems.push({ kind, file, summary, action });
  };

  // What Node would load for a CommonJS path: the file, with an extension, or a folder's main file.
  const commonjs = (target: string, depth = 0): string | null => {
    for (const ext of ["", ".js", ".json", ".node", ".mjs", ".cjs"]) if (look(target + ext).kind === "file") return target + ext;
    if (look(target).kind !== "dir" || depth > 2) return null;
    const main = readJson(path.join(dir, target, "package.json"))?.main;
    if (typeof main === "string") { const found = commonjs(posix.join(target, main), depth + 1); if (found) return found; }
    return ["index.js", "index.json", "index.node"].map((f) => posix.join(target, f)).find((f) => look(f).kind === "file") ?? null;
  };
  const otherCase = (target: string): string | null => ["", ".js", ".mjs", ".cjs", ".json"].map((ext) => look(target + ext).actual).find(Boolean) ?? null;

  const moduleType = (rel: string, code: string): "esm" | "cjs" => {
    if (rel.endsWith(".mjs")) return "esm";
    if (rel.endsWith(".cjs")) return "cjs";
    for (let d = posix.dirname(rel); ; d = posix.dirname(d)) {
      const pkg = readJson(path.join(dir, d, "package.json"));
      if (pkg) {
        if (pkg.type === "module") return "esm";
        if (pkg.type === "commonjs") return "cjs";
        break;
      }
      if (d === ".") break;
    }
    return ESM_SYNTAX.test(code) ? "esm" : "cjs";
  };

  const queue: string[] = [];
  const seen = new Set<string>();
  const follow = (file: string) => { if (CODE.test(file) && !seen.has(file) && seen.size < MAX_FILES) { seen.add(file); queue.push(file); } };

  for (const entry of entries(dir, plan)) {
    const found = commonjs(posix.normalize(entry));
    if (found) follow(found);
    else add("missing_file", posix.normalize(entry), `The start command runs ${posix.normalize(entry)}, which is not in the project.`, "Add the file or change the start command, then deploy again.");
  }

  const local = (from: string, spec: string, esm: boolean) => {
    const clean = spec.replace(/[?#].*$/, "");
    const target = posix.normalize(posix.join(posix.dirname(from), clean));
    if (target === ".." || target.startsWith("../")) return add("missing_file", spec, `${from} imports ${spec}, which is outside the project.`);
    if (esm) {
      const exact = look(target);
      if (exact.kind === "file") return follow(target);
      if (exact.actual) return add("missing_file", target, `${from} imports ${spec}, but the file is named ${exact.actual}. The server is case sensitive.`);
      const full = [`${target}.js`, `${target}.mjs`, `${target}.cjs`, posix.join(target, "index.js")].find((f) => look(f).kind === "file");
      if (full) return add("missing_file", full, `${from} imports ${spec} without its file extension. An ES module needs ./${posix.relative(posix.dirname(from), full)}.`, "Add the extension to the import, then deploy again.");
      return add("missing_file", target, `Missing required module: ${target}, imported by ${from}.`);
    }
    const found = commonjs(target);
    if (found) return follow(found);
    const actual = otherCase(target);
    if (actual) return add("missing_file", target, `${from} imports ${spec}, but the file is named ${actual}. The server is case sensitive.`);
    return add("missing_file", target, `Missing required module: ${spec}, imported by ${from}.`);
  };

  const packaged = (from: string, spec: string) => {
    if (spec.startsWith("#") || spec.startsWith("/") || spec.includes(":")) return;
    const name = spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/");
    if (builtinModules.includes(spec) || builtinModules.includes(name) || name === root?.name) return;
    for (let d = posix.dirname(from); ; d = posix.dirname(d)) {
      if (fs.existsSync(path.join(dir, d, "node_modules", name))) return;
      if (d === ".") break;
    }
    add("missing_dependency", null, `Missing package: ${name}, imported by ${from}. ${listed.has(name) ? "It is listed but was not installed." : "It is not in package.json."}`, "Add it to dependencies in package.json, then deploy again.");
  };

  while (queue.length) {
    const file = queue.shift()!;
    const full = path.join(dir, file);
    if ((fs.statSync(full, { throwIfNoEntry: false })?.size ?? MAX_SOURCE + 1) > MAX_SOURCE) continue;
    const scanned = scan(fs.readFileSync(full, "utf8"));
    const esm = moduleType(file, scanned.code) === "esm";
    const specs: [string, boolean][] = [];
    for (const m of scanned.code.matchAll(STATIC)) specs.push([m[1]!, true]);
    if (!esm) {
      const open = withoutTry(scanned);
      for (const m of open.matchAll(REQUIRE_LOCAL)) specs.push([m[1]!, false]);
      for (const m of open.matchAll(REQUIRE_TOP)) if (!/^\.{1,2}(\/|$)/.test(m[1]!)) specs.push([m[1]!, false]);
    }
    for (const [spec, isImport] of specs) {
      if (/^\.{1,2}(\/|$)/.test(spec)) local(file, spec, esm && isImport);
      else packaged(file, spec);
    }
  }

  const first = problems[0];
  if (!first) return null;
  return { failure: { ...first, summary: problems.length > 1 ? `${first.summary} (${problems.length - 1} more problem${problems.length > 2 ? "s" : ""}: see the log.)` : first.summary }, problems: problems.map((p) => p.summary) };
}
