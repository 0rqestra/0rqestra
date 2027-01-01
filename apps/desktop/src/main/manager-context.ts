import type { ChatTurn, TeamMember } from "./providers/types";

// Lightweight Manager context (phase 4). With an agent team the Manager gets a small, current picture instead of
// the whole conversation: who is in the team (name, role, extra capabilities, whether they can take work now), the
// project's status built in code from the team runs' structured results, the last few turns of the conversation
// with plans and run reports taken out, and, only when a decision needs it, the details of one to three tasks.
// Everything here is deterministic: no model call summarises or fetches context. Code, specialist conversations,
// terminal output and test logs never reach these structures (the runner keeps only return briefs, runner.ts).

// ---- The team runs' structured results, as the window sends them (ui/live-chat.mjs coordinationFor) ----------

export interface CoordTask {
  id: string;
  title: string;
  role: string;
  agent?: string;
  status: string;
  dependsOn?: string[];
  blocker?: string;
  summary?: string;
  decisions?: string[];
  findings?: string[];
  verified?: boolean;
  unresolved?: string[];
  files?: string[];
  // Phase 6: the result's verification in a line (passed, failed, not run), and the task a follow-up came from.
  check?: string;
  origin?: string;
}
// Task counts of a whole run (the listed tasks are bounded, these are not).
export const COUNT_KEYS = ["total", "done", "unverified", "running", "waiting", "blocked", "failed", "stopped"] as const;
export type CoordCounts = Record<(typeof COUNT_KEYS)[number], number>;
export interface CoordRun { goal?: string; status: string; summary?: string; undone?: boolean; direct?: string; counts?: CoordCounts; pause?: "budget" | "usage"; resetsAt?: number; tasks: CoordTask[] }
export interface Coordination { runs: CoordRun[] }

export const MAX_COORD_RUNS = 4;
const str = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim().slice(0, max) : undefined);
const strs = (v: unknown, n: number, max: number): string[] | undefined => {
  const out = Array.isArray(v) ? v.map((x) => str(x, max)).filter((x): x is string => Boolean(x)).slice(0, n) : [];
  return out.length ? out : undefined;
};

// Validated and bounded: everything comes from the window.
export function parseCoordination(raw: unknown): Coordination | undefined {
  const runs = (raw as { runs?: unknown } | null)?.runs;
  if (!Array.isArray(runs)) return undefined;
  const parsed = runs.slice(-MAX_COORD_RUNS).map((r): CoordRun | null => {
    const v = (r ?? {}) as Record<string, unknown>;
    const status = str(v.status, 20);
    if (!status || !Array.isArray(v.tasks)) return null;
    const tasks = v.tasks.slice(0, 8).map((t): CoordTask | null => {
      const x = (t ?? {}) as Record<string, unknown>;
      const id = typeof x.id === "string" && /^[A-Za-z0-9_-]{1,24}$/.test(x.id) ? x.id : null;
      const title = str(x.title, 120);
      const taskStatus = str(x.status, 20);
      if (!id || !title || !taskStatus) return null;
      const o: CoordTask = { id, title, role: str(x.role, 40) ?? "", status: taskStatus };
      const set = <K extends keyof CoordTask>(k: K, value: CoordTask[K] | undefined) => { if (value !== undefined) o[k] = value; };
      set("agent", str(x.agent, 48));
      set("dependsOn", strs(x.dependsOn, 8, 24));
      set("blocker", str(x.blocker, 240));
      set("summary", str(x.summary, 400));
      set("decisions", strs(x.decisions, 6, 200));
      set("findings", strs(x.findings, 8, 160));
      if (x.verified === true) o.verified = true;
      set("unresolved", strs(x.unresolved, 5, 200));
      set("files", strs(x.files, 8, 120));
      set("check", str(x.check, 240));
      if (typeof x.origin === "string" && /^[A-Za-z0-9_-]{1,24}$/.test(x.origin)) o.origin = x.origin;
      return o;
    }).filter((t): t is CoordTask => Boolean(t));
    const run: CoordRun = { status, tasks };
    const goal = str(v.goal, 160), summary = str(v.summary, 240), direct = str(v.direct, 48);
    if (goal) run.goal = goal;
    if (summary) run.summary = summary;
    if (v.undone === true) run.undone = true;
    if (direct) run.direct = direct;
    const counts = v.counts as Record<string, unknown> | undefined;
    if (counts && COUNT_KEYS.every((k) => Number.isInteger(counts[k]) && (counts[k] as number) >= 0 && (counts[k] as number) <= 10_000)) run.counts = Object.fromEntries(COUNT_KEYS.map((k) => [k, counts[k]])) as CoordCounts;
    if (v.pause === "budget" || v.pause === "usage") run.pause = v.pause;
    if (typeof v.resetsAt === "number" && Number.isFinite(v.resetsAt) && v.resetsAt > 0) run.resetsAt = v.resetsAt;
    return run;
  }).filter((r): r is CoordRun => Boolean(r));
  return parsed.length ? { runs: parsed } : undefined;
}

