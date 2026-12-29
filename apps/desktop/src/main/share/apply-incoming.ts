// The shared apply step (docs/superpowers/specs/2026-12-20-share-cloud-design.md, section 10, and share-github-design section 4): other people's files
// into this person's own folder, for "Bring into my folder" (Cloud) and, later, for a GitHub share. One step, whatever the source:
//   1. preview: for every incoming file, what would change, with a line diff; nothing is written;
//   2. apply: only the files the person chose, after a click, and only if the file is still as it was when the diff was shown.
// A change in this person's folder is never overwritten by accident. A file this person changed since the last apply (or that differs from what is
// incoming when nothing was applied before) is a conflict: Keep mine is the default and writes nothing; Use theirs is its own choice and first copies
// the file to the backup folder; Keep both writes theirs next to it as "<name>.shared<ext>". Keys, .env files, .git and files over 25 MiB are never
// taken, whatever the source says. No git, no model, nothing is sent anywhere; a person presses the button, never an agent.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveForWrite, writeInside } from "../access/paths";
import { diffLines, type DiffLine } from "../live/live-diff";
import { liveWithheld, WITHHELD_TEXT } from "../live/live-filter";
import { needsApproval, SETTINGS_WARNING, syncablePath } from "../workspace/sync-policy";
import type { IncomingSet } from "./transport";

const MAX_FILE = 25 * 1024 * 1024;
const MAX_FILES = 200;
const MAX_DIFF_LINES = 200;
// A person chose each file by its exact name, so one that only Windows cannot hold ("Why?.md") is taken where it can be.
const LOCAL_NAMES = { localNames: true };
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

export type FileState = "new" | "changed" | "same" | "conflict" | "refused";
export type Choice = "theirs" | "mine" | "both";

export interface PreviewFile {
  path: string;
  state: FileState;
  // Why a file is refused, or what to look out for, in words.
  why?: string;
  // Settings of the person's own tools: never picked for them, only by them.
  settings?: true;
  size: number;
  diff?: { lines: DiffLine[]; added: number; removed: number; binary: boolean; cut: boolean };
  theirsHash?: string;
  localHash: string | null;
}

export interface ApplyResult {
  applied: string[];
  keptMine: string[];
  keptBoth: { path: string; copy: string }[];
  // The file changed in this folder after the diff was shown: nothing was written for it.
  stale: string[];
  refused: { path: string; why: string }[];
  backup: string | null;
}

// What this folder got last time, per path (a hash): the base for telling a local edit from an old version.
export class AppliedState {
  constructor(private readonly file: string) {}
  private read(): Record<string, string> {
    try {
      return (JSON.parse(fs.readFileSync(this.file, "utf8")) as { applied?: Record<string, string> }).applied ?? {};
    } catch {
      return {};
    }
  }
  get(rel: string): string | null {
    return this.read()[rel] ?? null;
  }
  set(entries: Record<string, string>): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify({ applied: { ...this.read(), ...entries } }));
  }
}

// The person's own project folder, as the system resolves it (a folder reached through a link such as /var on macOS, or a Windows short name like RUNNER~1, is the same
// folder). The write checks below then judge every file against that real folder; a link inside the project, or a file that is a link, is still refused.
const realFolder = (folder: string): string => {
  try {
    return fs.realpathSync.native(folder);
  } catch {
    return folder;
  }
};

const readLocal = (folder: string, rel: string): Buffer | null | "link" => {
  const full = path.join(folder, ...rel.split("/"));
  try {
    const st = fs.lstatSync(full);
    if (st.isSymbolicLink() || !st.isFile()) return "link";
    return fs.readFileSync(full);
  } catch {
    return null;
  }
};

