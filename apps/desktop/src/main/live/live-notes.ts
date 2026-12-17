import { pathsOverlap } from "../teams/reservations";

// Comments, ideas and proposed edits in the live view (migration proposal …_live_view.sql), and the queue the
// person who builds sees. The database holds the truth and re-checks every decision; this is the client side.
//
// Rules that keep it from looping: reading a signal only READS (list); the evaluator writes only for ideas
// that wait or are blocked, at most MAX_EVALUATIONS times per idea and MIN_GAP_MS apart, ignores everything it
// wrote itself (an unchanged answer is never sent), and moves a status only forward. No model is called:
// whether an idea collides is decided from the reservations and shared tasks the project already has.

export type LiveMode = "off" | "watch" | "collaborate";
export type NoteKind = "comment" | "idea" | "edit";
export type NoteStatus = "noted" | "waiting" | "merged" | "rejected" | "blocked";

export interface LiveNote {
  id: string; kind: NoteKind; status: NoteStatus; path: string | null; line: number | null; sha: string | null; body: string;
  authorId: string; authorName: string; blockedPaths: string[]; reason: string | null; taskKey: string | null; editText: string | null;
  version: number; evaluations: number; createdAt: string; updatedAt: string;
}

export interface LiveCalls {
  rpc<T>(fn: string, args: Record<string, unknown>): Promise<T>;
  select<T>(table: string, query: string): Promise<T[]>;
}

export const MAX_EVALUATIONS = 5;
export const MIN_GAP_MS = 15_000;

const KINDS: NoteKind[] = ["comment", "idea", "edit"];
const STATUSES: NoteStatus[] = ["noted", "waiting", "merged", "rejected", "blocked"];

export function parseNote(r: Record<string, unknown>): LiveNote | null {
  const kind = r.kind as NoteKind;
  const status = r.status as NoteStatus;
  if (typeof r.id !== "string" || !KINDS.includes(kind) || !STATUSES.includes(status) || typeof r.body !== "string") return null;
  return {
    id: r.id, kind, status, path: typeof r.path === "string" ? r.path : null, line: Number.isInteger(r.line) ? (r.line as number) : null, sha: typeof r.sha === "string" ? r.sha : null,
    body: r.body, authorId: String(r.author_id ?? ""), authorName: String(r.author_name ?? ""), blockedPaths: Array.isArray(r.blocked_paths) ? (r.blocked_paths as unknown[]).map(String) : [],
    reason: typeof r.reason === "string" ? r.reason : null, taskKey: typeof r.task_key === "string" ? r.task_key : null, editText: null,
    version: Number(r.version) || 1, evaluations: Number(r.evaluations) || 0, createdAt: String(r.created_at ?? ""), updatedAt: String(r.updated_at ?? ""),
  };
}

export class LiveNotes {
  constructor(private readonly calls: LiveCalls, private readonly projectId: string) {}

  async mode(): Promise<LiveMode> {
    const rows = await this.calls.select<{ live_mode?: string }>("shared_projects", `select=live_mode&id=eq.${this.projectId}`);
    const m = rows[0]?.live_mode;
    return m === "watch" || m === "collaborate" ? m : "off";
  }

  setMode(mode: LiveMode): Promise<{ ok: boolean; mode: string }> {
    return this.calls.rpc<{ ok: boolean; mode: string }>("set_live_mode", { p_project_id: this.projectId, p_mode: mode });
  }

  async list(): Promise<LiveNote[]> {
    const rows = await this.calls.select<Record<string, unknown>>("live_notes", `select=id,kind,status,path,line,sha,body,author_id,author_name,blocked_paths,reason,task_key,version,evaluations,created_at,updated_at&project_id=eq.${this.projectId}&order=created_at.desc&limit=200`);
    return rows.map(parseNote).filter((n): n is LiveNote => n !== null);
  }

  // A proposed edit's text is not in the list (it can be large): read it when the builder looks at it.
  async editText(noteId: string): Promise<string | null> {
    const rows = await this.calls.select<{ edit_text: string | null }>("live_notes", `select=edit_text&id=eq.${noteId}&project_id=eq.${this.projectId}`);
    return rows[0]?.edit_text ?? null;
  }

  add(n: { kind: NoteKind; path?: string | null; line?: number | null; sha?: string | null; body: string; editText?: string | null }): Promise<{ ok: boolean; id: string; status: NoteStatus }> {
    return this.calls.rpc("add_live_note", { p_project_id: this.projectId, p_kind: n.kind, p_path: n.path ?? null, p_line: n.line ?? null, p_sha: n.sha ?? null, p_body: n.body, p_edit_text: n.editText ?? null });
  }

  decide(note: Pick<LiveNote, "id" | "version">, status: "merged" | "rejected" | "blocked" | "waiting", o: { reason?: string | null; paths?: string[]; taskKey?: string | null } = {}): Promise<{ ok: boolean; status?: string; version?: number; blocked_by?: string; unchanged?: boolean; current?: number }> {
    return this.calls.rpc("decide_live_note", { p_note_id: note.id, p_version: note.version, p_status: status, p_reason: o.reason ?? null, p_paths: o.paths ?? [], p_task_key: o.taskKey ?? null });
  }

