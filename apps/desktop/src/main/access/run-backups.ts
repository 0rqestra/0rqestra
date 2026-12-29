import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { listFiles } from "../team/workspace";
import { resolveForRead, resolveForWrite, writeInside } from "./paths";

// What makes writing a run's files into the person's own folder safe: what the team's folder held when the run started (so
// a file the person changed since is recognised), and every file as it was before the app replaced it. On this computer
// only: <dir>/<project>/<run>/ holds start.json, written.json, and the replaced files under files/, with their own paths.

const MAX_START_FILES = 5000;
const KEEP_DAYS = 30;
const ID = /^[A-Za-z0-9_-]{1,100}$/;

export interface RunStart { at: number; complete: boolean; files: Record<string, string> }
// existed: there was a file before the run's first write. copy: where that version is kept, below files/. auto: added
// without asking. wrote: what the app wrote last.
interface Written { path: string; folder: string; existed: boolean; copy: string | null; wrote: string; auto: boolean }
export interface UndoneFiles { restored: string[]; removed: string[]; kept: string[] }

const sha = (text: string) => crypto.createHash("sha256").update(text).digest("hex");
export function textHash(root: string, rel: string): string | null {
  try {
    return sha(fs.readFileSync(resolveForRead(root, rel), "utf8"));
  } catch {
    return null;
  }
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}
function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value));
  fs.renameSync(`${file}.tmp`, file);
}

export class RunBackups {
  constructor(private readonly dir: string, private readonly now: () => number = Date.now) {}

  private runDir(projectId: string, runId: string): string {
    if (!ID.test(projectId) || !ID.test(runId)) throw new Error("Unknown run.");
    return path.join(this.dir, projectId, runId);
  }

  // Before the agents read anything. A run that goes on (after a restart, or Retry) keeps its first start: its agents may
  // still work from what they read then.
  start(projectId: string, runId: string, workspace: string): void {
    const file = path.join(this.runDir(projectId, runId), "start.json");
    if (fs.existsSync(file)) return;
    const names = listFiles(workspace, MAX_START_FILES, { depth: 12 });
    const files: Record<string, string> = {};
    let complete = names.length < MAX_START_FILES;
    for (const rel of names) {
      const hash = textHash(workspace, rel);
      if (hash) files[rel.toLowerCase()] = hash;
      else complete = false;
    }
    writeJson(file, { at: this.now(), complete, files } satisfies RunStart);
    this.prune();
  }

  startOf(projectId: string, runId: string): RunStart | null {
    return readJson<RunStart>(path.join(this.runDir(projectId, runId), "start.json"));
  }

  private written(projectId: string, runId: string): Written[] {
    return readJson<Written[]>(path.join(this.runDir(projectId, runId), "written.json")) ?? [];
  }

  // What this run last wrote to a file of the folder, if anything.
  wrote(projectId: string, runId: string, folder: string, rel: string): string | null {
    return this.written(projectId, runId).find((w) => w.folder === folder && w.path.toLowerCase() === rel.toLowerCase())?.wrote ?? null;
  }

  // Keeps the file as it is now, right before the app writes `content` over it. Throws when that is not possible: then
  // nothing may be written.
  before(projectId: string, runId: string, folder: string, rel: string, content: string, auto: boolean): void {
    const dir = this.runDir(projectId, runId);
    const target = resolveForWrite(folder, rel);
    const list = this.written(projectId, runId);
    const known = list.find((w) => w.folder === folder && w.path.toLowerCase() === rel.toLowerCase());
    const current = textHash(folder, rel);
    const row: Written = known ?? { path: rel, folder, existed: false, copy: null, wrote: "", auto };
    // Still the app's own earlier version: the one kept before it is what the person had.
    if (current !== null && current !== known?.wrote) {
      const base = rel.replace(/\\/g, "/");
      let copy = base;
      for (let n = 2; fs.existsSync(path.join(dir, "files", ...copy.split("/"))); n++) copy = `${base}.${n}`;
      const to = path.join(dir, "files", ...copy.split("/"));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(target, to, fs.constants.COPYFILE_EXCL);
      row.existed = true;
      row.copy = copy;
    } else if (current === null && fs.existsSync(target)) throw new Error(`${rel} could not be read, so it was not replaced.`);
    row.wrote = sha(content);
    row.auto = auto;
    writeJson(path.join(dir, "written.json"), known ? list : [...list, row]);
  }

  // Where the replaced files of a run are, or null when it replaced none.
  savedIn(projectId: string, runId: string): string | null {
    return this.written(projectId, runId).some((w) => w.copy) ? path.join(this.runDir(projectId, runId), "files") : null;
  }

  // Puts back what was added without asking. A file changed since stays as it is. writable: the folder still takes changes.
  undo(projectId: string, runId: string, writable: (folder: string) => boolean): UndoneFiles {
    const out: UndoneFiles = { restored: [], removed: [], kept: [] };
    const dir = this.runDir(projectId, runId);
    const list = this.written(projectId, runId);
    const left: Written[] = [];
    for (const w of list) {
      if (!w.auto) { left.push(w); continue; }
      try {
        if (!writable(w.folder) || textHash(w.folder, w.path) !== w.wrote) throw new Error("changed since");
        if (w.existed && w.copy) {
          writeInside(w.folder, w.path, fs.readFileSync(path.join(dir, "files", ...w.copy.split("/"))));
          out.restored.push(w.path);
        } else {
          fs.rmSync(resolveForWrite(w.folder, w.path));
          out.removed.push(w.path);
        }
      } catch {
        out.kept.push(w.path);
        // No longer the app's to put back; the saved version stays where it is.
        left.push({ ...w, auto: false });
      }
    }
    if (list.length) writeJson(path.join(dir, "written.json"), left);
    return out;
  }

  // Runs older than KEEP_DAYS go, with what they replaced.
  private prune(): void {
    for (const project of fs.readdirSync(this.dir)) {
      for (const run of fs.readdirSync(path.join(this.dir, project))) {
        const dir = path.join(this.dir, project, run);
        const at = readJson<RunStart>(path.join(dir, "start.json"))?.at;
        if (at !== undefined && this.now() - at > KEEP_DAYS * 86_400_000) fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  }
}
