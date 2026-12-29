import fs from "node:fs";
import path from "node:path";
import { resolveForRead, relativeParts } from "../access/paths";
import { detect, LIMITS, type Attachment } from "../attachments";
import { readableFile } from "../pdf/pdf-text";
import { isSecretPath } from "../tool-engine/guard";
import { fileVersion, inside, listFiles } from "../team/workspace";
import { builtinExclusion, skipDir } from "./sync-policy";

// The Workspace Library's files as agents and the Manager may see them: listed with sizes and read by path.
// Secrets, git data, dependencies and caches are never listed or read, nothing is followed through a link and
// nothing outside the folder is reached. File contents are data for the model, never instructions.

const MAX_DEPTH = 8;
const TEXT_LIMIT = 2_000_000;
const PDF_LIMIT = 80_000_000;
const OFFICE_LIMIT = 20_000_000;
const OFFICE = /\.(docx|pptx|xlsx)$/i;

export interface LibraryFile { path: string; size: number }

export type LibraryRead =
  | { kind: "text"; path: string; content: string; version: string }
  | { kind: "image"; path: string; file: string; mediaType: string; size: number }
  | { kind: "refused"; path: string; reason: string };

// A text file holds no zero bytes (the same rule attachments.ts uses), so other encodings than UTF-8 still read.
export function isBinary(bytes: Buffer): boolean {
  return bytes.subarray(0, 8192).includes(0);
}

export function libraryHidden(rel: string): boolean {
  const clean = rel.replace(/\\/g, "/");
  return isSecretPath(clean) || builtinExclusion(clean) !== null;
}

// Whether the Library would give this file: it is there, inside the folder, and holds no secrets or app data.
export function libraryHas(root: string, rel: string): boolean {
  return !("reason" in libraryPath(root, rel));
}

// Shallow files first: what sits at the top of a project is usually what an agent looks for.
export function listLibrary(root: string, max: number): { files: LibraryFile[]; more: boolean } {
  const files: LibraryFile[] = [];
  const queue: { dir: string; prefix: string; depth: number }[] = [{ dir: root, prefix: "", depth: 0 }];
  for (let i = 0; i < queue.length; i++) {
    const { dir, prefix, depth } = queue[i]!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (depth < MAX_DEPTH && !skipDir(entry.name)) queue.push({ dir: path.join(dir, entry.name), prefix: rel, depth: depth + 1 });
      } else if (entry.isFile() && !libraryHidden(rel)) {
        if (files.length >= max) return { files, more: true };
        try {
          files.push({ path: rel, size: fs.statSync(path.join(dir, entry.name)).size });
        } catch {
          // Removed while listing.
        }
      }
    }
  }
  return { files, more: false };
}

// The real file for a Library path, or why it is not given. A link that leads to a secret or outside the folder
// is refused like the file itself.
function libraryPath(root: string, rel: string): { file: string; path: string } | { reason: string } {
  const parts = relativeParts(rel);
  if (!parts?.length) return { reason: "is not a file inside the Library." };
  const clean = parts.join("/");
  if (libraryHidden(clean)) return { reason: "may hold secrets or app data, so it is not given." };
  try {
    const real = resolveForRead(root, clean);
    if (libraryHidden(path.relative(fs.realpathSync.native(root), real))) return { reason: "may hold secrets or app data, so it is not given." };
    if (!fs.statSync(real).isFile()) return { reason: "is not a file." };
    return { file: real, path: clean };
  } catch (error) {
    return { reason: (error as Error).message };
  }
}

export function readLibraryFile(root: string, rel: string, maxChars: number): LibraryRead {
  const found = libraryPath(root, rel);
  if ("reason" in found) return { kind: "refused", path: rel, reason: found.reason };
  const refused = (reason: string): LibraryRead => ({ kind: "refused", path: found.path, reason });
  try {
    const picture = pictureAt(found.file);
    if (picture) return { kind: "image", path: found.path, file: found.file, ...picture };
    const size = fs.statSync(found.file).size;
    const office = OFFICE.test(found.path);
    const limit = /\.pdf$/i.test(found.path) ? PDF_LIMIT : office ? OFFICE_LIMIT : TEXT_LIMIT;
    if (size > limit) return refused(`is too large to read (${size} bytes).`);
    const bytes = fs.readFileSync(found.file);
    if (!office && !/\.pdf$/i.test(found.path) && isBinary(bytes)) return refused("is not a text file, so its content cannot be read here.");
    const text = readableFile(bytes, path.basename(found.file));
    const content = text.length > maxChars ? `${text.slice(0, maxChars)}\n[... cut to fit ...]` : text;
    return { kind: "text", path: found.path, content, version: fileVersion(bytes) };
  } catch (error) {
    return refused((error as Error).message);
  }
}

// The "+" menu's project files: the Library's (without secrets, dependencies and git data), then the app folder's
// other ones. With no Library folder of its own, the app folder's, as before.
export function projectMenuFiles(library: string | null, app: string, max: number): string[] {
  const own = listFiles(app, max);
  if (!library || path.resolve(library) === path.resolve(app)) return own;
  const shared = listLibrary(library, max).files.map((f) => f.path);
  const seen = new Set(shared);
  return [...shared, ...own.filter((f) => !seen.has(f))].slice(0, max);
}

// The file behind a "+" menu path: in the Library when it is there, else in the app folder (never outside, never a link).
export function projectMenuFile(library: string | null, app: string, rel: string): string {
  if (library && path.resolve(library) !== path.resolve(app)) {
    const found = libraryPath(library, rel);
    if ("file" in found) return found.file;
  }
  return inside(app, rel);
}

// A picture as an attachment for a model that can look at pictures, or null when the file is not one.
export function pictureAttachment(file: string, name: string): Attachment | null {
  const picture = pictureAt(file);
  return picture ? { id: fileVersion(Buffer.from(file)).slice(0, 24), name, kind: "image", ...picture, path: file } : null;
}

export function pictureNote(picture: { mediaType: string; size: number }): string {
  return `[A picture (${picture.mediaType}, ${Math.max(1, Math.round(picture.size / 1000))} KB). It is attached when the AI you run on can look at pictures; otherwise refer to it by its path.]`;
}

// A picture a model can look at, decided from its content.
export function pictureAt(file: string): { mediaType: string; size: number } | null {
  try {
    const size = fs.statSync(file).size;
    if (!size || size > LIMITS.image) return null;
    // The whole file is read (at most a few MB): the web version's file system cannot read a part of one.
    const found = detect(fs.readFileSync(file).subarray(0, 16));
    return found?.kind === "image" ? { mediaType: found.mediaType, size } : null;
  } catch {
    return null;
  }
}
