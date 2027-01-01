import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EFFORT_ORDER, modelTier } from "../intelligent-routing";
import { resolveRunSpec, type RunSpec } from "../preview/run-spec";
import { adapterOf, isProviderId, TOOL_DISPLAY, type AdapterSet, type ChatEvent, type ToolId, type Usage } from "../providers/types";
import type { Plan, PlanProduct, PlanTask } from "./plan";
import { briefText, requestText } from "./prompts";
import { estimateRequests, RequestBudget, type BudgetSettings } from "./request-budget";
import type { ToolModel } from "./routing";
import { TeamRun, type RunOptions, type TeamAgent, type TeamEvent } from "./runner";
import { ToolCopy } from "./tool-workspace";
import type { UsageEntry } from "./usage-ledger";
import { writeFiles } from "./workspace";

// Max quality (architecture A5 in docs/ai-arkitektur-rotorsaker.md): the simplest way to reach at least the level of the
// best single AI. Two lead builders from different families (Claude Code and Codex, or two different strong models of
// one family) build the same product from the same plan, brief and request, each alone with tools in its own copy of the
// project. A judge that built neither (a third family, or each family judging the other's build) starts and uses both,
// blind (A and B, in random order), and scores them against the request, the brief and the ambition rubric with
// evidence. The better build is applied to the project the way a run writes (snapshot first, so Undo brings the project
// back, and delivered like a run's files), and one improvement task with the judge's top points runs on it as a normal
// run: its integration check, tests, review and visual check. Plain code decides everything but the builds and the
// verdict; the person's hard caps are split, never raised.

export type Label = "A" | "B";
export interface BestOfSeat { tool: ToolId; model: string | null; effort: string | null; name: string }

// What is left for the judge and the improvement round after the two builds (requests): the judge's one or two
// requests, then the improvement task, its review and a visual fix round.
export const FINAL_REQUESTS = 8;
// The least the improvement run needs to be worth starting (work and its review).
export const FINAL_MIN = 2;
// The share of the cost cap (what Orqestra AI charges) each build may spend; the rest is the judge's and the final run's.
export const BUILD_COST_SHARE = 0.4;

const toolName = (tool: ToolId) => (isProviderId(tool) ? TOOL_DISPLAY[tool] : tool);
const seatName = (tool: ToolId, model: string | null) => `${toolName(tool)}${model ? ` (${model})` : ""}`;

// The strongest models a tool offers, best first: strong tier first, in the tool's own order (newest first).
export function strongModels(models: ToolModel[] = []): ToolModel[] {
  const usable = models.filter((m) => m.id !== "default" && m.id !== "auto");
  return usable.filter((m) => modelTier(m.id) === "strong");
}
// At least "high" where the model offers levels: "high" itself, else the lowest level above it that it has.
export function buildEffort(efforts: string[] = []): string | null {
  if (!efforts.length) return "high";
  const from = EFFORT_ORDER.indexOf("high");
  return EFFORT_ORDER.slice(from).find((e) => efforts.includes(e)) ?? null;
}
function seatOf(tool: ToolId, models: ToolModel[] | undefined, pick = 0): BestOfSeat | null {
  const strong = strongModels(models);
  const m = strong[pick] ?? (pick === 0 ? (models ?? []).find((x) => x.id !== "default" && x.id !== "auto") : undefined);
  if (pick > 0 && !m) return null;
  return { tool, model: m?.id ?? null, effort: m ? buildEffort(m.efforts) : "high", name: seatName(tool, m?.id ?? null) };
}

export interface MaxQualityInput {
  plan: Plan;
  agents: TeamAgent[];
  adapters: AdapterSet;
  agentTools: boolean;
  toolModels?: Partial<Record<string, ToolModel[]>>;
  // The signed-in AIs the team may also run on (the pool); their families count too.
  pool?: ToolId[];
  // Whether an AI (and model) may be used now: not out of usage, not switched off.
  usable?: (tool: ToolId, model: string | null) => boolean;
  requestBudget?: BudgetSettings;
  spentCalls?: number;
  budget?: { maxMicros: number; spentMicros: number } | null;
}
export interface BudgetSplit {
  // Requests each build may make (null: no request limit applies), and what each may spend of the cost cap.
  perBuild: number | null;
  buildMicros: number | null;
}
export interface MaxQualityChoice {
  available: boolean;
  // Why Max quality is not offered, or why it would build once (the caps cannot cover two builds), in plain words.
  reason: string | null;
  seats: BestOfSeat[];
  judges: BestOfSeat[];
  // About how many requests: one build, and Max quality in all (two builds, the judging, the improvement round).
  estimate: { single: number; total: number; text: string };
  split: BudgetSplit | null;
}

