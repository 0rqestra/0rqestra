import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { RemoteWorkspaceError, type SyncBackend } from "../workspace/remote-workspace";
import { syncablePath } from "../workspace/sync-policy";
import { diffLines, type DiffResult } from "./live-diff";
import { liveExclusion, looksLikeKey } from "./live-filter";

// The change feed of a shared project's live copy, as one member sees it (builder or partner). It is built
// from the workspace's ordered change log (workspace_changes: path, hash, who, when), which is metadata
// only: reading it never downloads a file. A file's content is fetched the first time it is opened and then
// kept by its hash. It keeps what the person last saw of each file, so a diff shows what changed since.
//
// This never writes into any project folder, never sends anything, and a signal only ever makes it READ.

const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
const MAX_CACHE = 300;
const MAX_VIEW_BYTES = 2 * 1024 * 1024;

export type LiveStatus = "same" | "new" | "changed" | "deleted";
export interface LiveEntry { path: string; sha: string | null; size: number | null; status: LiveStatus; by: string | null; byName: string | null; at: number | null; unseen: boolean }
export interface LiveFile {
  path: string;
  sha: string;
  text: string | null;
  binary: boolean;
  size: number;
  withheld: string | null;
  tooLarge: boolean;
  diff: DiffResult | null;
  // false: the version the person saw before is no longer stored, so the diff shows the whole file as new.
  baseKnown: boolean;
  by: string | null;
  byName: string | null;
  at: number | null;
}

interface State { cursor: number | null; tree: Record<string, { sha: string | null; size: number | null; status: LiveStatus; by: string | null; at: number | null }>; seen: Record<string, string>; hidden: number }

export interface LiveFeedOptions { backend: SyncBackend; dir: string; nameOf?: (userId: string | null) => string | null; now?: () => number; paused?: () => boolean }

export class LiveFeed {
  private s: State;
  private readonly stateFile: string;
  private readonly cacheDir: string;
  private readonly now: () => number;
  private reading: Promise<void> | null = null;
  private next: Promise<void> | null = null;
  // How many reads of the change log this feed has made (the traffic test counts them).
  reads = 0;
  contentFetches = 0;

  constructor(private readonly o: LiveFeedOptions) {
    this.stateFile = path.join(o.dir, "feed.json");
    this.cacheDir = path.join(o.dir, "cache");
    this.now = o.now ?? Date.now;
    this.s = this.load();
  }

  private load(): State {
    try {
      const v = JSON.parse(fs.readFileSync(this.stateFile, "utf8")) as Partial<State>;
      return { cursor: Number.isSafeInteger(v.cursor) ? (v.cursor as number) : null, tree: v.tree && typeof v.tree === "object" ? v.tree : {}, seen: v.seen && typeof v.seen === "object" ? v.seen : {}, hidden: Number(v.hidden) || 0 };
    } catch {
      return { cursor: null, tree: {}, seen: {}, hidden: 0 };
    }
  }

