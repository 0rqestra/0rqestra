import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// The project folder an agent works in, and nothing outside it. Every file tool goes through here:
// - a path is always relative to the folder; `..`, another drive or an absolute path outside it is refused;
// - a symbolic link that leads out of the folder is refused, and nothing is ever written through a link;
// - secrets (.env files, keys, credentials) are never read or written, and .git is changed only through the git tool.
// The folder itself is resolved once, to its real path, and may not be a link.

export const SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", "out", ".next", ".nuxt", "target", "__pycache__", ".venv", "venv", "coverage", ".turbo", ".cache", "release"]);

const SECRET_NAME = /^(\.env(\..+)?|.*\.(pem|key|p12|pfx|keystore|jks)|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|\.npmrc|\.pypirc|\.netrc|\.git-credentials|credentials(\.json)?|secrets?\.(json|ya?ml|toml)|service-account.*\.json)$/i;
const SAFE_ENV = /^\.env\.(example|sample|template|defaults)$/i;
const SECRET_DIR = new Set([".ssh", ".aws", ".gnupg", ".azure", ".kube", ".docker"]);

// The name a path part has on every file system the app runs on: some ignore case, dots and spaces at the end, or what
// follows a colon, so those spellings name the same file.
export const plainName = (part: string) => part.toLowerCase().replace(/:.*$/, "").replace(/[. ]+$/, "");
export const isGitName = (part: string) => /^(\.git|git~\d+)$/.test(plainName(part));

export function isSecretPath(rel: string): boolean {
  const parts = rel.split("/");
  if (parts.some((p) => SECRET_DIR.has(plainName(p)))) return true;
  // Also the name as it is written: on macOS and Linux a colon is part of it ("prod:server.pem").
  const name = parts[parts.length - 1] ?? "";
  return [name, plainName(name)].some((n) => SECRET_NAME.test(n) && !SAFE_ENV.test(n));
}

// Files and folders at the top of a project that configure the person's own tools: Claude Code, Codex, agy and Gemini,
// Cursor, VS Code, dev containers, direnv. Several of them can make that tool start a program (hooks, MCP servers,
// tasks run when a folder opens, an .envrc run on cd), on this computer and outside any sandbox. Agents do not change
// them: the file tools refuse, a sandboxed command's changes to them are put back (protectedSnapshot), and a cloud run
// never publishes them.
export const TOOL_CONFIG = [".claude", ".mcp.json", ".codex", ".gemini", ".agent", ".agents", ".cursor", ".vscode", ".idea", ".devcontainer", ".envrc"];

export function isToolConfigPath(rel: string): boolean {
  const first = plainName(rel.replace(/\\/g, "/").split("/")[0]!);
  return TOOL_CONFIG.includes(first);
}

// What the tool-config entries at the top of `root` hold now, to put back after a command. Links are kept as links.
// What is over the limit, or the person themselves cannot read, is only noted (its size and times): it can be seen to be
// new or changed, but not put back.
export type ProtectedSnapshot = Map<string, Buffer | { link: string } | { noted: string } | "dir">;

const SNAPSHOT_LIMIT = 8 * 1024 * 1024;
type Kept = ProtectedSnapshot extends Map<string, infer V> ? V : never;
const isNoted = (v: Kept | undefined) => typeof v === "object" && "noted" in v;