// Whether Max quality can run for this team and plan, with whom, and what it would cost. Tool mode is needed (the builders
// and the judge must run the product), and two builders that do not share a family, or two different strong models.
export function maxQualityChoice(o: MaxQualityInput): MaxQualityChoice {
  const single = estimateRequests(o.plan.tasks).total;
  const usable = o.usable ?? (() => true);
  const runsTools = (tool: ToolId) => { try { return Boolean(adapterOf(o.adapters, tool).runsTools); } catch { return false; } };
  const order = (t: ToolId) => (t === "claude" ? 0 : t === "codex" ? 1 : 2);
  const tools = [...new Set([...o.agents.filter((a) => a.role !== "Manager" && a.ready !== false).map((a) => a.tool), ...(o.pool ?? [])])]
    .filter((t) => runsTools(t) && (!o.plan.codexOnly || t === "codex")).sort((a, b) => order(a) - order(b));
  const seats: BestOfSeat[] = [];
  for (const t of tools) {
    const s = seatOf(t, o.toolModels?.[t]);
    if (s && usable(s.tool, s.model) && seats.length < 2) seats.push(s);
  }
  // One family only: two different strong models of it.
  if (seats.length === 1) {
    const second = seatOf(seats[0]!.tool, o.toolModels?.[seats[0]!.tool], 1);
    if (second && second.model !== seats[0]!.model && usable(second.tool, second.model)) seats.push(second);
  }
  // The judge: a third family that runs tools when there is one; otherwise each family judges the other's build (or the
  // one family's strongest model judges two models of its own).
  const third = tools.filter((t) => !seats.some((s) => s.tool === t)).map((t) => seatOf(t, o.toolModels?.[t])).find((s): s is BestOfSeat => Boolean(s && usable(s.tool, s.model)));
  const judges = third ? [third] : seats.length === 2 && seats[0]!.tool !== seats[1]!.tool ? seats.map((s) => seatOf(s.tool, o.toolModels?.[s.tool])!) : seats.slice(0, 1);
  const reserve = judges.length + FINAL_REQUESTS;
  const total = single * 2 + reserve;
  const estimate = { single, total, text: `About ${total} agent requests instead of about ${single}: two builds, ${judges.length === 1 ? "a judge" : "two judges"} and one improvement round.` };
  const off = (reason: string): MaxQualityChoice => ({ available: false, reason, seats, judges, estimate, split: null });
  if (!o.agentTools) return off("Max quality needs “Agents use tools” (Settings, AI): both builders and the judge must run the product.");
  if (seats.length < 2) return off(o.plan.codexOnly ? "Max quality needs two AIs that work with tools, or two strong models of one; Codex only is on and Codex offers one." : "Max quality needs two AIs that work with tools (Claude Code and Codex), or two strong models of one, signed in and with usage left.");
  const split = splitBudget({ requestBudget: o.requestBudget, spentCalls: o.spentCalls ?? 0, budget: o.budget ?? null, reserve, single });
  if (!split.ok) return { available: true, reason: split.reason, seats, judges, estimate, split: null };
  return { available: true, reason: null, seats, judges, estimate, split: split.split };
}

// The person's caps split so the builds, the judging and the improvement round together never pass them. A limit that
// cannot give each build about what the plan needs means one build (the run says so before it starts).
export function splitBudget(o: { requestBudget?: BudgetSettings | undefined; spentCalls: number; budget: { maxMicros: number; spentMicros: number } | null; reserve: number; single: number }): { ok: true; split: BudgetSplit } | { ok: false; reason: string } {
  const most = o.requestBudget ? new RequestBudget(o.requestBudget, o.spentCalls).most : Number.POSITIVE_INFINITY;
  const left = most - o.spentCalls;
  const buildMicros = o.budget ? Math.floor(Math.max(0, o.budget.maxMicros - o.budget.spentMicros) * BUILD_COST_SHARE) : null;
  if (!Number.isFinite(left)) return { ok: true, split: { perBuild: null, buildMicros } };
  const perBuild = Math.floor((left - o.reserve) / 2);
  if (perBuild < o.single) return { ok: false, reason: `Your request limit leaves ${Math.max(0, left)} agent requests, and building twice needs about ${o.single * 2 + o.reserve}. It builds once instead.` };
  return { ok: true, split: { perBuild, buildMicros } };
}

// A build's team: every agent keeps its role, skills and limits, and runs on the build's AI and model at its level. The
// model is pinned so routing never moves a build to another model or family.
export function seatAgents(agents: TeamAgent[], seat: BestOfSeat): TeamAgent[] {
  return agents.filter((a) => a.role !== "Manager").map((a) => {
    const copy: TeamAgent = { ...a, tool: seat.tool, model: seat.model, effort: seat.effort, ...(seat.model ? { models: [seat.model], modelPinned: true } : {}) };
    delete copy.toolName;
    delete copy.backups;
    delete copy.backupMode;
    delete copy.ready;
    return copy;
  });
}

// ---- The judge --------------------------------------------------------------------------------------------------------