  private save(): void {
    fs.mkdirSync(this.o.dir, { recursive: true });
    const tmp = `${this.stateFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.s));
    fs.renameSync(tmp, this.stateFile);
  }

  private shown(p: string): boolean {
    return syncablePath(p) !== null && liveExclusion(p) === null;
  }

  // Reads what changed since the last read (the first time: the file list). Never downloads content. Asked for
  // while a read is running, it reads once more afterwards: the running one may already have its answer, without
  // the change this call is about.
  refresh(): Promise<void> {
    if (this.o.paused?.()) return Promise.resolve();
    if (this.reading) {
      return (this.next ??= this.reading.catch(() => undefined).then(() => {
        this.next = null;
        return this.refresh();
      }));
    }
    this.reading = (async () => {
      this.reads++;
      if (this.s.cursor === null) await this.initial();
      else await this.incremental();
      this.save();
    })().finally(() => {
      this.reading = null;
    });
    return this.reading;
  }

  private async initial(): Promise<void> {
    // The version first: a change that comes between the two is then read again, instead of never.
    const page = await this.o.backend.changes(Number.MAX_SAFE_INTEGER, 1);
    const files = await this.o.backend.list();
    if (this.o.paused?.()) return;
    this.s.tree = {};
    this.s.hidden = 0;
    for (const f of files) {
      if (!this.shown(f.path)) {
        this.s.hidden++;
        continue;
      }
      this.s.tree[f.path] = { sha: f.sha256, size: f.size, status: "same", by: f.updatedBy, at: f.updatedAt ? Date.parse(f.updatedAt) || null : null };
    }
    this.s.cursor = page.head;
  }

  private async incremental(): Promise<void> {
    for (let pages = 0; pages < 20; pages++) {
      const page = await this.o.backend.changes(this.s.cursor ?? 0, 500);
      if (this.o.paused?.()) return;
      if (page.resync) {
        await this.relist(page.head);
        return;
      }
      for (const e of page.events) {
        const at = e.at ? Date.parse(e.at) || this.now() : this.now();
        if (e.kind === "put" && this.shown(e.path)) this.put(e.path, e.sha256, e.size, e.actor, at);
        else if (e.kind === "delete" && this.shown(e.path)) this.drop(e.path, e.actor, at);
        else if (e.kind === "rename" && e.from) {
          if (this.shown(e.from)) this.drop(e.from, e.actor, at);
          if (this.shown(e.path)) this.put(e.path, e.sha256, e.size, e.actor, at);
        }
      }
      const cursor = this.s.cursor ?? 0;
      if (page.last > cursor) {
        this.s.cursor = page.last;
        if (page.last < page.head) continue;
      }
      this.s.cursor = Math.max(this.s.cursor ?? 0, page.head);
      return;
    }
  }

  private put(rel: string, hash: string | null, size: number | null, by: string | null, at: number): void {
    if (!hash) return;
    const before = this.s.tree[rel];
    const known = before && before.status !== "deleted";
    if (known && before.sha === hash) return;
    this.s.tree[rel] = { sha: hash, size, status: known ? (before.status === "new" ? "new" : "changed") : "new", by, at };
  }

  private drop(rel: string, by: string | null, at: number): void {
    const before = this.s.tree[rel];
    if (!before || before.status === "deleted") return;
    if (before.status === "new") delete this.s.tree[rel];
    else this.s.tree[rel] = { sha: null, size: null, status: "deleted", by, at };
  }

  private async relist(head: number): Promise<void> {
    const files = await this.o.backend.list();
    if (this.o.paused?.()) return;
    const now = this.now();
    const seen = new Set<string>();
    for (const f of files) {
      if (!this.shown(f.path)) continue;
      seen.add(f.path);
      this.put(f.path, f.sha256, f.size, f.updatedBy, f.updatedAt ? Date.parse(f.updatedAt) || now : now);
    }
    for (const rel of Object.keys(this.s.tree)) if (!seen.has(rel)) this.drop(rel, null, now);
    this.s.cursor = head;
  }

  tree(): LiveEntry[] {
    return Object.entries(this.s.tree)
      .map(([p, e]) => ({ path: p, sha: e.sha, size: e.size, status: e.status, by: e.by, byName: this.o.nameOf?.(e.by) ?? null, at: e.at, unseen: e.status !== "same" && e.sha !== (this.s.seen[p] ?? null) }))
      .sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  hiddenCount(): number {
    return this.s.hidden;
  }

  head(): number | null {
    return this.s.cursor;
  }

  private cacheFile(hash: string): string {
    return path.join(this.cacheDir, `${hash}.bin`);
  }

  private readCache(hash: string): Buffer | null {
    try {
      const d = fs.readFileSync(this.cacheFile(hash));
      return sha(d) === hash ? d : null;
    } catch {
      return null;
    }
  }

  private writeCache(hash: string, data: Buffer): void {
    fs.mkdirSync(this.cacheDir, { recursive: true });
    const f = this.cacheFile(hash);
    if (fs.existsSync(f)) return;
    fs.writeFileSync(`${f}.tmp`, data);
    fs.renameSync(`${f}.tmp`, f);
    const all = fs.readdirSync(this.cacheDir).filter((n) => n.endsWith(".bin"));
    if (all.length > MAX_CACHE) {
      const oldest = all.map((n) => ({ n, t: fs.statSync(path.join(this.cacheDir, n)).mtimeMs })).sort((a, b) => a.t - b.t).slice(0, all.length - MAX_CACHE);
      for (const x of oldest) fs.rmSync(path.join(this.cacheDir, x.n), { force: true });
    }
  }

  private async content(rel: string, hash: string): Promise<Buffer | null> {
    const hit = this.readCache(hash);
    if (hit) return hit;
    try {
      this.contentFetches++;
      const got = await this.o.backend.getVersion(rel, hash);
      if (sha(got.data) !== hash) return null;
      this.writeCache(hash, got.data);
      return got.data;
    } catch (error) {
      if (error instanceof RemoteWorkspaceError && error.code === "not_found") return null;
      throw error;
    }
  }

  // The file as it is now, read-only, with the diff against what this person last saw. Content is fetched
  // here, the first time, and nowhere else.
  async open(rel: string): Promise<LiveFile> {
    const safe = syncablePath(rel);
    const e = safe ? this.s.tree[safe] : undefined;
    if (!safe || !e || !e.sha) throw new Error("That file is not in the live copy.");
    const base: Omit<LiveFile, "text" | "binary" | "diff" | "withheld" | "tooLarge" | "baseKnown" | "size"> = { path: safe, sha: e.sha, by: e.by, byName: this.o.nameOf?.(e.by) ?? null, at: e.at };
    const data = await this.content(safe, e.sha);
    if (!data) return { ...base, text: null, binary: false, size: e.size ?? 0, withheld: "That version is no longer stored.", tooLarge: false, diff: null, baseKnown: false };
    if (looksLikeKey(data.subarray(0, 8192))) return { ...base, text: null, binary: false, size: data.length, withheld: "Held back: it looks like it contains a key.", tooLarge: false, diff: null, baseKnown: false };
    const binary = data.subarray(0, 8000).includes(0);
    if (binary || data.length > MAX_VIEW_BYTES) return { ...base, text: null, binary, size: data.length, withheld: null, tooLarge: !binary, diff: null, baseKnown: true };
    const seenHash = this.s.seen[safe] ?? null;
    let before: Buffer | null = null;
    let baseKnown = true;
    if (seenHash && seenHash !== e.sha) {
      before = this.readCache(seenHash);
      if (!before) {
        try {
          before = await this.o.backend.storedVersion(safe, seenHash);
        } catch {
          baseKnown = false;
        }
      }
    }
    const diff = seenHash === e.sha ? null : diffLines(seenHash && before ? before : null, data);
    return { ...base, text: data.toString("utf8"), binary: false, size: data.length, withheld: null, tooLarge: false, diff, baseKnown };
  }

  // The person has looked at this version: later diffs start from it.
  markSeen(rel: string): void {
    const e = this.s.tree[rel];
    if (!e?.sha) return;
    this.s.seen[rel] = e.sha;
    if (e.status !== "deleted") this.s.tree[rel] = { ...e, status: "same" };
    this.save();
  }

  markAllSeen(): void {
    for (const [p, e] of Object.entries(this.s.tree)) {
      if (e.status === "deleted") delete this.s.tree[p];
      else if (e.sha) {
        this.s.seen[p] = e.sha;
        this.s.tree[p] = { ...e, status: "same" };
      }
    }
    this.save();
  }
}