// `mayOpen`: whether something that cannot be read may be made readable first (a command may have closed it).
export function protectedSnapshot(root: string, mayOpen: (rel: string) => boolean = () => false): ProtectedSnapshot {
  const out: ProtectedSnapshot = new Map();
  let bytes = 0;
  // Level by level: the settings themselves lie near the top, so a large folder further down never uses up the limit first.
  const queue: [rel: string, depth: number][] = fs.readdirSync(root).filter((n) => TOOL_CONFIG.includes(n.toLowerCase())).map((n) => [n, 0]);
  for (let i = 0; i < queue.length; i++) {
    const [rel, depth] = queue[i]!;
    const full = path.join(root, ...rel.split("/"));
    let st: fs.Stats;
    try { st = fs.lstatSync(full); } catch { continue; }
    if (st.isSymbolicLink()) { out.set(rel, { link: fs.readlinkSync(full) }); continue; }
    const noted = { noted: `${st.size} ${st.mtimeMs} ${st.ctimeMs}` };
    const read = <T>(get: () => T): T | null => {
      try { return get(); } catch { /* below */ }
      if (!mayOpen(rel)) return null;
      try { fs.chmodSync(full, 0o700); return get(); } catch { return null; }
    };
    if (st.isDirectory()) {
      const names = depth > 6 ? null : read(() => fs.readdirSync(full));
      out.set(rel, names ? "dir" : noted);
      for (const name of names ?? []) queue.push([`${rel}/${name}`, depth + 1]);
      continue;
    }
    if (st.isFile() && bytes + st.size <= SNAPSHOT_LIMIT) {
      const data = read(() => fs.readFileSync(full));
      bytes += data?.length ?? 0;
      out.set(rel, data ?? noted);
    } else out.set(rel, noted);
  }
  return out;
}

// Puts the tool-config entries back as they were in `before`; returns what was changed (empty when nothing). What was
// only noted (too large, or not readable) is left as it is now, and said to be so when it changed.
// `keep` is told of each file before it is removed or replaced.
export function restoreProtected(root: string, before: ProtectedSnapshot, keep?: (rel: string) => void): string[] {
  // What was only noted, or lies in a folder that was: there is no copy of it, so it is never opened or removed.
  const unknown = (rel: string) => rel.split("/").some((_, i, parts) => isNoted(before.get(parts.slice(0, i + 1).join("/"))));
  const after = protectedSnapshot(root, (rel) => !unknown(rel));
  const same = (a: Kept, b: Kept) => a === b || (Buffer.isBuffer(a) && Buffer.isBuffer(b) ? a.equals(b) : !Buffer.isBuffer(a) && !Buffer.isBuffer(b) && JSON.stringify(a) === JSON.stringify(b));
  const lost: string[] = [];
  const changed = new Set<string>();
  for (const [rel, now] of after) if (!before.has(rel) || !same(before.get(rel)!, now)) changed.add(rel);
  for (const rel of before.keys()) if (!after.has(rel)) changed.add(rel);
  for (const rel of [...changed]) {
    if (!unknown(rel)) continue;
    changed.delete(rel);
    lost.push(`${rel} (changed, but could not be put back)`);
  }
  if (!changed.size) return lost.sort();
  // A command may have closed the folder for changes: then it is opened first. One entry that cannot be put back never
  // stops the others.
  const failed = new Set<string>();
  const attempt = (rel: string, full: string, change: () => void) => {
    try {
      try { change(); } catch { fs.chmodSync(path.dirname(full), 0o700); change(); }
    } catch {
      failed.add(rel);
    }
  };
  // Remove what is new or different (deepest first), then write back what was there.
  for (const rel of [...changed].sort((a, b) => b.length - a.length)) {
    const full = path.join(root, ...rel.split("/"));
    const was = before.get(rel);
    if (was === "dir" && after.get(rel) === "dir") continue;
    if (after.has(rel) && after.get(rel) !== "dir") keep?.(rel);
    attempt(rel, full, () => fs.rmSync(full, { recursive: true, force: true }));
  }
  for (const [rel, was] of [...before].sort((a, b) => a[0].length - b[0].length)) {
    const full = path.join(root, ...rel.split("/"));
    if (was === "dir") attempt(rel, full, () => fs.mkdirSync(full, { recursive: true }));
    else if (!changed.has(rel) || failed.has(rel)) continue;
    else if (Buffer.isBuffer(was)) attempt(rel, full, () => fs.writeFileSync(full, was));
    else if ("link" in was) attempt(rel, full, () => fs.symlinkSync(was.link, full));
  }
  for (const rel of failed) {
    changed.delete(rel);
    lost.push(`${rel} (changed, but could not be put back)`);
  }
  return [...changed, ...lost].sort();
}