export interface ItemScore { item: string; score: number; evidence: string }
export interface CandidateVerdict { runs: boolean | null; summary: string; scores: ItemScore[]; total: number | null }
export interface Verdict { A: CandidateVerdict; B: CandidateVerdict; winner: Label | null; improvements: string[] }

// What both builds are scored on, the same for both: the request, that it runs and works, the brief's quality bar and the
// person's own words of ambition.
export function judgeItems(plan: Plan): string[] {
  return [
    ...(plan.request ? ["Does what the person asked for (their own words)"] : ["Does what the plan's goal asks for"]),
    "Installs, builds and starts without errors",
    "Works when used: the main flows, no console errors",
    ...(plan.brief?.quality ?? []),
    ...(plan.brief?.ambition?.words ?? []).map((w) => `"${w}" (the level: ${plan.brief!.ambition!.level})`),
  ];
}

const runLine = (spec: RunSpec): string => spec.how === "unknown"
  ? `nothing says how to start it (${spec.reason}); find out from its files`
  : [spec.install && `install: ${spec.install}`, spec.build && `build: ${spec.build}`, spec.how === "server" ? `start: ${spec.start} (port ${spec.port})` : `serve the folder ${spec.staticDir} (a page of files)`].filter(Boolean).join("; ");

// How to run each product of a build, from its files and the plan (preview/run-spec.ts), as the app itself would.
export function runSpecs(plan: Plan, dir: string): string[] {
  const products: PlanProduct[] = plan.products?.length ? plan.products : [{ id: "product", name: "The product", folder: "." }];
  return products.filter((p) => p.kind !== "document").map((p) => {
    const root = path.join(dir, ...(p.folder && p.folder !== "." ? p.folder.split("/") : []));
    const spec = resolveRunSpec({ read: (rel) => { try { return fs.readFileSync(path.join(root, ...rel.split("/")), "utf8"); } catch { return null; } }, declared: p.run ?? null });
    return `${p.name}${p.folder && p.folder !== "." ? ` (folder ${p.folder})` : ""}: ${runLine(spec)}`;
  });
}

export const VERDICT_FORMAT = '<orqestra-verdict>{"A": {"runs": true, "summary": "one sentence", "scores": [{"item": "the rubric item", "score": 4, "evidence": "the command you ran or what you saw"}]}, "B": {"runs": true, "summary": "...", "scores": []}, "winner": "A", "improvements": ["the most valuable change first"]}</orqestra-verdict>';

export function judgePrompt(plan: Plan, folders: { label: Label; folder: string; specs: string[] }[]): { stable: string; text: string } {
  const stable = [
    "You are the judge in Orqestra's Max quality mode. Two AIs built the same product separately, from the same request and",
    "brief. Their builds are in two folders of your working directory (a copy: anything you change there is thrown away). You",
    "do not know who built which, and the order they are listed in means nothing. Judge both with exactly the same bar.",
    "For each build: install, build and start it (the commands are below), use it the way the person would (open it, click,",
    "type, play) and watch its output and console errors; read its code where that shows what running it cannot. Judge only",
    "from what you ran and read.",
    "Score every rubric item for both builds from 1 to 5: 5 meets or beats it, 4 close with small gaps, 3 clearly below it, 2",
    "basic, 1 missing or broken. Give each score one line of evidence (the command and its result, or what you saw).",
    "Then name the winner and list at most 5 improvements for it, the most valuable first: what the other build did better,",
    "concretely enough that the winner's builder can take it, and the winner's own problems. Do not push, open pull requests",
    "or touch credentials, keys or sign-ins.",
    `Answer with one short paragraph, then the verdict: ${VERDICT_FORMAT}`,
  ].join("\n");
  const text = [
    `Project goal: ${plan.goal}`,
    ...(briefText(plan.brief, true, plan.request) ? [briefText(plan.brief, true, plan.request)!] : requestText(plan.request) ? [requestText(plan.request)!] : []),
    `Rubric (score each item for both builds):\n${judgeItems(plan).map((i) => `- ${i}`).join("\n")}`,
    ...folders.map((f) => `Build ${f.label} is in the folder ${f.folder}. How to run it:\n${f.specs.map((s) => `- ${s}`).join("\n")}`),
  ].join("\n\n");
  return { stable, text };
}

const clampScore = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? Math.min(5, Math.max(1, Math.round(n))) : null);
const str = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
function candidateOf(raw: unknown): CandidateVerdict {
  const v = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const scores = (Array.isArray(v.scores) ? v.scores : []).slice(0, 30).flatMap((s): ItemScore[] => {
    const x = (s && typeof s === "object" ? s : {}) as Record<string, unknown>;
    const score = clampScore(x.score);
    return score === null || !str(x.item, 300) ? [] : [{ item: str(x.item, 300), score, evidence: str(x.evidence, 400) }];
  });
  // 0 to 100: the average score over the items it gave (1 is 0, 5 is 100).
  const total = scores.length ? Math.round(((scores.reduce((a, s) => a + s.score, 0) / scores.length - 1) / 4) * 100) : null;
  return { runs: typeof v.runs === "boolean" ? v.runs : null, summary: str(v.summary, 400), scores, total };
}

