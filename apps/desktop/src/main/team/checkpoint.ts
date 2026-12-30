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
  wholeJob?: { rounds: number; notes: string[]; rejected: Record<string, { fix: boolean; problems: string[]; reviewer: string }> };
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
    files: list(next.files, 50), findings: list(next.findings, MAX_ITEMS, MAX_FINDING), switches: next.switches.slice(-10),
    // Kept whole or not at all, within a limit: a cut file would be worse than none.
    ...(next.proposals && next.proposals.reduce((n, p) => n + p.content.length + (p.base?.length ?? 0), 0) > MAX_PROPOSAL_CHARS ? { proposals: undefined } : {}),
    summary: next.summary ? clip(next.summary, 1200) : null,
  };
}

// The compact text a backup agent (or the same task after a restart) gets with its handoff. Files are
// named, not included: the worker prompt already carries the latest valid versions it needs to fix.
export function checkpointPrompt(cp: TaskCheckpoint): string {
  const section = (title: string, items: string[]) => (items.length ? [`${title}:`, ...items.map((i) => `- ${i}`)] : []);
  const last = cp.switches.at(-1);
  return [
    "## Checkpoint: continue from here",
    last ? `${last.fromName} stopped (${last.reason}). You continue the same task from its last saved step; do not start over.` : "This task was interrupted. Continue from its last saved step; do not start over.",
    `Task: ${cp.title} (${cp.role})`,
    `Goal: ${cp.goal}`,
    ...section("Acceptance criteria", cp.acceptance),
    ...section("Decisions already made", cp.decisions),
    ...section("Completed", cp.completed),
    ...section("Still to do", cp.pending),
    ...section("Latest valid files (in the project; ask for one if you need its contents)", cp.files),
    // Short here: a task taken up again is sent the findings whole as its problems.
    ...section("Review findings to fix", cp.findings.map((f) => clip(f))),
    cp.summary ? `Last summary: ${cp.summary}` : "",
    "Anything an earlier agent wrote after the last saved step was not checked and is not part of the result.",
  ].filter(Boolean).join("\n");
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
