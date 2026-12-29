import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// The Workspace Library: the files in a project's working folder (the folder Work directly and the
// Manager use: the app's own project folder, or a granted folder that allows changes). The window
// sees one folder level at a time, adds files (picked or dropped), makes folders, renames, removes
// and previews images. The window never sends a path on this computer: only a path relative to the
// project's folder, checked here. Nothing is overwritten and nothing outside the folder is reached,
// not even through a symbolic link.

export const LIBRARY_LIMITS = { fileBytes: 50_000_000, filesPerAdd: 50, addBytes: 200_000_000, previewBytes: 8_000_000, entries: 2_000 };
// Not shown and never written: version control and dependency folders, and the app's own state.
// Whatever the letter case: Windows and macOS open .git when asked for .GIT.
const HIDDEN = new Set([".git", "node_modules", ".orqestra", ".ds_store", "thumbs.db"]);
const PART = ".orqestra-import-"; // a file being added
const hidden = (name: string): boolean => HIDDEN.has(name.toLowerCase()) || name.toLowerCase().startsWith(PART);
const IMAGE: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
// Windows forbids these names whatever the extension.
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

export interface LibraryEntry { name: string; path: string; kind: "file" | "folder"; size: number; modifiedAt: number; image: boolean }
export interface LibraryListing { folder: string; entries: LibraryEntry[]; truncated: boolean }
export interface IncomingFile { name: unknown; bytes: unknown }

