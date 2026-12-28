import fs from "node:fs";
import path from "node:path";

// The container works on a copy of the product's folder, so it can never change the project's own files.
// The copy keeps its node_modules between runs (installing is slow); everything else follows the source.

export const MAX_FILES = 3000;
export const MAX_DEPTH = 12;
const SKIP = new Set(["node_modules", ".git"]);
const OWN = /^\.orqestra-/;

export interface SourceScan {
  files: string[];
  // There are more files than MAX_FILES.
  more: boolean;
  // The first folder that is too deep to be copied.
  deep: string | null;
}

// Regular files only, as relative paths with "/". Links are never followed or copied. A folder's own files come before
// its subfolders, so package.json is never what a full list leaves out.
export function scanSource(root: string): SourceScan {
  const out: SourceScan = { files: [], more: false, deep: null };
  const walk = (dir: string, prefix: string, depth: number) => {
    if (out.more) return;
    if (depth > MAX_DEPTH) { out.deep ??= prefix; return; }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries = entries.filter((e) => !(e.isSymbolicLink() || SKIP.has(e.name) || OWN.test(e.name) || e.name.endsWith(".orqestra-tmp")));
    const rel = (e: fs.Dirent) => (prefix ? `${prefix}/${e.name}` : e.name);
    for (const e of entries) {
      if (!e.isFile()) continue;
      if (out.files.length >= MAX_FILES) { out.more = true; return; }
      out.files.push(rel(e));
    }
    for (const e of entries) if (e.isDirectory()) walk(path.join(dir, e.name), rel(e), depth + 1);
  };
  walk(root, "", 0);
  return out;
}

export function sourceFiles(root: string): string[] {
  return scanSource(root).files;
}

// What the person is told when the copy lacks some of the app's files; null when it has them all.
export function copyWarning(scan: SourceScan): string | null {
  const missing = [
    ...(scan.more ? [`Only the first ${MAX_FILES.toLocaleString("en-US")} files were copied. Move files the app does not need to run, such as built output or data, out of its folder.`] : []),
    ...(scan.deep ? [`Folders more than ${MAX_DEPTH} levels down were not copied, such as ${scan.deep}. Move what the app needs higher up.`] : []),
  ];
  return missing.length ? `Parts of the app may be missing. ${missing.join(" ")} Then start the app again.` : null;
}

// Makes `dest` hold the same files as `src` (plus its own node_modules and markers). Returns the files copied.
export function syncFolder(src: string, dest: string): string[] {
  fs.mkdirSync(dest, { recursive: true });
  const wanted = sourceFiles(src);
  const keep = new Set(wanted);
  // Remove what the source no longer has.
  for (const rel of sourceFiles(dest)) {
    if (!keep.has(rel)) fs.rmSync(path.join(dest, ...rel.split("/")), { force: true });
  }
  const copied: string[] = [];
  for (const rel of wanted) {
    const from = path.join(src, ...rel.split("/"));
    const to = path.join(dest, ...rel.split("/"));
    let same: boolean;
    try {
      const a = fs.statSync(from);
      const b = fs.lstatSync(to);
      // The copy gets its source's date (below), so any other date, also an older one, is another version.
      same = b.isFile() && a.size === b.size && Math.abs(a.mtimeMs - b.mtimeMs) < 1;
    } catch {
      same = false;
    }
    if (same) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.rmSync(to, { force: true, recursive: true });
    // The date is read before the copy: a file changed while it is copied is then copied again next time.
    const { atime, mtime } = fs.statSync(from);
    fs.copyFileSync(from, to);
    fs.utimesSync(to, atime, mtime);
    copied.push(rel);
  }
  return copied;
}
