import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readStoredText, writeStored } from "../stored-json";
import { scanWorkspace } from "../workspace/sync-policy";
import { liveWithheld, type LiveWithheld } from "./live-filter";

// The bridge from the builder's own working folder to the live copy (the Cloud mirror). One way: it reads
// the working folder and writes the mirror's files/; it never writes the working folder. Everything it
// copies passes the sync rules (scanWorkspace: built-in exclusions and the project's ignore files) AND the
// stricter live filter (live-filter.ts), so a held-back file never reaches Cloud. The mirror is then
// synchronized by the unchanged sync engine.
//
// A file is only copied when its content differs from what the mirror holds (hash), so a copy that is
// already in step makes no change and therefore no signal. A file in the mirror that someone else changed
// (its hash is neither what this bridge last wrote nor what the working folder holds) is left alone and
// reported as a clash. A file the bridge copied earlier and that is gone from the working folder is removed
// from the mirror; files it never copied are never removed.

const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
const MAX_FILE = 25 * 1024 * 1024;
// In place of a hash, for a file whose last copied version is not known: equal to no hash.
const UNKNOWN = "unknown";

// tooLarge: files over MAX_FILE, which are never copied (before Share they were skipped without a word).
export interface BridgeReport { copied: string[]; removed: string[]; clashes: string[]; withheld: { path: string; why: LiveWithheld }[]; unchanged: number; tooLarge?: { path: string; size: number }[] }

// Share (docs/superpowers/specs/2026-12-20-share-cloud-design.md): one pass for part of the folder, or a dry run.
// include: only these paths are looked at (a path outside it is neither copied nor removed nor reported).
// dry: nothing is written or removed; the report says what a real pass would do.
export interface CopyOptions { include?: (rel: string) => boolean; dry?: boolean }

export class LiveOutbox {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private watcher: fs.FSWatcher | null = null;
  private running: Promise<BridgeReport> | null = null;
  private again = false;
  private stopped = false;
  last: BridgeReport | null = null;

  constructor(private readonly o: { workDir: string; mirrorFiles: string; stateFile: string; debounceMs?: number | undefined; onReport?: (r: BridgeReport) => void }) {}

  // Throws when the record is there but cannot be read right now: without it a teammate's change in the live copy would
  // look like a file never copied before, and be written over. A damaged record says as little, so then every file in the
  // live copy counts as changed there by someone else until both sides hold the same again.
  private load(): { copied: Record<string, string>; damaged: boolean } {
    const text = readStoredText(this.o.stateFile);
    if (text === undefined) return { copied: {}, damaged: false };
    try {
      const copied = (JSON.parse(text) as { copied?: unknown } | null)?.copied;
      if (copied && typeof copied === "object" && !Array.isArray(copied)) return { copied: copied as Record<string, string>, damaged: false };
    } catch {
      /* damaged */
    }
    return { copied: Object.fromEntries(this.mirrored().map((rel) => [rel, UNKNOWN])), damaged: true };
  }

  // Every file in the live copy, as relative paths with forward slashes.
  private mirrored(): string[] {
    if (!fs.existsSync(this.o.mirrorFiles)) return [];
    return fs.readdirSync(this.o.mirrorFiles, { recursive: true, withFileTypes: true })
      .filter((d) => d.isFile())
      .map((d) => path.relative(this.o.mirrorFiles, path.join(d.parentPath, d.name)).split(path.sep).join("/"));
  }

  // A damaged record is kept beside the new one, and stays in place until the new one is written.
  private save(copied: Record<string, string>, damaged: boolean): void {
    if (damaged) fs.copyFileSync(this.o.stateFile, `${this.o.stateFile}.unreadable-${Date.now()}`);
    writeStored(this.o.stateFile, JSON.stringify({ copied }));
  }

  // Whether a file the scan did not return may still be there: it, or a folder above it, cannot be read right now.
  private unreadable(rel: string): boolean {
    const parts = rel.split("/");
    try {
      for (let i = 0; i < parts.length; i++) fs.readdirSync(path.join(this.o.workDir, ...parts.slice(0, i)));
      fs.lstatSync(path.join(this.o.workDir, ...parts));
      return false;
    } catch (error) {
      return !["ENOENT", "ENOTDIR"].includes(String((error as NodeJS.ErrnoException).code));
    }
  }

