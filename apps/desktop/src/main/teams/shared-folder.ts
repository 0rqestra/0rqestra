import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { builtinExclusion, scanWorkspace, skipDir, syncablePath } from "../workspace/sync-policy";

// The person's own folder as the folder a shared project is synchronized with, in place of the copy 0rqestra keeps:
// which folders may not be shared, and what sharing one would do. Nothing here changes a file.

const MAX_FILE = 25 * 1024 * 1024;

export interface FolderComparison {
  // Only here: sent to the team.
  upload: number;
  // Only in the team's files: added to the folder.
  download: number;
  // Different here and in the team's files: both are kept and the person chooses.
  conflicts: number;
  same: number;
  // Never sent: secrets, files the ignore files name, and files over 25 MB.
  secrets: number;
  ignored: number;
  tooLarge: number;
  // A Git checkout: switching branches then changes the team's files too.
  git: boolean;
}

export interface Places {
  home: string;
  // 0rqestra's own data folder (and where it keeps its copies).
  appData: string[];
  // The folders other shared projects already synchronize.
  shared: string[];
  caseInsensitive: boolean;
}

// The folder as it is on disk, or a refusal saying why it cannot be shared.
export function shareableFolder(folder: string, places: Places): string {
  let real: string;
  try {
    real = fs.realpathSync.native(folder);
    fs.readdirSync(real);
    fs.accessSync(real, fs.constants.W_OK);
  } catch (error) {
    throw new Error("That folder is missing, or cannot be read and changed.", { cause: error });
  }
  const plain = (p: string) => {
    let full = path.resolve(p);
    try {
      full = fs.realpathSync.native(full);
    } catch {
      /* not there: compared as written */
    }
    return places.caseInsensitive ? full.toLowerCase() : full;
  };
  const at = plain(real);
  const inside = (a: string, b: string) => a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep);
  if (path.parse(real).root === real) throw new Error("The whole disk cannot be shared. Choose the project's folder.");
  if (inside(plain(places.home), at)) throw new Error("Your home folder cannot be shared. Choose the project's folder.");
  if (places.appData.some((d) => inside(at, plain(d)) || inside(plain(d), at))) throw new Error("That folder holds Orqestra's own data and cannot be shared. Choose the project's folder.");
  if (places.shared.some((d) => inside(at, plain(d)) || inside(plain(d), at))) throw new Error("That folder overlaps one that another shared project uses. Choose a folder of its own.");
  const parts = real.split(path.sep);
  if (skipDir(parts.at(-1) ?? "") || parts.some((p) => ["app", "secret"].includes(builtinExclusion(`${p}/x`) ?? ""))) throw new Error("Git data, dependencies, caches and secrets are never shared. Choose the project's folder.");
  return real;
}

export function compareFolder(folder: string, team: { path: string; sha256: string }[]): FolderComparison {
  const { files, skipped } = scanWorkspace(folder);
  const theirs = new Map(team.flatMap((f) => (syncablePath(f.path) ? [[f.path, f.sha256] as const] : [])));
  const out: FolderComparison = { upload: 0, download: 0, conflicts: 0, same: 0, secrets: skipped.filter((s) => s.reason === "secret").length, ignored: skipped.filter((s) => s.reason === "ignored").length, tooLarge: 0, git: fs.existsSync(path.join(folder, ".git")) };
  const differs = (rel: string, sha: string) => {
    try {
      return crypto.createHash("sha256").update(fs.readFileSync(path.join(folder, ...rel.split("/")))).digest("hex") !== sha;
    } catch {
      return true;
    }
  };
  const seen = new Set<string>();
  for (const f of files) {
    seen.add(f.rel);
    const sha = theirs.get(f.rel);
    if (f.size > MAX_FILE) out.tooLarge++;
    else if (sha === undefined) out.upload++;
    else if (differs(f.rel, sha)) out.conflicts++;
    else out.same++;
  }
  for (const [rel, sha] of theirs) {
    if (seen.has(rel)) continue;
    // A file here that is not sent (an ignore file names it) is still never written over without asking.
    if (!fs.existsSync(path.join(folder, ...rel.split("/")))) out.download++;
    else if (differs(rel, sha)) out.conflicts++;
    else out.same++;
  }
  return out;
}
