import { memoryRef } from "../team/orchestration-context";
import type { MissionResult } from "../team/mission";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// What each team run delivered to the project workspace, file by file, and what the app saw while it
// ran (each task's outcome, and every approved check that actually ran). Kept on this computer only
// (userData/access/changes/<project>.json) so a run's "Review changes" still works after a restart.
// Each delivery stores the hash of the workspace file right after the run wrote it, so a review can
// tell when a later run (or Undo) changed that file since; the content itself stays in the workspace.
//
// A run's detailed log (up to MAX_DETAILS answers) is most of the data and is read only when a person opens a run, so
// it is kept apart, one file per run (changes/<project>.details/<run>.jsonl), and each entry is added at its end. The
// project's file is written whole on every event of a run: with the logs in it, that grew with every run ever made.

export type ChangeState = "pending" | "applied" | "dismissed";

export interface ChangeEntry {
  path: string;
  runId: string;
  taskId: string;
  agentKey: string | undefined;
  agentName: string;
  // sha256 of the workspace file right after this run wrote it; null when it could not be read.
  hash: string | null;
  // Only for 0rqestra's own copy of a project: sha256 of that copy's file when the run wrote its own (null: there was none).
  base?: string | null;
  // Order of deliveries in the project: a higher seq is a later delivery.
  seq: number;
  at: string;
  state: ChangeState;
  appliedTo?: string;
}

export interface TaskOutcome { status: string; note?: string; approved?: boolean; problems?: string[] }
export interface CheckRecord { commandId: string; label: string; command: string; cwd: string; agent: string; exitCode: number | null; ended: string | null; at: string }
// Phase 6: the run's detailed log, by task and mission: each agent request's answer (cut), its outcome and usage, and
// each task's compact result. For a person following up a result; never sent to the Manager.
export interface DetailEntry { at: string; taskId: string; missionId?: string; kind: string; agent?: string; attempt?: number; outcome?: string; text?: string; tokens?: { input: number | null; output: number | null; cached?: number | null }; tool?: string; model?: string; timing?: { queueMs: number; firstOutputMs: number | null; durationMs: number } }
export interface RunRecord { tasks: Record<string, TaskOutcome>; checks: CheckRecord[]; finished?: string; held?: Record<string, string>; followUp?: boolean; details?: DetailEntry[]; results?: Record<string, unknown> }
export const MAX_DETAILS = 300;
export const DETAIL_TEXT = 4000;

interface LedgerFile { version: 1; seq: number; files: ChangeEntry[]; runs: Record<string, RunRecord> }

const MAX_ENTRIES = 600;
const MAX_RUNS = 200;
const PROJECT_ID = /^[A-Za-z0-9_-]{1,100}$/;

export class ChangeLedger {
  private readonly cache = new Map<string, LedgerFile>();
  // Lines in a run's log file, for the files this session has added to.
  private readonly lines = new Map<string, number>();

  // Without a folder the ledger lives in memory only (tests).
  constructor(private readonly dir: string | null) {}

  private file(projectId: string): string | null {
    if (!PROJECT_ID.test(projectId)) throw new Error("Unknown project.");
    return this.dir ? path.join(this.dir, `${projectId}.json`) : null;
  }

  private detailsDir(projectId: string): string | null {
    const file = this.file(projectId);
    return file ? file.replace(/\.json$/, ".details") : null;
  }

  // A hash, so a run id is never part of a path as it is.
  private detailsFile(projectId: string, runId: string): string | null {
    const dir = this.detailsDir(projectId);
    return dir ? path.join(dir, `${crypto.createHash("sha256").update(runId).digest("hex").slice(0, 32)}.jsonl`) : null;
  }