// ---- What the Manager is shown -----------------------------------------------------------------------------

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const COUNT_WORDS: [keyof CoordCounts, string][] = [["done", "done and reviewed"], ["unverified", "delivered but not reviewed"], ["running", "in progress"], ["waiting", "waiting"], ["blocked", "blocked"], ["failed", "failed"], ["stopped", "stopped"]];
const countLine = (c: CoordCounts) => `${c.total} task${c.total === 1 ? "" : "s"}: ${COUNT_WORDS.filter(([k]) => c[k] > 0 || k === "done").map(([k, word]) => `${c[k]} ${word}`).join(", ")}`;

// The project now, one line per task of the latest runs (an older run is one line). Numbered "2.t1" so the Manager
// can ask for a task's details. Current: it is built for this message and overrides anything older.
export function statusSection(coordination: Coordination | undefined): string | null {
  const runs = coordination?.runs ?? [];
  if (!runs.length) return null;
  const lines = ["Project status now (current; it overrides anything older in the conversation). The app counted the tasks: quote these numbers, never count yourself."];
  runs.forEach((run, i) => {
    const n = i + 1;
    const head = `Run ${n}${run.direct ? ` (asked ${run.direct} directly)` : ""}: ${run.status}${run.undone ? ", undone by the user" : ""}${run.goal ? ` — ${cut(run.goal, 100)}` : ""}`;
    const counted = run.counts ? ` [${countLine(run.counts)}]` : "";
    const paused = run.pause ? ` Paused (${run.pause === "usage" ? "waiting for usage" : "budget used up"}${run.resetsAt ? `, available again ${new Date(run.resetsAt * 1000).toISOString().slice(0, 16)}Z` : ""}): nothing failed because of it, and the run can resume.` : "";
    if (i < runs.length - 2) { lines.push(`${head}${counted}${paused}`); return; }
    lines.push(`${head}${counted}${paused}`);
    if (run.counts && run.counts.total > run.tasks.length) lines.push(`- (the first ${run.tasks.length} are listed)`);
    for (const t of run.tasks) {
      const bits = [`${n}.${t.id} ${cut(t.title, 60)} — ${t.role}${t.agent ? `, ${t.agent}` : ""}: ${t.status}${t.verified ? " (reviewed)" : ""}`];
      if (t.blocker) bits.push(`blocked by: ${cut(t.blocker, 140)}`);
      if (t.dependsOn?.length) bits.push(`needs ${t.dependsOn.join(", ")}`);
      if (t.origin) bits.push(`follow-up of ${n}.${t.origin}`);
      if (t.check && ["done", "unverified", "failed"].includes(t.status)) bits.push(`verification: ${cut(t.check, 160)}`);
      if (t.files?.length && (t.status === "done" || t.status === "unverified")) bits.push(`changed ${t.files.slice(0, 4).join(", ")}${t.files.length > 4 ? ` (+${t.files.length - 4})` : ""}`);
      if (t.summary && (t.status === "done" || t.status === "unverified")) bits.push(cut(t.summary, 110));
      // An unfinished task's brief says what it had done (runner.ts builds it from the task's checkpoint): a new round
      // builds on it. Its details (decisions, findings still to fix) are asked for like a finished task's.
      else if (t.summary && ["blocked", "failed", "stopped"].includes(t.status)) {
        const sofar = /(?:Done so far|Last result): (.*)$/.exec(t.summary)?.[1];
        if (sofar) bits.push(`so far: ${cut(sofar, 140)}`);
      }
      const more = [t.decisions?.length ? `${t.decisions.length} decisions` : "", t.findings?.length ? `${t.findings.length} findings` : "", t.unresolved?.length ? `${t.unresolved.length} open questions` : ""].filter(Boolean);
      if (more.length) bits.push(`details: ${more.join(", ")}`);
      lines.push(`- ${bits.join("; ")}`);
    }
  });
  return lines.join("\n");
}

