import fs from "node:fs";
import path from "node:path";
import type { ShareEntry } from "./share-entries";

// "Pause incoming": a switch for one person's account on one computer, for one shared project. It freezes: the news about teammates' Shares in the
// Areas section ("What changed"), the change list of the Live view (the metadata log, never file contents), a feed response that arrives after the
// pause began, and the Live view's preview copy. It does NOT stop the sync engine (WorkspaceSyncController): that knows nothing of the pause and keeps
// writing teammates' files into the live copy. With the live view off the pause hides only the Share news. Nothing is written to any project folder,
// nothing is sent, and teammates are not told. The file is per computer, and the entries in it are keyed by server, account and project
// (TeamsService.incomingKey), so two accounts on one computer do not pause each other. A person ends the pause; it never ends by itself.

export const REMIND_AFTER_MS = 2 * 60 * 60 * 1000;
const MAX_KNOWN = 200;

export interface PauseEntry { since: string; known: string[] }
export interface IncomingView {
  paused: boolean;
  since: string | null;
  // Shares from teammates that arrived during the pause.
  waiting: number;
  areas: string[];
  files: string[];
}

export const notPaused: IncomingView = { paused: false, since: null, waiting: 0, areas: [], files: [] };

// What is shown now and what waits. Your own Shares always show. Without an entry nothing is held back.
export function holdBack(shares: ShareEntry[], entry: PauseEntry | null, me: string): { visible: ShareEntry[]; waiting: ShareEntry[] } {
  if (!entry) return { visible: shares, waiting: [] };
  const known = new Set(entry.known);
  const waiting = shares.filter((s) => !known.has(s.id) && s.userId !== me);
  const held = new Set(waiting.map((s) => s.id));
  return { visible: shares.filter((s) => !held.has(s.id)), waiting };
}

export function incomingView(entry: PauseEntry | null, waiting: ShareEntry[]): IncomingView {
  if (!entry) return notPaused;
  const files = [...new Set(waiting.flatMap((s) => s.files))].slice(0, 50);
  return { paused: true, since: entry.since, waiting: waiting.length, areas: [...new Set(waiting.map((s) => s.areaKey))], files };
}

export const needsReminder = (since: string | null, now: number): boolean => since !== null && now - Date.parse(since) >= REMIND_AFTER_MS;

export class IncomingPauseStore {
  private readonly entries = new Map<string, PauseEntry>();
  constructor(private readonly file: string, private readonly now: () => number = Date.now) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { projects?: Record<string, { since?: unknown; known?: unknown }> };
      for (const [id, e] of Object.entries(raw.projects ?? {})) {
        if (typeof e?.since === "string" && Number.isFinite(Date.parse(e.since))) this.entries.set(id, { since: e.since, known: Array.isArray(e.known) ? e.known.filter((k): k is string => typeof k === "string").slice(0, MAX_KNOWN) : [] });
      }
    } catch {
      /* no file yet, or one that cannot be read: nothing is paused */
    }
  }

  get(projectId: string): PauseEntry | null { return this.entries.get(projectId) ?? null; }
  isPaused(projectId: string): boolean { return this.entries.has(projectId); }

  // known: the ids of the Shares that are already shown. Pausing again keeps the first pause.
  pause(projectId: string, known: string[]): void {
    if (this.entries.has(projectId)) return;
    this.entries.set(projectId, { since: new Date(this.now()).toISOString(), known: known.slice(0, MAX_KNOWN) });
    this.save();
  }

  resume(projectId: string): void {
    if (this.entries.delete(projectId)) this.save();
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, projects: Object.fromEntries(this.entries) }));
      fs.renameSync(tmp, this.file);
    } catch {
      /* the switch still works for this session */
    }
  }
}
