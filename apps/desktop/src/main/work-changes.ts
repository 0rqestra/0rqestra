import fs from "node:fs";
import path from "node:path";
import { SKIP } from "./access/folder-info";
import { listFiles } from "./team/workspace";

// What one Work directly reply actually changed in the folder, from a snapshot taken before it started.
// `git status` (changedFiles) only works in a git checkout and lists every uncommitted change, also the
// ones from before this reply; a folder without git said nothing at all. Size and modification time are
// compared, never file contents.

export const SNAPSHOT_LIMIT = 5_000;
export interface FolderSnapshot { root: string; files: Map<string, string>; complete: boolean }

export function snapshotFolder(root: string, limit = SNAPSHOT_LIMIT): FolderSnapshot {
  const files = new Map<string, string>();
  const list = listFiles(root, limit + 1, { skip: SKIP, depth: 12 });
  for (const rel of list.slice(0, limit)) {
    try {
      const st = fs.statSync(path.join(root, ...rel.split("/")));
      files.set(rel, `${st.size}:${Math.round(st.mtimeMs)}`);
    } catch {
      /* removed while listing */
    }
  }
  return { root, files, complete: list.length <= limit };
}

export interface FolderChange { path: string; change: "new" | "changed" | "removed" }

export function changesSince(before: FolderSnapshot): FolderChange[] | null {
  if (!before.complete) return null;
  const after = snapshotFolder(before.root);
  if (!after.complete) return null;
  const out: FolderChange[] = [];
  for (const [rel, sig] of after.files) {
    const old = before.files.get(rel);
    if (old === undefined) out.push({ path: rel, change: "new" });
    else if (old !== sig) out.push({ path: rel, change: "changed" });
  }
  for (const rel of before.files.keys()) if (!after.files.has(rel)) out.push({ path: rel, change: "removed" });
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

// The note at the end of a reply (work-steps.mjs shows it as a list). Says so plainly when nothing changed,
// so a reply that only describes changes cannot be mistaken for one that made them.
export function changesNote(folder: string, changes: FolderChange[], max = 20): string {
  const name = path.basename(folder);
  if (!changes.length) return `No files were changed in ${name} by this reply.`;
  const shown = changes.slice(0, max).map((c) => `- ${c.path} (${c.change})`);
  return [`Changed in ${name} by this reply:`, ...shown, ...(changes.length > max ? [`- and ${changes.length - max} more`] : [])].join("\n");
}