  // Puts an approved idea into the shared structure as an ordinary shared task (the register Managers plan from).
  async publishTask(note: LiveNote): Promise<string> {
    const key = `idea:${note.id.slice(0, 8)}`;
    await this.calls.rpc("publish_shared_tasks", { p_project_id: this.projectId, p_tasks: [{ key, title: `Idea: ${note.body}`.slice(0, 160), paths: note.path ? [note.path] : [], depends_on: [] }] });
    return key;
  }
}

// ---- collision check ------------------------------------------------------------------------------------

export interface Holder { paths: string[]; who: string; what: string }
export interface Holders { hard: Holder[]; soft: Holder[] }

// What is held right now: active reservations and claimed shared tasks (hard: the idea must wait) and planned
// or active tasks in the register (soft: shown, never blocking).
export async function readHolders(calls: LiveCalls, projectId: string): Promise<Holders> {
  const nowIso = new Date().toISOString();
  const [res, tasks, reg] = await Promise.all([
    calls.select<{ paths: string[] | null; reserved_by_name: string | null; summary: string | null }>("task_reservations", `select=paths,reserved_by_name,summary&project_id=eq.${projectId}&status=eq.active&expires_at=gt.${nowIso}`),
    calls.select<{ paths: string[] | null; claimed_by_name: string | null; title: string | null }>("shared_tasks", `select=paths,claimed_by_name,title&project_id=eq.${projectId}&status=eq.claimed`),
    calls.select<{ paths: string[] | null; owner_name: string | null; title: string | null }>("task_registry", `select=paths,owner_name,title&project_id=eq.${projectId}&status=in.(planned,waiting,active)&expires_at=gt.${nowIso}`),
  ]);
  return {
    hard: [...res.map((r) => ({ paths: r.paths ?? [], who: r.reserved_by_name ?? "A teammate", what: r.summary ?? "" })), ...tasks.map((t) => ({ paths: t.paths ?? [], who: t.claimed_by_name ?? "A teammate", what: t.title ?? "" }))],
    soft: reg.map((r) => ({ paths: r.paths ?? [], who: r.owner_name ?? "A teammate", what: r.title ?? "" })),
  };
}

export interface Verdict { note: LiveNote; status: "merged" | "blocked"; reason: string | null; paths: string[]; note2?: string }

// Pure: what the queue should do with each waiting or blocked idea. Edits are never merged here (the builder
// applies those); an idea without a file is placed by the Manager when it plans, so it is not blocked.
export function evaluate(notes: LiveNote[], holders: Holders, o: { now: number; lastAt: Map<string, number> }): Verdict[] {
  const out: Verdict[] = [];
  for (const n of notes) {
    if (n.kind === "comment" || (n.status !== "waiting" && n.status !== "blocked") || n.evaluations >= MAX_EVALUATIONS) continue;
    if (o.now - (o.lastAt.get(n.id) ?? -Infinity) < MIN_GAP_MS) continue;
    const hit = n.path ? holders.hard.find((h) => h.paths.some((p) => n.path !== null && pathsOverlap(n.path, p))) : undefined;
    if (hit) {
      const p = hit.paths.find((x) => n.path !== null && pathsOverlap(n.path, x))!;
      const reason = `Collides with ${p} (${hit.who}${hit.what ? `: ${hit.what}` : ""}).`.slice(0, 300);
      if (n.status === "blocked" && n.reason === reason) continue;
      out.push({ note: n, status: "blocked", reason, paths: [p] });
    } else if (n.kind === "idea") {
      const soft = n.path ? holders.soft.find((h) => h.paths.some((p) => n.path !== null && pathsOverlap(n.path, p))) : undefined;
      out.push({ note: n, status: "merged", reason: soft ? `Planned work by ${soft.who} touches the same area.` : null, paths: [] });
    }
  }
  return out;
}

// Runs the queue for the builder in Collaborate mode. Returns how many decisions were written.
export class IdeaEvaluator {
  private readonly lastAt = new Map<string, number>();
  private running = false;
  writes = 0;

  constructor(private readonly calls: LiveCalls, private readonly notes: LiveNotes, private readonly projectId: string, private readonly now: () => number = Date.now) {}

  async run(list: LiveNote[]): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let done = 0;
    try {
      const candidates = list.filter((n) => n.kind !== "comment" && (n.status === "waiting" || n.status === "blocked"));
      if (!candidates.length) return 0;
      const verdicts = evaluate(list, await readHolders(this.calls, this.projectId), { now: this.now(), lastAt: this.lastAt });
      for (const v of verdicts) {
        this.lastAt.set(v.note.id, this.now());
        let taskKey: string | null = null;
        if (v.status === "merged") taskKey = await this.notes.publishTask(v.note);
        const r = await this.notes.decide(v.note, v.status, { reason: v.reason, paths: v.paths, taskKey });
        if (r.ok && !r.unchanged) {
          done++;
          this.writes++;
        }
      }
    } finally {
      this.running = false;
    }
    return done;
  }
}