// The judge's verdict, or null when its answer has none that can be read. The totals are computed here from the scores,
// never taken from the judge.
export function parseVerdict(text: string): Verdict | null {
  const m = /<orqestra-verdict>([\s\S]*?)<\/orqestra-verdict>/.exec(text);
  if (!m) return null;
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(m[1]!) as Record<string, unknown>; } catch { return null; }
  if (!raw || typeof raw !== "object") return null;
  const A = candidateOf(raw.A);
  const B = candidateOf(raw.B);
  if (A.total === null && B.total === null) return null;
  const improvements = (Array.isArray(raw.improvements) ? raw.improvements : []).map((i) => str(i, 500)).filter(Boolean).slice(0, 5);
  return { A, B, winner: raw.winner === "A" || raw.winner === "B" ? raw.winner : null, improvements };
}

// ---- The run ----------------------------------------------------------------------------------------------------------

export interface BestOfCandidate {
  label: Label;
  tool: ToolId;
  model: string | null;
  name: string;
  status: "building" | "done" | "failed" | "stopped" | "paused";
  summary: string;
  tasksDone: number;
  tasks: number;
  calls: number;
  costMicros: number;
  files: number;
  score: number | null;
  summaryByJudge?: string;
}
export interface BestOfState {
  phase: "building" | "judging" | "applying" | "improving" | "done" | "failed" | "stopped" | "single";
  candidates: BestOfCandidate[];
  judges: { name: string; ok: boolean | null }[];
  winner: Label | null;
  improvements: string[];
  // Plain notes: a build that failed, a judge that could not answer, files that were not applied.
  notes: string[];
  // One line for the run card and the run report: "Built twice: A (Claude Code) scored 82, B (Codex) scored 71; kept A."
  line: string;
}

// What the service gives the run (team-service.ts): the run's own emit and write path, and how to make its final run.
export type LiveRun = Pick<TeamRun, "start" | "stop" | "pause" | "resume" | "running" | "answered" | "agentsChanged">;
export interface BestOfOptions {
  runId: string;
  plan: Plan;
  agents: TeamAgent[];
  adapters: AdapterSet;
  workspace: string;
  choice: MaxQualityChoice & { split: BudgetSplit };
  // What every build's run shares with a normal run (the project's checks and tests, the product capture, the working
  // folder for commands): no Teams guard, checkpoints or person's folders, since a build never writes the project.
  base: Omit<Partial<RunOptions>, "plan" | "agents" | "adapters" | "workspace" | "emit"> & { cwd: string };
  requestBudget?: BudgetSettings;
  spentCalls: number;
  budget: { maxMicros: number; spentMicros: number } | null;
  // The run's events to the window, the run review and Teams (team-service.ts runEmit).
  emit: (event: TeamEvent) => void;
  // The run's write path: files are snapshotted before they change (Undo), authorised against Teams reservations, and
  // recorded as the run's delivery for the person's folder.
  snapshot: { before(paths: string[]): void };
  writeGuard?: { authorize(paths: string[], taskId?: string): Promise<void> };
  delivered?: (taskId: string, agent: TeamAgent | undefined, paths: string[]) => void;
  // The final run on the project (the service's makeRun with this run's id, so Undo, Retry and history work as for any
  // run): relay sees each of its events before they are sent.
  finalRun: (o: { plan: Plan; spentCalls: number; spentMicros: number; relay: (event: TeamEvent, send: (e: TeamEvent) => void) => void }) => LiveRun;
  tempRoot?: string;
  random?: () => number;
}

export const IMPROVE_TASK = "best-of";

type Build = { label: Label; seat: BestOfSeat; copy: ToolCopy; run: TeamRun | null; state: BestOfCandidate; passed: number };

export class BestOfRun implements LiveRun {
  private stopped = false;
  private active_ = false;
  private final: LiveRun | null = null;
  private builds: Build[] = [];
  private judging: { stop(): void }[] = [];
  private readonly state: BestOfState;
  private calls = 0;
  private micros = 0;
  private tokens = { input: 0, output: 0 };
  private seq = 900_000;
  private readonly root: string;

  constructor(private readonly o: BestOfOptions) {
    this.root = path.join(o.tempRoot ?? path.join(os.tmpdir(), "orqestra-best-of"), o.runId);
    this.state = { phase: "building", candidates: [], judges: o.choice.judges.map((j) => ({ name: j.name, ok: null })), winner: null, improvements: [], notes: [], line: "" };
  }

