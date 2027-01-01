import fs from "node:fs";
import path from "node:path";
import type { TaskOutput } from "./handoff";
import type { MemorySource } from "./orchestration-context";
import type { Plan, PlanTask } from "./plan";
import type { ReturnBrief } from "./return-brief";
import type { ModeDecision } from "./team-mode";

// A small checkpoint per task, so a backup agent can continue where the primary stopped (for example
// when its provider's usage limit is reached), and so a run can be resumed after the app restarts.
// It holds references: the files themselves are in the project workspace and are read again (and only the ones
// still valid) when the task continues. The exceptions, kept whole, are answers not written yet and the approved
// files an unfinished connect attempt may have to put back. Kept on this computer only.

export type CheckpointStep = "started" | "delivered" | "reviewed" | "switching";

export interface AgentSwitch { fromId: string; fromName: string; toId: string; toName: string; reason: string; at: string }

export interface TaskCheckpoint {
  pendingReview?: {
    kinds: import("./assignment").Capability[];
    versions: [string, string | null][];
    checks: string[];
  } | null;
  taskId: string;
  title: string;
  role: string;
  goal: string;
  acceptance: string[];
  // The last step that finished: started (nothing delivered yet), delivered (files written and checked),
  // reviewed (approved), or switching (saved right before another agent takes over).
  step: CheckpointStep;
  agentId: string | null;
  agentName: string | null;
  attempt: number;
  decisions: string[];
  completed: string[];
  pending: string[];
  // The latest files that passed the app's checks (paths in the workspace).
  files: string[];
  // The reviewer's (or the app's) last findings, still to fix.
  findings: string[];
  summary: string | null;
  // What the last agent reported as still open (its brief's "unresolved"), and why the last agent stopped working on the
  // task (a usage limit, a failure, a stop): what whoever takes the task over is told. Missing in older checkpoints.
  unresolved?: string[];
  why?: string | null;
  switches: AgentSwitch[];
  updatedAt: string;
  // Answers not written yet (runner.ts), with what each was built on (version null: there was no file), so a retry, also
  // after a restart, starts from them. `kept`: a file the next answer need not send again.
  proposals?: { path: string; content: string; base: string | null; version?: string | null; kept?: boolean }[] | undefined;
}

// The one task sent back to connect new files (runner.ts connect), with what it takes to keep its approved version
// should the attempt go wrong, also after a restart.
export interface ConnectAttempt {
  taskId: string;
  status: string;
  // The approved files, and their versions then.
  files: { path: string; content: string }[];
  versions: [string, string | null][];
  // Their versions after the attempt wrote, once it has.
  wrote?: [string, string | null][];
  // What was known about the approved version.
  kept: { output?: TaskOutput; passed?: string[]; blocked?: string[]; approvedBy?: string[]; basis?: MemorySource[]; missing?: string[]; by?: string };
}