// A task's details for a decision, from the same results (no model call): at most three tasks, bounded.
export const MAX_DETAIL_TASKS = 3;
export function detailFor(coordination: Coordination | undefined, refs: string[]): string | null {
  const runs = coordination?.runs ?? [];
  const out: string[] = [];
  for (const ref of refs.slice(0, MAX_DETAIL_TASKS)) {
    const m = /^(?:(\d+)\.)?([A-Za-z0-9_-]{1,24})$/.exec(ref.trim());
    if (!m) continue;
    const runIndex = m[1] ? Number(m[1]) - 1 : runs.length - 1;
    const task = runs[runIndex]?.tasks.find((t) => t.id === m[2]);
    if (!task) { out.push(`${ref}: no such task in the project status.`); continue; }
    const lines = [`${runIndex + 1}.${task.id} ${task.title} (${task.role}${task.agent ? `, ${task.agent}` : ""}): ${task.status}`];
    if (task.blocker) lines.push(`Blocked by: ${task.blocker}`);
    if (task.summary) lines.push(`Result: ${task.summary}`);
    if (task.decisions?.length) lines.push(`Decisions: ${task.decisions.join("; ")}`);
    if (task.findings?.length) lines.push(`Findings: ${task.findings.join("; ")}`);
    if (task.unresolved?.length) lines.push(`Open questions: ${task.unresolved.join("; ")}`);
    if (task.files?.length) lines.push(`Files: ${task.files.join(", ")}`);
    lines.push(task.verified ? "Reviewed and approved (checked by the app)." : "Not reviewed by the app.");
    out.push(cut(lines.join("\n"), 1500));
  }
  return out.length ? `Details you asked for (from the team's results):\n${out.join("\n\n")}` : null;
}

// The marker the Manager answers with to ask for details: <orqestra-detail>2.t1, t3</orqestra-detail>.
export const DETAIL_OPEN = "<orqestra-detail>";
const DETAIL = /^<orqestra-detail>\s*([A-Za-z0-9_.,\s-]{1,80})\s*<\/orqestra-detail>$/;
export function detailRequest(text: string): string[] | null {
  const m = DETAIL.exec(text.trim());
  return m ? m[1]!.split(/[,\s]+/).filter(Boolean).slice(0, MAX_DETAIL_TASKS) : null;
}

// The team, one short line per agent: what it is, what it may do when that differs from its role, and whether it can
// take work now. A busy agent is still in the team (phase 3 queues its work).
export function teamLines(team: TeamMember[]): string {
  if (!team.length) return "Your team: no agents yet. Choose the team in your plan's \"team\"; the app creates it.";
  const name = (tool?: string | null) => (tool === "claude" ? "Claude Code" : tool === "codex" ? "Codex" : tool ? tool.replace(/^conn_.*/, "API") : "");
  return ["Your team:", ...team.map((m) => {
    const state = !m.ready ? "unavailable (no tool or signed out)" : m.busy ? "busy" : "free";
    const extra = [m.capabilities?.length ? `also ${m.capabilities.join(", ")}` : "", m.permissions ? `may ${m.permissions.join("/") || "nothing"}` : ""].filter(Boolean).join(", ");
    return `- ${m.name}: ${m.role}${m.tool ? `, ${name(m.tool)}${m.model ? ` ${m.model}` : ""}` : ""}${extra ? `, ${extra}` : ""} — ${state}`;
  })].join("\n");
}

