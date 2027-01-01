import fs from "node:fs";
import path from "node:path";
import { secretsInContent } from "../github/broker";
import { builtinExclusion, IGNORE_FILES, ignored, parseIgnore, safeRelPath, skipDir } from "../workspace/sync-policy";
import { productFolders } from "./products";

// Before a product is published (ui/PublishMenu.jsx): keys and passwords in the files it is made of, which anyone who
// opens it could read. What is published is what this computer sends to the cloud project, so the same files are left out
// as there (workspace/sync-policy.ts): credentials such as .env, dependencies, caches, the app's own folders and what
// the project's ignore files name. A key typed into the code would go out with it. Only the file's name and the kind of
// key are reported, never the value.

// Files are read one piece at a time, so the window stays responsive and a large file needs no more memory than a small
// one. The pieces overlap by more than the longest key. The totals are those hosting accepts (apps/cloud
// hosting/source.ts): past them a deploy fails anyway, so the check says so and publishing stops.
const MAX_FILES = 10_000;
const MAX_BYTES = 500 * 1024 * 1024;
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const PIECE = 1024 * 1024;
const OVERLAP = 64 * 1024;
// Large pictures, sound, video and fonts are not read through. Text under such a name still is.
const MEDIA = /\.(png|jpe?g|gif|webp|avif|bmp|ico|mp3|mp4|m4a|mov|webm|ogg|wav|flac|woff2?|ttf|otf|eot)$/i;
const MEDIA_SKIPPED_OVER = 2 * 1024 * 1024;
const SUPABASE = "a Supabase service key or JWT";
const JWT = /\beyJ[A-Za-z0-9_-]{10,}\.(eyJ[A-Za-z0-9_-]{20,})\.[A-Za-z0-9_-]{20,}\b/g;

export interface PublishCheck {
  // How many of the files could be read here; 0 when none of them is on this computer.
  checked: number;
  findings: { file: string; kind: string }[];
  // More than hosting accepts, so not every file was checked. Publishing stops while this is set.
  incomplete?: string;
  // A file or folder that could not be read here. The person is told, and decides.
  unread?: string;
}

// A Supabase key made for browsers (role "anon") is meant to be in a page. Any other token is not.
function onlyBrowserKeys(text: string): boolean {
  let seen = false;
  for (const m of text.matchAll(JWT)) {
    seen = true;
    try {
      if (JSON.parse(Buffer.from(m[1]!, "base64url").toString("utf8"))?.role !== "anon") return false;
    } catch {
      return false;
    }
  }
  return seen;
}

// The kinds of keys in one file, read to its end. Null for a large file of pictures or sound, which is not read.
async function keysIn(rel: string, full: string, size: number): Promise<Set<string> | null> {
  const kinds = new Set<string>();
  const buffer = Buffer.alloc(PIECE + OVERLAP + 1);
  const file = await fs.promises.open(full, "r");
  try {
    let kept = 0;
    for (let first = true; ; first = false) {
      const { bytesRead } = await file.read(buffer, kept, PIECE, null);
      if (!bytesRead) return kinds;
      const data = buffer.subarray(0, kept + bytesRead);
      if (first && size > MEDIA_SKIPPED_OVER && MEDIA.test(rel) && data.subarray(0, 4096).includes(0)) return null;
      for (const { kind } of secretsInContent(rel, data)) {
        if (!(kind === SUPABASE && onlyBrowserKeys(data.toString("latin1")))) kinds.add(kind);
      }
      // An even number of bytes goes on, so UTF-16 text keeps its alignment.
      kept = Math.min(data.length, OVERLAP + (data.length % 2));
      data.copy(buffer, 0, data.length - kept);
    }
  } finally {
    await file.close();
  }
}

// The files of a product's folder that can be in the cloud project, also those the product's list leaves out (odd
// names, deep folders). Ignored folders are left out, ignored files are not: one that was synced before it was ignored,
// or that someone else put there, is still published. Stops past `most`, which the caller then reports.
async function publishedFiles(base: string, folder: string, most: number): Promise<{ files: string[]; unread: string }> {
  const files: string[] = [];
  let unread = "";
  const walk = async (dir: string, inherited: ReturnType<typeof parseIgnore>): Promise<void> => {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(path.join(base, ...dir.split("/")), { withFileTypes: true });
    } catch {
      unread ||= `The folder ${dir || "."} could not be read.`;
      return;
    }
    let rules = inherited;
    for (const name of IGNORE_FILES) {
      if (!entries.some((e) => e.isFile() && e.name === name)) continue;
      try {
        rules = [...rules, ...parseIgnore(await fs.promises.readFile(path.join(base, ...dir.split("/"), name), "utf8"), dir)];
      } catch {
        // As when files are sent: an ignore file that cannot be read leaves nothing out.
      }
    }
    // Above the product's folder only the way down to it is followed.
    const below = !folder || dir === folder || dir.startsWith(`${folder}/`);
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (files.length > most) return;
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!below && folder !== rel && !folder.startsWith(`${rel}/`)) continue;
        if (e.name === "node_modules" || skipDir(e.name) || ignored(rules, rel, true)) continue;
        await walk(rel, rules);
      } else if (e.isFile() && below && safeRelPath(rel) && !builtinExclusion(rel)) files.push(rel);
    }
  };
  await walk("", []);
  return { files, unread };
}

// `files` are paths under `root`, as the product lists them. A path that leaves the folder and a link are skipped.
export async function publishFindings(root: string, files: readonly unknown[], { maxFiles = MAX_FILES, maxBytes = MAX_BYTES } = {}): Promise<PublishCheck> {
  let base: string;
  try {
    base = await fs.promises.realpath(root);
  } catch {
    return { checked: 0, findings: [] };
  }
  const findings: PublishCheck["findings"] = [];
  let checked = 0;
  let bytes = 0;
  const folder = productFolders.get(files);
  const walked = folder === undefined ? null : await publishedFiles(base, folder, maxFiles);
  let unread = walked?.unread ?? "";
  let incomplete = "";
  for (const rel of walked ? walked.files : files) {
    if (typeof rel !== "string" || !rel || path.isAbsolute(rel) || rel.split(/[\\/]/).some((p) => p === "" || p === "." || p === "..")) continue;
    const full = path.join(base, ...rel.split("/"));
    try {
      const real = await fs.promises.realpath(full);
      const stat = await fs.promises.lstat(real);
      // A file over hosting's size for one file is never sent and could not be published.
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES || !real.startsWith(base + path.sep)) continue;
      if (checked >= maxFiles) { incomplete = `More than ${maxFiles} files.`; break; }
      const kinds = await keysIn(rel, real, stat.size);
      if (!kinds) continue;
      if (bytes + stat.size > maxBytes) { incomplete = `More than ${maxBytes >= 1024 * 1024 ? `${Math.round(maxBytes / (1024 * 1024))} MB` : `${maxBytes} bytes`} of files.`; break; }
      for (const kind of kinds) findings.push({ file: rel, kind });
      bytes += stat.size;
      checked++;
    } catch (error) {
      // A file that disappeared meanwhile is not published.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") unread ||= `${rel} could not be read.`;
    }
  }
  return { checked, findings, ...(incomplete ? { incomplete } : {}), ...(unread ? { unread } : {}) };
}