  // One pass over the working folder. Safe to run any time; idempotent.
  copyOnce(opts: CopyOptions = {}): BridgeReport {
    const { include, dry = false } = opts;
    const report: BridgeReport = { copied: [], removed: [], clashes: [], withheld: [], unchanged: 0 };
    // The folder itself is away (a drive that is not connected, a folder being moved): that says nothing about
    // its files, and a removal here would reach every teammate.
    if (!fs.existsSync(this.o.workDir)) return report;
    const { copied, damaged } = this.load();
    const present = new Set<string>();
    const scan = scanWorkspace(this.o.workDir);
    for (const s of scan.skipped) if (s.reason === "secret" && (!include || include(s.rel))) report.withheld.push({ path: s.rel, why: "secret" });
    for (const f of scan.files) {
      if (include && !include(f.rel)) continue;
      if (f.size > MAX_FILE) {
        // Not gone: the version copied before it grew stays.
        present.add(f.rel);
        (report.tooLarge ??= []).push({ path: f.rel, size: f.size });
        continue;
      }
      let data: Buffer;
      try {
        data = fs.readFileSync(path.join(this.o.workDir, ...f.rel.split("/")));
      } catch {
        // Locked by another program, or removed since the scan: the next pass sees which.
        present.add(f.rel);
        continue;
      }
      const why = liveWithheld(f.rel, data.subarray(0, 8192));
      if (why) {
        report.withheld.push({ path: f.rel, why });
        continue;
      }
      present.add(f.rel);
      const mine = sha(data);
      const target = path.join(this.o.mirrorFiles, ...f.rel.split("/"));
      let there: string | null;
      try {
        if (fs.lstatSync(target).isSymbolicLink()) continue;
        there = sha(fs.readFileSync(target));
      } catch {
        there = null;
      }
      if (there === mine) {
        copied[f.rel] = mine;
        report.unchanged++;
        continue;
      }
      // The mirror holds something this bridge did not write since: someone changed it there. Never overwritten.
      // (A file the bridge has not copied before is adopted: the working folder is the source.)
      if (there !== null && copied[f.rel] !== undefined && there !== copied[f.rel]) {
        report.clashes.push(f.rel);
        continue;
      }
      if (!dry) {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        const tmp = `${target}.${crypto.randomBytes(4).toString("hex")}.orqestra-tmp`;
        fs.writeFileSync(tmp, data);
        fs.renameSync(tmp, target);
      }
      copied[f.rel] = mine;
      report.copied.push(f.rel);
    }
    for (const rel of Object.keys(copied)) {
      if (present.has(rel) || (include && !include(rel)) || this.unreadable(rel)) continue;
      const target = path.join(this.o.mirrorFiles, ...rel.split("/"));
      try {
        // Only what this bridge wrote and nobody changed since.
        if (sha(fs.readFileSync(target)) === copied[rel]) {
          if (!dry) fs.rmSync(target, { force: true });
          report.removed.push(rel);
        }
      } catch {
        /* already gone */
      }
      delete copied[rel];
    }
    if (dry) return report;
    this.save(copied, damaged);
    this.last = report;
    this.o.onReport?.(report);
    return report;
  }

  start(): void {
    this.stopped = false;
    try {
      this.watcher = fs.watch(this.o.workDir, { recursive: true }, (_e, name) => {
        const n = String(name ?? "");
        if (/(^|[\\/])(\.git|node_modules)([\\/]|$)/.test(n) || /\.orqestra-tmp$/.test(n)) return;
        this.trigger();
      });
      this.watcher.on("error", () => undefined);
    } catch {
      /* no file watching here */
    }
    this.trigger(0);
  }

  stop(): void {
    this.stopped = true;
    this.watcher?.close();
    this.watcher = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  trigger(delay = this.o.debounceMs ?? 2500): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, delay);
    (this.timer as NodeJS.Timeout).unref?.();
  }

  async run(): Promise<BridgeReport> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      let r: BridgeReport = { copied: [], removed: [], clashes: [], withheld: [], unchanged: 0 };
      do {
        this.again = false;
        try {
          r = this.copyOnce();
        } catch {
          /* tried again at the next change */
        }
      } while (this.again && !this.stopped);
      return r;
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }
}