// What the runner needs to continue a run: each task's status, what finished tasks produced (for the
// handoffs of later tasks), the task checkpoints and the files written so far.
export interface RunState {
  status: Record<string, string>;
  outputs: Record<string, { title: string; role: string; summary: string; files: string[]; brief?: ReturnBrief }>;
  tasks: Record<string, TaskCheckpoint>;
  written: { path: string; bytes: number }[];
  // Which task wrote each file, and which of them are new to the project: what the checks at the end of the run go by,
  // also after a restart.
  writers?: Record<string, string>;
  created?: string[];
  // Whether the run has reached its end. false: a restored run whose parts are all finished still has its checks to
  // run. Missing in states saved before it was recorded, which are taken as ended.
  ended?: boolean;
  // Per record name, per task: what was checked, what failed and who approved (runner.ts records), and the tasks each
  // check at the end already sent back once, so a restart neither forgets an approval nor gives a second round.
  records?: Record<string, Record<string, unknown>>;
  redone?: Record<string, string[]>;
  // The attempt to connect new files that was under way.
  connecting?: ConnectAttempt;
  connectTried?: boolean;
  // Which agent worked on each task, and the one builder of a solo run.
  holders?: Record<string, string>;
  soloAgent?: string;
  // Per task, each file as it was before a version no reviewer has read: what the next review is shown against.
  unseen?: Record<string, [string, string | null][]>;
  // Phase 5 (orchestration.ts): why each task was blocked (its own problem, an earlier task, the run halting), its
  // reason's kind, and the fingerprints of the decision points the Manager was already asked about.
  causes?: Record<string, string>;
  reasons?: Record<string, string>;
  decisions?: string[];
  // Phase 6 (mission.ts): each task's result version, and the keys of the follow-ups already created in this run.
  versions?: Record<string, number>;
  followUps?: string[];
  // Phase 6 (communication.ts): what specialists shared, and the questions each task asked the person (keys).
  shares?: unknown[];
  asks?: Record<string, string[]>;
  // Step 4 (team-mode.ts): the mode the run chose and, in solo mode, the one review of the whole job: its rounds, its
  // notes, and the tasks it did not approve with what the reviewer asked for. A retry after a restart then retries the
  // whole job, as one before it does.
  mode?: ModeDecision;
  // Why the run is paused (runner.ts): a resume or a restart continues from here.
  pause?: import("./runner").RunPause;
  // The stopped tasks the app stopped (a reload of the window, quitting) rather than the person: what a resume continues,
  // also after a restart (PR 712 review). A task stopped by the person's own Stop is not listed: Continue plans it.
  // Missing in states saved before it was recorded: every stopped task is taken as interrupted, as it was then.
  interrupted?: string[];
  // When the person undid the run (Undo): nothing resumes it on its own after that, also after a restart, until the
  // person asks for it again (security review of PR 712).
  undoneAt?: number;
  // The number of the run's last request (usage-ledger.ts), so requests after a restart are numbered on from it.
  usageSeq?: number;
  // What this piece of work has used and its limits (runner.ts), so a restart neither forgets them nor opens a fresh
  // allowance past the person's hard limit.
  // before: the calls earlier runs of the chain used when this one started, so it can still say what it made itself.
  spent?: { calls: number; micros: number; before?: number };
  limits?: { requests: import("./request-budget").BudgetSettings; maxMicros?: number };
  // settled: team mode, the product's signature when the one review of the whole product last settled it (runner.ts).
  wholeJob?: { rounds: number; notes: string[]; rejected: Record<string, { fix: boolean; problems: string[]; reviewer: string }>; settled?: string };
}

export interface RunCheckpoint extends RunState {
  version: 1;
  runId: string;
  projectId: string;
  plan: Plan;
  savedAt: string;
}

const ID = /^[A-Za-z0-9_-]{1,100}$/;
const KEEP = 30;
const MAX_ITEMS = 20;
const MAX_TEXT = 600;
// A finding can be a check's output, and its end says what failed: it is kept whole (the sandbox keeps 20 000).
const MAX_FINDING = 24_000;
const MAX_PROPOSAL_CHARS = 400_000;

const clip = (s: string, n = MAX_TEXT) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const list = (items: string[], n = MAX_ITEMS, size = MAX_TEXT) => [...new Set(items.map((x) => clip(String(x).trim(), size)).filter(Boolean))].slice(0, n);

export function acceptanceOf(task: PlanTask): string[] {
  const own = task.handoff?.acceptance ?? [];
  return list(own.length ? own : task.deliverables.map((d) => `${d} is delivered and passes review.`));
}

// A task's checkpoint, with the lists kept short.
export function makeCheckpoint(task: PlanTask, patch: Partial<TaskCheckpoint>, previous?: TaskCheckpoint): TaskCheckpoint {
  const base: TaskCheckpoint = previous ?? {
    taskId: task.id, title: task.title, role: task.role, goal: clip(task.goal, 2000), acceptance: acceptanceOf(task),
    step: "started", agentId: null, agentName: null, attempt: 0, decisions: list(task.handoff?.decisions ?? []), completed: [],
    pending: [], files: [], findings: [], summary: null, switches: [], updatedAt: new Date(0).toISOString(),
  };
  const next = { ...base, ...patch, updatedAt: new Date().toISOString() };
  return {
    ...next,
    decisions: list(next.decisions), completed: list(next.completed), pending: list(next.pending),
    ...(next.unresolved ? { unresolved: list(next.unresolved, 10, 400) } : {}), ...(next.why ? { why: clip(next.why, 300) } : {}),
    files: list(next.files, 50), findings: list(next.findings, MAX_ITEMS, MAX_FINDING), switches: next.switches.slice(-10),
    // Kept whole or not at all, within a limit: a cut file would be worse than none.
    ...(next.proposals && next.proposals.reduce((n, p) => n + p.content.length + (p.base?.length ?? 0), 0) > MAX_PROPOSAL_CHARS ? { proposals: undefined } : {}),
    summary: next.summary ? clip(next.summary, 1200) : null,
  };
}

