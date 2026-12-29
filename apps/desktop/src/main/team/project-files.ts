import fs from "node:fs";
import path from "node:path";
import { SKIP } from "../access/folder-info";
import { skipDir } from "../workspace/sync-policy";

// Every file of a project, for the checks of a run's whole result (runner.ts integrate, connect and checkTests). Unlike
// listFiles, which gives agents a short list of files they may write, it takes any name and any depth: a page called
// "[id].tsx" or a file seven folders down imports the run's files too. Only names are kept, and only for reading. What
// is left out because of a limit, or cannot be read, is counted, so a check never passes on files nobody looked at.
//
// Left out on purpose, as everywhere in the app: links, installed packages, caches and git's own data (skipDir).

export interface ProjectLimits { files: number; ms: number; fileBytes: number }
export const PROJECT_LIMITS: ProjectLimits = { files: 100_000, ms: 30_000, fileBytes: 50_000_000 };

export interface ProjectFiles {
  files: string[];
  // Whether files holds every file: a name that is not in it is then not in the project.
  complete: boolean;
  // The text of a listed file, or null when it is gone or cannot be read (then it is counted in left).
  read(rel: string): string | null;
  // Whether the time for the check is up.
  late(): boolean;
  // What was not looked at, in words for the person, or null when that is nothing. unread: files a check did not get to.
  left(unread?: number): string | null;
}

const order = new Intl.Collator().compare;

export function* projectFiles(root: string, limits: ProjectLimits = PROJECT_LIMITS): Generator<void, ProjectFiles> {
  const end = performance.now() + limits.ms;
  const files: string[] = [];
  let cut = false;
  let shut = 0;
  const unreadable = new Set<string>();
  // Build output goes last: when a limit is reached, it is what is left out and not the source.
  const later: string[] = [];
  const full = (rel: string) => path.join(root, ...rel.split("/"));
  function* walk(rel: string, output: boolean): Generator<void, void> {
    if (cut) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(rel ? full(rel) : root, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") shut += 1;
      return;
    }
    yield;
    for (const e of entries.sort((a, b) => order(a.name, b.name))) {
      const at = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (skipDir(e.name)) continue;
        if (!output && SKIP.has(e.name)) later.push(at);
        else yield* walk(at, output);
      } else if (e.isFile() && !e.name.endsWith(".orqestra-tmp")) {
        if (files.length >= limits.files || performance.now() > end) { cut = true; return; }
        files.push(at);
      }
    }
  }
  yield* walk("", false);
  for (const rel of later) yield* walk(rel, true);
  return {
    files,
    get complete() { return !cut && !shut; },
    read(rel) {
      try {
        const st = fs.lstatSync(full(rel));
        if (st.isFile() && st.size <= limits.fileBytes) return fs.readFileSync(full(rel), "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      }
      unreadable.add(rel);
      return null;
    },
    late: () => performance.now() > end,
    left(unread = 0) {
      const n = unread + unreadable.size;
      const parts = [
        cut ? `the files after the first ${files.length.toLocaleString("en-US")} (the project is too large)` : "",
        shut ? `${shut} folder${shut === 1 ? "" : "s"} that could not be opened` : "",
        n ? `${n.toLocaleString("en-US")} file${n === 1 ? "" : "s"} that could not be read${unread ? " in time" : ""}` : "",
      ].filter(Boolean);
      return parts.length ? parts.join(", ") : null;
    },
  };
}
