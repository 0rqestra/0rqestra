import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// What is put back after a command (held-folder.ts) may be the person's own change, made in their editor or terminal
// while the command ran. So the version that is taken away is first copied to the app's own folder, and the run says
// what was put back and where the copies are.

// `what`: in words. `kept`: the folder with the copies. `missed`: something has no copy.
export interface PutBack { what: string[]; kept: string | null; missed: boolean }

const COPY_BYTES = 16 * 1024 * 1024;
const COPY_FILES = 1000;
const KEEP_DAYS = 30;
const KEEP_FOLDERS = 500;
const NAME = /^\d{4}-\d{2}-\d{2}T[\d-]+Z-[0-9a-f]{8}$/;

// Set when the app starts (main.ts), to a folder in the app's data.
let base: string | null = null;
export function setPutBackFolder(folder: string | null): void {
  base = folder;
}

export class Copies {
  folder: string | null = null;
  missed = false;
  private bytes = 0;
  private files = 0;
  constructor(private readonly root: string) {}

  // Copies what is at `rel` now: a file, a folder with its files, or where a link leads (as text). The copies are plain
  // files, never programs, and under names no tool looks for (".git" becomes "_git"). Never throws.
  keep(rel: string): void {
    try {
      this.copy(rel);
    } catch {
      this.missed = true;
    }
  }

  private copy(rel: string): void {
    const from = path.join(this.root, ...rel.split("/"));
    const st = fs.lstatSync(from);
    if (st.isDirectory()) {
      for (const name of fs.readdirSync(from)) this.keep(`${rel}/${name}`);
      return;
    }
    if (++this.files > COPY_FILES) throw new Error("too many files");
    if (st.isSymbolicLink()) return this.write(rel, `A link to ${fs.readlinkSync(from)}\n`);
    const fd = fs.openSync(from, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    try {
      const now = fs.fstatSync(fd);
      if (!now.isFile() || this.bytes + now.size > COPY_BYTES) throw new Error("not copied");
      const data = fs.readFileSync(fd);
      this.bytes += data.length;
      this.write(rel, data);
    } finally {
      fs.closeSync(fd);
    }
  }

  private write(rel: string, data: Buffer | string): void {
    const to = path.join(this.open(), ...rel.split("/").map((p) => p.replace(/^\./, "_").replace(/[<>:"|?*\\]/g, "_")));
    fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
    fs.writeFileSync(to, data, { flag: "wx", mode: 0o600 });
  }

  private open(): string {
    if (this.folder) return this.folder;
    if (!base) throw new Error("no folder");
    fs.mkdirSync(base, { recursive: true, mode: 0o700 });
    prune(base);
    const folder = path.join(base, `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(4).toString("hex")}`);
    fs.mkdirSync(folder, { mode: 0o700 });
    fs.writeFileSync(path.join(folder, "where.txt"), `Orqestra put these files back as they were before a command in ${this.root}.\nThis is what was there after the command, or what you changed while it ran. A name that starts with a dot starts with "_" here.\n`, { flag: "wx", mode: 0o600 });
    return (this.folder = folder);
  }
}

// Copies older than KEEP_DAYS go, and the oldest when there are very many.
function prune(folder: string): void {
  try {
    const names = fs.readdirSync(folder).filter((n) => NAME.test(n)).sort();
    const oldest = new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
    names.forEach((n, i) => { if (n.slice(0, 10) < oldest || i < names.length - KEEP_FOLDERS) fs.rmSync(path.join(folder, n), { recursive: true, force: true }); });
  } catch { /* the next time */ }
}

const some = (what: string[]) => `${what.slice(0, 5).join(", ")}${what.length > 5 ? ` and ${what.length - 5} more` : ""}`;

// The line the person reads in the run.
export function putBackLine(p: PutBack): string {
  const copies = p.kept ? `If you made the change yourself, your version is in \`${p.kept}\`${p.missed ? " (not all of it could be copied)" : ""}.` : p.missed ? "No copy of the changed version could be kept." : "";
  return `Put back as before the command: ${some(p.what)}. ${copies}`.trim();
}