export class GuardError extends Error {}

// The bytes of a plain file, only when the file that was opened lies inside `root` (its real path). The check is made on
// the open file, not on the name, so it holds also when something else changes the folder at the same time.
// `rel` is where the file really is, relative to the folder.
export function readInside(root: string, full: string): { data: Buffer; rel: string } {
  const fd = fs.openSync(full, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    let real: string;
    if (process.platform === "linux") real = fs.readlinkSync(`/proc/self/fd/${fd}`);
    else {
      real = fs.realpathSync.native(full);
      const named = fs.lstatSync(real, { bigint: true });
      // Windows does not report the same numbers for a file by name and by handle in every version.
      if (process.platform !== "win32" && (named.ino !== opened.ino || named.dev !== opened.dev)) throw new GuardError("The file changed while it was read. Try again.");
    }
    const rel = path.relative(fs.realpathSync.native(root), real);
    if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new GuardError("The file leads outside the project folder.");
    if (!opened.isFile()) throw new GuardError("That is not a plain file.");
    return { data: fs.readFileSync(fd), rel: rel.split(path.sep).join("/") };
  } finally {
    fs.closeSync(fd);
  }
}

// Read when used: the web version has no such constants.
const noFollow = () => fs.constants.O_NOFOLLOW ?? 0;

export class WorkspaceGuard {
  readonly root: string;

  constructor(folder: string) {
    let st: fs.Stats;
    try {
      st = fs.lstatSync(folder);
    } catch {
      throw new GuardError("The project folder does not exist.");
    }
    if (st.isSymbolicLink()) throw new GuardError("The project folder may not be a link.");
    if (!st.isDirectory()) throw new GuardError("The project folder is not a folder.");
    this.root = fs.realpathSync.native(folder);
  }

  // The path relative to the folder, with forward slashes; "" is the folder itself.
  relative(input: unknown): string {
    if (typeof input !== "string" || input.length > 500 || input.includes("\0")) throw new GuardError("A path must be a short text.");
    const raw = input.trim().replace(/\\/g, "/");
    const absolute = path.isAbsolute(raw) || /^[A-Za-z]:\//.test(raw);
    let full = absolute ? path.resolve(raw) : path.resolve(this.root, raw || ".");
    // macOS /var -> /private/var and Windows short paths (RUNNER~1) can name the same folder
    // with a different spelling. Canonicalize absolute inputs before comparing to the real root.
    if (absolute) {
      try { full = fs.realpathSync.native(full); } catch { /* a new file can still be resolved lexically */ }
    }
    const rel = path.relative(this.root, full);
    if (rel === "") return "";
    if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new GuardError(`${input} is outside the project folder.`);
    return rel.split(path.sep).join("/");
  }

  // The full path for reading. Links are followed only while they stay inside the folder.
  forRead(input: unknown): { rel: string; full: string } {
    const rel = this.relative(input);
    if (isSecretPath(rel)) throw new GuardError(`${rel} may hold secrets, so agents do not read it.`);
    const full = rel ? path.join(this.root, ...rel.split("/")) : this.root;
    let real: string;
    try {
      real = fs.realpathSync.native(full);
    } catch {
      return { rel, full };
    }
    const back = path.relative(this.root, real);
    if (back.startsWith("..") || path.isAbsolute(back)) throw new GuardError(`${rel} leads outside the project folder.`);
    if (isSecretPath(back.split(path.sep).join("/"))) throw new GuardError(`${rel} may hold secrets, so agents do not read it.`);
    return { rel, full };
  }