// Whether a task's checkpoint holds anything another agent would have to be told to continue it: files, findings,
// drafts not written yet, what is still open, or steps done (an agent's decisions come with one of those). A task
// that never got that far starts as planned.
export function hasProgress(cp: TaskCheckpoint | undefined): cp is TaskCheckpoint {
  return Boolean(cp && (cp.files.length || cp.findings.length || cp.completed.length || cp.summary || cp.proposals?.length || cp.unresolved?.length));
}

// Who hands a task over to whom, and why: the header of the note the next agent gets.
export interface Handover { from: string; to: string; reason: string | null }

// At most this much of the drafts not written yet is shown whole to the agent that takes over; the rest is named.
const MAX_DRAFT_CHARS = 16_000;
// A note stays within this size (findings are sent whole as the task's problems anyway).
const MAX_NOTE_CHARS = 24_000;

const section = (title: string, items: string[]) => (items.length ? [`${title}:`, ...items.map((i) => `- ${i}`)] : []);
const bounded = (text: string, max = MAX_NOTE_CHARS) => (text.length > max ? `${text.slice(0, max - 40)}\n[... the rest is cut to fit ...]` : text);

// What a task's checkpoint says was done, decided, found and left open, for whoever continues it. Drafts the earlier
// agent delivered whole but that are not written yet (the rest of its answer was missing) are shown, within a limit,
// so what is added fits what is already there. sameRun: false for a new run, which does not add them on its own.
function progressLines(cp: TaskCheckpoint, draftRoom = MAX_DRAFT_CHARS, sameRun = true): string[] {
  const kept = (cp.proposals ?? []).filter((p) => p.kept);
  let room = draftRoom;
  const shown = kept.filter((p) => (room -= p.content.length) >= 0);
  const named = kept.filter((p) => !shown.includes(p)).map((p) => p.path);
  return [
    ...section("Decisions already made", cp.decisions),
    ...section("Completed", cp.completed),
    ...section("Still to do", cp.pending),
    ...section("Reported still open by the earlier agent", cp.unresolved ?? []),
    ...section("Latest valid files (in the project; ask for one if you need its contents)", cp.files),
    // Short here: a task taken up again is sent the findings whole as its problems.
    ...section("Review findings to fix", cp.findings.map((f) => clip(f))),
    cp.summary ? `Last summary: ${cp.summary}` : "",
    ...(shown.length ? [sameRun ? "Drafts already received whole but not written yet (kept: they are added to your answer unless you send the file again, so what you add must fit them):" : "Drafts it delivered whole but that were never written or checked (use what is right in them; deliver every file of yours whole):", ...shown.map((p) => `--- ${p.path} (draft) ---\n${p.content}`)] : []),
    ...(named.length ? [`More drafts${sameRun ? " kept the same way" : ""} (too long to show here): ${named.join(", ")}`] : []),
  ].filter(Boolean);
}

// The compact text a backup agent, or any agent or AI that takes a task over from another (or the same task after a
// restart), gets with its handoff. Files that passed the checks are named, not included: the worker prompt already
// carries the latest valid versions it needs to fix. handover: who takes it over from whom and why, when the runner
// knows (a switch the checkpoint did not record: another AI in the pool, a stand-in after a failure, a retry).
export function checkpointPrompt(cp: TaskCheckpoint, handover: Handover | null = null): string {
  const last = cp.switches.at(-1);
  const why = (handover ? handover.reason ?? cp.why : last?.reason ?? cp.why)?.replace(/[.\s]+$/, "") ?? null;
  const head = handover
    ? `${handover.to} takes this task over from ${handover.from}${why ? ` (${why})` : ""}. Continue from its last saved step; do not start over.`
    : last ? `${last.fromName} stopped (${last.reason}). You continue the same task from its last saved step; do not start over.`
    : cp.agentName && why ? `${cp.agentName} stopped (${why}). Continue from its last saved step; do not start over.`
    : "This task was interrupted. Continue from its last saved step; do not start over.";
  return bounded([
    "## Checkpoint: continue from here",
    head,
    `Task: ${cp.title} (${cp.role})`,
    `Goal: ${cp.goal}`,
    ...section("Acceptance criteria", cp.acceptance),
    ...progressLines(cp),
    "Anything an earlier agent wrote after the last saved step was not checked and is not part of the result.",
  ].join("\n"));
}

