import { readableFile } from "../pdf/pdf-text";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { safeRelativePath } from "./plan";

// The project's folder, where agents' files are written. Only the main process writes here, only
// paths that passed safeRelativePath, and never through a symbolic link.

export const MAX_FILE_BYTES = 400_000;

export function projectWorkspace(base: string, projectId: string): string {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(projectId)) throw new Error("Invalid project id.");
  const dir = path.join(base, "projects", projectId, "workspace");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function inside(root: string, rel: string): string {
  const safe = safeRelativePath(rel);
  if (!safe) throw new Error(`Refused file path: ${rel}`);
  const full = path.resolve(root, ...safe.split("/"));
  const rootResolved = path.resolve(root);
  if (full !== rootResolved && !full.startsWith(rootResolved + path.sep)) throw new Error(`Refused file path: ${rel}`);
  // No part of the path may already be a symbolic link.
  let current = rootResolved;
  for (const part of safe.split("/")) {
    current = path.join(current, part);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) throw new Error(`Refused file path (link): ${rel}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      break;
    }
  }
  return full;
}

// Puts a whole file in place: a new temporary file next to it (never one that is already there), then a rename.
// `fill` must create the file itself and fail if something has its name ("wx", COPYFILE_EXCL).
export function replaceFile(full: string, fill: (temp: string) => void): void {
  const temp = `${full}.${crypto.randomBytes(4).toString("hex")}.orqestra-tmp`;
  try {
    fill(temp);
    fs.renameSync(temp, full);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

export function writeFiles(root: string, files: { path: string; content: string }[]): { path: string; bytes: number }[] {
  const prepared = files.map((f) => {
    const bytes = Buffer.byteLength(f.content, "utf8");
    if (bytes > MAX_FILE_BYTES) throw new Error(`${f.path} is larger than ${MAX_FILE_BYTES} bytes.`);
    return { full: inside(root, f.path), path: f.path, content: f.content, bytes };
  });
  const realRoot = fs.realpathSync(path.resolve(root));
  for (const f of prepared) {
    fs.mkdirSync(path.dirname(f.full), { recursive: true });
    // The folder actually written to must resolve inside the workspace, so neither a symbolic link
    // nor a Windows junction (created at any time, even after the check above) can redirect it.
    const realDir = fs.realpathSync(path.dirname(f.full));
    if (realDir !== realRoot && !realDir.startsWith(realRoot + path.sep)) throw new Error(`Refused file path (outside the project folder): ${f.path}`);
    if (fs.existsSync(f.full) && fs.lstatSync(f.full).isSymbolicLink()) throw new Error(`Refused file path (link): ${f.path}`);
    replaceFile(f.full, (temp) => fs.writeFileSync(temp, f.content, { encoding: "utf8", flag: "wx" }));
  }
  return prepared.map((f) => ({ path: f.path, bytes: f.bytes }));
}

// The version (SHA-256 of the bytes) of each path as it is now, or null where there is no file. Used to
// check, right before publishing an agent's answer, that nobody changed a file since the agent saw it.
export function fileVersion(bytes: Buffer): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

export function fileVersions(root: string, paths: string[]): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const rel of paths) {
    let version: string | null;
    try {
      version = fileVersion(fs.readFileSync(inside(root, rel)));
    } catch {
      version = null;
    }
    out.set(rel.toLowerCase(), version);
  }
  return out;
}

export function readFiles(root: string, paths: string[], maxChars: number): { path: string; content: string }[] {
  const out: { path: string; content: string }[] = [];
  let used = 0;
  for (const rel of paths) {
    try {
      // A PDF is given as its text (main/pdf), so every agent can read course material.
      const content = readableFile(fs.readFileSync(inside(root, rel)), rel);
      const room = Math.max(0, maxChars - used);
      if (room === 0) break;
      out.push({ path: rel, content: content.length > room ? `${content.slice(0, room)}\n[... cut to fit ...]` : content });
      used += Math.min(content.length, room);
    } catch {
      // A file a dependency did not deliver is simply not included.
    }
  }
  return out;
}

// The files in the project folder, as plain relative paths (links are skipped).
// options.skip leaves out folders by name (the resource index skips node_modules, .git, build output);
// options.depth is how many folder levels deep to go (6 by default).
// Installed packages and git's own folder are never the project's files: skipped always (with the project's checks on,
// step 1, the workspace has a node_modules folder whose thousands of files would fill the list before the project's own).
const ALWAYS_SKIP = new Set(["node_modules", ".git"]);

// A file list for a prompt. Each folder is written once, with its files after it, when that is shorter: in a project with
// folders their paths are most of the list. A list that stops at `max` says so, so the rest is not taken for missing.
export function fileListText(files: string[], max = 200): string {
  const shown = files.slice(0, max);
  const folders = new Map<string, string[]>();
  for (const file of shown) {
    const at = file.lastIndexOf("/") + 1;
    const names = folders.get(file.slice(0, at));
    if (names) names.push(file.slice(at)); else folders.set(file.slice(0, at), [file.slice(at)]);
  }
  const flat = shown.join(", ");
  const grouped = `(by folder; a file's path is its folder and its name)\n${[...folders].map(([folder, names]) => `${folder || "top folder"}: ${names.join(", ")}`).join("\n")}`;
  return `${grouped.length < flat.length ? grouped : flat}${files.length > shown.length ? "\n[More files exist than this list shows.]" : ""}`;
}

// Which of these paths are files in the project, spelled as on the disk. Only the folders on their way are read, so it is
// right in a project of any size, where a list (listFiles) stops at its limit and says nothing about the rest. The same
// files count as in listFiles: plain paths, no links, no packages, no tool output; upper and lower case are the same.
export function existingFiles(root: string, paths: Iterable<string>): string[] {
  const folders = new Map<string, Map<string, fs.Dirent[]>>();
  const entries = (dir: string): Map<string, fs.Dirent[]> => {
    let found = folders.get(dir);
    if (!found) {
      found = new Map();
      try {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          const key = e.name.toLowerCase();
          found.set(key, [...(found.get(key) ?? []), e]);
        }
      } catch {
        // No such folder: nothing in it.
      }
      folders.set(dir, found);
    }
    return found;
  };
  const find = (dir: string, prefix: string, parts: string[]): string | null => {
    const [part, ...rest] = parts;
    const same = entries(dir).get(part!.toLowerCase()) ?? [];
    for (const e of [...same].sort((a, b) => Number(b.name === part) - Number(a.name === part))) {
      if (e.isSymbolicLink()) continue;
      if (!rest.length) {
        if (e.isFile() && !e.name.endsWith(".orqestra-tmp")) return prefix + e.name;
      } else if (e.isDirectory() && !ALWAYS_SKIP.has(e.name) && e.name !== "graphify-out") {
        const file = find(path.join(dir, e.name), `${prefix}${e.name}/`, rest);
        if (file) return file;
      }
    }
    return null;
  };
  const out = new Set<string>();
  for (const p of paths) {
    const safe = safeRelativePath(p);
    const file = safe && find(root, "", safe.split("/"));
    if (file) out.add(file);
  }
  return [...out];
}

export function listFiles(root: string, max = 200, options: { skip?: ReadonlySet<string>; depth?: number } = {}): string[] {
  const out: string[] = [];
  const maxDepth = options.depth ?? 6;
  const walk = (dir: string, prefix: string, depth: number) => {
    if (depth > maxDepth || out.length >= max) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      // graphify-out: the code graph and its cache (graph.ts), tool output rather than project files.
      if (out.length >= max || e.isSymbolicLink() || e.name.endsWith(".orqestra-tmp") || (e.name === "graphify-out" && e.isDirectory())) continue;
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!options.skip?.has(e.name) && !ALWAYS_SKIP.has(e.name)) walk(path.join(dir, e.name), rel, depth + 1); }
      else if (e.isFile() && safeRelativePath(rel)) out.push(rel);
    }
  };
  walk(root, "", 0);
  return out;
}