export async function previewIncoming(rawFolder: string, set: IncomingSet, applied: AppliedState): Promise<PreviewFile[]> {
  const folder = realFolder(rawFolder);
  const out: PreviewFile[] = [];
  for (const f of set.files.slice(0, MAX_FILES)) {
    const rel = syncablePath(String(f.path).replace(/\\/g, "/"));
    const refuse = (why: string, localHash: string | null = null): PreviewFile => ({ path: rel ?? String(f.path).slice(0, 200), state: "refused", why, size: 0, localHash });
    if (!rel) { out.push(refuse("Not a plain file path inside the project, or a folder that is never shared (.git, dependencies, caches).")); continue; }
    // A source that stops reading a file over the limit says so (code "too_large"): it is refused as too large, not as unreadable.
    let big = false;
    const theirs = await f.theirs().catch((e: unknown) => { big = (e as { code?: unknown } | null)?.code === "too_large"; return null; });
    if (!theirs) { out.push(refuse(big ? "Over 25 MB: files this large are never shared." : "The file could not be read.")); continue; }
    if (theirs.length > MAX_FILE) { out.push(refuse("Over 25 MB: files this large are never shared.")); continue; }
    const withheld = liveWithheld(rel, theirs.subarray(0, 8192));
    if (withheld) { out.push(refuse(WITHHELD_TEXT[withheld])); continue; }
    const local = readLocal(folder, rel);
    if (local === "link") { out.push(refuse("A link or folder is in the way, so nothing is written there.")); continue; }
    const theirsHash = sha(theirs);
    const localHash = local ? sha(local) : null;
    const base = applied.get(rel) ?? f.base;
    const state: FileState = localHash === theirsHash ? "same" : localHash === null ? "new" : base !== null && localHash === base ? "changed" : "conflict";
    const d = state === "same" ? null : diffLines(local, theirs);
    out.push({ path: rel, state, size: theirs.length, theirsHash, localHash,
      ...(state !== "same" && needsApproval(rel) ? { settings: true as const, why: SETTINGS_WARNING } : {}),
      ...(d ? { diff: { lines: d.lines.slice(0, MAX_DIFF_LINES), added: d.added, removed: d.removed, binary: d.binary, cut: d.lines.length > MAX_DIFF_LINES } } : {}) });
  }
  // Nothing is dropped silently: files the source did not list, or this step does not list, are counted in one line the window shows.
  const omitted = Math.max(0, set.files.length - MAX_FILES) + (set.omitted ?? 0);
  if (omitted > 0) out.push({ path: `${omitted} more files`, state: "refused", why: `Only the first ${MAX_FILES} files are listed. Bring these in, then look again for the rest.`, size: 0, localHash: null });
  return out;
}

// A copy that does not exist yet: "hero.png" becomes "hero.shared.png", then "hero.shared-2.png".
function copyName(folder: string, rel: string): string {
  const dir = path.posix.dirname(rel);
  const ext = path.posix.extname(rel);
  const stem = path.posix.basename(rel, ext);
  for (let n = 1; ; n++) {
    const name = `${stem}.shared${n > 1 ? `-${n}` : ""}${ext}`;
    const next = dir === "." ? name : `${dir}/${name}`;
    if (!fs.existsSync(path.join(folder, ...next.split("/")))) return next;
  }
}

// choices: the files the person chose and what to do with each. A file that is not named is not touched. "theirs" on a file that is new or only old here
// is the plain Apply; on a conflict it is Use theirs. Everything is checked again right before writing.
export async function applyIncoming(o0: { folder: string; set: IncomingSet; preview: PreviewFile[]; choices: Record<string, Choice>; applied: AppliedState; backupDir: string; now?: () => number }): Promise<ApplyResult> {
  const o = { ...o0, folder: realFolder(o0.folder) };
  const result: ApplyResult = { applied: [], keptMine: [], keptBoth: [], stale: [], refused: [], backup: null };
  const written: Record<string, string> = {};
  const byPath = new Map(o.set.files.map((f) => [syncablePath(String(f.path).replace(/\\/g, "/")) ?? "", f]));
  const stamp = new Date((o.now ?? Date.now)()).toISOString().replace(/[:.]/g, "-");
  for (const p of o.preview) {
    const choice = o.choices[p.path];
    if (!choice || p.state === "same") continue;
    if (p.state === "refused") { result.refused.push({ path: p.path, why: p.why ?? "Refused." }); continue; }
    if (choice === "mine") { result.keptMine.push(p.path); continue; }
    const source = byPath.get(p.path);
    const theirs = source ? await source.theirs().catch(() => null) : null;
    const now = readLocal(o.folder, p.path);
    if (!theirs || now === "link" || sha(theirs) !== p.theirsHash || (now ? sha(now) : null) !== p.localHash) { result.stale.push(p.path); continue; }
    try {
      if (choice === "both") {
        const copy = copyName(o.folder, p.path);
        writeInside(o.folder, copy, theirs, LOCAL_NAMES);
        result.keptBoth.push({ path: p.path, copy });
        continue;
      }
      resolveForWrite(o.folder, p.path, LOCAL_NAMES);
      if (now) {
        const to = path.join(o.backupDir, stamp, ...p.path.split("/"));
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.writeFileSync(to, now);
        result.backup = path.join(o.backupDir, stamp);
      }
      writeInside(o.folder, p.path, theirs, LOCAL_NAMES);
      written[p.path] = p.theirsHash!;
      result.applied.push(p.path);
    } catch (error) {
      result.refused.push({ path: p.path, why: String((error as Error).message ?? error).slice(0, 200) });
    }
  }
  if (Object.keys(written).length) o.applied.set(written);
  return result;
}