// What an unfinished task had done, as a brief for the run card and the Manager's next turn (return-brief.ts): built
// in code from the checkpoint, never by a model, and marked as not given by an agent. So a new round the Manager plans
// after a pause or a failure builds on it instead of starting the part over.
export function handoverBrief(cp: TaskCheckpoint, why: string | null): ReturnBrief {
  const drafts = (cp.proposals ?? []).map((p) => p.path);
  const done = cp.completed.length ? ` Done so far: ${cp.completed.slice(-3).join(" ")}` : cp.summary ? ` Last result: ${cp.summary}` : "";
  return {
    taskId: cp.taskId,
    summary: clip(`Not finished${why ? ` (${why.replace(/[.\s]+$/, "")})` : ""}.${done}`, 400),
    decisions: cp.decisions.slice(0, 10),
    findings: cp.findings.slice(0, 10).map((f, i) => ({ id: `${cp.taskId}.open${i + 1}`, title: clip(f.replace(/\s+/g, " "), 160), detail: clip(f, 1500), for: ["all"] })),
    evidence: cp.files.slice(0, 20),
    verified: [],
    unresolved: [...(cp.unresolved ?? []), ...(drafts.length ? [`Drafts not written yet: ${drafts.join(", ")}`] : [])].slice(0, 10),
    given: false,
  };
}

// Unfinished work of an earlier run in the same project (runner.ts unfinished), offered to a new round's tasks that
// write the same files (the Manager's next round after a pause or a failure).
export interface EarlierWork { title: string; role: string; status: string; deliverables: string[]; checkpoint: TaskCheckpoint }

// The files an earlier task worked on: what it was to deliver, what it wrote, and its drafts.
export const earlierFiles = (w: EarlierWork): string[] => [...w.deliverables, ...w.checkpoint.files, ...(w.checkpoint.proposals ?? []).map((p) => p.path)];

// The note a new round's task gets about the earlier work on its files, one section per earlier task, bounded.
export function earlierWorkNote(items: EarlierWork[]): string | null {
  if (!items.length) return null;
  const room = Math.floor(MAX_DRAFT_CHARS / items.length);
  return bounded([
    "## Earlier work on these files: build on it",
    "An earlier run did not finish the work below. Continue from what it did and fix what it found; do not start over, and do not reopen its decisions without a reason. Its drafts were never checked, and the files may have changed since: build on the current files.",
    ...items.flatMap((w) => [
      `### "${w.title}" (${w.role}), ${w.status}${w.checkpoint.why ? `: ${w.checkpoint.why}` : ""}`,
      ...(w.checkpoint.agentName ? [`Last worked on by ${w.checkpoint.agentName}.`] : []),
      ...progressLines(w.checkpoint, room, false),
    ]),
  ].join("\n"));
}

// Run checkpoints on disk, one JSON file per run, written atomically. Old ones are pruned.
export class CheckpointStore {
  constructor(private readonly dir: string) {}

  private file(runId: string): string {
    if (!ID.test(runId)) throw new Error("Invalid run id.");
    return path.join(this.dir, `${runId}.json`);
  }

  save(cp: RunCheckpoint): void {
    fs.mkdirSync(this.dir, { recursive: true });
    const target = this.file(cp.runId);
    const tmp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cp));
    fs.renameSync(tmp, target);
    this.prune();
  }

  load(runId: string): RunCheckpoint | null {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file(runId), "utf8")) as RunCheckpoint;
      if (raw?.version !== 1 || raw.runId !== runId || !raw.plan || typeof raw.status !== "object" || typeof raw.tasks !== "object") return null;
      return { ...raw, outputs: raw.outputs ?? {}, written: Array.isArray(raw.written) ? raw.written : [] };
    } catch {
      return null;
    }
  }

  remove(runId: string): void {
    try {
      fs.rmSync(this.file(runId), { force: true });
    } catch {
      /* already gone */
    }
  }

  private prune(): void {
    try {
      const files = fs.readdirSync(this.dir).filter((f) => f.endsWith(".json")).map((f) => ({ f, t: fs.statSync(path.join(this.dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
      for (const old of files.slice(KEEP)) fs.rmSync(path.join(this.dir, old.f), { force: true });
    } catch {
      /* pruning never affects a run */
    }
  }
}
