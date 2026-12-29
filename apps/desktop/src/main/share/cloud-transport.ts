// The Cloud transport: Share through the existing bridge (LiveOutbox) and sync engine. The bridge is not rewritten: Share runs it once, for the
// area's folders (plan: a dry run, send: the real pass), and then asks the engine to upload. Every file passes the sync rules and the stricter live filter
// (live-filter.ts) before it is copied, so a held-back file never reaches Cloud. Files whose content did not change (hash) are skipped.

import fs from "node:fs";
import path from "node:path";
import { LiveOutbox } from "../live/live-outbox";
import { scanWorkspace } from "../workspace/sync-policy";
import { pathsOverlap } from "../teams/reservations";
import { SHARE_LIMITS, type IncomingSet, type ShareOutcome, type SharePlan, type ShareTransport } from "./transport";

export interface UploadResult { uploaded: string[]; conflicts: { path: string; reason: string }[]; full: string | null; waitingRemovals?: string[] }

export interface CloudShareDeps {
  // The person's own working folder (null: this project has none on this computer) and the Cloud copy's files/ folder.
  workDir: string | null;
  mirrorFiles: string;
  stateFile: string;
  // null: the person may share; otherwise one line of why not (viewer, live view on, Cloud not ready).
  unavailable: string | null;
  // null: files can be brought in from the live copy; otherwise one line of why not (Cloud not ready).
  receiveBlocked?: string | null;
  // Room left in the project's storage in bytes, or null when unknown.
  freeBytes: number | null;
  // One sync cycle (the same "Sync now" as in the workspace panel).
  upload: () => Promise<UploadResult>;
}

// Paths are repository paths with forward slashes everywhere in Share. A path that comes back with Windows separators (an engine report, a folder typed by hand)
// is read as the same path, so it matches the same file on every system.
const posix = (p: string) => p.replace(/\\/g, "/");
const inside = (paths: string[]) => (rel: string) => paths.some((p) => pathsOverlap(rel, p));
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(n >= 10 * 1024 * 1024 ? 0 : 1)} MB`;

export class CloudTransport implements ShareTransport {
  readonly kind = "cloud" as const;
  readonly receives = "auto" as const;

  constructor(private readonly d: CloudShareDeps) {}

  available(): { ok: true } | { ok: false; reason: string } {
    if (this.d.unavailable) return { ok: false, reason: this.d.unavailable };
    if (!this.d.workDir) return { ok: false, reason: "This project has no folder on this computer to share from." };
    return { ok: true };
  }

  private outbox(): LiveOutbox {
    return new LiveOutbox({ workDir: this.d.workDir!, mirrorFiles: this.d.mirrorFiles, stateFile: this.d.stateFile });
  }

  // The live copy's files for the area, for the shared apply step. Nothing is read from the person's own folder here; the apply step compares.
  async incoming(share: { paths?: string[] }): Promise<IncomingSet> {
    if (this.d.receiveBlocked) throw new Error(this.d.receiveBlocked);
    if (!this.d.workDir) throw new Error("This project has no folder on this computer to bring files into.");
    const inArea = inside((share.paths ?? []).map(posix));
    const files = scanWorkspace(this.d.mirrorFiles).files.filter((f) => inArea(f.rel));
    return { source: "live-copy", files: files.map((f) => ({ path: f.rel, base: null, theirs: () => fs.promises.readFile(path.join(this.d.mirrorFiles, ...f.rel.split("/"))) })) };
  }

  plan(rawPaths: string[]): SharePlan {
    const paths = rawPaths.map(posix);
    const a = this.available();
    if (!a.ok) throw new Error(a.reason);
    if (!paths.length) throw new Error("This area has no folders yet, so there is nothing to share.");
    const r = this.outbox().copyOnce({ include: inside(paths), dry: true });
    const toSend = r.copied.map((p) => ({ path: p, size: (() => { try { return fs.statSync(path.join(this.d.workDir!, ...p.split("/"))).size; } catch { return 0; } })() }));
    const bytes = toSend.reduce((n, f) => n + f.size, 0);
    let blocked: string | null = null;
    if (toSend.length > SHARE_LIMITS.maxFiles) blocked = `Too many files for one Share (${toSend.length}; the limit is ${SHARE_LIMITS.maxFiles}). Share a smaller part of the area.`;
    else if (bytes > SHARE_LIMITS.maxBytes) blocked = `Too much for one Share (${mb(bytes)}; the limit is ${mb(SHARE_LIMITS.maxBytes)}).`;
    else if (this.d.freeBytes !== null && bytes > this.d.freeBytes) blocked = `The project's cloud storage is full: ${mb(bytes)} to share, ${mb(Math.max(0, this.d.freeBytes))} left.`;
    return { paths, toSend, toRemove: r.removed, unchanged: r.unchanged, withheld: r.withheld, tooLarge: r.tooLarge ?? [], clashes: r.clashes, bytes, blocked };
  }

  // Copies exactly what the plan lists (a file that changed meanwhile is copied as it is now), then uploads, and says what is confirmed.
  async send(plan: SharePlan): Promise<ShareOutcome> {
    const none = (failed: NonNullable<ShareOutcome["failed"]>): ShareOutcome => ({ sent: [], removed: [], unchanged: plan.unchanged, withheld: plan.withheld, tooLarge: plan.tooLarge, clashes: [], pending: false, failed });
    const a = this.available();
    if (!a.ok) return none({ kind: "blocked", message: a.reason });
    if (plan.blocked) return none({ kind: "blocked", message: plan.blocked });
    // A file someone else changed in the live copy is looked at again, so it is reported, but the bridge never writes it.
    const allowed = new Set([...plan.toSend.map((f) => f.path), ...plan.toRemove, ...plan.clashes]);
    const r = this.outbox().copyOnce({ include: (rel) => allowed.has(rel) });
    const base = { removed: r.removed, unchanged: plan.unchanged, withheld: [...plan.withheld, ...r.withheld.filter((w) => !plan.withheld.some((x) => x.path === w.path))], tooLarge: plan.tooLarge };
    if (!r.copied.length && !r.removed.length) return { ...base, sent: [], clashes: r.clashes, pending: false };
    try {
      const u = await this.d.upload();
      const uploaded = new Set(u.uploaded.map(posix));
      const sent = r.copied.filter((p) => uploaded.has(p));
      const clashes = [...new Set([...r.clashes, ...u.conflicts.map((c) => posix(c.path))])];
      const pending = sent.length < r.copied.length;
      // Many removals at once wait for the person's confirmation: they are not removed for the others yet.
      const waiting = new Set((u.waitingRemovals ?? []).map(posix));
      const removed = r.removed.filter((p) => !waiting.has(p));
      return { ...base, removed, ...(removed.length < r.removed.length ? { waitingRemovals: r.removed.length - removed.length } : {}), sent, clashes, pending, ...(u.full ? { failed: { kind: "blocked" as const, message: u.full } } : {}) };
    } catch (error) {
      // The files are in the live copy; the engine uploads them by itself when the connection is back. Nothing is announced.
      return { ...base, sent: [], clashes: r.clashes, pending: r.copied.length > 0, failed: { kind: "offline", message: `Saved in your live copy, but not uploaded yet (${String((error as Error).message ?? error).slice(0, 120)}). It uploads when you are back online.` } };
    }
  }
}
