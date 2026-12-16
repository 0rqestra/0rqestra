import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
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

export interface BridgeReport { copied: string[]; removed: string[]; clashes: string[]; withheld: { path: string; why: LiveWithheld }[]; unchanged: number }

export class LiveOutbox {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private watcher: fs.FSWatcher | null = null;
  private running: Promise<BridgeReport> | null = null;
  private again = false;
  private stopped = false;
  last: BridgeReport | null = null;

  constructor(private readonly o: { workDir: string; mirrorFiles: string; stateFile: string; debounceMs?: number | undefined; onReport?: (r: BridgeReport) => void }) {}

  private load(): Record<string, string> {
    try {
      const v = JSON.parse(fs.readFileSync(this.o.stateFile, "utf8")) as { copied?: Record<string, string> };
      return v.copied && typeof v.copied === "object" ? v.copied : {};
    } catch {
      return {};
    }
  }

  private save(copied: Record<string, string>): void {
    fs.mkdirSync(path.dirname(this.o.stateFile), { recursive: true });
    const tmp = `${this.o.stateFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ copied }));
    fs.renameSync(tmp, this.o.stateFile);
  }

  // One pass over the working folder. Safe to run any time; idempotent.
  copyOnce(): BridgeReport {
    const report: BridgeReport = { copied: [], removed: [], clashes: [], withheld: [], unchanged: 0 };
    const copied = this.load();
    const present = new Set<string>();
    const scan = scanWorkspace(this.o.workDir);
    for (const s of scan.skipped) if (s.reason === "secret") report.withheld.push({ path: s.rel, why: "secret" });
    for (const f of scan.files) {
      if (f.size > MAX_FILE) continue;
      let data: Buffer;
      try {
        data = fs.readFileSync(path.join(this.o.workDir, ...f.rel.split("/")));
      } catch {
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
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const tmp = `${target}.${crypto.randomBytes(4).toString("hex")}.orqestra-tmp`;
      fs.writeFileSync(tmp, data);
      fs.renameSync(tmp, target);
      copied[f.rel] = mine;
      report.copied.push(f.rel);
    }
    for (const rel of Object.keys(copied)) {
      if (present.has(rel)) continue;
      const target = path.join(this.o.mirrorFiles, ...rel.split("/"));
      try {
        // Only what this bridge wrote and nobody changed since.
        if (sha(fs.readFileSync(target)) === copied[rel]) {
          fs.rmSync(target, { force: true });
          report.removed.push(rel);
        }
      } catch {
        /* already gone */
      }
      delete copied[rel];
    }
    this.save(copied);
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