// A file or folder name the window may use: one path segment, no control or reserved characters.
export function safeName(raw: unknown): string {
  if (typeof raw !== "string") throw new Error("Give it a name.");
  const name = raw.normalize("NFC").trim();
  if (!name || name.length > 200) throw new Error("A name needs 1 to 200 characters.");
  if (name === "." || name === ".." || /[\\/:*?"<>|]/.test(name) || [...name].some((c) => c.charCodeAt(0) < 32)) throw new Error(`"${name}" cannot be used as a name.`);
  if (/[. ]$/.test(name) || RESERVED.test(name)) throw new Error(`"${name}" cannot be used as a name on Windows.`);
  if (hidden(name)) throw new Error(`"${name}" is kept by Orqestra or your tools.`);
  return name;
}

// A folder inside the project, as "" or "a/b" (forward slashes), from what the window sent.
export function safeFolder(raw: unknown): string {
  if (raw == null || raw === "") return "";
  if (typeof raw !== "string" || raw.length > 1024) throw new Error("That folder is not in this project.");
  const parts = raw.split(/[\\/]+/).filter(Boolean);
  return parts.map((p) => safeName(p)).join("/");
}

const notAdded = (name: string, error: unknown, added: string[]): Error =>
  new Error(`${name} could not be added: ${(error as Error).message}.${added.length ? ` Added before it: ${added.join(", ")}.` : ""}`, { cause: error });

// Whether another entry already has the new name (a rename would replace it). When only the letter case changes, a disk
// that ignores case answers with the entry itself: the same file, and its folder does not list the new name.
function taken(from: string, to: string): boolean {
  let there: fs.BigIntStats;
  // The entry itself: a link that leads nowhere is also in the way.
  try { there = fs.lstatSync(to, { bigint: true }); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  const mine = fs.lstatSync(from, { bigint: true });
  const itself = from.toLowerCase() === to.toLowerCase() && there.dev === mine.dev && there.ino === mine.ino;
  return !itself || fs.readdirSync(path.dirname(to)).includes(path.basename(to));
}

// Gives a finished file its name without replacing anything: "name (2)" and so on when it is taken.
function putInPlace(part: string, dir: string, wanted: string): string {
  const ext = path.extname(wanted), stem = wanted.slice(0, wanted.length - ext.length);
  for (let i = 1; ; i++) {
    const name = i === 1 ? wanted : `${stem} (${i})${ext}`;
    const target = path.join(dir, name);
    try {
      try {
        // link() fails if anything (also a symbolic link) is already there, so a race never overwrites.
        fs.linkSync(part, target);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EEXIST") throw e;
        // A disk without hard links (exFAT, some network shares): claim the name, then move the file onto it.
        fs.closeSync(fs.openSync(target, "wx"));
        try { fs.renameSync(part, target); } catch (moved) { fs.rmSync(target, { force: true }); throw moved; }
      }
      return name;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST" || i >= 999) throw e;
    }
  }
}

export class ProjectLibrary {
  constructor(private readonly folderOf: (projectId: string) => string) {}

  // The project's folder and a folder inside it, both real paths. Refuses a link that leads outside.
  private resolve(projectId: string, rel: string, mustExist = true): { root: string; abs: string } {
    const base = this.folderOf(projectId);
    fs.mkdirSync(base, { recursive: true });
    const root = fs.realpathSync(base);
    const abs = path.join(root, ...rel.split("/").filter(Boolean));
    if (mustExist || fs.existsSync(abs)) {
      const real = fs.realpathSync(abs);
      if (real !== root && !real.startsWith(root + path.sep)) throw new Error("That is outside the project's folder.");
    }
    return { root, abs };
  }

  list(projectId: string, folder: unknown): LibraryListing {
    const rel = safeFolder(folder);
    const { abs } = this.resolve(projectId, rel);
    if (!fs.statSync(abs).isDirectory()) throw new Error("That is not a folder.");
    const entries: LibraryEntry[] = [];
    const dirents = fs.readdirSync(abs, { withFileTypes: true }).filter((d) => !hidden(d.name) && (d.isFile() || d.isDirectory()));
    for (const d of dirents.slice(0, LIBRARY_LIMITS.entries)) {
      let st: fs.Stats;
      try { st = fs.statSync(path.join(abs, d.name)); } catch { continue; }
      const kind = d.isDirectory() ? "folder" : "file";
      entries.push({ name: d.name, path: rel ? `${rel}/${d.name}` : d.name, kind, size: kind === "file" ? st.size : 0, modifiedAt: st.mtimeMs, image: kind === "file" && path.extname(d.name).toLowerCase() in IMAGE });
    }
    entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) : a.kind === "folder" ? -1 : 1));
    return { folder: rel, entries, truncated: dirents.length > LIBRARY_LIMITS.entries };
  }

  // Adds files to a folder. A name already there gets " (2)", " (3)"…: nothing is overwritten.
  add(projectId: string, folder: unknown, files: unknown): { added: string[] } {
    const rel = safeFolder(folder);
    if (!Array.isArray(files) || files.length === 0) throw new Error("Choose files to add.");
    if (files.length > LIBRARY_LIMITS.filesPerAdd) throw new Error(`Add at most ${LIBRARY_LIMITS.filesPerAdd} files at a time.`);
    const checked = (files as IncomingFile[]).map((f) => {
      const name = safeName(f?.name);
      const bytes = f?.bytes instanceof Uint8Array ? f.bytes : f?.bytes instanceof ArrayBuffer ? new Uint8Array(f.bytes) : null;
      if (!bytes) throw new Error(`${name} could not be read.`);
      if (bytes.byteLength > LIBRARY_LIMITS.fileBytes) throw new Error(`${name} is larger than ${LIBRARY_LIMITS.fileBytes / 1_000_000} MB.`);
      return { name, bytes };
    });
    if (checked.reduce((n, f) => n + f.bytes.byteLength, 0) > LIBRARY_LIMITS.addBytes) throw new Error(`Add at most ${LIBRARY_LIMITS.addBytes / 1_000_000} MB at a time.`);
    const { abs } = this.resolve(projectId, rel);
    if (!fs.statSync(abs).isDirectory()) throw new Error("That is not a folder.");
    const added: string[] = [];
    for (const f of checked) {
      // Written under a hidden name first and put in place when it is whole, so an app that is closed or
      // crashes part way leaves no half file under the real name.
      const part = path.join(abs, `${PART}${randomBytes(6).toString("hex")}.part`);
      try {
        fs.writeFileSync(part, f.bytes, { flag: "wx" });
        const name = putInPlace(part, abs, f.name);
        added.push(rel ? `${rel}/${name}` : name);
      } catch (e) {
        throw notAdded(f.name, e, added);
      } finally {
        fs.rmSync(part, { force: true });
      }
    }
    return { added };
  }

  makeFolder(projectId: string, folder: unknown, name: unknown): { path: string } {
    const rel = safeFolder(folder), n = safeName(name);
    const { abs } = this.resolve(projectId, rel);
    const target = path.join(abs, n);
    if (fs.existsSync(target)) throw new Error(`${n} already exists here.`);
    fs.mkdirSync(target);
    return { path: rel ? `${rel}/${n}` : n };
  }

  // An entry itself (a link is not followed), inside a folder that is really inside the project.
  private entry(projectId: string, rel: string): string {
    if (!rel) throw new Error("Choose a file or folder.");
    const parts = rel.split("/");
    const { abs: parent } = this.resolve(projectId, parts.slice(0, -1).join("/"));
    const abs = path.join(parent, parts[parts.length - 1]!);
    try { fs.lstatSync(abs); } catch { throw new Error("That file is no longer there."); }
    return abs;
  }

  rename(projectId: string, file: unknown, name: unknown): { path: string } {
    const rel = safeFolder(file), n = safeName(name);
    const abs = this.entry(projectId, rel);
    const target = path.join(path.dirname(abs), n);
    if (target !== abs && taken(abs, target)) throw new Error(`${n} already exists here.`);
    fs.renameSync(abs, target);
    const parent = rel.split("/").slice(0, -1).join("/");
    return { path: parent ? `${parent}/${n}` : n };
  }

  // The real path of a file or folder to remove; the IPC layer moves it to the trash (recoverable).
  pathToRemove(projectId: string, file: unknown): string {
    const rel = safeFolder(file);
    if (!rel) throw new Error("The project's folder itself cannot be removed here.");
    // The link itself, never what it points to.
    return this.entry(projectId, rel);
  }

  // A data: URL for an image preview, up to previewBytes.
  preview(projectId: string, file: unknown): { dataUrl: string; size: number } {
    const rel = safeFolder(file);
    const type = IMAGE[path.extname(rel).toLowerCase()];
    if (!rel || !type) throw new Error("Only images have a preview.");
    const { abs } = this.resolve(projectId, rel);
    const st = fs.statSync(abs);
    if (!st.isFile()) throw new Error("That is not a file.");
    if (st.size > LIBRARY_LIMITS.previewBytes) throw new Error("The image is too large to preview.");
    return { dataUrl: `data:${type};base64,${fs.readFileSync(abs).toString("base64")}`, size: st.size };
  }
}