  get running(): boolean { return this.active_; }
  pause(): boolean { return this.final ? this.final.pause() : this.builds.map((b) => b.run?.pause() ?? false).some(Boolean); }
  resume(): boolean { return this.final ? this.final.resume() : this.builds.map((b) => b.run?.resume() ?? false).some(Boolean); }
  answered(key: string): string[] { return this.final?.answered(key) ?? []; }
  agentsChanged(): boolean { return this.final?.agentsChanged() ?? false; }
  stop(options: { resumable?: boolean } = {}): void {
    this.stopped = true;
    for (const b of this.builds) b.run?.stop(options);
    for (const j of this.judging) j.stop();
    this.final?.stop(options);
  }

  private show(phase?: BestOfState["phase"]): void {
    if (phase) this.state.phase = phase;
    this.state.candidates = this.builds.map((b) => ({ ...b.state }));
    this.state.line = lineOf(this.state);
    this.o.emit({ type: "best-of", state: structuredClone(this.state) });
  }

  async start(): Promise<void> {
    if (this.active_) throw new Error("This run has already started.");
    this.active_ = true;
    try {
      await this.work();
    } finally {
      this.active_ = false;
      for (const b of this.builds) b.copy.remove();
      try { fs.rmSync(this.root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { /* the system's temporary folder is cleaned later */ }
    }
  }

  private async work(): Promise<void> {
    const { o } = this;
    fs.mkdirSync(this.root, { recursive: true });
    // Blind: which AI is A is decided by chance, so neither the order nor the label says who built it.
    const seats = (o.random ?? Math.random)() < 0.5 ? o.choice.seats : [...o.choice.seats].reverse();
    const allowed = o.plan.tasks.flatMap((t) => [...t.deliverables, ...(t.extra ?? [])]);
    this.builds = seats.slice(0, 2).map((seat, i) => {
      const label: Label = i === 0 ? "A" : "B";
      const copy = ToolCopy.create(o.workspace, { root: this.root, label: `build-${label}`, allowed });
      return { label, seat, copy, run: null, passed: 0, state: { label, tool: seat.tool, model: seat.model, name: seat.name, status: "building", summary: "", tasksDone: 0, tasks: o.plan.tasks.length, calls: 0, costMicros: 0, files: 0, score: null } };
    });
    this.show("building");
    await Promise.all(this.builds.map((b) => this.build(b)));
    if (this.stopped) return this.end("stopped", "Stopped while the two builds were being made; nothing was applied to the project.");
    const ready = this.builds.filter((b) => b.state.status === "done" && b.state.files > 0);
    for (const b of this.builds.filter((x) => !ready.includes(x))) this.state.notes.push(`Build ${b.label} (${b.seat.name}) ${b.state.status === "done" ? "changed no files" : b.state.status === "paused" ? "ran out of usage or budget" : "failed"}${b.state.summary ? `: ${b.state.summary.slice(0, 200)}` : ""}.`);
    if (!ready.length) return this.end("failed", "Both builds failed, so nothing was applied to the project.");
    const winner = ready.length === 1 ? ready[0]! : await this.judge(ready[0]!, ready[1]!);
    if (this.stopped) return this.end("stopped", "Stopped while the builds were being judged; nothing was applied to the project.");
    this.state.winner = winner.label;
    this.show("applying");
    const applied = await this.apply(winner);
    if (this.stopped) return this.end("stopped", "Stopped; the better build was applied, the improvement round did not run.", applied);
    await this.improve(winner, applied);
  }

  // One build: a normal run in solo mode (one lead builder with tools, its own checks, one review of the whole job, the
  // end loop) on its own copy of the project, on its own AI, within its share of the caps.
  private async build(b: Build): Promise<void> {
    const { o } = this;
    const plan = structuredClone(o.plan);
    delete plan.pool;
    const per = o.choice.split.perBuild;
    const requestBudget: Partial<BudgetSettings> = per === null ? (o.requestBudget ?? {}) : { mode: "fixed", planned: per, hardLimit: per };
    const budget = o.choice.split.buildMicros === null ? null : { maxMicros: Math.max(1, o.choice.split.buildMicros), spentMicros: 0 };
    let finished: Extract<TeamEvent, { type: "run-finished" }> | null = null;
    const done = new Set<string>();
    const run = new TeamRun({
      ...o.base, plan, agents: seatAgents(o.agents, b.seat), adapters: o.adapters, workspace: b.copy.dir, mode: "solo", agentTools: true,
      toolCopies: path.join(this.root, `tools-${b.label}`), requestBudget, budget,
      emit: (event) => {
        if (event.type === "usage") {
          // Every request a build makes is the run's usage too, shown per build.
          b.state.calls += 1;
          b.state.costMicros += event.entry.costMicros ?? 0;
          this.count(event.entry);
          this.o.emit({ type: "usage", entry: { ...event.entry, seq: (b.label === "A" ? 100_000 : 200_000) + event.entry.seq, taskId: `${IMPROVE_TASK}-${b.label}-${event.entry.taskId}`, agentName: `Build ${b.label}: ${event.entry.agentName}` } });
        } else if (event.type === "task" && ["done", "unverified"].includes(event.status) && !done.has(event.taskId)) {
          done.add(event.taskId);
          b.state.tasksDone = done.size;
          this.show();
        } else if (event.type === "run-finished") finished = event;
      },
    });
    b.run = run;
    try {
      await run.start();
    } catch (error) {
      b.state.status = "failed";
      b.state.summary = (error as Error).message;
    }
    const end = finished as Extract<TeamEvent, { type: "run-finished" }> | null;
    if (end) {
      b.state.status = end.status === "done" ? "done" : end.status === "paused" ? "paused" : end.status === "stopped" ? "stopped" : "failed";
      b.state.summary = end.summary;
      // The app's own checks at its end (build and tests passed), for when no judge can compare the builds.
      b.passed = [end.verification?.build, end.verification?.tests].filter((x) => x === "passed").length;
    } else if (b.state.status === "building") b.state.status = "failed";
    b.state.files = b.copy.changes().changed.length;
    this.show();
  }

  private count(entry: Pick<UsageEntry, "costMicros" | "inputTokens" | "outputTokens">): void {
    this.calls += 1;
    this.micros += entry.costMicros ?? 0;
    this.tokens.input += entry.inputTokens ?? 0;
    this.tokens.output += entry.outputTokens ?? 0;
  }

  // The judging: each judge gets both builds in one folder, blind, and scores both. With a third family one judge decides;
  // with two families each build's score is the one the other family gave it (no AI scores its own family's work), and the
  // winner's improvements come from the judge that did not build it. No verdict at all: the build whose checks passed.
  private async judge(a: Build, b: Build): Promise<Build> {
    this.show("judging");
    const dir = fs.mkdtempSync(path.join(this.root, "judge-"));
    const copies = [a, b].map((x) => ({ x, copy: ToolCopy.create(x.copy.dir, { root: dir, label: x.label }) }));
    const order = (this.o.random ?? Math.random)() < 0.5 ? copies : [...copies].reverse();
    const prompt = judgePrompt(this.o.plan, order.map(({ x, copy }) => ({ label: x.label, folder: path.basename(copy.dir), specs: runSpecs(this.o.plan, copy.dir) })));
    const verdicts = await Promise.all(this.o.choice.judges.map((j, i) => this.ask(j, prompt, dir, i)));
    for (const c of copies) c.copy.remove();
    verdicts.forEach((v, i) => { this.state.judges[i]!.ok = Boolean(v); });
    const from = (x: Build): Verdict | null => verdicts.find((v, i) => v && this.o.choice.judges[i]!.tool !== x.seat.tool) ?? verdicts.find(Boolean) ?? null;
    const scoreOf = (x: Build) => from(x)?.[x.label] ?? null;
    a.state.score = scoreOf(a)?.total ?? null;
    b.state.score = scoreOf(b)?.total ?? null;
    if (scoreOf(a)?.summary) a.state.summaryByJudge = scoreOf(a)!.summary;
    if (scoreOf(b)?.summary) b.state.summaryByJudge = scoreOf(b)!.summary;
    let winner: Build;
    if (a.state.score !== null && b.state.score !== null && a.state.score !== b.state.score) winner = a.state.score > b.state.score ? a : b;
    else if (a.state.score !== null && b.state.score === null) winner = a;
    else if (b.state.score !== null && a.state.score === null) winner = b;
    else {
      const said = verdicts.find((v) => v?.winner)?.winner;
      if (said) winner = said === a.label ? a : b;
      else {
        winner = b.passed > a.passed ? b : a;
        this.state.notes.push(`The builds could not be compared (no judge gave a verdict), so build ${winner.label} was kept${winner.passed > (winner === a ? b : a).passed ? " because more of its checks passed" : ""}.`);
      }
    }
    this.state.improvements = from(winner)?.improvements ?? [];
    this.show();
    return winner;
  }

  private async ask(judge: BestOfSeat, prompt: { stable: string; text: string }, dir: string, i: number): Promise<Verdict | null> {
    let adapter;
    try { adapter = adapterOf(this.o.adapters, judge.tool); } catch (error) { this.state.notes.push(`${judge.name} could not judge: ${(error as Error).message}`); return null; }
    if (this.stopped) return null;
    const handle = adapter.chat({ provider: judge.tool, model: judge.model, effort: judge.effort, history: [], text: `${prompt.stable}\n\n${prompt.text}`, cwd: dir, raw: true, workFolder: dir, workCommands: true });
    this.judging.push(handle);
    let last: ChatEvent | null = null;
    let text = "";
    const startedAt = Date.now();
    try {
      for await (const event of handle.events) {
        last = event;
        if (event.type === "delta") text += event.text;
      }
    } catch { /* counted below as no answer */ }
    const usage: Usage | null = last?.type === "completed" ? last.usage : null;
    const entry: UsageEntry = { seq: this.seq++, taskId: `${IMPROVE_TASK}-judge`, agentId: `${IMPROVE_TASK}-judge-${i}`, agentName: `Judge (${judge.name})`, role: "Judge", tool: judge.tool, model: judge.model, effort: judge.effort, costMicros: usage?.chargedMicros ?? null, kind: "review", attempt: 1, outcome: last?.type === "completed" ? "completed" : last?.type === "cancelled" ? "cancelled" : "failed", inputTokens: usage?.inputTokens ?? null, cachedInputTokens: usage?.cachedInputTokens ?? null, outputTokens: usage?.outputTokens ?? null, timing: { queueMs: 0, firstOutputMs: null, durationMs: Date.now() - startedAt } };
    this.count(entry);
    this.o.emit({ type: "usage", entry });
    if (last?.type !== "completed") { if (!this.stopped) this.state.notes.push(`${judge.name} could not judge: ${last?.type === "failed" ? last.message : "no answer"}.`); return null; }
    const verdict = parseVerdict(last.text || text);
    if (!verdict) this.state.notes.push(`${judge.name}'s verdict could not be read.`);
    return verdict;
  }

  // The better build goes into the project the way a run writes: brought up to date with the project first (a file the
  // person changed meanwhile keeps their version), authorised, snapshotted for Undo, written, and delivered as this run's.
  private async apply(winner: Build): Promise<{ path: string; bytes: number }[]> {
    const planned = winner.copy.changes();
    winner.copy.sync(this.o.workspace);
    const changes = winner.copy.changes();
    const kept = planned.changed.filter((p) => !changes.changed.some((c) => c.path === p.path)).map((p) => p.path);
    if (kept.length) this.state.notes.push(`Changed in the project while the AIs built, so your version was kept: ${kept.slice(0, 8).join(", ")}.`);
    if (changes.unwritable.length) this.state.notes.push(`Not applied (not text the project can hold): ${changes.unwritable.slice(0, 8).map((u) => u.path).join(", ")}.`);
    if (changes.deleted.length) this.state.notes.push(`Build ${winner.label} removed ${changes.deleted.slice(0, 8).join(", ")}; the app does not delete project files, so they stay.`);
    const files = changes.changed.map((c) => ({ path: c.path, content: c.content }));
    if (!files.length) return [];
    const paths = files.map((f) => f.path);
    await this.o.writeGuard?.authorize(paths, IMPROVE_TASK);
    this.o.snapshot.before(paths);
    const saved = writeFiles(this.o.workspace, files);
    this.o.delivered?.(IMPROVE_TASK, this.builder(winner), paths);
    return saved;
  }

  // The team's agent that takes the improvement task: one on the winner's AI that writes code, else the plan's first
  // builder (the improvement then runs on another family, which the notes say).
  private builder(winner: Build): TeamAgent | undefined {
    const coders = this.o.agents.filter((a) => a.role !== "Manager" && !/review/i.test(a.role));
    const roles = new Map<string, number>();
    for (const t of this.o.plan.tasks) roles.set(t.role, (roles.get(t.role) ?? 0) + 1);
    const main = [...roles.entries()].sort((x, y) => y[1] - x[1])[0]?.[0];
    return coders.find((a) => a.tool === winner.seat.tool && a.role === main) ?? coders.find((a) => a.tool === winner.seat.tool) ?? coders.find((a) => a.role === main) ?? coders[0];
  }

  // One improvement task on the applied build, as a normal run on the project in solo mode: the judge's points (or a check
  // that it works as asked), then the end loop. Its requests and cost count on top of what the builds and judges used.
  private async improve(winner: Build, applied: { path: string; bytes: number }[]): Promise<void> {
    const { o } = this;
    const most = o.requestBudget ? new RequestBudget(o.requestBudget, o.spentCalls).most : Number.POSITIVE_INFINITY;
    const spentCalls = o.spentCalls + this.calls;
    const spentMicros = (o.budget?.spentMicros ?? 0) + this.micros;
    const agent = this.builder(winner);
    if (!agent || most - spentCalls < FINAL_MIN || (o.budget && spentMicros >= o.budget.maxMicros)) {
      this.state.notes.push(agent ? "No requests were left under your limits for the improvement round and the final checks." : "No agent in the team can take the improvement round.");
      return this.end("done", `Build ${winner.label} was applied.`, applied, winner);
    }
    if (agent.tool !== winner.seat.tool) this.state.notes.push(`No agent on ${toolName(winner.seat.tool)} in the team, so ${agent.name} (${toolName(agent.tool)}) made the improvement round.`);
    const plan = improvementPlan(o.plan, agent, winner.seat, applied.map((f) => f.path), this.state.improvements);
    this.show("improving");
    let sentFiles = false;
    this.final = o.finalRun({ plan, spentCalls, spentMicros, relay: (event, send) => {
      if (event.type === "run-started") {
        send(event);
        if (!sentFiles && applied.length) { sentFiles = true; send({ type: "files", taskId: IMPROVE_TASK, files: applied }); }
        return;
      }
      if (event.type === "run-finished") {
        this.state.phase = event.status === "stopped" ? "stopped" : "done";
        this.show();
        send({ ...event, summary: `${this.state.line} ${event.summary}`.trim(), calls: event.calls + this.calls, usage: { inputTokens: event.usage.inputTokens + this.tokens.input, outputTokens: event.usage.outputTokens + this.tokens.output } });
        return;
      }
      send(event);
    } });
    if (this.stopped) this.final.stop();
    await this.final.start();
  }

  // The run's end without an improvement run: the window gets the same events as from a run (its one part, the files,
  // the end), so the card, the review and Undo see it as any run.
  private end(status: "done" | "failed" | "stopped", summary: string, applied: { path: string; bytes: number }[] = [], winner?: Build): void {
    this.show(status === "done" ? "done" : status);
    const { emit } = this.o;
    const agent = winner ? this.builder(winner) : undefined;
    emit({ type: "run-started", tasks: [{ id: IMPROVE_TASK, title: "Build twice and keep the better one", role: agent?.role ?? "Builder", agentId: agent?.id ?? "", agentName: agent?.name ?? "", deliverables: applied.map((f) => f.path) }] });
    if (applied.length) emit({ type: "files", taskId: IMPROVE_TASK, files: applied });
    emit({ type: "task", taskId: IMPROVE_TASK, status: status === "done" ? "unverified" : status === "stopped" ? "stopped" : "failed", agentId: agent?.id ?? null, attempt: 1, note: [summary, ...this.state.notes].join(" ").slice(0, 600) });
    emit({ type: "run-finished", status, summary: `${this.state.line} ${summary}`.trim(), files: applied, calls: this.calls, usage: { inputTokens: this.tokens.input, outputTokens: this.tokens.output }, verification: { build: "not_run", tests: "not_run", reviewed: 0, unreviewed: applied.length ? 1 : 0 } });
  }
}

// The improvement task: the builder re-delivers the product's main files with the judge's points taken (so the end loop
// checks the whole product), and may change any other file of the applied build.
export function improvementPlan(plan: Plan, agent: TeamAgent, seat: BestOfSeat, applied: string[], improvements: string[]): Plan {
  const product = [...new Set([...plan.tasks.flatMap((t) => t.deliverables), ...applied])];
  const main = product.filter((f) => applied.some((a) => a.toLowerCase() === f.toLowerCase()) || plan.tasks.some((t) => t.deliverables.includes(f)));
  const deliverables = main.slice(0, 8);
  const extra = product.filter((f) => !deliverables.includes(f)).slice(0, 60);
  const goal = [
    "Two AIs built this product separately and an independent judge kept this build as the better one. It is in the project now.",
    improvements.length ? `Take these improvements from the judge, the most valuable first, without breaking what works:\n${improvements.map((i) => `- ${i}`).join("\n")}` : "The judge listed no improvements: build, start and use the product, and fix only what does not work as asked.",
    "Build, start and use it afterwards to check that everything still works.",
  ].join("\n");
  const task: PlanTask = { id: IMPROVE_TASK, title: improvements.length ? "Take the judge's improvements into the better build" : "Check the better build works as asked", role: agent.role, goal, dependsOn: [], deliverables: deliverables.length ? deliverables : ["README.md"], ...(extra.length ? { extra } : {}), agentId: agent.id, agent: agent.name, ...(seat.model && agent.models?.includes(seat.model) ? { model: seat.model } : {}) };
  const out: Plan = { ...structuredClone(plan), tasks: [task] };
  delete out.addedDependencies;
  delete out.contracts;
  return out;
}

export function lineOf(s: BestOfState): string {
  const [a, b] = s.candidates;
  if (!a || !b) return "";
  const who = (c: BestOfCandidate) => `${c.label} (${c.name})`;
  const part = (c: BestOfCandidate) => (c.score !== null ? `${who(c)} scored ${c.score}` : c.status === "building" ? `${who(c)} is building` : c.status === "done" ? `${who(c)} finished` : `${who(c)} ${c.status === "paused" ? "ran out of usage" : c.status}`);
  if (s.phase === "building") return `Building twice: ${part(a)}, ${part(b)}.`;
  if (s.phase === "judging") return `Built twice: ${who(a)} and ${who(b)}; the judge is comparing them.`;
  return `Built twice: ${part(a)}, ${part(b)}${s.winner ? `; kept ${s.winner}` : ""}.`;
}