  // The full path for writing: never through a link, never a secret, never inside .git.
  forWrite(input: unknown): { rel: string; full: string } {
    const rel = this.relative(input);
    if (!rel) throw new GuardError("Name a file, not the folder itself.");
    const check = (p: string) => {
      if (isSecretPath(p)) throw new GuardError(`${p} may hold secrets, so agents do not write it. Ask the person to do it.`);
      if (p.split("/").some(isGitName)) throw new GuardError("Use the git tool for .git.");
      if (isToolConfigPath(p)) throw new GuardError(`${p.split("/")[0]} configures the person's own tools (it can make them run programs on this computer), so agents do not change it. Ask the person.`);
    };
    check(rel);
    let current = this.root;
    let there = this.root;
    for (const part of rel.split("/")) {
      current = path.join(current, part);
      let st: fs.Stats;
      try {
        st = fs.lstatSync(current);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") break;
        throw error;
      }
      if (st.isSymbolicLink()) throw new GuardError(`${rel} goes through a link, so it is not written.`);
      there = current;
    }
    // What is there already, by its real name (a short Windows name can stand for another one).
    const real = path.relative(this.root, fs.realpathSync.native(there));
    if (real) check(real.split(path.sep).join("/"));
    return { rel, full: path.join(this.root, ...rel.split("/")) };
  }

  // Writes a file (whole, through a temporary one beside it), making the folders on the way. The path is checked once more here.
  replaceFile(input: unknown, content: string): void {
    this.inFolderOf(input, true, (dir, name) => {
      const tmp = path.join(dir, `${name}.orq-${randomBytes(6).toString("hex")}`);
      try {
        const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollow(), 0o666);
        try {
          // Where the opened file really is, before anything is written to it.
          if (process.platform !== "linux") this.sameFile(fd, tmp);
          fs.writeFileSync(fd, content, "utf8");
        } finally {
          fs.closeSync(fd);
        }
        fs.renameSync(tmp, path.join(dir, name));
      } catch (error) {
        fs.rmSync(tmp, { force: true });
        throw error;
      }
    });
  }

  // Deletes a file (a link itself, never what it leads to).
  removeFile(input: unknown): void {
    this.inFolderOf(input, false, (dir, name) => fs.unlinkSync(path.join(dir, name)));
  }

  // Runs `act` on the folder a file lies in. On Linux that folder is held open from the project folder and down, one
  // step at a time and never through a link, and `act` works on the open folder: what happens to the names meanwhile
  // changes nothing. Node offers no such thing elsewhere; there the path is checked right before.
  private inFolderOf(input: unknown, make: boolean, act: (dir: string, name: string) => void): void {
    const { rel, full } = this.forWrite(input);
    const parts = rel.split("/");
    const name = parts.pop()!;
    if (process.platform !== "linux") {
      if (make) {
        fs.mkdirSync(path.dirname(full), { recursive: true });
        this.forWrite(rel);
      }
      return act(path.dirname(full), name);
    }
    const open = (p: string) => fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | noFollow());
    let fd = open(this.root);
    try {
      for (const part of parts) {
        const at = `/proc/self/fd/${fd}/${part}`;
        if (make) {
          try { fs.mkdirSync(at); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
        }
        let next: number;
        try {
          next = open(at);
        } catch (error) {
          if (["ELOOP", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw new GuardError(`${rel} goes through a link or a file, so it is not written.`);
          throw error;
        }
        fs.closeSync(fd);
        fd = next;
      }
      act(`/proc/self/fd/${fd}`, name);
    } finally {
      fs.closeSync(fd);
    }
  }

  private sameFile(fd: number, file: string): void {
    const real = fs.realpathSync.native(file);
    const rel = path.relative(this.root, real);
    const opened = fs.fstatSync(fd, { bigint: true });
    const named = fs.lstatSync(real, { bigint: true });
    // Windows does not report the same numbers for a file by name and by handle in every version.
    const other = process.platform !== "win32" && (named.ino !== opened.ino || named.dev !== opened.dev);
    if (other || !rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new GuardError("The folder changed while the file was written. Try again.");
  }
}