  private readDetails(file: string): DetailEntry[] {
    let text: string;
    try { text = fs.readFileSync(file, "utf8"); } catch (error) {
      // Only a log that is not there is empty: one that cannot be read right now must not be written over.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    return text.split("\n").flatMap((line): DetailEntry[] => {
      // A line the app was stopped in the middle of is left out.
      try { return line ? [JSON.parse(line) as DetailEntry] : []; } catch { return []; }
    });
  }

  private writeDetails(file: string, entries: DetailEntry[]): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, entries.map((e) => `${JSON.stringify(e)}\n`).join(""), "utf8");
    fs.renameSync(`${file}.tmp`, file);
    this.lines.set(file, entries.length);
  }

  // Logs an earlier version kept in the project's file move to their own files, once.
  private moveDetails(projectId: string, data: LedgerFile): void {
    let moved = false;
    for (const [runId, run] of Object.entries(data.runs)) {
      const file = this.detailsFile(projectId, runId);
      if (!file || !Array.isArray(run.details)) continue;
      try {
        const have = this.readDetails(file);
        const seen = new Set(have.map((e) => JSON.stringify(e)));
        this.writeDetails(file, [...have, ...run.details.filter((e) => !seen.has(JSON.stringify(e)))].slice(-MAX_DETAILS));
        delete run.details;
        moved = true;
      } catch {
        // Not moved (a full disk): it stays where it is and is moved another time.
      }
    }
    if (moved) try { this.save(projectId, data); } catch { /* saved with the next event */ }
  }

  private load(projectId: string): LedgerFile {
    const cached = this.cache.get(projectId);
    if (cached) return cached;
    let data: LedgerFile = { version: 1, seq: 0, files: [], runs: {} };
    const file = this.file(projectId);
    if (file) {
      try {
        const v = JSON.parse(fs.readFileSync(file, "utf8")) as LedgerFile;
        if (v && v.version === 1 && Array.isArray(v.files) && v.runs && typeof v.runs === "object") data = v;
      } catch {
        // Nothing recorded yet.
      }
    }
    this.cache.set(projectId, data);
    this.moveDetails(projectId, data);
    return data;
  }

  private save(projectId: string, data: LedgerFile): void {
    // Old, settled entries go first; pending ones are kept as long as possible.
    if (data.files.length > MAX_ENTRIES) {
      const settled = data.files.filter((f) => f.state !== "pending").sort((a, b) => a.seq - b.seq);
      const drop = new Set(settled.slice(0, data.files.length - MAX_ENTRIES));
      data.files = data.files.filter((f) => !drop.has(f));
    }
    const runIds = Object.keys(data.runs);
    if (runIds.length > MAX_RUNS) {
      const used = new Set(data.files.map((f) => f.runId));
      for (const id of runIds.slice(0, runIds.length - MAX_RUNS)) if (!used.has(id)) {
        delete data.runs[id];
        const log = this.detailsFile(projectId, id);
        if (!log) continue;
        this.lines.delete(log);
        // A log that cannot be removed now (open in another program) never stops the project's file from being saved.
        try { fs.rmSync(log, { force: true }); } catch { /* left behind */ }
      }
    }
    const file = this.file(projectId);
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(data), "utf8");
    fs.renameSync(temp, file);
  }

  private run(data: LedgerFile, runId: string): RunRecord {
    const r = data.runs[runId] ?? { tasks: {}, checks: [] };
    data.runs[runId] = r;
    return r;
  }

  // A delivery: a retry within the same run replaces that run's entry for the path.
  deliver(projectId: string, entry: Omit<ChangeEntry, "seq" | "at" | "state">): void {
    const data = this.load(projectId);
    data.seq += 1;
    const key = entry.path.toLowerCase();
    data.files = data.files.filter((f) => !(f.runId === entry.runId && f.path.toLowerCase() === key));
    data.files.push({ ...entry, seq: data.seq, at: new Date().toISOString(), state: "pending" });
    this.save(projectId, data);
  }

  task(projectId: string, runId: string, taskId: string, outcome: Partial<TaskOutcome>): void {
    const data = this.load(projectId);
    const r = this.run(data, runId);
    r.tasks[taskId] = { ...(r.tasks[taskId] ?? { status: "waiting" }), ...outcome };
    this.save(projectId, data);
  }

  check(projectId: string, runId: string, record: CheckRecord): void {
    const data = this.load(projectId);
    const r = this.run(data, runId);
    r.checks = [...r.checks, record].slice(-30);
    this.save(projectId, data);
  }

  detail(projectId: string, runId: string, entry: DetailEntry): void {
    const data = this.load(projectId);
    const kept = { ...entry, ...(entry.text ? { text: entry.text.slice(0, DETAIL_TEXT) } : {}) };
    const file = this.detailsFile(projectId, runId);
    if (!file) {
      const r = this.run(data, runId);
      r.details = [...(r.details ?? []), kept].slice(-MAX_DETAILS);
      return;
    }
    // The run is in the project's file before its log exists, so a dropped run always takes its log with it.
    if (!data.runs[runId]) { this.run(data, runId); this.save(projectId, data); }
    const count = this.lines.get(file);
    // First entry of this session: rewritten whole, so a line cut short by a crash never swallows the next one. Later
    // the oldest entries are dropped now and then, not on every entry.
    if (count === undefined || count >= 2 * MAX_DETAILS) { this.writeDetails(file, [...this.readDetails(file), kept].slice(-MAX_DETAILS)); return; }
    // Forgotten until it is written: after a failed write the next entry rewrites the file, without the half line.
    this.lines.delete(file);
    fs.appendFileSync(file, `${JSON.stringify(kept)}\n`, "utf8");
    this.lines.set(file, count + 1);
  }

  result(projectId: string, runId: string, taskId: string, result: unknown): void {
    const data = this.load(projectId);
    const r = this.run(data, runId);
    const previous = r.results?.[taskId] as MissionResult | undefined;
    const incoming = result as MissionResult;
    if (previous?.memory?.revoked && incoming?.memory && previous.version === incoming.version) {
      result = { ...incoming, memory: { ...incoming.memory, revoked: true } };
    }
    r.results = { ...(r.results ?? {}), [taskId]: result };
    this.save(projectId, data);
  }

  finished(projectId: string, runId: string, status: string): void {
    const data = this.load(projectId);
    this.run(data, runId).finished = status;
    this.save(projectId, data);
  }

  // Why the app did not add a finished run's file to the folder by itself (lower-case path).
  held(projectId: string, runId: string, held: Record<string, string>): void {
    const data = this.load(projectId);
    this.run(data, runId).held = held;
    this.save(projectId, data);
  }

  // A run the team was asked to finish: its files are tried again when a later run is done.
  followUp(projectId: string, runId: string, on: boolean): void {
    const data = this.load(projectId);
    const run = this.run(data, runId);
    if (on) run.followUp = true;
    else delete run.followUp;
    this.save(projectId, data);
  }

  followUps(projectId: string): string[] {
    return Object.entries(this.load(projectId).runs).filter(([, r]) => r.followUp).map(([id]) => id);
  }

  // Undo took these out of the folder again.
  takenBack(projectId: string, runId: string, paths: string[]): void {
    const data = this.load(projectId);
    const keys = new Set(paths.map((p) => p.toLowerCase()));
    for (const f of data.files) if (f.runId === runId && keys.has(f.path.toLowerCase())) f.state = "dismissed";
    this.save(projectId, data);
  }

  missionMemory(projectId: string): MissionResult[] {
    return Object.values(this.load(projectId).runs).reverse().filter((run) => {
      const state = (run.results?.integration as { state?: unknown } | undefined)?.state;
      return Boolean(run.finished) && state !== "failed" && state !== "blocked";
    })
      .flatMap((run) => Object.values(run.results ?? {}) as MissionResult[])
      .filter((result) => result?.memory?.projectId === projectId);
  }

  revokeMemory(projectId: string, ref: string): boolean {
    const result = this.missionMemory(projectId).find((item) => memoryRef(item) === ref);
    if (!result?.memory || result.memory.revoked) return false;
    result.memory.revoked = true;
    this.save(projectId, this.load(projectId));
    return true;
  }

  runRecord(projectId: string, runId: string): RunRecord {
    const record = this.load(projectId).runs[runId] ?? { tasks: {}, checks: [] };
    const file = this.detailsFile(projectId, runId);
    if (!file) return record;
    let log: DetailEntry[] = [];
    try { log = this.readDetails(file); } catch { /* cannot be read right now: the rest of the record is still shown */ }
    const details = [...(record.details ?? []), ...log].slice(-MAX_DETAILS);
    return details.length ? { ...record, details } : record;
  }

  entries(projectId: string): ChangeEntry[] {
    return this.load(projectId).files;
  }

  // A later delivery of the same path by another run, if any (pending or already applied).
  newer(projectId: string, entry: ChangeEntry): ChangeEntry | null {
    const key = entry.path.toLowerCase();
    let found: ChangeEntry | null = null;
    for (const f of this.load(projectId).files) {
      if (f.path.toLowerCase() === key && f.seq > entry.seq && f.runId !== entry.runId && f.state !== "dismissed" && (!found || f.seq > found.seq)) found = f;
    }
    return found;
  }

  settle(projectId: string, runId: string, filePath: string, state: Exclude<ChangeState, "pending">, appliedTo?: string): void {
    const data = this.load(projectId);
    const key = filePath.toLowerCase();
    for (const f of data.files) {
      if (f.runId === runId && f.path.toLowerCase() === key && f.state === "pending") {
        f.state = state;
        if (appliedTo) f.appliedTo = appliedTo;
      }
    }
    this.save(projectId, data);
  }

  // Undo put the workspace back: nothing from that run is waiting any more.
  dismissRun(projectId: string, runId: string): void {
    const data = this.load(projectId);
    for (const f of data.files) if (f.runId === runId && f.state === "pending") f.state = "dismissed";
    this.save(projectId, data);
  }

  forget(projectId: string): void {
    this.cache.delete(projectId);
    const file = this.file(projectId);
    if (file) fs.rmSync(file, { force: true });
    const logs = this.detailsDir(projectId);
    if (!logs) return;
    fs.rmSync(logs, { recursive: true, force: true });
    for (const key of this.lines.keys()) if (path.dirname(key) === logs) this.lines.delete(key);
  }
}