// Only for planning, when some model in the team takes a reasoning level (plan.ts TaskEffort; the runner sends the
// nearest level the model offers). Short: it is paid for in every planning call.
export const TASK_EFFORT_RULE = 'A task may set "effort": "low" for a small, clear change, "medium" for most work, "high" for hard logic or many files, "xhigh" only for the hardest. Leave it out when unsure.';

// Only for planning: the models a task may ask for, and the skill ids a handoff may name (no descriptions).
export function planningTeamExtras(team: TeamMember[]): string | null {
  const lines: string[] = [];
  const offered = new Map<string, string[]>();
  for (const m of team) if (m.ready && m.tool && m.models?.length && !offered.has(m.tool)) offered.set(m.tool, m.models.slice(0, 6));
  if (offered.size) lines.push(`Models a task may ask for: ${[...offered].map(([t, ms]) => `${t}: ${ms.join(", ")}`).join("; ")}.`);
  if (team.some((m) => m.ready && m.levels)) lines.push(TASK_EFFORT_RULE);
  const skilled = team.filter((m) => m.ready && m.skills?.length);
  if (skilled.length) lines.push(`Skills (ids for a task's handoff "skills", only for an agent that has them): ${skilled.map((m) => `${m.name}: ${m.skills!.map((s) => s.id).join(", ")}`).join("; ")}.`);
  return lines.length ? lines.join("\n") : null;
}

// The Manager has a coordination view of these folders. Specialist resource and tool reads
// remain in the runner, so neither the workspace index nor raw evidence enters this view.
export function managerFolderView(team: TeamMember[], coordination: Coordination | undefined) {
  return { "/orchestration/index": teamLines(team), "/tasks": statusSection(coordination) };
}

// ---- The conversation, bounded ---------------------------------------------------------------------------

export const RECENT_TURNS = 6;
export const RECENT_CHARS = 4000;
export const TURN_CHARS = 700;
const RUN_REPORT = /^(Team run|.{1,60} \(asked directly\)) \(/;

// The last few turns, with plans, run reports and saved-memory tags taken out (the status section and the project
// memory carry them), and older requests from the user kept as one line each so their requirements are not lost.
export function compactHistory(history: ChatTurn[], hasStatus: boolean): { recent: string[]; earlier: string[] } {
  const turns = history.filter((t) => !(hasStatus && t.role === "assistant" && RUN_REPORT.test(t.text)));
  const clean = (t: ChatTurn) => t.text
    .replace(/<orqestra-plan>([\s\S]*?)(<\/orqestra-plan>|$)/g, (_m, json: string) => {
      let n = 0;
      try { n = (JSON.parse(json) as { tasks?: unknown[] }).tasks?.length ?? 0; } catch { /* a plan cut short */ }
      return `[a plan for the team${n ? ` with ${n} tasks` : ""}]`;
    })
    .replace(/<orqestra-remember>[\s\S]*?<\/orqestra-remember>/g, "")
    // Code in an old reply (before an agent team existed) or pasted by the user stays out of the Manager's context.
    .replace(/```[\s\S]*?(```|$)/g, "[code left out]")
    .replace(/<orqestra-(file|edit)\b[^>]*>[\s\S]*?(<\/orqestra-\1>|$)/g, "[file left out]")
    .replace(/<orqestra-plan-request>[\s\S]*?(<\/orqestra-plan-request>|$)/g, "[a brief for the Planner]")
    .trim();
  const recent: string[] = [];
  let used = 0;
  let i = turns.length - 1;
  for (; i >= 0 && recent.length < RECENT_TURNS; i -= 1) {
    const line = `${turns[i]!.role === "user" ? "User" : "Manager"}: ${cut(clean(turns[i]!), TURN_CHARS)}`;
    if (used + line.length > RECENT_CHARS) break;
    recent.unshift(line);
    used += line.length;
  }
  const earlier = turns.slice(0, i + 1).filter((t) => t.role === "user").map((t) => cut(clean(t), 160)).slice(-5);
  return { recent, earlier };
}
