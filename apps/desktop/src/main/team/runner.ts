import { asSignInProblem } from "../providers/auth-failure";
import { budgetSettings, CostReservations, estimateRequests, PLANNED_REQUESTS, RequestBudget, type BudgetSettings, type BudgetSnapshot, type BudgetStop, type CostHold } from "./request-budget";
import { upstreamFamily } from "../quality-policy";
import { EXPLICIT_ONLY, FRONTIER_ONLY, planningEffort } from "../intelligent-routing";
import { sharedLimits } from "../providers/limits-store";
import { chainInOrder, chooseRunMode, type ModeChoice, type ModeDecision } from "./team-mode";
import type { WorkMode } from "./work-mode";
import { createHash, randomUUID } from "node:crypto";
import { availableChecks, errorsIn, isCheckId, type CheckId, type CheckOutcome, type CheckRunner } from "./project-checks";
import { enforceDependencies } from "./dependencies";
import { relevantShared, sharedBook, type SharedContext } from "../teams/multiplayer/shared-orchestration";
import { taskKey } from "../teams/shared-tasks";
import { applyPlaybook, assessmentOf, decisionRef, decisionVersion, decisionView, DECISIONS_REF, DISTRIBUTION_REF, MEMORY_REF, memoryMatch, memoryRef, orchestrationResource, PLAYBOOK_REF, ASSESSMENT_REF, relevantDecisions, specialistProtocol, WORKFLOW_REF, type ManagerPlaybook, type MemorySource } from "./orchestration-context";
import { catalogFor, FIXED_CHECK_SCHEMA, searchCapabilities, type CapabilityEntry, type CapabilityScope } from "../capabilities/tool-catalog";
import { WORKSPACE_FILES } from "../workspace/virtual-resources";
import { isAgentFolderRef, normalizeFolderRef, PROJECT_VIEW, readAgentFolder, RoleIndex } from "../workspace/agent-folders";
import { formatIndexHits, indexableWorkspaceFiles, RESOURCE_INDEX, ResourceIndex, type IndexSource } from "../workspace/resource-index";
import type { VirtualResources } from "../workspace/virtual-resources";
import type { ComputerGate, LibraryView } from "../access/access-service";
import type { Attachment as Picture } from "../attachments";
import type { BestOfState } from "./best-of";
import { adapterOf, isConnectionId, type AdapterSet, type ChatEvent, type ProviderAdapter, type ProviderId, type ToolId, type Usage } from "../providers/types";
import { ancestors, CODE_FILE, DB_FILE, fileOwner, safeRelativePath, TASK_EFFORTS, type Plan, type PlanTask } from "./plan";
import { blamedFiles, countResults, findSuites, runTests, type TestDocker, type TestResult, type TestSuite } from "./test-check";
import { deliveryProblems, joinPrompt, parseFiles, parseReview, reviewPromptParts, workerPromptParts, type AgentRef, type LoadedSkill, type PromptParts } from "./prompts";
import { loadSkill, skillsFor, skillStore, type SkillSummary } from "../capabilities/registry";
import { resolveHandoff, type LibraryReader, type ResolvedHandoff, type TaskOutput } from "./handoff";
import { discoverableWorkspaceFiles, followUpPrompt, needKey, parseAnswer, readablePaths, researchedFiles, resolveNeed } from "./context-request";
import { completeBrief, parseBrief, parseNeeds, type ContextNeed, type ReturnBrief } from "./return-brief";
import { belowNeed, effortFloor, floorNeed, projectNeed, routeModel, routingNeed, type ProjectNeed, type RoutingMode, type ToolModel } from "./routing";
import { IntelligentRouter, modelTier, type RoutingCandidate, type RoutingOutcome, type RoutingTask } from "../intelligent-routing";
import { UsageLedger, type CallKind, type UsageEntry, type UsageTotals } from "./usage-ledger";
import { AgentLocks, capabilitiesOf, missingText, permissionsOf, qualified, qualifies, taskNeeds, type Capability, type TaskNeeds } from "./assignment";
import { outputProblems, unifiedDiff } from "./diff";
import { applyAnswerEdits } from "./edits";
import { fileVersion, fileVersions, listFiles, readFiles, writeFiles } from "./workspace";
import { baseOf, FileBases, textBase, type Base } from "./file-bases";
import { conflictText, merge3 } from "./merge";
import { isStuck, ProviderFailure, providerReason, TOOL_NAME, toolLabel, type ReservationConflict, type TaskReason } from "./recovery";
import { RequestWatch, ResponseTimes, silenceLimit, type Activity, type WatchEnd } from "./watchdog";
import { checkpointPrompt, earlierFiles, earlierWorkNote, handoverBrief, hasProgress, makeCheckpoint, type CheckpointStep, type ConnectAttempt, type EarlierWork, type RunState, type TaskCheckpoint } from "./checkpoint";
import { codeFiles, fileReader, graphExcerpts, graphInstructions, graphQuestion, isDiscovery, isGraphSkill, relatedTests, wantsGraph, wantsTests, type GraphProvider, type GraphStatus } from "./graph";
import { SKIP } from "../access/folder-info";
import { DecisionLog, decisionFor, failureAction, mayAttempt, startOrder, teamSignature, type DecisionRequest } from "./orchestration";
import { admitShare, classifyQuestion, codeQuestion, fromShares, INTERFACE_TOPICS, optionsFromText, parseShares, withoutOptions, questionKey, routeQuestion, shareFormat, sharesText, type ProjectDecisions, type Share, type ShareProposal, type UserQuestion } from "./communication";
import { readableFiles } from "./context-request";
import { unusedFiles, type UnusedFile } from "./unused";
import { accessFingerprint, clashWith, CONCURRENCY_ERROR, ContextMemo, exportsOf, FileClaims, integrationCheck, isCode, ProviderGate, readSet, sectionSizes, writeSet, type IntegrationResult, type PromptSection } from "./execution";
import { applyEdits } from "./edits";
import { changesText, neededSkills, skillsText, WHOLE_JOB } from "./prompts";
import { answerReviewerNeed, bottlenecks, NO_REVIEW_NEEDED, reviewLevel, SLOW_FIRST_OUTPUT_MS, type Bottleneck, type ReviewLevel, type ReviewRisk, type ReviewStats } from "./review";
import { attachmentHeader, handoffText } from "./handoff";
import { copyLabel, CopyTooLarge, LOCKFILE, MANIFEST, ToolCopy, toolDelivery } from "./tool-workspace";
import { refusedText, TOOL_CHECKS_NOTE, toolReviewParts, toolSummary, toolWorkerPromptParts } from "./tool-prompts";
// Tool mode: the folder a request runs in (the agent's own copy of the project), and whether it continues the agent's
// conversation there (the lead builder's persistent copy).
type ToolCall = { folder: string; session?: boolean };
import { NO_PRODUCT, probeFacts, productSignature, shotsFor, startFindings, VISUAL_ROUNDS, visualFindings, visualOwners, visualReviewer, visualReviewParts, visualSummary, visualTargets, withProbeFacts, type CaptureProduct, type VisualOutcome, type VisualState } from "./visual-check";
import { findProducts } from "../preview/products";
import { admitFollowUp, buildResult, isVerified, followUpFormat, missionHeader, missionIdOf, missionOf, parseFollowUps, validateMission, verificationLine, type FollowUpProposal, type MissionResult, missingFiles } from "./mission";

// Runs an approved plan with the agents in the tree. Plain code, no AI: the order, the limits, the
// retries and the choice of agent are decided here (docs/backend-plan.md, phase 3).

// The level a call runs on when the Manager gave its task one: the level nearest to it among those the model offers
// (a tie goes to the higher one). Never "max", which is left to escalation and to the person. Null when the model's
// levels are not known or it has none: the call then runs as it would without the Manager's level.
const LEVEL_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
export function taskLevel(asked: string | undefined, offered: string[] | undefined): string | null {
  const want = asked ? LEVEL_ORDER.indexOf(asked) : -1;
  let best: string | null = null;
  let bestGap = Infinity;
  for (const level of offered ?? []) {
    const at = LEVEL_ORDER.indexOf(level);
    if (want < 0 || at < 0 || level === "max") continue;
    const gap = Math.abs(at - want);
    if (gap < bestGap || (gap === bestGap && at > LEVEL_ORDER.indexOf(best!))) { best = level; bestGap = gap; }
  }
  return best;
}

// A retry of a task the Manager gave a level runs one level higher for each earlier attempt: the plan's level was not
// enough. It stops at xhigh; max is left to escalation and to the person. A switch after a usage limit is not a retry.
export function raisedLevel(level: string, steps: number): string {
  const order: readonly string[] = TASK_EFFORTS;
  const at = order.indexOf(level);
  return at < 0 || steps <= 0 ? level : order[Math.min(order.length - 1, at + steps)]!;
}

export interface TeamAgent extends AgentRef {
  priority: number;
  tool: ToolId;
  // The connection's name (Add AI), for messages about an agent that runs on one.
  toolName?: string;
  model: string | null;
  effort: string | null;
  // The models its tool offers, so a task can ask for a stronger or lighter one (Plan task "model").
  models?: string[];
  // Skills (Capabilities): the agent's permanent key, the project's skills that are on for it, and
  // what it may use (filled in by the main process from the skill store; short descriptions only).
  agentKey?: string;
  projectSkills?: string[];
  skills?: { id: string; name: string; description: string }[];
  // Backup agents (ids, in priority order) that continue this agent's task when its provider's usage
  // limit is reached; "auto" switches at once, "ask" pauses the task with the backup offered.
  backups?: string[];
  backupMode?: "auto" | "ask";
  // False when the app knows this agent's tool is not ready (not installed or signed out).
  ready?: boolean;
  // Not ready because every model of its AI is switched off in the app.
  switchedOff?: boolean;
  // Phase 3 (assignment.ts): capabilities it declares beyond its role's, and its permissions (replacing the role's).
  capabilities?: string[];
  permissions?: string[];
  // The person chose this model for their own agent: the run never swaps it for another on its own.
  modelPinned?: boolean;
}

export type TaskStatus = "waiting" | "queued" | "working" | "waiting_context" | "reviewing" | "done" | "unverified" | "failed" | "blocked" | "stopped";

// Rounds of context requests one task may make before it is shown as blocked (Stage 2).
export const MAX_CONTEXT_ROUNDS = 2;
// A discovery task searches and reads line ranges, so it gets a few more rounds (each round is one model call).
export const DISCOVERY_ROUNDS = 4;
export const FINAL_TURN = "No more requests: answer now with the files this task delivers, from what you found. Mark what you could not check in your brief as unresolved.";
export const MAX_COMPUTER_ROUNDS = 8;
// "<granted folder id>/path": folder ids are made by main/access (newId("f")).
const INDEX_EVIDENCE_REFUSED = "Indexed workspace evidence is no longer available to this agent at the observed version.";
const GRANTED_REF = /^f[0-9a-z]{6,}(\/|$)/i;

export type TeamEvent =
  | { type: "check"; check: string; ok: boolean; note: string; mode: "docker" | "local" }
  | { type: "mode"; mode: "solo" | "team"; why: string; source: "auto" | "you"; shape: { tasks: number; parts: number; crossDependencies: number; files: number }; work?: WorkMode; lead?: string[] }
  | { type: "dependency-added"; taskId: string; dependsOn: string; file: string; reason: string }
  | { type: "run-started"; tasks: { id: string; title: string; role: string; agentId: string; agentName: string; deliverables: string[] }[] }
  // reason: why a failed or blocked task stopped, and what helps next (recovery.ts).
  | { type: "task"; taskId: string; status: TaskStatus; agentId: string | null; attempt: number; note?: string; reason?: TaskReason; tool?: ToolId; agentName?: string; agentRole?: string }
  // Retry: the run continues with these tasks again (and the ones waiting for them).
  | { type: "run-resumed"; taskIds: string[] }
  | { type: "review"; taskId: string; reviewerId: string; approved: boolean; problems: string[] }
  | { type: "files"; taskId: string; files: { path: string; bytes: number }[] }
  | { type: "brief"; taskId: string; brief: ReturnBrief }
  // Which skills an agent got for a task (Capabilities), and the ones named that it does not have.
  | { type: "skills"; taskId: string; agentId: string; kind: "work" | "review"; loaded: { id: string; name: string }[]; refused: string[] }
  // The code graph for a discovery task (graph.ts): used, or why not; never raw graph output.
  | { type: "graph"; taskId: string; status: GraphStatus; files: string[]; refreshed: boolean; ms: number; note: string }
  | { type: "usage"; entry: UsageEntry }
  // Phase 5 (orchestration.ts): a blocker the rules cannot settle, raised once per fingerprint; the Manager is asked
  // about it with the compact context (the window sends it when the run has nothing else it can do).
  | { type: "decision"; decision: DecisionRequest }
  // Phase 6 (mission.ts): a task's compact result (status, summary, changed files, what was verified, blockers), and
  // a follow-up task a specialist proposed that the approved workflow admitted.
  | { type: "result"; result: MissionResult & { line: string } }
  // Phase 6 (communication.ts): a question for the person (fresh: a new card), and what a specialist shared with tasks.
  | { type: "question"; question: UserQuestion; fresh: boolean }
  | { type: "share"; share: Share }
  | { type: "task-added"; task: { id: string; title: string; role: string; deliverables: string[]; dependsOn: string[]; origin: { taskId: string; version: number; by: string; why: string } } }
  // A backup agent took over a task after the provider's usage limit (from the last checkpoint).
  | { type: "switch"; taskId: string; fromId: string; fromName: string; fromTool: ToolId; toId: string; toName: string; toTool: ToolId; reason: string; resetsAt: number | null; step: CheckpointStep }
  // What an agent writes, while it writes (done: false, the latest part) and when it is done (the whole
  // answer, cut to OUTPUT_CHARS). Shown when the user opens the agent in the tree.
  // model and effort: what this call really ran on (after routing), for the orchestra view.
  | { type: "output"; taskId: string; agentId: string; kind: "work" | "review"; attempt: number; text: string; done: boolean; failed?: string; tool?: ToolId; model?: string | null; effort?: string | null }
  // usage: token sums over the requests that reported them; totals: the full breakdown (Stage 3).
  // decisions: the open decision points (fresh: raised for the first time, so the Manager has not been asked yet).
  // starts: how often tasks were started, for the measurements (a duplicate is a task started while it ran).
  // Pause (unified-conversation-plan §4.3): no new agent request starts while paused; requests already running finish.
  | { type: "paused"; paused: boolean }
  // Max quality (best-of.ts): the two builds, the judging and the verdict, for the run card and the run report.
  | { type: "best-of"; state: BestOfState }
  // The request planning budget (request-budget.ts): a checkpoint passed, or another segment opened.
  | ({ type: "budget"; checkpoint?: number; extended?: boolean; estimate?: number } & BudgetSnapshot)
  // paused: resources ran out (never an implementation failure); the run is resumable.
  // interrupted: the app stopped the run by itself (stop({ resumable: true }), the window went away): its unfinished
  // parts resume as they were. Never set for the person's own Stop.
  | { type: "run-finished"; status: "done" | "failed" | "stopped" | "paused"; interrupted?: boolean; pause?: RunPause; verification?: RunVerification; summary: string; files: { path: string; bytes: number }[]; calls: number; usage: { inputTokens: number; outputTokens: number }; totals?: UsageTotals; decisions?: (DecisionRequest & { fresh: boolean })[]; starts?: { tasks: number; attempts: number; duplicates: number; repeatedDecisions: number }; integration?: IntegrationResult; connection?: { checked: boolean; unconnected: string[]; entries: string[] }; parallel?: ParallelStats; reviews?: ReviewStats & { contextRequests: number }; capacity?: Bottleneck[]; slowCalls?: number }
  // Phase 7 (execution.ts): the run's changes checked together (imports between files), after parallel work.
  | { type: "integration"; result: IntegrationResult }
  // The project's own tests, run by the app in a locked container (test-check.ts). running: they have started.
  | { type: "tests"; running?: boolean; result?: TestResult }
  // The finished product looked at in the app's preview (visual-check.ts): checking, findings sent back (fixing), approved,
  // reported with what remains after the last round, or skipped with the reason.
  | { type: "visual"; productId: string; name: string; state: VisualState; round: number; fixed: number; problems: string[]; note?: string }
  // Phase 7.1: a provider request with no output yet after slowMs (started: the provider's process is alive and began the
  // reply), reported once per request; nothing about the request changes.
  // checking: silent past its limit (watchdog.ts), it gets a grace period before it is stopped; quietMs and activity say
  // for how long and what it did last.
  | { type: "slow"; taskId: string; agentId: string; agentName: string; tool: ToolId; model: string | null; kind: "work" | "review"; afterMs: number; started: boolean; checking?: boolean; quietMs?: number; activity?: Activity };

// Why a run paused: the request or cost budget (why), or every AI that could go on is out of usage (resetsAt, when
// the provider reported it).
export interface RunVerification { build: "passed" | "failed" | "not_run"; tests: "passed" | "failed" | "not_run"; reviewed: number; unreviewed: number }
export type RunPause = { reason: "budget"; why: BudgetStop | "cost"; detail: string; resetsAt: null } | { reason: "usage"; detail: string; resetsAt: number | null };

// Phase 7: how the run used parallel work, for the run card and the measurements.
export interface ParallelStats { peakTasks: number; providerWaits: number; providerWaitMs: number; claimWaits: number; clashes: number; rebased: number; contextReused: number; contextDropped: number; integrationRedos: number }

export interface Limits {
  maxCalls: number;
  maxAttempts: number;
  maxParallel: number;
  contextChars: number;
}

// maxCalls: one segment of the planning budget (request-budget.ts); retries and reviews count. 2 retries per task.
export const OUTPUT_CHARS = 12_000;
export const OUTPUT_EVERY_MS = 400;

export const DEFAULT_LIMITS: Limits = { maxCalls: PLANNED_REQUESTS, maxAttempts: 3, maxParallel: 4, contextChars: 60_000 };
// A panel task: more rounds, and room for every reviewer's request in each of them.
export const PANEL_ROUNDS = 4;

export type TeamWebSearch = (query: string, ask: { taskId: string; agentName: string; why: string }) => Promise<{ ok: true; text: string } | { ok: false; message: string }>;
// Pictures one task's agents are shown at most: each costs tokens on every new conversation.
const MAX_TASK_PICTURES = 4;
// Library file names a team is told about at most (names only, never their content).
const LIBRARY_NAMES = 200;
// Web searches one task may make: each sends words outside this computer and costs Orqestra AI credits.
export const WEB_SEARCHES_PER_TASK = 3;

// A request's place in the run's budget, from before it is sent until it ends (TeamRun.takePlace).
type RequestPlace = { sent(): void; settle(charged: number | null): void; release(): void };

// The settings a person may change before continuing a run (Settings, AI).
export interface RunSettings { requestBudget?: BudgetSettings; recovery?: boolean; replaceAgents?: boolean; maxParallel?: number | null }

export interface RunOptions {
  plan: Plan;
  agents: TeamAgent[];
  adapters: AdapterSet;
  workspace: string;
  cwd: string;
  emit: (event: TeamEvent) => void;
  limits?: Partial<Limits>;
  // Fixed, adaptive (the default) or until done, and the person's own hard limit. A caller that sets
  // limits.maxCalls without it gets a fixed budget of that many.
  requestBudget?: Partial<BudgetSettings>;
  // Requests that earlier runs of the same chain already used (an automatic re-plan continues the work): the chain
  // shares one request budget, so a re-plan never starts with a fresh one.
  spentCalls?: number;
  // The chain's cost budget in micro-dollars (what Orqestra AI charged), and what earlier runs and re-plans of the chain
  // already spent: the work, its reviews, its re-plans and its tests share one budget. null or absent: no cost cap.
  budget?: { maxMicros: number; spentMicros: number } | null;
  // Coordinated runs (Teams phase 5): every write is authorised against the run's reservation
  // first. A refusal stops the run's writing; nothing is written without it.
  // taskId: which task writes (its shared-task claim must still be held, phase 5).
  writeGuard?: { authorize(paths: string[], taskId?: string): Promise<void> };
  // Runs the project's tests in a locked container once the work passes its other checks (test-check.ts). Without it,
  // or without Docker, tests are not run and the run says so.
  tests?: { docker: TestDocker | null; extraInstall?: string[] };
  // Step 1: the project's own checks (install, type check, tests) for authors before review and for the test check at
  // the end (project-checks.ts). Null or missing: nothing runs, as before.
  checks?: CheckRunner | null;
  // Step 2: one continuing conversation per agent (on by default for adapters that keep one; false: every request cold).
  sessions?: boolean;
  // Step 4: solo or team for this run (team-mode.ts chooseMode). Not set: a team, as before.
  mode?: ModeChoice;
  // Keeps the files as they were before this run first writes them, for Undo (history.ts).
  snapshot?: { before(paths: string[]): void };
  // Reads a skill's full instructions (Capabilities); the app's skill store by default.
  loadSkill?: (id: string) => { name: string; instructions: string } | null;
  // Computer access (main/access): reading granted folders and running approved checks, per agent.
  computer?: ComputerGate;
  // The Workspace Library when it is a folder on this computer and not the run folder: the files the run folder does
  // not have are read there (main/access library()).
  library?: LibraryView;
  // Web search for agents (a need of kind "web"): Orqestra searches and hands back the sources. The service decides
  // whether the person allowed it for this project; without it agents are not told they can search.
  webSearch?: TeamWebSearch;
  virtualResources?: VirtualResources;
  indexSources?: (agent: TeamAgent, metadataOnly?: boolean) => IndexSource[];
  // Checkpoints (checkpoint.ts): saved after each step and before an agent switch, on this computer.
  checkpoints?: { save(state: RunState): void };
  // A run saved before the app restarted: finished tasks keep their output, the others continue
  // from their checkpoints when retried.
  restore?: RunState;
  // Unfinished work of the project's previous run (its unfinished()): a task of this run that writes the same files
  // gets what that work did, decided and found (the Manager's next round after a pause or a failure).
  earlier?: EarlierWork[];
  // Repository navigation with Graphify for discovery tasks (graph.ts). Absent: never used.
  graph?: GraphProvider | null;
  // How much each tool's subscription has left (percent), so a task starts on the agent with room.
  usageLeft?: () => Partial<Record<ProviderId, number>>;
  // The AIs that review a "panel" task together: the tools connected with a subscription.
  panelTools?: ProviderId[];
  // The shared AI pool: the signed-in AIs every agent may run on. An agent in the tree is a job (role, name,
  // skills); the AI that does it is chosen each time it is asked (seat()). Absent or one AI: each agent keeps its own.
  pool?: ProviderId[];
  // AI & Billing: how a model is chosen per request (routing.ts), from the models each AI offers. Absent: defaults.
  routing?: RoutingMode;
  // The project's own assessment (routing.ts projectNeed, made where the run is created): the floor for every core
  // task's model and reasoning level, so a terse task of an ambitious build is not routed as trivial.
  projectNeed?: ProjectNeed;
  toolModels?: Partial<Record<string, ToolModel[]>>;
  router?: IntelligentRouter;
  // The team as it is now (the window sends changes during a run): a queued task is checked against it again right
  // before it starts, so a permission taken away while it waited counts (phase 3).
  agentsNow?: () => TeamAgent[];
  // The run's id, for the missions' stable ids (phase 6). Absent in tests: "run".
  runId?: string;
  // Phase 6 (communication.ts): the project, and its decisions (pending questions to the person and answers). Absent:
  // questions to the person go to the Manager as before, and nothing is reused.
  projectId?: string;
  decisions?: ProjectDecisions;
  playbook?: ManagerPlaybook;
  sharedContext?: () => SharedContext | null;
  refreshSharedContext?: () => Promise<SharedContext | null>;
  // A shared project (team-ipc.ts, workspace/run-folder.ts). refresh: brings the newest files from this computer's copy
  // of the project into the run's folder, never over a file `keep` names, and returns what it brought in. coming: whether
  // a teammate's run is making one of the files now (its reservation). A teammate's file a task needs can then arrive
  // while the run works: the task waits for it (fileWait, and as long as that run works) instead of being given up.
  sharedFiles?: { refresh: (keep: (rel: string) => boolean) => string[]; coming: (paths: string[]) => boolean };
  // How long a task waits for such a file, and how often the shared files are looked at meanwhile.
  fileWait?: { maxMs: number; pollMs: number };
  memory?: (projectId: string) => MissionResult[];
  // Phase 7 (execution.ts): how many requests each provider takes from this run at once (defaults per tool).
  providerLimits?: Partial<Record<string, number>>;
  // Phase 7.1 (review.ts): after how long without output a provider request is reported as slow.
  slowMs?: number;
  // A request with no output at all after this long is stopped and counts as a technical failure.
  stallMs?: number;
  // Another agent or AI takes over after a technical failure (default), and a failed task others wait for gets one more
  // round with something changed (off unless asked for).
  replaceAgents?: boolean;
  recovery?: boolean;
  // Review matched to risk (review.ts reviewLevel): none for docs, styling and config, one reviewer for code, two for
  // server, database, sign-in, file, network or secret work and for work a review rejected before. The app turns it on
  // for every run (team-service.ts); without it every task is reviewed, as before.
  reviewByRisk?: boolean;
  // Tool mode (root cause G1, tool-workspace.ts): workers and reviewers on an AI that can (Claude Code, Codex) work with
  // file tools and commands in their own copy of the project; what a worker changed there goes through the same delivery,
  // review and write as a text answer. Off (the default): every agent answers in text, as before.
  agentTools?: boolean;
  // Where the copies are made (default: the system's temporary folder).
  toolCopies?: string;
  // Visual quality control (visual-check.ts): shows a finished product in a locked, hidden window and gives back pictures,
  // console errors and failed requests. The desktop app sets it (preview/capture.ts); without it nothing is looked at.
  captureProduct?: CaptureProduct;
}

// The agents a run may give work to: everyone but the Manager (strict Manager role).
export const withoutManager = (agents: TeamAgent[]): TeamAgent[] => agents.filter((a) => a.role !== "Manager");

const byPriority = (a: TeamAgent, b: TeamAgent) => a.priority - b.priority || a.name.localeCompare(b.name);

export function agentsFor(role: string, agents: TeamAgent[]): TeamAgent[] {
  return agents.filter((a) => a.role === role).sort(byPriority);
}

// A reviewer for a worker: a review role, preferably on another tool, since a model that checks its
// own provider's work tends to miss the same mistakes.
// Phase 3: the reviewer must have the review's capability ("review" for a code review, "security-review" for a
// security review), whatever its role is called; a Security Reviewer is not given an ordinary code review, nor a Code
// Reviewer a security review, unless it declares that capability. Among those that qualify, another tool than the
// author's is preferred (as before), then the standard role, then the configured priority.
export function reviewerFor(worker: TeamAgent, agents: TeamAgent[], kind: Capability = "review", usable: (a: TeamAgent) => boolean = () => true): TeamAgent | null {
  const reviewers = qualified(agents.filter((a) => a.id !== worker.id && usable(a)), { capabilities: [kind], permissions: [], role: kind === "security-review" ? "Security Reviewer" : "Reviewer" });
  return reviewers.find((r) => r.tool !== worker.tool) ?? reviewers[0] ?? null;
}

// The delivered files that pass the delivery check on their own (asked for, not empty, readable), stored in partial by
// their lower-case path; returns the names now kept. Used when the answer as a whole failed, for example a file missing.
export function keepWholeFiles(task: PlanTask, files: { path: string; content: string }[], partial: Map<string, { path: string; content: string }>): string[] {
  const wanted = [...task.deliverables, ...(task.extra ?? [])];
  for (const f of files) {
    const name = wanted.find((d) => d.toLowerCase() === f.path.replace(/\\/g, "/").toLowerCase());
    if (!name || files.filter((g) => g.path.replace(/\\/g, "/").toLowerCase() === name.toLowerCase()).length > 1) continue;
    if (deliveryProblems({ ...task, deliverables: [name], extra: [] }, [f]).length) continue;
    partial.set(name.toLowerCase(), { path: name, content: f.content });
  }
  return [...partial.values()].map((f) => f.path);
}

// Tasks no agent in the team may do (capability and permission, assignment.ts), with what is missing.
export function unassignable(plan: Plan, agents: TeamAgent[]): { task: PlanTask; missing: string }[] {
  const team = withoutManager(agents);
  return plan.tasks.filter((t) => !qualified(team, needsOf(t)).length).map((task) => ({ task, missing: missingText(team, needsOf(task)) }));
}
// Before a run starts, a task no agent in the team qualifies for, because it needs capabilities that no single agent
// has together (for example code and database), is split into one part per capability, in order, each part with the
// files that belong to that capability. Each part needs only its own capability, so every limit the person set on an
// agent still holds: nothing is relaxed, and no agent gets work its role does not allow. Permissions are never changed.
// A task is split only when every part has a qualified agent; otherwise it stays as it is and is blocked with its
// reason (the window then sets up the agent that is missing). Each split is returned in words for the run card.
const TEST_FILE = /(^|\/)(tests?|__tests__)\/|(^|\/)test_[^/]*$|\.(test|spec)\.[a-z]+$/i;
const PART_ORDER: Capability[] = ["research", "database", "code", "test", "debug", "review", "security-review"];
function filesFor(cap: Capability, files: string[]): string[] {
  if (cap === "database") return files.filter((f) => DB_FILE.test(f));
  if (cap === "test") return files.filter((f) => TEST_FILE.test(f) && !DB_FILE.test(f));
  if (cap === "code") return files.filter((f) => CODE_FILE.test(f) && !DB_FILE.test(f) && !TEST_FILE.test(f));
  return [];
}
export function splitForTeam(plan: Plan, agents: TeamAgent[]): { plan: Plan; adjusted: string[] } {
  const team = withoutManager(agents);
  const adjusted: string[] = [];
  const lastPart = new Map<string, string>();
  const ids = new Set(plan.tasks.map((t) => t.id));
  const out: PlanTask[] = [];
  for (const t of plan.tasks) {
    const needs = needsOf(t);
    if (t.open || needs.capabilities.length < 2 || qualified(team, needs).length) { out.push(t); continue; }
    const caps = [...needs.capabilities].sort((x, y) => PART_ORDER.indexOf(x) - PART_ORDER.indexOf(y));
    // Files that belong to no capability's part (a report, an image) go with the first part.
    const claimed = new Set(caps.flatMap((c) => filesFor(c, t.deliverables)));
    const rest = t.deliverables.filter((f) => !claimed.has(f));
    const parts = caps.map((cap, i) => {
      let id = `${t.id.slice(0, 19)}-${cap.slice(0, 4)}`;
      for (let n = 2; ids.has(id); n += 1) id = `${t.id.slice(0, 17)}-${cap.slice(0, 4)}${n}`;
      ids.add(id);
      const deliverables = [...filesFor(cap, t.deliverables), ...(i === 0 ? rest : [])];
      return { ...t, id, title: `${t.title} (${cap})`.slice(0, 160), requires: [cap], deliverables, dependsOn: i === 0 ? [...t.dependsOn] : [] as string[], goal: `${t.goal}\nThis part: the ${cap} work${deliverables.length ? ` (${deliverables.join(", ")})` : ""}. The other parts of this task are done by other agents.`.slice(0, 3000) } as PlanTask;
    });
    const who = parts.map((p) => qualified(team, needsOf(p))[0]);
    if (who.some((w) => !w)) { out.push(t); continue; }
    parts.forEach((p, i) => { if (i) p.dependsOn = [parts[i - 1]!.id]; });
    lastPart.set(t.id, parts[parts.length - 1]!.id);
    adjusted.push(`${t.title}: split into ${parts.map((p, i) => `${caps[i]} (${who[i]!.name})`).join(", then ")}`);
    out.push(...parts);
  }
  if (!adjusted.length) return { plan, adjusted };
  // Work that waited for a split task now waits for its last part.
  const tasks = out.map((t) => (t.dependsOn.some((d) => lastPart.has(d)) ? { ...t, dependsOn: t.dependsOn.map((d) => lastPart.get(d) ?? d) } : t));
  return { plan: { ...plan, tasks }, adjusted };
}
export function missingRoles(plan: Plan, agents: TeamAgent[]): string[] {
  return [...new Set(unassignable(plan, agents).map((u) => u.task.role))];
}
// A direct request (task.open) goes to the agent the person asked: it needs that agent's role and may read; whether
// it may change files is checked when it delivers them.
export function needsOf(task: PlanTask): TaskNeeds {
  if (task.open) return { capabilities: [], permissions: ["read"], role: task.role };
  return taskNeeds(task);
}

class Stopped extends Error {}
// answerNeeds: the task waits for the person's answer (phase 6), not for the Manager.
// Provider errors or crashes of one AI tool in a run after which its tasks go to other AIs first (noteToolFailure).
const UNRELIABLE_AFTER = 2;
const USER_INPUT = "orqestra:user-input";
// Solo mode: rounds of the one review of the whole job before its tasks fail.
export const MAX_FINAL_ROUNDS = 2;
// Team mode (G8): at most this much of the product's files in the one review of the whole product; the rest is named.
export const WHOLE_PRODUCT_CHARS = 160_000;
// What the builder gets to fix after the one review of the whole job did not approve it (solo mode).
const wholeJobFindings = (reviewer: string, problems: string[]) => [`${reviewer} reviewed the whole job and did not approve it:`, ...problems, "Fix what concerns your files; keep the rest as it is."];
// Step 2: an agent's conversation is started afresh past this much prompt text (about 60k tokens), and at most this much
// of shared project documents goes into every prompt's fixed part.
export const SESSION_MAX_CHARS = 240_000;
export const SHARED_DOC_CHARS = 40_000;
// A task's own failing checks send it back at most this often before review; after that the reviewer sees the result.
export const MAX_SELF_FIXES = 2;
// Files that changed while an agent worked are asked about again this often without using one of the task's attempts.
export const MAX_CONFLICT_ROUNDS = 2;
// Step 5, a quick fix (quick-fix.ts): no AI reviewer reads it; the app's checks decide.
const QUICK_FIX_REVIEW: ReviewRisk = { level: 0, why: "a quick fix, checked by the app instead of an AI reviewer" };
// A technical failure (the AI's provider failed, or its tool crashed) says nothing about the work. When another AI can
// take the task, it does, at most this often per task, and the failure does not use up one of the task's attempts.
export const MAX_TECHNICAL_SWITCHES = 2;
const TECHNICAL_FAILURES = new Set(["provider_error", "crashed", "timeout"]);
// A request with no sign of life at all for this long (no text, no thinking or tool step) gets one check and, silent
// through its grace period too, is stopped so another agent or AI takes the task. The limit grows with the level of
// effort, the prompt and how long the AI took before (watchdog.ts); the providers' own limits are ten minutes and more.
export const STALL_MS = 6 * 60_000;
// Tool mode: a request that runs commands may be quiet as long as Work directly allows (claude-code.ts, 30 minutes).
export const TOOL_STALL_MS = 30 * 60_000;
// What the extra round of a failed task others wait for is told first.
export const RECOVERY_NOTE = "Earlier attempts did not pass. Do not repeat the same approach: choose a different, simpler one that meets every acceptance criterion, and check each point below.";
// The start of the note an answer that changed nothing gets for its next attempt (no reviewer is asked about it).
export const NO_CHANGE = "Your last answer changed nothing:";
// answerNeeds: the task asked for a file another, unfinished task writes; it now waits for that task (see waitForOwners).
const WAIT_FOR_OWNER = "orqestra:wait-for-owner";
const ONLY_PERSON = "Only the person can allow it, so do not ask again: deliver without it when you can, and list what is missing under \"unresolved\". If the task cannot be done without it, asking once more stops the task so the person can allow it.";
// The agent asked again for a folder it may not read: only the person can allow it, so the task stops.
const NEEDS_ACCESS = "orqestra:needs-access";
// Requests left at which a pending integration-check fix starts before any other task (a fix and its review).
export const FIX_FIRST_RESERVE = 6;
// The messages of a spent request or cost budget (budgetMessage).
const RESOURCE_LIMIT = /limit of \d+ agent requests|cost budget .* is used up/;
// Requests that must be left before finished work is sent back to be connected (its fix, a review and a second round):
// with fewer the run says what is not connected instead, so the limit never turns finished work into failed work.
export const CONNECT_RESERVE = 4;

export class TeamRun {
  // One task per agent at a time (phase 3): a task whose qualified agents are all busy waits in line.
  private wakeUp: (() => void) | null = null;
  // Tasks waiting for a teammate's file in a shared project: since when (sharedFiles, fileWait).
  private awaitingFiles = new Map<string, number>();
  private fileNote = new Map<string, string>();
  private lastPull = 0;
  private readonly locks = new AgentLocks(() => { const w = this.wakeUp; this.wakeUp = null; w?.(); }, (id) => (this.pooled(this.o.agents.find((a) => a.id === id)) ? this.o.pool!.length : 1));
  private readonly holder = new Map<string, string>();
  private readonly limits: Limits;
  private calls = 0;
  // How long each AI and model took to its first output in this run: a slow one gets more time before a check.
  private readonly responseTimes = new ResponseTimes();
  // Requests that have their place in the budget and are about to be sent (ask): taken in the same step as the check, so
  // agents working at once can never pass the limit together (PR 712 review).
  private reserved = 0;
  // What the requests under way may cost, held from before each is sent until it ends (request-budget.ts).
  private readonly costs = new CostReservations();
  private readonly ledger = new UsageLedger();
  private stopped = false;
  private readonly active = new Set<{ stop(): void }>();
  private readonly status = new Map<string, TaskStatus>();
  private readonly written = new Map<string, { path: string; bytes: number }>();
  // What each finished task produced, for the handoffs of the tasks after it.
  private readonly outputs = new Map<string, TaskOutput>();
  // What tasks need from the user or the Manager, and requests that were refused (Stage 2).
  private readonly escalations: string[] = [];
  // The code map a discovery task's worker gets (graph.ts), by task.
  private readonly graphNotes = new Map<string, LoadedSkill>();
  private readonly graphFound = new Map<string, { path: string; content: string }[]>();
  private readonly notices: string[] = [];
  // Models on a multi-model connection (Orqestra AI) that failed with a provider error in this run ("tool:model").
  private readonly brokenModels = new Set<string>();
  // Why a task is blocked or stopped: its own problem, an earlier task it needs, or the run halting.
  private readonly cause = new Map<string, "own" | "dependency" | "halted">();
  // A failed task's last findings and submitted files, so a retry fixes them instead of starting over.
  private readonly carry = new Map<string, { problems: string[]; files: { path: string; content: string }[] }>();
  // Per task, the delivered files not written yet: whole files of an answer that left others out, and the files a
  // conflict did not touch. The next answer is completed with them, also after a pause or a restart.
  private readonly unwritten = new Map<string, Map<string, { path: string; content: string }>>();
  // Universal Workspace phase 5: what each task's answers are based on (file-bases.ts). A file that changed since is
  // merged (merge.ts) or asked about, so an answer never replaces a newer change made meanwhile by another agent, a
  // teammate's sync or an editor.
  private readonly bases: FileBases;
  private readonly requests: RequestBudget;
  private requestSettings: BudgetSettings;
  private readonly priorCalls: number;
  // Of priorCalls, what earlier runs of the chain made; the rest is this run's own from before a restart.
  private readonly chainCalls: number;
  private readonly appParallel: number;
  // Tasks a restart found unfinished: a resume continues them (resumable).
  private readonly interrupted = new Set<string>();
  private stopResumable = false;
  // When the person undid the run (undone): an automatic resume would write its files again, so none is made until the
  // person retries or resumes it themselves.
  private undoneAt_: number | null = null;
  // Tasks that have had their one extra round.
  private readonly recovered = new Set<string>();
  // Finished or delivered work, only ever growing: what another budget segment is opened for.
  private readonly advanced = new Set<string>();
  // Set when a resource limit stopped work.
  private budgetStop: BudgetStop | "cost" | null = null;
  // The pause the last schedule ended in (saved with the checkpoint, so a restart still knows).
  private pauseState: RunPause | null = null;
  // What this run's requests cost (Orqestra AI's charge; subscriptions report none).
  private micros = 0;
  private active_ = false;
  private readonly o: RunOptions;
  // Each task's checkpoint (the last finished step), saved with the run's state.
  private readonly checkpoints = new Map<string, TaskCheckpoint>();
  // Tools whose usage limit was reported in this run (one account per tool on this computer), with
  // the reset time when the provider gave one. Backups on the same tool are skipped.
  private readonly exhausted = new Map<ToolId, number | null>();
  // An agent the user chose to continue a task with (Retry with a backup).
  private readonly pin = new Map<string, string>();
  // Which agent each running task is with now, so a task the plan spread to a busy agent starts on an idle one.
  private readonly workingOn = new Map<string, string>();
  // Tasks restored after a restart that continue from their checkpoint.
  private readonly resumed = new Set<string>();
  // The AI pool: requests going on per AI right now, requests per AI in this run, AIs that cannot work in this
  // run (signed out, no plan), and the AI each task works on now.
  private readonly load = new Map<string, number>();
  private readonly used = new Map<string, number>();
  private readonly out = new Set<string>();
  // Provider errors and crashes per AI tool in this run (a connection's models are counted per model in brokenModels).
  // An AI that failed twice is tried last for the rest of the run, so one broken AI does not keep failing every task.
  private readonly toolFailures = new Map<string, number>();
  // Web searches made per task (WEB_SEARCHES_PER_TASK).
  private readonly webSearches = new Map<string, number>();
  private readonly toolNow = new Map<string, ToolId>();
  // Phase 5: why each blocked task waits (its reason's kind), so a change in the team re-opens exactly the tasks it can
  // help; the decision points raised in this run (saved with its checkpoint); tasks inside runTask now, and counters.
  private readonly reasonOf = new Map<string, TaskReason["kind"]>();
  private decisions = new DecisionLog();
  private readonly inTask = new Set<string>();
  private teamDirty = false;
  private lastTeam = "";
  private begun = false;
  private readonly startsOf = new Map<string, number>();
  private attemptsStarted = 0;
  private duplicateStarts = 0;
  // Phase 6 (mission.ts): per task, how many times it delivered files (its result version), what the app and the
  // reviewers verified (passed, failed, or not run), every earlier review's findings (for the next reviewer), the
  // approved answer (for follow-up proposals), and the compact result. Follow-ups created in this run, by key.
  private readonly versions = new Map<string, number>();
  private readonly passedChecks = new Map<string, string[]>();
  private readonly failedChecks = new Map<string, string[]>();
  private readonly approvedBy = new Map<string, string[]>();
  // Who made each task's last recorded delivery (keepApproved records an earlier version again).
  private readonly deliveredBy = new Map<string, TeamAgent>();
  private readonly rejected = new Map<string, string[]>();
  // Reviews don't block the next task: a task whose files are written and pass the app's checks counts as ready for its
  // dependents while its review runs. It is only done when the review approves; the run waits for every review.
  // Once a review has rejected it, that ends: its dependents wait until a review approves it (rejectedUnder), so they are
  // not built, reviewed and re-checked on every version that may be rejected again.
  private readonly provisional = new Set<string>();
  // The note a held task shows (one event per reason, not one per pass of the scheduler).
  private readonly heldNote = new Map<string, string>();
  // A dependent that finished on a version that later changed (a rejected review was fixed): it checks its own work
  // against the change, once it is no longer running. taskId -> what changed and why.
  private readonly recheck = new Map<string, string[]>();
  // Tasks re-checking after a change, with the status they had: unchanged files keep that status without a review.
  private readonly rechecking = new Map<string, TaskStatus>();
  // Tasks started while a task they build on was still under review: if that review never passes, their result rests on
  // rejected work and they are reported as waiting for it (blocked by the dependency), whatever their own outcome.
  private readonly startedOnProvisional = new Set<string>();
  private readonly missingReviews = new Map<string, string[]>();
  private readonly checksRun = new Map<string, { label: string; ok: boolean }[]>();
  private readonly reviewNotes = new Map<string, string[]>();
  private readonly results = new Map<string, MissionResult>();
  private readonly reviewBasis = new Map<string, MemorySource[]>();
  private readonly usedDecisions = new Map<string, Map<string, number>>();
  private readonly usedSharedDecisions = new Map<string, Map<string, number>>();
  private readonly followUpKeys = new Set<string>();
  private readonly followUpsOf = new Map<string, string[]>();
  // Phase 6 (communication.ts): what specialists shared with which tasks (read with their next request), and the
  // questions to the person each task asked (their keys), saved with the run.
  private readonly board: Share[] = [];
  private readonly asksOf = new Map<string, string[]>();
  private readonly pendingAsks = new Map<string, UserQuestion[]>();
  // Tasks redone once on a changed shared interface in this run (phase 6).
  private readonly interfaceRedone = new Set<string>();
  // Questions a task was told to look up in the granted folders itself (phase 6): asked again, they go to the person.
  private readonly lookedUp = new Map<string, Set<string>>();
  // Requests refused because the agent may not read the person's folder, per task and agent.
  private readonly accessRefused = new Map<string, Set<string>>();
  // Phase 7 (execution.ts): the files each running task holds; requests per provider at once; context a restarted task
  // may reuse; the versions of the files each task builds on (not writes), so a change made meanwhile by a parallel
  // task is noticed before writing; the tasks that wrote code (the integration check), and its result.
  private readonly claims = new FileClaims();
  private readonly gate: ProviderGate;
  private readonly memo = new ContextMemo();
  private readonly resourceIndex = new ResourceIndex();
  private readonly readSeen = new Map<string, Map<string, string | null>>();
  private readonly codeWriters = new Map<string, string>();
  private readonly writerOf = new Map<string, string>();
  private integrationDirty = false;
  private testsDirty = false;
  private tests: TestResult | null = null;
  private readonly testsRedone = new Set<string>();
  // The project's build at the end, when it has one and checks can run; and the tasks sent back once for it.
  private build: CheckOutcome | null = null;
  private readonly buildRedone = new Set<string>();
  private integration: IntegrationResult | null = null;
  private readonly integrationRedone = new Set<string>();
  // The files this run made (not changed), whether the check for unused ones (connect) must run, its one round, and what
  // is still not connected when the run ends.
  private readonly created = new Set<string>();
  private connectDirty = false;
  private ended = false;
  private connectTried = false;
  private unconnected: UnusedFile[] = [];
  // What the run's result says about it (run-finished): whether the check ran, what is still not used and the start files
  // that would use it. A run whose new files nothing uses is not reported as finished (calm-run.mjs, live-chat.mjs).
  private connection: { checked: boolean; unconnected: string[]; entries: string[] } = { checked: false, unconnected: [], entries: [] };
  // The task being sent back to connect them, as it was: kept if the attempt does not pass (keepApproved).
  private connecting: ConnectAttempt | null = null;
  private readonly clashNote = new Map<string, string>();
  // Step 4: the run's mode (solo or team) and, in solo mode, its builder and the one review of the whole job.
  private mode: ModeDecision | null = null;
  private soloAgent: string | null = null;
  private readonly soloPending = new Set<string>();
  private readonly holderOf = new Map<string, string>();
  private finalDirty = false;
  private finalRounds = 0;
  private finalNotes: string[] = [];
  // Solo mode: the tasks of a whole job the one review did not approve, with what the reviewer asked for. A retry of any
  // of them retries the whole job (retry).
  private readonly wholeJob = new Map<string, { fix: boolean; problems: string[]; reviewer: string }>();
  private readonly finalSeen = new Map<string, string>();
  // Team mode (G8): the product's files when the one review of the whole product last settled it (productSignature).
  private wholeSettled: string | null = null;
  // Step 3: who rejected a task's last reviewed version (and for which kinds of review), that version, and the tasks the
  // app itself sent back to line up with the project (a small follow-up).
  private readonly rejectedBy = new Map<string, string[]>();
  private readonly rejectedKinds = new Map<string, Capability[]>();
  private readonly reviewedFiles = new Map<string, { path: string; content: string }[]>();
  // Per task: the version a review or the project's checks last rejected (lower-case path to content), and why.
  // testsOnly: the author's own check failed on the project's tests and nothing else.
  private readonly rejectedVersion = new Map<string, { files: Map<string, string>; reason: TaskReason | null; testsOnly?: boolean }>();
  private readonly followUpRedo = new Set<string>();
  // Visual quality control (visual-check.ts): how each product's looks went, and the findings of its last look.
  private readonly visual = new Map<string, VisualOutcome & { earlier: string[]; retry?: boolean; seen?: string }>();
  // Step 2: the agents' conversations (sessionFor) and the shared documents (sharedDocs).
  private readonly sessions = new Map<string, { id: string; tool: ToolId; turns: number; chars: number; busy: boolean; pictures: Set<string>; cwd?: string }>();
  // Tool mode (tool-workspace.ts): the lead builder's one copy of the project in solo mode, kept from task to task.
  private leadCopy: ToolCopy | null = null;
  private readonly taskCopies = new Map<string, ToolCopy>();
  // Pictures a task's agents look at: its referenced files and those they asked for.
  private readonly pictures = new Map<string, Picture[]>();
  private shared: { path: string; content: string }[] | null = null;
  private sharedStamp = "";
  // Step 1: how often each task was sent back by its own check before review, and one check at a time (one workspace).
  private readonly selfFixes = new Map<string, number>();
  // Per task, each file as it was before a version that no reviewer has read (its author's own check sent it back).
  private readonly unseen = new Map<string, Map<string, string | undefined>>();
  private checkQueue: Promise<unknown> = Promise.resolve();
  private installedFor: string | null = null;
  // Why a task waits for a task it asked a file from (answerNeeds), shown on the task.
  private readonly waitNote = new Map<string, string>();
  // Integration-check fixes not started yet: near the request limit they start before any other task (schedule).
  private readonly integrationPending = new Set<string>();
  // Phase 7.1 (review.ts): the review queue (waits, time waited and spent, the longest queue), the reviewers that took a
  // review, and the provider requests that were slow to answer.
  private readonly reviewStats: ReviewStats & { contextRequests: number } = { reviews: 0, waits: 0, waitMs: 0, execMs: 0, maxQueue: 0, reviewers: 0, peakAuthors: 0, securityWaitMs: 0, contextRequests: 0 };
  private reviewQueue = 0;
  private readonly reviewersSeen = new Set<string>();
  // The reviewers that took a code review (the review-capacity notice counts these, not the security reviewer).
  private readonly codeReviewersSeen = new Set<string>();
  private slowCalls = 0;
  private readonly blockedChecks = new Map<string, string[]>();
  private readonly stats: ParallelStats = { peakTasks: 0, providerWaits: 0, providerWaitMs: 0, claimWaits: 0, clashes: 0, rebased: 0, contextReused: 0, contextDropped: 0, integrationRedos: 0 };
  private readonly pendingRoutingOutcomes = new Map<string, RoutingOutcome[]>();

  constructor(options: RunOptions) {
    // Strict Manager role (manager-role.ts): the Manager is never a worker, reviewer or backup, also when an agent
    // list reaches the runner some other way (a restored run, a retry, a backup chain).
    const playbook = options.playbook;
    if (playbook?.rules.length) options.plan.tasks = options.plan.tasks.map((task) => applyPlaybook(task, playbook));
    // Every request made is saved at once with the count the window gets (the budget event askNow sends when it sends
    // one): a crash or a quit during the request still counts it after the restart, so the budget is never passed
    // (PR 712 review). Places only reserved are not saved: a request never sent is never counted.
    this.o = { ...options, agents: withoutManager(options.agents), emit: (event) => {
      options.emit(event);
      if (event.type === "budget" && event.estimate === undefined) this.persist();
    } };
    this.bases = new FileBases(options.workspace);
    this.limits = { ...DEFAULT_LIMITS, ...options.limits };
    // A panel task asks every connected AI each round: give the run room for those requests.
    const panelTasks = options.plan.tasks.filter((t) => t.panel).length;
    if (panelTasks && !options.limits?.maxCalls) this.limits.maxCalls += panelTasks * PANEL_ROUNDS * Math.max(1, options.panelTools?.length ?? 1);
    // More AIs in the pool: more tasks side by side (up to 8), unless the caller set the limit.
    const pool = options.pool?.length ?? 0;
    if (pool > 1 && !options.limits?.maxParallel) this.limits.maxParallel = Math.max(this.limits.maxParallel, Math.min(8, pool));
    this.appParallel = pool > 1 ? Math.max(DEFAULT_LIMITS.maxParallel, Math.min(8, pool)) : DEFAULT_LIMITS.maxParallel;
    const planned = budgetSettings(options.requestBudget ?? options.restore?.limits?.requests ?? (options.limits?.maxCalls ? { mode: "fixed" } : {}), this.limits.maxCalls);
    // Requests earlier runs of the same work used: a re-plan's chain, or this run before a restart.
    this.priorCalls = Math.max(0, Math.floor(options.spentCalls ?? options.restore?.spent?.calls ?? 0));
    this.chainCalls = Math.max(0, Math.floor(options.spentCalls ?? options.restore?.spent?.before ?? 0));
    this.requestSettings = planned;
    this.requests = new RequestBudget(planned, this.priorCalls);
    this.gate = new ProviderGate(options.providerLimits ?? {});
    if (options.restore) this.restoreFrom(options.restore);
  }

  // After a restart: finished tasks stay finished with their output (they never run again); a task
  // that was working when the app closed is stopped, and continues from its checkpoint on Retry,
  // with its last valid files and findings. Partial answers were never saved, so they are not used.
  private restoreFrom(r: RunState): void {
    // A connect attempt cut off before it delivered anything did not happen: the task is as approved as before, and the
    // check at the end asks again. One that had delivered, with its files untouched since, goes on, and the approved
    // version can still be put back.
    const c = r.connecting;
    const holds = (versions: [string, string | null][] | undefined) => Boolean(versions?.every(([p, v]) => fileVersions(this.o.workspace, [p]).get(p) === v));
    const cut = c && holds(c.versions) ? c : null;
    if (c && !cut && holds(c.wrote)) {
      this.connecting = c;
      this.bases.wrote(c.taskId, readFiles(this.o.workspace, c.files.map((f) => f.path), Number.MAX_SAFE_INTEGER));
    }
    for (const t of this.o.plan.tasks) {
      const s = cut?.taskId === t.id ? cut.status : r.status[t.id];
      const out = r.outputs[t.id];
      // Solo mode: a delivered part waits for the one review of the whole job, as it did before; it is not written again.
      // A part with a review of its own still pending gets that review first, as it would have without the restart.
      const delivered = r.mode?.mode === "solo" && s === "reviewing" && Boolean(out) && !r.tasks[t.id]?.pendingReview;
      const status: TaskStatus = delivered || s === "done" || s === "unverified" || s === "failed" || s === "blocked" ? s as TaskStatus : "stopped";
      if (delivered) {
        this.soloPending.add(t.id);
        this.provisional.add(t.id);
        this.finalDirty = true;
      }
      this.status.set(t.id, status);
      this.cause.set(t.id, status === "stopped" ? "halted" : "own");
      // Unfinished when the app closed or crashed: interrupted. Stopped already: only when the app stopped it (a reload
      // or quitting), not the person's own Stop; a state saved before that was recorded takes every stop as the app's.
      if (status === "stopped" && (s !== "stopped" || !r.interrupted || r.interrupted.includes(t.id))) this.interrupted.add(t.id);
      if (out && (delivered || status === "done" || status === "unverified" || r.tasks[t.id]?.pendingReview)) this.outputs.set(t.id, out);
      const cp = r.tasks[t.id];
      if (cp) this.checkpoints.set(t.id, cp);
      if (cp && !delivered && status !== "done" && status !== "unverified") {
        this.resumed.add(t.id);
        // Answers not written yet (proposals) are kept whole, built on what they were built on.
        for (const p of cp.proposals ?? []) this.bases.setBuilt(t.id, p.path, p.version !== undefined ? { version: p.version, content: p.base ?? undefined } : p.base !== null ? textBase(p.base) : undefined);
        const kept = (cp.proposals ?? []).filter((p) => p.kept);
        if (kept.length) this.unwritten.set(t.id, new Map(kept.map((p) => [p.path.toLowerCase(), { path: p.path, content: p.content }])));
        const files = cp.proposals?.length ? cp.proposals.map((p) => ({ path: p.path, content: p.content }))
          : readFiles(this.o.workspace, cp.files, Number.MAX_SAFE_INTEGER).map((f) => ({ path: f.path, content: f.content }));
        this.carry.set(t.id, { problems: cp.findings, files });
      }
    }
    for (const w of r.written) this.written.set(w.path.toLowerCase(), w);
    // What was written before the pause or restart still has the run's own checks at the end to pass, also when only
    // reviews are left and nothing new gets written.
    for (const [p, id] of Object.entries(r.writers ?? {})) {
      this.writerOf.set(p, id);
      if (isCode(p)) this.codeWriters.set(p, id);
    }
    for (const p of r.created ?? []) this.created.add(p);
    this.testsDirty = this.connectDirty = this.written.size > 0;
    this.integrationDirty = this.codeWriters.size > 0;
    // A state saved before this was recorded is taken as one that ended, as it was then.
    this.ended = r.ended !== false;
    // What was checked and who approved it (the results are published again after the checks), and the one round of
    // fixes each check at the end already gave.
    for (const [name, map] of Object.entries(this.records())) for (const [id, v] of Object.entries(r.records?.[name] ?? {})) map.set(id, v);
    for (const [name, set] of Object.entries(this.redoneRounds())) for (const id of r.redone?.[name] ?? []) set.add(id);
    this.connectTried = r.connectTried === true && !cut;
    // Who worked on what, so the one builder stays the builder and is never asked to review its own job.
    for (const [id, agentId] of Object.entries(r.holders ?? {})) this.holderOf.set(id, agentId);
    this.soloAgent = r.soloAgent ?? null;
    for (const [id, files] of Object.entries(r.unseen ?? {})) this.unseen.set(id, new Map(files.map(([k, v]) => [k, v ?? undefined])));
    // Why the blocked tasks wait (a task blocked because an earlier one did not pass is retried with it), and the
    // decision points already raised: the Manager is not asked again about them after a restart.
    for (const [id, c] of Object.entries(r.causes ?? {})) if (this.status.get(id) === "blocked" && (c === "dependency" || c === "halted" || c === "own")) this.cause.set(id, c);
    for (const [id, k] of Object.entries(r.reasons ?? {})) this.reasonOf.set(id, k as TaskReason["kind"]);
    this.decisions = new DecisionLog(r.decisions ?? []);
    for (const [id, v] of Object.entries(r.versions ?? {})) this.versions.set(id, v);
    for (const k of r.followUps ?? []) this.followUpKeys.add(k);
    for (const s of r.shares ?? []) this.board.push(s as Share);
    for (const [id, keys] of Object.entries(r.asks ?? {})) this.asksOf.set(id, keys);
    // Solo mode: the mode, and the tasks the one review of the whole job did not approve, with what they delivered (the
    // review reads it again when the whole job is retried).
    if (r.mode) this.mode = r.mode;
    if (r.pause) this.pauseState = r.pause;
    if (typeof r.undoneAt === "number") this.undoneAt_ = r.undoneAt;
    if (r.usageSeq) this.ledger.continueAfter(r.usageSeq);
    if (r.wholeJob) {
      this.finalRounds = r.wholeJob.rounds;
      this.finalNotes = r.wholeJob.notes;
      this.wholeSettled = r.wholeJob.settled ?? null;
      for (const [id, w] of Object.entries(r.wholeJob.rejected)) {
        if (this.status.get(id) !== "failed") continue;
        this.wholeJob.set(id, w);
        const out = r.outputs[id];
        if (out) this.outputs.set(id, out);
      }
    }
  }

  // The records a task's published result is built from, under the names they are saved with.
  private records(): Record<string, Map<string, unknown>> {
    return { passed: this.passedChecks, failed: this.failedChecks, blocked: this.blockedChecks, approvedBy: this.approvedBy, missing: this.missingReviews, checks: this.checksRun } as Record<string, Map<string, unknown>>;
  }

  // The tasks each check at the end has already sent back once.
  private redoneRounds(): Record<string, Set<string>> {
    return { tests: this.testsRedone, build: this.buildRedone, integration: this.integrationRedone, interface: this.interfaceRedone };
  }

  private persist(): void {
    if (!this.o.checkpoints) return;
    try {
      this.o.checkpoints.save({
        status: Object.fromEntries(this.status),
        outputs: Object.fromEntries([...this.outputs].map(([id, o]) => [id, { title: o.title, role: o.role, summary: o.summary, files: o.files, ...(o.brief ? { brief: o.brief } : {}) }])),
        tasks: Object.fromEntries(this.checkpoints),
        written: [...this.written.values()],
        writers: Object.fromEntries(this.writerOf),
        created: [...this.created],
        ended: this.ended,
        records: Object.fromEntries(Object.entries(this.records()).map(([name, map]) => [name, Object.fromEntries(map)])),
        redone: Object.fromEntries(Object.entries(this.redoneRounds()).map(([name, set]) => [name, [...set]])),
        ...(this.connectTried ? { connectTried: true } : {}),
        holders: Object.fromEntries(this.holderOf),
        ...(this.soloAgent ? { soloAgent: this.soloAgent } : {}),
        ...(this.unseen.size ? { unseen: Object.fromEntries([...this.unseen].map(([id, files]) => [id, [...files].map(([k, v]): [string, string | null] => [k, v ?? null])])) } : {}),
        ...(this.connecting ? { connecting: this.connecting } : {}),
        causes: Object.fromEntries(this.cause),
        reasons: Object.fromEntries(this.reasonOf),
        decisions: this.decisions.keys(),
        versions: Object.fromEntries(this.versions),
        followUps: [...this.followUpKeys],
        shares: this.board,
        asks: Object.fromEntries(this.asksOf),
        ...(this.mode ? { mode: this.mode } : {}),
        ...(this.pauseState ? { pause: this.pauseState } : {}),
        interrupted: [...this.interrupted].filter((id) => this.status.get(id) === "stopped"),
        ...(this.undoneAt_ !== null ? { undoneAt: this.undoneAt_ } : {}),
        ...(this.ledger.last ? { usageSeq: this.ledger.last } : {}),
        spent: { calls: this.priorCalls + this.calls, micros: Math.max(0, (this.o.budget?.spentMicros ?? 0) + this.micros + this.costs.reserved), before: this.chainCalls },
        limits: { requests: this.requestSettings, ...(this.o.budget ? { maxMicros: this.o.budget.maxMicros } : {}) },
        ...(this.finalRounds || this.wholeSettled ? { wholeJob: { rounds: this.finalRounds, notes: this.finalNotes, rejected: Object.fromEntries(this.wholeJob), ...(this.wholeSettled ? { settled: this.wholeSettled } : {}) } } : {}),
      });
    } catch {
      /* a checkpoint that cannot be written never stops the run */
    }
  }

  private checkpoint(task: PlanTask, patch: Partial<TaskCheckpoint>): TaskCheckpoint {
    const cp = makeCheckpoint(task, patch, this.checkpoints.get(task.id));
    this.checkpoints.set(task.id, cp);
    this.persist();
    return cp;
  }

  // The decisions and open points an answer's brief gives, added to the task's checkpoint (an answer that is only part of
  // the delivery is kept, and whoever continues it must know what it decided).
  private answerNotes(task: PlanTask, text: string): Partial<TaskCheckpoint> {
    const brief = parseBrief(text, task.id, this.o.plan.tasks.map((t) => t.id));
    const cp = this.checkpoints.get(task.id);
    return brief ? { decisions: [...(cp?.decisions ?? []), ...brief.decisions], unresolved: [...(cp?.unresolved ?? []), ...brief.unresolved] } : {};
  }

  // The earlier run's unfinished work on the files this task writes, as a note for its agent (checkpoint.ts).
  private earlierNoteFor(task: PlanTask): string | null {
    const mine = new Set(task.deliverables.map((d) => d.toLowerCase()));
    return earlierWorkNote((this.o.earlier ?? []).filter((w) => earlierFiles(w).some((f) => mine.has(f.toLowerCase()))));
  }

  // This run's unfinished tasks that had work done, for the project's next run (RunOptions.earlier).
  unfinished(): EarlierWork[] {
    return this.o.plan.tasks.flatMap((t) => {
      const status = this.status.get(t.id) ?? "";
      const cp = this.checkpoints.get(t.id);
      return ["blocked", "failed", "stopped"].includes(status) && hasProgress(cp) ? [{ title: t.title, role: t.role, status, deliverables: t.deliverables, checkpoint: cp }] : [];
    });
  }

  // What a delivered task is sent back with. Saved with its checkpoint too, so its author is still told after a restart.
  private carryBack(task: PlanTask, problems: string[], files: { path: string; content: string }[]): void {
    this.carry.set(task.id, { problems, files });
    this.checkpoint(task, { findings: problems, proposals: undefined, ...(files.length ? { files: files.map((f) => f.path) } : {}) });
  }

  // What is known about a task's approved version, under the names an unfinished connect attempt saves it with.
  private approvedVersion(): Record<string, Map<string, unknown>> {
    return { output: this.outputs, passed: this.passedChecks, blocked: this.blockedChecks, approvedBy: this.approvedBy, basis: this.reviewBasis, missing: this.missingReviews } as Record<string, Map<string, unknown>>;
  }

  // The task's checkpoint, for tests and the run card.
  checkpointOf(taskId: string): TaskCheckpoint | undefined {
    return this.checkpoints.get(taskId);
  }

  get running(): boolean {
    return this.active_;
  }

  // The task's status now (tests and the retry checks).
  statusOf(taskId: string): TaskStatus | undefined {
    return this.status.get(taskId);
  }

  // Pause: requests already running finish (their work is kept), and no new request starts until Resume or Stop. Parallel
  // tasks all wait at the same place (ask), before they take a provider slot, so a paused run holds no slot.
  private pausedNow: { wait: Promise<void>; release: () => void } | null = null;
  get paused(): boolean {
    return this.pausedNow !== null;
  }
  pause(): boolean {
    if (this.stopped || this.pausedNow) return false;
    let release = () => {};
    const wait = new Promise<void>((resolve) => { release = resolve; });
    this.pausedNow = { wait, release };
    this.o.emit({ type: "paused", paused: true });
    return true;
  }
  resume(): boolean {
    const p = this.pausedNow;
    if (!p) return false;
    this.pausedNow = null;
    p.release();
    if (!this.stopped) this.o.emit({ type: "paused", paused: false });
    return true;
  }

  // The newest shared files, at most every few seconds; the files this run writes or wrote stay its own.
  private pullShared(): string[] {
    const refresh = this.o.sharedFiles?.refresh;
    if (!refresh || Date.now() - this.lastPull < 5_000) return [];
    this.lastPull = Date.now();
    const ours = new Set([...this.written.keys(), ...this.o.plan.tasks.flatMap((t) => t.deliverables.map((d) => d.toLowerCase()))]);
    try {
      return refresh((rel) => ours.has(rel.toLowerCase()));
    } catch {
      return [];
    }
  }
  private get fileWait(): { maxMs: number; pollMs: number } {
    return this.o.fileWait ?? { maxMs: 10 * 60_000, pollMs: 15_000 };
  }

  // resumable: the run did not stop because the person chose to, but because the window's page went away (team-service
  // stopAll) while the app kept running. Its unfinished parts are then resumed like after a restart (PR 712 review),
  // while a Stop the person pressed is followed by Continue, which plans what is left.
  stop(options: { resumable?: boolean } = {}): void {
    if (options.resumable && !this.stopped) this.stopResumable = true;
    this.stopped = true;
    // A paused run stops too: the waiting requests see the stop and end.
    this.resume();
    for (const handle of this.active) handle.stop();
    // Tasks waiting in line for an agent stop waiting (they see the stop and end).
    this.locks.abort();
    this.claims.abort();
    this.gate.abort();
    // A run that only waits for a teammate's file ends now.
    const w = this.wakeUp; this.wakeUp = null; w?.();
  }

  private set(task: PlanTask, status: TaskStatus, agentId: string | null, attempt: number, note?: string, reason?: TaskReason, cause: "own" | "dependency" | "halted" = "own"): void {
    this.status.set(task.id, status);
    // Stopped by the app (a reload, quitting): resumable. By the person: not, also when an earlier reload made it so.
    if (status === "stopped") {
      if (this.stopResumable) this.interrupted.add(task.id);
      else this.interrupted.delete(task.id);
    }
    // Ready for dependents only while its delivered version is being reviewed; a fix, a failure or Stop ends that.
    if (status !== "reviewing") this.provisional.delete(task.id);
    this.cause.set(task.id, cause);
    if (status === "done" || status === "unverified") this.advanced.add(`${task.id}:finished`);
    if (status === "reviewing") this.advanced.add(`${task.id}:delivered`);
    if (reason && (status === "blocked" || status === "failed")) this.reasonOf.set(task.id, reason.kind);
    else this.reasonOf.delete(task.id);
    // Unfinished with work done: why it stopped is kept with its checkpoint (for whoever takes it over), and what it had
    // done goes to the window as its brief, so the Manager's next round builds on it (checkpoint.ts handoverBrief).
    const saved = this.checkpoints.get(task.id);
    if (["blocked", "failed", "stopped"].includes(status) && hasProgress(saved)) {
      const why = reason?.title ?? note ?? (status === "stopped" ? "Stopped before it finished." : null);
      const cp = makeCheckpoint(task, { why }, saved);
      this.checkpoints.set(task.id, cp);
      this.o.emit({ type: "brief", taskId: task.id, brief: handoverBrief(cp, why) });
    }
    const tool = agentId && ["working", "done", "unverified"].includes(status) ? this.toolNow.get(task.id) : undefined;
    const actor = agentId ? this.team().find((member) => member.id === agentId) : undefined;
    this.o.emit({ type: "task", taskId: task.id, status, agentId, attempt, ...(actor ? { agentName: actor.name, agentRole: actor.role } : {}), ...(note ? { note } : {}), ...(reason ? { reason } : {}), ...(tool ? { tool } : {}) });
    // A decision point (orchestration.ts): only for a task's own blocker the rules cannot settle, once per fingerprint.
    // Everything else (queue, dependency, retry, backup, a changed file) is routine and never reaches the Manager.
    if (["done", "unverified", "failed", "blocked"].includes(status)) this.publishResult(task, status, note, reason);
    const decision = reason && reason.kind !== "usage_limit" && cause === "own" && (status === "blocked" || status === "failed") ? decisionFor(task, reason, this.waitingFor(task.id), reason.kind === "agent_missing" ? teamSignature(this.team()) : "", this.triedFor(task, reason)) : null;
    if (decision) {
      if (this.decisions.raise(decision)) this.o.emit({ type: "decision", decision });
    } else this.decisions.settle(task.id);
    this.persist();
  }

  // Phase 6: the task's compact result, from what the runner saw (mission.ts buildResult). Sent to the window (the run
  // card, the Manager's compact status) and to the run's log; never the agents' full answers.
  private publishResult(task: PlanTask, status: string, note?: string, reason?: TaskReason): void {
    const out = this.outputs.get(task.id);
    const changed = ["done", "unverified"].includes(status) ? out?.files ?? [] : [];
    const result = buildResult({
      missionId: missionIdOf(this.o.runId ?? "run", task.id), taskId: task.id, version: this.versions.get(task.id) ?? 0, status,
      summary: (["done", "unverified"].includes(status) ? out?.brief?.summary ?? out?.summary : undefined) ?? reason?.title ?? note ?? status,
      changed, appChecks: this.passedChecks.get(task.id) ?? [], failedChecks: this.failedChecks.get(task.id) ?? [],
      approvedBy: this.approvedBy.get(task.id) ?? [], rejected: status === "failed" || status === "blocked" ? this.rejected.get(task.id) ?? [] : [],
      missingReviews: this.missingReviews.get(task.id) ?? [], checksRun: this.checksRun.get(task.id) ?? [], brief: out?.brief,
      blockers: reason && (status === "failed" || status === "blocked") ? [reason.title] : [], followUps: this.followUpsOf.get(task.id) ?? [],
      blockedChecks: this.blockedChecks.get(task.id) ?? [],
    });
    const sources = this.reviewBasis.get(task.id);
    const decisionVersions = Object.fromEntries(this.usedDecisions.get(task.id) ?? []);
    if (!task.open && this.o.projectId && this.o.memory && sources?.length && isVerified(result) && this.decisionsCurrent(decisionVersions)) {
      const category = assessmentOf(task).id;
      result.memory = {
        projectId: this.o.projectId, title: task.title, role: task.role, capabilities: task.requires ?? [],
        category: category === "database" ? "database" : category === "researcher" ? "finding" : "solution",
        sources, criteria: task.handoff?.acceptance.slice(0, 2).map((criterion) => criterion.slice(0, 120)) ?? [],
        decisionVersions, sharedDecisionVersions: Object.fromEntries(this.usedSharedDecisions.get(task.id) ?? []),
        ...(this.o.sharedContext?.() && this.o.runId ? { sharedTask: taskKey(this.o.runId, task) } : {}), at: new Date().toISOString(), visibility: "project",
      };
    }
    this.results.set(task.id, result);
    this.o.emit({ type: "result", result: { ...result, line: verificationLine(result.verification) } });
  }

  // What was already tried for a blocked task, for the Manager's decision (phase 6): attempts, agents, backups,
  // earlier review rounds. From the checkpoint and the runner's own records, in a few short lines.
  private triedFor(task: PlanTask, reason: TaskReason): string[] {
    const cp = this.checkpoints.get(task.id);
    const out: string[] = [];
    if (cp?.attempt) out.push(`${cp.attempt} attempt${cp.attempt === 1 ? "" : "s"}${cp.agentName ? `, last by ${cp.agentName}` : ""}`);
    for (const sw of cp?.switches ?? []) out.push(`${sw.fromName} → ${sw.toName} (${sw.reason})`);
    const notes = this.reviewNotes.get(task.id) ?? [];
    if (notes.length) out.push(`${notes.length} review round${notes.length === 1 ? "" : "s"} with findings sent to the author`);
    if (reason.kind === "agent_missing") out.push("Checked every agent in the team for the capability and permission");
    if (reason.kind === "needs_context") out.push("The app answered what the plan, earlier tasks and the project files hold");
    return out.slice(0, 5);
  }

  // Follow-up proposals of an approved task (phase 6): each checked in code (mission.ts admitFollowUp). An admitted one
  // becomes a task after its origin, and goes through assignment, the queue, reservations, the budget and review like
  // any task. Public for the tests (a delivery received twice).
  receiveFollowUps(taskId: string, proposals: FollowUpProposal[], version: number, by: string): void {
    const origin = this.o.plan.tasks.find((t) => t.id === taskId);
    if (!origin || this.stopped) return;
    for (const proposal of proposals) {
      const a = admitFollowUp({ plan: this.o.plan, origin, originStatus: this.status.get(taskId) ?? "waiting", version, current: this.versions.get(taskId) ?? 0, proposal, runId: this.o.runId ?? "run", by, seen: this.followUpKeys, created: this.followUpKeys.size });
      if (a.kind === "duplicate") { this.notices.push(`Task ${taskId}: the same follow-up was proposed again; it was added once.`); continue; }
      if (a.kind === "stale") { this.notices.push(`Task ${taskId}: a follow-up was not used. ${a.why}`); continue; }
      if (a.kind === "refused") {
        this.notices.push(`Task ${taskId}: a follow-up was not added. ${a.why}`);
        if (a.escalate) {
          const reason: TaskReason = { kind: "handoff_refused", title: `${by} proposed a follow-up outside the approved workflow: ${proposal.title} (${proposal.to}).`, detail: a.why, needs: [proposal.title] };
          const d = decisionFor(origin, reason, [], "", [`${by} finished task ${taskId}; the app checked the proposal against the approved workflow`]);
          if (d && this.decisions.raise(d)) this.o.emit({ type: "decision", decision: d });
        }
        continue;
      }
      const added = this.o.playbook ? applyPlaybook(a.task, this.o.playbook) : a.task;
      this.o.plan.tasks.push(added);
      this.followUpKeys.add(a.key);
      this.followUpsOf.set(taskId, [...(this.followUpsOf.get(taskId) ?? []), a.task.id]);
      this.o.emit({ type: "task-added", task: { id: a.task.id, title: a.task.title, role: a.task.role, deliverables: a.task.deliverables, dependsOn: a.task.dependsOn, origin: { taskId, version, by, why: a.task.origin!.why } } });
      this.set(added, "waiting", null, 0, `Follow-up proposed by ${by} after task ${taskId}.`);
      const r = this.results.get(taskId);
      if (r) { const next = { ...r, followUps: this.followUpsOf.get(taskId)! }; this.results.set(taskId, next); this.o.emit({ type: "result", result: { ...next, line: verificationLine(next.verification) } }); }
    }
  }

  // ---- Phase 6: communication between specialists, and with the person (communication.ts) ----------------------

  // What this task reads with its next request: the person's answers to the questions it asked, and what other
  // specialists shared with it. Recorded by code; nothing here starts a request.
  private addCommunication(task: PlanTask, resolved: ResolvedHandoff): void {
    const { decisions, projectId } = this.o;
    for (const key of this.asksOf.get(task.id) ?? []) {
      const q = decisions && projectId ? decisions.get(projectId, key) : undefined;
      if (q?.status === "answered") resolved.provided.push(`You asked the user: ${q.question}
The user answered: ${q.answer}`);
    }
    const text = sharesText(this.board.filter((s) => s.to.includes(task.id)));
    if (text) resolved.provided.push(text);
  }

  // The shares a task may see when it asks for a detail: those sent to it, and those about files it may read.
  private visibleShares(task: PlanTask): Share[] {
    const readable = readableFiles(this.o.plan, task);
    return this.board.filter((s) => s.to.includes(task.id) || s.files.some((f) => readable.has(f.toLowerCase())));
  }

  // Questions to the person: one per question (several agents asking the same get one card), each with its mission,
  // agent, reason, blocker and options. Shown in the Manager chat by the window, without a model call.
  private askUser(task: PlanTask, worker: TeamAgent, needs: ContextNeed[]): void {
    const { decisions, projectId, workspace } = this.o;
    if (!decisions || !projectId) return;
    const refs = (task.handoff?.references ?? []).flatMap((r) => (r.file ? [r.file] : []));
    const versions = Object.fromEntries(fileVersions(workspace, refs));
    const out: UserQuestion[] = [];
    for (const need of needs) {
      const options = need.options ?? [];
      const key = questionKey(need.ref, options);
      const r = decisions.ask({ key, projectId, runId: this.o.runId ?? "run", question: need.ref, why: need.why, blocker: `Task ${task.id} (${task.title}) cannot continue without it.`, options, route: "simple", basis: versions, asker: { taskId: task.id, missionId: missionIdOf(this.o.runId ?? "run", task.id), agentId: worker.id, agentName: worker.name } });
      // The card's key: a merged card keeps the key it was first asked with (phase 7).
      this.asksOf.set(task.id, [...new Set([...(this.asksOf.get(task.id) ?? []), r.question.key])]);
      out.push(r.question);
      // A new card, or a new asker on a pending one (the window adds the asker to the same card).
      this.o.emit({ type: "question", question: r.question, fresh: r.fresh });
    }
    this.pendingAsks.set(task.id, out);
  }

  // The person answered (TeamService.answer): the tasks that asked it and wait now are tried again, with the answer
  // in their context. Only while the run works; otherwise the service resumes them with a retry. Returns their ids.
  answered(key: string): string[] {
    const back = this.o.plan.tasks.filter((t) => (this.asksOf.get(t.id) ?? []).includes(key) && this.status.get(t.id) === "blocked" && this.reasonOf.get(t.id) === "user_input");
    if (!this.active_) return back.map((t) => t.id);
    for (const t of back) this.set(t, "waiting", null, 0, "The user answered: trying again.");
    // Every task that waited for them, directly or through others, waits again (not only the next one): the chain goes
    // on by itself, without a Retry.
    const reopened = new Set(back.map((t) => t.id));
    for (let grew = true; grew;) {
      grew = false;
      for (const t of this.o.plan.tasks) {
        if (reopened.has(t.id) || this.status.get(t.id) !== "blocked" || this.cause.get(t.id) !== "dependency" || !t.dependsOn.some((d) => reopened.has(d))) continue;
        reopened.add(t.id);
        this.set(t, "waiting", null, 0);
        grew = true;
      }
    }
    const w = this.wakeUp; this.wakeUp = null; w?.();
    return back.map((t) => t.id);
  }

  // Shares of an approved task: checked (only about files it delivered or could read; only to tasks of this plan that
  // need it), recorded once, and read by the recipients with their next request. A finished recipient whose shared
  // interface changed is a decision point (phase 5): the rules do not redo finished work on their own.
  receiveShares(taskId: string, proposals: ShareProposal[], version: number, by: string): Share[] {
    const from = this.o.plan.tasks.find((t) => t.id === taskId);
    if (!from) return [];
    const readable = new Set([...readableFiles(this.o.plan, from), ...listFiles(this.o.workspace).map((f) => f.toLowerCase())]);
    const added: Share[] = [];
    for (const p of proposals) {
      const a = admitShare(this.o.plan, from, p, readable, version, by);
      if ("refused" in a) { this.notices.push(`Task ${taskId}: a share was not passed on. ${a.refused}`); continue; }
      if (this.board.some((s) => s.key === a.share.key)) continue;
      this.board.push(a.share);
      added.push(a.share);
      this.o.emit({ type: "share", share: a.share });
      if (!INTERFACE_TOPICS.includes(a.share.topic)) continue;
      for (const id of a.share.to) {
        const t = this.o.plan.tasks.find((x) => x.id === id);
        if (!t || !["done", "unverified"].includes(this.status.get(id) ?? "")) continue;
        // Routine when the rules cover it: while the run works, a finished task is redone once on the changed interface
        // (like a file changed under it, phase 5), within the request budget and through review again. Otherwise, or a
        // second time, it is a decision.
        if (this.active_ && !this.interfaceRedone.has(id) && !this.outOfBudget()) {
          this.interfaceRedone.add(id);
          this.carryBack(t, [`${by} changed ${a.share.title} (${a.share.topic}) after this task finished: ${a.share.content.replace(/[.\s]+$/, "")}. Update your files to it.`], []);
          this.set(t, "waiting", null, 0, `${a.share.title} changed: redoing on the new version.`);
          continue;
        }
        const reason: TaskReason = { kind: "interface_changed", title: `${by} changed ${a.share.title} (${a.share.topic}) after task ${id} finished.`, detail: a.share.content.slice(0, 400), needs: [a.share.title] };
        const d = decisionFor(t, reason, this.waitingFor(id), "", [`Task ${id} finished on the earlier version; task ${taskId} shared the change`]);
        if (d && this.decisions.raise(d)) this.o.emit({ type: "decision", decision: d });
      }
    }
    if (added.length) this.persist();
    return added;
  }

  // The tasks that wait for this one, directly or through others.
  private waitingFor(taskId: string): string[] {
    const out = new Set<string>();
    let grew = true;
    while (grew) {
      grew = false;
      for (const t of this.o.plan.tasks) if (!out.has(t.id) && t.dependsOn.some((d) => d === taskId || out.has(d))) { out.add(t.id); grew = true; }
    }
    return [...out];
  }

  // The team changed (the window sent it, phase 3): wake the scheduler so queued tasks are checked against it, and a
  // task blocked because no agent could do it, or none could work, is tried again when one can now. Repeated or
  // identical updates do nothing. No model is asked, and nothing starts when the run is not working.
  agentsChanged(): boolean {
    const sig = teamSignature(this.team());
    if (sig === this.lastTeam) return false;
    this.lastTeam = sig;
    if (!this.active_) return false;
    this.teamDirty = true;
    const w = this.wakeUp; this.wakeUp = null; w?.();
    return true;
  }

  // Re-opens the tasks a team change can help (see agentsChanged): only when a qualified agent can work now, together
  // with the tasks that were blocked waiting for them. Others keep their blocker (and their decision point).
  private reopenForTeam(): void {
    this.teamDirty = false;
    const back = new Set<string>();
    for (const t of this.o.plan.tasks) {
      if (this.status.get(t.id) !== "blocked" || this.cause.get(t.id) !== "own") continue;
      const kind = this.reasonOf.get(t.id);
      if (kind !== "agent_missing" && kind !== "signed_out") continue;
      const workers = this.candidates(t);
      if (!workers.some((a) => a.ready !== false && !this.exhausted.has(a.tool))) continue;
      back.add(t.id);
    }
    if (!back.size) return;
    // The tasks blocked waiting for those, directly or through others.
    let grew = true;
    while (grew) {
      grew = false;
      for (const t of this.o.plan.tasks) if (!back.has(t.id) && this.status.get(t.id) === "blocked" && this.cause.get(t.id) === "dependency" && t.dependsOn.some((d) => back.has(d))) { back.add(t.id); grew = true; }
    }
    for (const t of this.o.plan.tasks) if (back.has(t.id)) this.set(t, "waiting", null, 0, "The team changed: trying again.");
  }

  // The chain's budget: its requests (callLimit) and, through Orqestra AI, its cost (options.budget).
  private costSpent(): boolean {
    const b = this.o.budget;
    return Boolean(b && b.spentMicros + this.micros >= b.maxMicros);
  }

  // What the person changed in Settings applies from the next request.
  private applySettings(s: RunSettings | undefined): void {
    if (s?.requestBudget) { this.requestSettings = s.requestBudget; this.requests.update(s.requestBudget); }
    if (s?.recovery !== undefined) this.o.recovery = s.recovery;
    if (s?.replaceAgents !== undefined) this.o.replaceAgents = s.replaceAgents;
    if (s?.maxParallel !== undefined) this.limits.maxParallel = s.maxParallel ?? this.appParallel;
  }

  // Nothing more may be asked. A used-up planning segment opens the next one here when the run may have it.
  private outOfBudget(): boolean {
    if (this.costSpent()) { this.budgetStop = "cost"; return true; }
    if (this.committed < this.requests.allowed) return false;
    const next = this.requests.extend(this.committed, this.advanced.size);
    if (!next.ok) { this.budgetStop = next.why; return true; }
    this.o.emit({ type: "budget", extended: true, ...this.requests.snapshot(this.calls) });
    return false;
  }

  // What the budget counts: the requests made and the ones that have their place.
  private get committed(): number {
    return this.calls + this.reserved;
  }

  private budgetMessage(): string {
    const b = this.o.budget;
    if (b && this.costSpent()) return `The cost budget of $${(b.maxMicros / 1_000_000).toFixed(2)} for this piece of work is used up ($${((b.spentMicros + this.micros) / 1_000_000).toFixed(2)} spent, including earlier rounds, re-plans and reviews).`;
    const why = this.budgetStop === "no_progress" ? " The last segment finished no new work, so more requests would only repeat what failed." : "";
    return `The limit of ${this.requests.snapshot(this.calls).allowed} agent requests for this run is reached.${why}`;
  }

  // One request to one agent. Returns the full text, or throws with a message for the next attempt.
  // Every request is recorded once in the usage ledger (Stage 3), also when it fails or is stopped:
  // only the final event of a reply counts, so streamed updates never add up twice.
  private async ask(agent: TeamAgent, prompt: string | PromptParts, meta: { taskId: string; kind: CallKind; attempt: number; model?: string | undefined; effort?: string | undefined; sections?: Record<string, number> | undefined; queueMs?: number; pictures?: Picture[]; tools?: ToolCall }): Promise<string> {
    let queueMs = 0;
    let place: RequestPlace;
    for (;;) {
      if (this.stopped) throw new Stopped();
      while (this.pausedNow && !this.stopped) await this.pausedNow.wait;
      if (this.stopped) throw new Stopped();
      if (this.outOfBudget()) throw new Error(this.budgetMessage());
      // Its place in the budget (one request and what it may cost), in the same step as the check (nothing is awaited
      // between them), so agents working at once can never pass a limit together. Given back if it is never sent.
      // Requests under way hold what this one may cost: it waits for them to end (they may cost less), then looks again.
      const held = this.takePlace(agent.tool);
      if (!held) { await this.costs.ended(); continue; }
      // Phase 7: the provider's limit of requests at once (execution.ts ProviderGate); the request waits for a place.
      // Free: taken at once, so the AI pool's load is counted before anything is awaited (a task starting right after
      // sees this AI as busy).
      if (this.gate.tryAcquire(agent.tool)) { place = held; break; }
      // While it waits for the provider, its place goes back: a request waiting in line holds no budget.
      held.release();
      const waited = await this.gate.acquire(agent.tool);
      queueMs += waited;
      this.stats.providerWaits += 1;
      this.stats.providerWaitMs += waited;
      if (this.stopped) { this.gate.release(agent.tool); throw new Stopped(); }
      if (this.outOfBudget()) { this.gate.release(agent.tool); throw new Error(this.budgetMessage()); }
      const again = this.takePlace(agent.tool);
      if (again) { place = again; break; }
      this.gate.release(agent.tool);
      await this.costs.ended();
    }
    try {
      return await this.askNow(agent, prompt, { ...meta, queueMs }, place);
    } finally {
      place.release();
      this.gate.release(agent.tool);
    }
  }

  // A request's place in the budget: one of the requests the run may make, and an estimate of what it may cost (null:
  // the requests under way hold what it needs, so it waits). sent(): the place becomes a request made. settle(): it
  // ended, and its estimate is replaced by what it really cost. release(): it is given back whole (never sent).
  private takePlace(tool: ToolId): RequestPlace | null {
    const b = this.o.budget;
    let cost: CostHold | null = null;
    if (b) {
      const estimate = this.costs.estimate(tool, this.charges(tool), b.maxMicros);
      if (this.costs.room({ maxMicros: b.maxMicros, usedMicros: b.spentMicros + this.micros }, estimate) !== "go") return null;
      cost = this.costs.take(tool, estimate);
    }
    let request = true;
    this.reserved += 1;
    const settle = (charged: number | null) => { if (cost) this.micros += this.costs.settle(cost, charged); };
    return {
      sent: () => { if (request) { request = false; this.reserved -= 1; } },
      settle,
      release: () => { if (request) { request = false; this.reserved -= 1; } settle(null); },
    };
  }

  // Whether requests on this AI are charged for before any has answered: Orqestra AI. Any other AI is counted from what
  // the requests of this run were really charged (CostReservations.estimate).
  private charges(tool: ToolId): boolean {
    return this.billing(tool) === "Orqestra AI" || (isConnectionId(tool) && this.o.adapters.connections?.billing?.(tool) === "orqestra");
  }

  private async askNow(agent: TeamAgent, input: string | PromptParts, meta: { taskId: string; kind: CallKind; attempt: number; model?: string | undefined; effort?: string | undefined; sections?: Record<string, number> | undefined; queueMs?: number; pictures?: Picture[]; tools?: ToolCall }, place: RequestPlace): Promise<string> {
    // The fixed part first, so the provider's prompt cache can reuse it (prompts.ts PromptParts).
    const stable = typeof input === "string" ? "" : input.stable;
    let prompt = typeof input === "string" ? input : input.text;
    // The task's model when the Manager chose one and this agent's tool offers it; else the agent's own.
    const managerChose = Boolean(meta.model && this.allowed(agent.tool, meta.model) && agent.models?.includes(meta.model));
    let model = managerChose ? meta.model! : agent.model;
    let effort = agent.effort;
    // Routing fills in where the agent runs on its AI's default model (a model the person locked for their agent always
    // wins). It also raises a lighter model the Manager (or the app) set for a core task to the project's floor
    // (routing.ts projectNeed), and says so on the run card.
    const planTask = this.o.plan.tasks.find((t) => t.id === meta.taskId);
    const retryLevel = Math.max(0, meta.attempt - 1);
    const project = this.o.projectNeed?.need ?? null;
    const need = this.o.routing && planTask ? routingNeed(this.o.routing, planTask, meta.kind, retryLevel, project) : null;
    const floor = this.o.routing && planTask ? floorNeed(planTask, meta.kind, project) : null;
    const unset = (m: string | null | undefined) => !m || m === "default" || m === "auto";
    const raise = Boolean(floor && !agent.modelPinned && !unset(model) && belowNeed(model!, floor));
    const task = this.o.routing && ((!managerChose && unset(agent.model)) || raise) ? planTask : undefined;
    if (task && this.o.routing && need) {
      const offered = (this.o.toolModels?.[agent.tool] ?? []).filter(m => this.allowed(agent.tool, m.id));
      const routeSignals: RoutingTask = { surface: "team", text: [task.title, task.goal, ...task.deliverables, ...(task.handoff?.acceptance ?? []), task.handoff?.verify].filter(Boolean).join("\n"), role: task.role, deliverables: task.deliverables.length, dependencies: task.dependsOn.length, acceptanceChecks: task.handoff?.acceptance.length ?? 0, review: meta.kind === "review", discovery: Boolean(task.discovery), panel: Boolean(task.panel), retryLevel };
      const routed = routeModel(need, offered, this.o.router, this.o.routing === "automatic" ? routeSignals : undefined, agent.tool);
      const lighter = model;
      if (routed.model) {
        model = routed.model;
        const efforts = offered.find((m) => m.id === routed.model)?.efforts ?? [];
        effort = routed.effort ?? (effort && efforts.includes(effort) ? effort : null);
      } else if (raise && !belowNeed(agent.model ?? "default", floor!)) model = agent.model;
      else if (routed.effort && !effort) effort = routed.effort;
      if (raise && model !== lighter) {
        const note = `Task ${task.id}: ${lighter} was set for this ${meta.kind === "review" ? "review" : "task"}, but the project is rated ${project} (${this.o.projectNeed!.reasons.slice(0, 3).join(", ") || "its goal"}), so it ran on ${model ?? "the AI's default model"}.`;
        if (!this.notices.includes(note)) this.notices.push(note);
      }
    }
    // The Manager's level for the task, unless a level is set on the agent: the nearest one the model that runs offers.
    if (meta.effort && !agent.effort) {
      const level = taskLevel(raisedLevel(meta.effort, meta.attempt - 1), this.o.toolModels?.[agent.tool]?.find((m) => m.id === model)?.efforts);
      if (level) effort = level;
    }
    // Strong core work reasons at least "high" (one level more per failed attempt) where the model offers levels, whatever
    // the Manager or routing chose; a model the person locked, or a level set on the agent that still applies, is kept.
    const least = need && planTask && !agent.modelPinned && !(agent.effort && effort === agent.effort) ? effortFloor(planTask, meta.kind, retryLevel, project) : null;
    if (least) effort = planningEffort(this.o.toolModels?.[agent.tool]?.find((m) => m.id === model)?.efforts, least, effort ?? null);
    if (this.o.playbook && planTask && !planTask.open && (meta.kind === "worker" || meta.kind === "review")) {
      if (this.o.sharedContext?.()?.resources.some(({ document }) => document && document.kind !== "playbook" && document.kind !== "proposal")) {
        await this.o.refreshSharedContext?.();
        if (this.stopped) throw new Stopped();
      }
      const current = this.team().find((member) => member.id === agent.id);
      const panelSeat = meta.kind === "review" && planTask.panel && agent.id === "panel-" + agent.tool &&
        this.o.panelTools?.includes(agent.tool as ProviderId) && !this.o.agents.some(({ id }) => id === agent.id);
      if (!current && !panelSeat) throw new Error("The agent is no longer in this project's team.");
      if (meta.kind === "worker" && (!current || !qualifies(current, needsOf(planTask)))) throw new Error("The agent no longer meets this task's requirements.");
      if (meta.kind === "review" && current && this.o.virtualResources && !this.mayReadWorkspace(current)) {
        throw new Error("The reviewer no longer has read permission for the workspace files.");
      }
      const extra = current ? this.orchestrationPrompt(planTask, current, meta.kind === "review")
        : "Assessment " + specialistProtocol(planTask, this.o.playbook, agent, true).assessment;
      if (extra) {
        prompt += "\n\n" + extra;
        meta.sections = { ...meta.sections, orchestration: extra.length + 2 };
      }
    }
    // A model on a multi-model connection that failed with a provider error in this run is not asked again: the agent
    // continues on another family's model on the same connection, so one model's outage does not fail the run.
    // A model the person chose for their own agent is kept: the failure is reported with a way out instead.
    if (isConnectionId(agent.tool) && model && this.brokenModels.has(`${agent.tool}:${model}`) && !(agent.modelPinned && model === agent.model)) {
      const swap = this.replacementModel(agent.tool, model, planTask, meta.kind, meta.attempt);
      if (swap) {
        this.notices.push(`${model} could not answer for ${agent.name}; ${agent.name} continued on ${swap.model}.`);
        model = swap.model;
        effort = swap.effort;
      }
    }
    const adapter = adapterOf(this.o.adapters, agent.tool);
    // An adapter that takes the fixed part apart (Claude Code: its cached system prompt) gets it so; any other gets the
    // whole prompt as one text with the fixed part first.
    // Tool mode: the request runs in the agent's own copy of the project with tools (tool-workspace.ts), as one text (Work
    // directly has no cached system prompt). Only the lead builder's persistent copy keeps a conversation: Claude Code keeps
    // one per folder, and a task's copy is gone when the task ends.
    const tools = meta.tools && adapter.runsTools ? meta.tools : undefined;
    const apart = Boolean(stable && adapter.takesStable && !tools);
    const session = tools && !tools.session ? null : this.sessionFor(agent, meta.kind, adapter, stable, prompt.length, tools?.folder);
    if (!this.allowed(agent.tool, model)) {
      const limit = sharedLimits.limit(agent.tool, model);
      throw new ProviderFailure(limit ? "Out of usage" : "Route disabled by your provider settings", limit ? "usage_limit" : "not_subscription", agent.tool, agent.id, agent.name, model, limit?.reset ?? null, model && !sharedLimits.limit(agent.tool) ? model : undefined);
    }
    const pictures = adapter.takesImages && (meta.kind === "worker" || meta.kind === "review")
      ? (meta.pictures ?? this.pictures.get(meta.taskId) ?? []).filter((p) => !session?.pictures.has(p.path)) : [];
    for (const p of pictures) session?.pictures.add(p.path);
    const handle = adapter.chat({ provider: agent.tool, model, effort, history: [], text: apart ? prompt : joinPrompt({ stable, text: prompt }), ...(apart ? { stable } : {}), ...(session ? { session: { id: session.id, resume: session.resume } } : {}), ...(pictures.length ? { attachments: pictures } : {}), cwd: tools?.folder ?? this.o.cwd, raw: true, ...(tools ? { workFolder: tools.folder, workCommands: true } : {}) });
    // Its reserved place becomes a request made; what it may cost stays held until it ends.
    place.sent();
    this.calls += 1;
    // Every request updates the count the window shows; a checkpoint (50, 75, 90 percent) is marked once per segment.
    const passed = this.requests.checkpoint(this.calls);
    this.o.emit({ type: "budget", ...(passed ? { checkpoint: passed } : {}), ...this.requests.snapshot(this.calls) });
    const seq = this.ledger.open();
    this.active.add(handle);
    let last: ChatEvent | null = null;
    let text = "";
    let sentAt = 0;
    const startedAt = Date.now();
    const output = (done: boolean, failed?: string) => this.o.emit({ type: "output", taskId: meta.taskId, agentId: agent.id, tool: agent.tool, model: model ?? null, effort: effort ?? null, kind: meta.kind === "review" ? "review" : "work", attempt: meta.attempt, done,
      text: done ? text.slice(0, OUTPUT_CHARS) : text.slice(-OUTPUT_CHARS), ...(failed ? { failed: failed.slice(0, 500) } : {}) });
    // At once, so the window shows the agent as thinking from the moment it got the task.
    output(false);
    // Counted at once (before anything is awaited), so a task starting right after sees this AI as busy.
    this.load.set(agent.tool, (this.load.get(agent.tool) ?? 0) + 1);
    this.used.set(agent.tool, (this.used.get(agent.tool) ?? 0) + 1);
    // Phase 7.1: provider timing. A request with no output after slowMs is reported once as slow (still working when
    // the provider started the reply); the adapter's own time limit still decides when it is stuck. Nothing is retried.
    const sentAtMs = Date.now();
    let firstOutputMs: number | null = null;
    let began = false;
    const slowTimer = setTimeout(() => {
      if (firstOutputMs !== null || this.stopped) return;
      this.slowCalls += 1;
      this.o.emit({ type: "slow", taskId: meta.taskId, agentId: agent.id, agentName: agent.name, tool: agent.tool, model, kind: meta.kind === "review" ? "review" : "work", afterMs: Date.now() - sentAtMs, started: began, ...(watch.activity && watch.activity !== "waiting" ? { activity: watch.activity } : {}) });
    }, this.o.slowMs ?? SLOW_FIRST_OUTPUT_MS);
    // PR 712 review: the request is watched, not timed (watchdog.ts). Any sign of life keeps it going; silent past a limit
    // that follows the request, it is checked once (reported as slow) and stopped only if it stays silent, so another
    // agent can take the task (below). A hard upper limit holds however alive it is.
    let stalled: WatchEnd | null = null;
    // Whether the AI showed any work (thinking, a tool step or text): then a silence after it is slowness, not a stuck AI.
    let worked = false;
    const timesKey = `${agent.tool}:${model ?? "default"}`;
    const stallMs = silenceLimit({ baseMs: this.o.stallMs ?? (tools ? TOOL_STALL_MS : STALL_MS), effort, promptChars: prompt.length + stable.length, typicalMs: this.responseTimes.typical(timesKey) });
    const watch = new RequestWatch({
      limitMs: stallMs,
      ...(this.o.stallMs !== undefined ? { graceMs: Math.max(10, Math.round(stallMs / 2)), maxMs: Math.max(stallMs * 20, 1000) } : {}),
      onCheck: (quietMs) => {
        if (this.stopped) return;
        this.slowCalls += 1;
        this.o.emit({ type: "slow", taskId: meta.taskId, agentId: agent.id, agentName: agent.name, tool: agent.tool, model, kind: meta.kind === "review" ? "review" : "work", afterMs: Date.now() - sentAtMs, started: began, checking: true, quietMs, activity: watch.activity });
      },
      onStop: (why) => { if (this.stopped || last?.type === "completed") return; stalled = why; handle.stop(); },
    });
    try {
      for await (const event of handle.events) {
        last = event;
        // Started only says the tool runs: it keeps the request from being checked early, but it is no sign of work.
        if (event.type === "started") { began = true; watch.sign("waiting"); }
        if (event.type === "alive") { worked = true; watch.sign(event.activity); }
        if (event.type === "delta") {
          worked = true;
          watch.sign("writing");
          if (firstOutputMs === null) firstOutputMs = Date.now() - sentAtMs;
          text += event.text;
          if (Date.now() - sentAt >= OUTPUT_EVERY_MS) { sentAt = Date.now(); output(false); }
        }
      }
    } finally {
      clearTimeout(slowTimer);
      watch.end();
      if (session) this.sessionDone(session.key, last?.type === "completed", prompt.length + (last?.type === "completed" ? last.text.length : 0));
      this.load.set(agent.tool, Math.max(0, (this.load.get(agent.tool) ?? 1) - 1));
      this.active.delete(handle);
      const usage: Usage | null = last?.type === "completed" ? last.usage : null;
      const outcome = last?.type === "completed" ? "completed" : (last?.type === "cancelled" && !stalled) || this.stopped ? "cancelled" : "failed";
      const { sections, model: _asked, queueMs, ...rest } = meta;
      void _asked;
      const timing = { queueMs: queueMs ?? 0, firstOutputMs: firstOutputMs ?? (last?.type === "completed" ? Date.now() - sentAtMs : null), durationMs: Date.now() - sentAtMs };
      const entry = this.ledger.record(seq, { ...rest, agentId: agent.id, agentName: agent.name, role: agent.role, tool: agent.tool, model, effort: effort ?? null, outcome, promptChars: prompt.length + (stable ? stable.length + 2 : 0), ...(sections ? { sections } : {}), timing }, usage);
      if (entry) this.o.emit({ type: "usage", entry });
      // What it really cost replaces its estimate (nothing for a request that got no answer). An AI that charges and
      // reported no charge teaches no price: its next requests keep holding a share (PR 712 integration review).
      place.settle(usage && (usage.chargedMicros != null || !this.charges(agent.tool)) ? usage.chargedMicros ?? 0 : null);
      try {
        const routingOutcome: RoutingOutcome = {
          provider: agent.tool, model: model ?? "default",
          task: { surface: "team", text: planTask ? [planTask.title, planTask.goal, ...planTask.deliverables, ...(planTask.handoff?.acceptance ?? []), planTask.handoff?.verify].filter(Boolean).join("\n") : prompt, ...(planTask ? { role: planTask.role, deliverables: planTask.deliverables.length, dependencies: planTask.dependsOn.length } : {}), acceptanceChecks: planTask?.handoff?.acceptance.length ?? 0, review: meta.kind === "review" || Boolean(planTask?.review?.length), discovery: Boolean(planTask?.discovery), panel: Boolean(planTask?.panel), retryLevel: Math.max(0, meta.attempt - 1) },
          // A provider error or a stop is a technical failure, not a verdict on quality.
          passed: outcome === "completed", verified: null, retryCount: Math.max(0, meta.attempt - 1), costMicros: usage?.chargedMicros ?? null, elapsedMs: Date.now() - startedAt,
        };
        if (this.o.router && meta.kind === "worker" && outcome === "completed") {
          const key = `${meta.taskId}:${meta.attempt}`;
          this.pendingRoutingOutcomes.set(key, [...(this.pendingRoutingOutcomes.get(key) ?? []), routingOutcome]);
        } else this.o.router?.record(routingOutcome);
      } catch { /* routing telemetry must never affect a run */ }
    }
    if (last?.type === "completed") {
      text = last.text || text;
      this.responseTimes.record(timesKey, firstOutputMs ?? Date.now() - sentAtMs);
    }
    const quietFor = (ms: number) => (ms >= 60_000 ? `${Math.round(ms / 60_000)} minutes` : `${Math.round(ms / 1000)} seconds`);
    const silent = stalled && !this.stopped && last?.type !== "completed"
      ? stalled === "too_long" ? `It worked for longer than any request may (${quietFor(Date.now() - sentAtMs)}), so the request was stopped.` : `No output for ${quietFor(stallMs)}, and still none after a check, so the request was stopped.`
      : null;
    output(true, silent ?? (last?.type === "failed" ? last.message : last?.type === "completed" ? undefined : this.stopped || last?.type === "cancelled" ? "Stopped." : "No answer."));
    if (silent) {
      const failure = new ProviderFailure(`${agent.name}: ${silent}`, "timeout", agent.tool, agent.id, agent.name, model);
      // Alive but too long, or silent only after working: slow, not unreliable. Silent from the start: stuck.
      failure.slow = stalled === "too_long" || worked;
      throw failure;
    }
    if (this.stopped || last?.type === "cancelled") throw new Stopped();
    // An expired sign-in while working is a sign-in problem (signed_out), not a vague provider error (auth-failure.ts).
    if (last?.type === "failed" && model && isConnectionId(agent.tool) && (last.reason === "provider_error" || last.reason === "crashed") && !CONCURRENCY_ERROR.test(last.message ?? "")) {
      const key = `${agent.tool}:${model}`;
      if (agent.modelPinned && model === agent.model && !this.brokenModels.has(key)) this.notices.push(`${model}, the model you chose for ${agent.name}, could not answer. Choose another model for ${agent.name}, or set it to Auto so Orqestra can switch by itself.`);
      this.brokenModels.add(key);
    }
    if (last?.type === "failed") {
      const f = asSignInProblem(last, agent.tool);
      const failure = new ProviderFailure(`${agent.name}: ${f.message}`, f.reason, agent.tool, agent.id, agent.name, model, f.resetsAt ?? null, f.limitModel);
      // The provider's own time limit on a request that kept showing signs of life: slow, not unreliable.
      if (f.reason === "timeout" && worked) failure.slow = true;
      throw failure;
    }
    if (last?.type !== "completed") throw new Error(`${agent.name} gave no answer.`);
    return last.text;
  }

  // Another model on the same connection for a model that failed: a different upstream family, not one that failed in
  // this run, and never a trial or frontier model Auto does not choose on its own. Routed for the task as usual.
  private replacementModel(tool: ToolId, failed: string, task: PlanTask | undefined, kind: CallKind, attempt: number): { model: string; effort: string | null } | null {
    const broken = new Set([...this.brokenModels].filter((k) => k.startsWith(`${tool}:`)).map((k) => k.slice(tool.length + 1)));
    const families = new Set([...broken].map(upstreamFamily));
    const open = (this.o.toolModels?.[tool] ?? []).filter((m) => m.id !== "auto" && m.id !== "default" && !broken.has(m.id) && this.allowed(tool, m.id) && !EXPLICIT_ONLY.has(m.id) && !FRONTIER_ONLY.has(m.id));
    // Never a dearer class than the model that failed when a model of its class or lighter is offered (the run's
    // budget and the server's run cap still apply to every call).
    const rank = { light: 0, standard: 1, strong: 2 } as const;
    const atMost = (list: ToolModel[]) => { const fit = list.filter((m) => rank[modelTier(m.id)] <= rank[modelTier(failed)]); return fit.length ? fit : list; };
    const other = atMost(open.filter((m) => !families.has(upstreamFamily(m.id))));
    const choices = other.length ? other : atMost(open);
    if (!choices.length) return null;
    const need = task ? routingNeed("automatic", task, kind, Math.max(0, attempt - 1), this.o.projectNeed?.need) : modelTier(failed);
    const routed = routeModel(need, choices, this.o.router, task ? { surface: "team", text: [task.title, task.goal, ...task.deliverables].join("\n"), role: task.role } : undefined, tool);
    const model = routed.model ?? choices[0]!.id;
    return { model, effort: routed.model ? routed.effort : null };
  }

  // A worker's answer came back (technical success); what the checks and reviewers then said is its verified quality:
  // true approved, false rejected, null not checked.
  private finishWorkerRouting(taskId: string, attempt: number, verified: boolean | null): void {
    const key = `${taskId}:${attempt}`;
    const pending = this.pendingRoutingOutcomes.get(key) ?? [];
    this.pendingRoutingOutcomes.delete(key);
    for (const outcome of pending) {
      try { this.o.router?.record({ ...outcome, passed: true, verified }); } catch { /* best-effort telemetry */ }
    }
  }

  private billing(tool: ToolId) {
    if (!isConnectionId(tool)) return "Included subscription";
    if (tool === "conn_orqestraai") return "Orqestra AI";
    return this.o.adapters.connections?.billing?.(tool) === "local" ? "Local" : "Metered API";
  }

  // An automatic change of AI never goes from what a subscription includes (or a local model) to a metered API: that
  // would start billing the person did not ask for. A task already on a metered API may move to another.
  private billsNothingNew(from: ToolId, to: ToolId) {
    return this.billing(to) !== "Metered API" || this.billing(from) === "Metered API";
  }

  // Out of usage: reported in this run, or recorded for the tool (which also takes its agents out of team()).
  private outOfUsage(agent: TeamAgent): boolean {
    return this.exhausted.has(agent.tool as ToolId) || sharedLimits.limit(agent.tool as ToolId, agent.model) !== null;
  }

  // A metered API agent that would only take over because an agent ahead of it ran out of usage. The person did not ask
  // for that billing, so it waits for them: the "out of usage" card offers it as an explicit switch.
  private paidStandIn(agent: TeamAgent, needs: TaskNeeds): boolean {
    if (this.billing(agent.tool) !== "Metered API") return false;
    const order = qualified(this.members(), needs);
    const at = order.findIndex((a) => a.id === agent.id);
    return (at < 0 ? order : order.slice(0, at)).some((a) => this.billing(a.tool) !== "Metered API" && this.outOfUsage(a));
  }

  private allowed(tool: ToolId, model?: string | null) {
    return (!this.o.plan.codexOnly || tool === "codex") &&
      (this.billing(tool) !== "Metered API" || sharedLimits.allowMetered) &&
      !sharedLimits.limit(tool, model);
  }

  preview() {
    const solo = this.o.mode && (this.mode ?? chooseRunMode(this.o.plan, this.o.mode, this.workSignals())).mode === "solo";
    return this.o.plan.tasks.map(task => {
      const workers = this.candidates(task).filter(a => a.ready !== false);
      const worker = workers[0];
      const routes: string[] = [];
      // The same route as data, for the customer app's plan card: who checks the work, and the notes about review.
      const reviewers: { name: string; label: string; tool: ToolId; model: string | null }[] = [];
      const notes: string[] = [];
      const describe = (role: string, a: TeamAgent) => {
        const author = role === task.role || role.startsWith("Retry ");
        const usesPool = author ? !task.handoff?.tools?.length : !task.panel && !solo;
        const pool = usesPool && this.pooled(a) ? this.o.pool! : [a.tool];
        routes.push([role, a.name, "Prefers " + toolLabel(a) + " / " + (a.model || "default"),
          this.billing(a.tool), "Can run on " + pool.map(tool => TOOL_NAME[tool] ?? toolLabel(a)).join(", ")].join(" · "));
      };
      let problem = "";
      if (!worker) {
        const qualifiedAgents = qualified(this.members(), needsOf(task));
        const reasons = qualifiedAgents.map(a => {
          const limit = sharedLimits.limit(a.tool, a.model);
          const why = this.o.plan.codexOnly && a.tool !== "codex" ? "Codex only" :
            limit ? "Out of usage" + (limit.reset ? " until " + new Date(limit.reset * 1000).toLocaleString() : "") :
            this.billing(a.tool) === "Metered API" && !sharedLimits.allowMetered ? "Metered API is off" :
            a.switchedOff ? "every model of it is switched off in Settings, AI" : "not connected";
          return a.name + " (" + toolLabel(a) + ") · " + why;
        });
        problem = [task.title + " needs an available " + task.role + " with the required permissions.", ...reasons].join(" ");
      }
      else {
        describe(task.role, worker);
        for (const other of workers.slice(1)) describe("Retry " + task.role, other);
        const review = this.reviewersFor(task, worker, solo ? 1 : null);
        if (this.o.reviewByRisk && !task.open && !task.panel)
          notes.push(solo ? "One final review if the changes need it" : "Review depends on the files delivered");
        routes.push(...notes);
        for (const r of review.reviewers) {
          const label = review.kinds.get(r.id)?.map(k => k === "security-review" ? "Security review" : "Code review").join(", ") || r.role;
          describe(label, r);
          reviewers.push({ name: r.name, label, tool: r.tool, model: r.model ?? null });
          for (const alt of review.options.get(r.id) ?? []) if (alt.id !== r.id) describe("Alternate " + label, alt);
        }
        if (!review.reviewers.length && !task.review?.length) {
          notes.push("No independent reviewer · work will be unverified");
          routes.push(notes[notes.length - 1]!);
        }
        if (review.missing.length && (task.review?.length || this.members().some(a => a.id !== worker.id && capabilitiesOf(a).includes("review")))) problem = task.title + " needs an independent agent for " + review.missing.join(", ");
      }
      return { id: task.id, assigned: worker?.name, ...(worker ? { worker: { tool: worker.tool, model: worker.model ?? null } } : {}), reviewers, notes, routes, problem };
    });
  }

  canReplace(task: PlanTask, a: TeamAgent) {
    if (a.ready === false || !this.allowed(a.tool, a.model) || a.role === "Manager") return false;
    const cp = this.checkpoints.get(task.id);
    if (cp?.pendingReview) return a.id !== cp.agentId && (!this.o.playbook || !this.o.virtualResources || this.mayReadWorkspace(a)) && (task.handoff?.reviewSkills ?? []).every(id => this.liveSkills(a).some(skill => skill.id === id)) && cp.pendingReview.kinds.every(k => capabilitiesOf(a).includes(k));
    return a.role === task.role && this.matchesTaskCapabilities(task, a) && qualifies(a, needsOf(task)) && (!task.review?.length || !this.reviewersFor(task, a).missing.length);
  }

  replacements(task: PlanTask, agents: TeamAgent[]) {
    return withoutManager(agents).filter(a => this.canReplace(task,a) && !this.exhausted.has(a.tool))
      .map(a => ({ id: a.id, label: [a.name, a.role, toolLabel(a), a.model || "default", this.billing(a.tool)].join(" · ") }));
  }

  private approvedForRetry(task: PlanTask, agent: TeamAgent) {
    const cp = this.checkpoints.get(task.id);
    return !(cp?.pendingReview || cp?.step === "switching") || this.billing(agent.tool) !== "Metered API" ||
      this.selected.get(task.id) === agent.id;
  }

  private selected = new Map<string, string>();

  // The team as it is now, never with the Manager (phase 2) and never anyone else after a change (phase 3).
  private mayReadWorkspace(agent: TeamAgent): boolean {
    const current = this.team().find((member) => member.id === agent.id);
    return Boolean(current && permissionsOf(current).includes("read"));
  }

  // Everyone in the tree now (the person may add or remove agents during a run), allowed or not.
  private members(): TeamAgent[] {
    return withoutManager(this.o.agentsNow?.() ?? this.o.agents);
  }

  private team(): TeamAgent[] {
    return withoutManager(this.o.agentsNow?.() ?? this.o.agents).filter(a => this.allowed(a.tool, a.model) || this.poolCovers(a));
  }

  // An agent in the AI pool whose own AI is out of usage (or Codex only does not rule it out) still works: seat() puts
  // it on another AI in the pool. Without this, the only Tester on Codex stopped the run while Claude had usage left.
  private poolCovers(a: TeamAgent): boolean {
    return !this.o.plan.codexOnly && this.pooled(a) && sharedLimits.limit(a.tool, a.model) !== null && this.poolLeft();
  }

  // Who may do a task, in the order they are chosen (assignment.ts): qualified by capability and permission, the
  // agent the person or the Manager named first, the usage-spread rule kept (balanceWorkers).
  private roleIndex(): RoleIndex<TeamAgent> {
    return new RoleIndex(this.team(), {
      projectId: this.o.projectId ?? null,
      assignment: (id) => this.locks.owner(id)?.replace(/:review$/, "") ?? null,
      unavailable: (agent) => this.exhausted.has(agent.tool as ToolId) ||
        (agent.ready === false && this.team().some((member) => member.id === agent.id && member.backupMode === "auto")),
    });
  }

  private candidates(task: PlanTask): TeamAgent[] {
    const list = this.roleIndex().candidates(task, needsOf(task), (agent) => this.approvedForRetry(task,agent) && this.matchesTaskCapabilities(task, agent));
    const named = task.agentId ? list.find((a) => a.id === task.agentId) : task.agent ? list.find((a) => a.name.toLowerCase() === task.agent!.toLowerCase()) : undefined;
    const ordered = named ? [named, ...list.filter((a) => a !== named)] : list;
    const balanced = balanceWorkers(ordered, this.o.usageLeft?.() ?? {});
    if (balanced.note) this.notices.push(`Task ${task.id}: ${balanced.note}`);
    return [...balanced.workers.filter((a) => !this.unreliable(a.tool)), ...balanced.workers.filter((a) => this.unreliable(a.tool))];
  }

  // Who can take a task after a technical failure: the same agent on another AI in the pool (none of the failed ones), or
  // another agent who may do the task on an AI that has not failed it. Never when the person chose the agent on Retry.
  private standIn(task: PlanTask, agent: TeamAgent, workers: TeamAgent[], failed: Set<string>, chosen: boolean): { agent: TeamAgent | null } | null {
    const usable = (tool: string) => this.allowed(tool as ToolId) && this.billsNothingNew(agent.tool, tool as ToolId) && !this.exhausted.has(tool as ToolId) && !this.out.has(tool) && !failed.has(tool);
    if (!task.handoff?.tools?.length && this.pooled(agent) && this.selected.get(task.id) !== agent.id && (this.o.pool ?? []).some(usable)) return { agent: null };
    if (chosen) return null;
    const now = this.team();
    const able = workers.filter((w) => w.id !== agent.id && usable(w.tool) && now.some((m) => m.id === w.id && m.ready !== false && qualifies(m, needsOf(task))));
    // A free agent first: a busy one makes the task wait while another that could do it stands still.
    const other = able.find((w) => !this.locks.busy(w.id)) ?? able[0];
    return other ? { agent: other } : null;
  }

  private unreliable(tool: string): boolean {
    return !isConnectionId(tool) && (this.toolFailures.get(tool) ?? 0) >= UNRELIABLE_AFTER;
  }

  // A provider error or crash of an AI tool (not a sign-in, usage limit or "too many at once"): counted, and after the
  // second one in the run the AI is tried last, and taken out of the AI pool while others are left in it.
  private noteToolFailure(error: unknown, worker: TeamAgent): void {
    if (!(error instanceof ProviderFailure) || isConnectionId(worker.tool) || !TECHNICAL_FAILURES.has(error.reason) || CONCURRENCY_ERROR.test(error.message)) return;
    // A slow AI is not an unreliable one (PR 712 review): the task still moves on, the AI stays in the pool.
    if (error.slow) return;
    const count = (this.toolFailures.get(worker.tool) ?? 0) + 1;
    this.toolFailures.set(worker.tool, count);
    if (count !== UNRELIABLE_AFTER) return;
    const pooled = this.pooled(worker);
    if (pooled) this.out.add(worker.tool);
    if (pooled && !this.poolLeft()) this.out.delete(worker.tool);
    this.notices.push(`${toolLabel(worker)} failed ${count} times in this run, so Orqestra gives its tasks to the other AIs first.`);
  }

  // Assignment, checked when a task may start (also after it waited in the queue): a free qualified agent; or the
  // queue, when every qualified agent that can work is busy; or the person's decision, when no agent qualifies or
  // none of them can work. The agent the person chose on Retry, or a named agent, is waited for when busy.
  private assign(task: PlanTask): { agent: TeamAgent; workers: TeamAgent[] } | { queued: string } | { missing: string; unavailable: boolean } {
    // A delivered task needs only a reviewer. The original author is attribution
    // for the handoff, and need not have remaining usage to read the saved work.
    const delivery = this.checkpoints.get(task.id);
    if (delivery?.pendingReview) {
      const author = this.o.agents.find(a => a.id === delivery.agentId);
      if (author) return { agent: author, workers: [author] };
    }
    const workers = this.candidates(task);
    if (!workers.length) return { missing: missingText(this.team(), needsOf(task)) ||
      "No qualified agent has the skills or tools required by this task.", unavailable: false };
    // With an AI out of usage, work does not move to a metered API by itself (unless the task is that agent's). An agent in the
    // AI pool whose own AI is out of usage still works, on another AI in the pool (integration: both conditions kept).
    const named = (a: TeamAgent) => a.id === task.agentId || a.name.toLowerCase() === task.agent?.toLowerCase() || a.id === this.pin.get(task.id) || a.id === this.selected.get(task.id);
    const able = workers.filter((a) => a.ready !== false && (!this.exhausted.has(a.tool) || (this.pooled(a) && this.poolLeft())) && (named(a) || !this.paidStandIn(a, needsOf(task))));
    if (!able.length) return { missing: `${workers.map((a) => a.name).join(", ")} can do this work but cannot work now (signed out, or out of usage). Sign one in, wait for its limit to reset, or add an agent.`, unavailable: true };
    // Step 4, solo mode: the one builder takes every task it qualifies for. With a lead and specialists (work-mode.ts), the
    // lead builder takes the skeleton and the closing tasks; the specialist tasks go to the team as usual.
    const leadTask = this.isLeadTask(task);
    if (leadTask && !this.pin.has(task.id)) {
      const solo = this.soloAgent ? able.find((a) => a.id === this.soloAgent) : undefined;
      if (solo) {
        if (!this.locks.claim(solo.id, task.id)) return { queued: `Queued: waiting for ${solo.name}, the run's one builder.` };
        this.holder.set(task.id, solo.id);
        this.holderOf.set(task.id, solo.id);
        return { agent: solo, workers: [solo, ...workers.filter((a) => a !== solo)] };
      }
    }
    const pinned = this.pin.get(task.id);
    const wanted = pinned ? able.find((a) => a.id === pinned) : task.agentId || task.agent ? able[0] : undefined;
    const keep = wanted && (wanted.id === task.agentId || wanted.name.toLowerCase() === task.agent?.toLowerCase() || wanted.id === pinned);
    // The lead builder, chosen once: an agent that works with tools when there is one (tool mode).
    // A specialist area goes to another agent than the lead builder when one can take it, so the lead is free to integrate.
    const specialist = !leadTask && this.mode?.work === "lead_specialists" && this.soloAgent;
    const choices = keep ? [wanted!] : leadTask && !this.soloAgent && this.o.agentTools ? [...able.filter((a) => this.runsTools(a)), ...able.filter((a) => !this.runsTools(a))]
      : specialist ? [...able.filter((a) => a.id !== this.soloAgent), ...able.filter((a) => a.id === this.soloAgent)] : able;
    const free = choices.find((a) => this.locks.claim(a.id, task.id));
    if (!free) {
      const busy = choices.map((a) => `${a.name}${this.locks.owner(a.id) ? ` (on ${this.locks.owner(a.id)})` : ""}`).join(", ");
      return { queued: `Queued: waiting for ${busy} to be free.` };
    }
    this.holder.set(task.id, free.id);
    this.holderOf.set(task.id, free.id);
    if (leadTask && !this.soloAgent) this.soloAgent = free.id;
    return { agent: free, workers: [free, ...workers.filter((a) => a !== free)] };
  }

  // The tasks the run's lead builder does (soloAgent): every task in solo mode; with a lead and specialists (work-mode.ts),
  // the skeleton and the closing tasks the mode decision named.
  private isLeadTask(task: PlanTask): boolean {
    if (this.mode?.mode === "solo") return true;
    return !task.open && this.mode?.work === "lead_specialists" && Boolean(this.mode.lead?.includes(task.id));
  }

  private runsTools(agent: TeamAgent): boolean {
    return Boolean(adapterOf(this.o.adapters, agent.tool).runsTools);
  }

  // What the work mode is decided from (work-mode.ts): undefined with agent tools off, so the plan's shape decides as before.
  private workSignals(): { tools: boolean; toolAgents: number; need: ProjectNeed["need"]; maxParallel: number; requests: number } | undefined {
    if (!this.o.agentTools) return undefined;
    const toolAgents = this.team().filter((a) => a.ready !== false && this.runsTools(a)).length;
    return { tools: true, toolAgents, need: (this.o.projectNeed ?? projectNeed(this.o.plan)).need, maxParallel: this.limits.maxParallel, requests: Math.max(0, this.requests.most - this.calls) };
  }

  private release(task: PlanTask): void {
    const id = this.holder.get(task.id);
    if (id) this.locks.release(id, task.id);
    this.holder.delete(task.id);
  }

  // The agent for the next attempt: it holds that agent while it works. When the one it wants is busy it waits in
  // line, shown as queued, and starts once it gets it.
  private async hold(task: PlanTask, agent: TeamAgent, attempt: number): Promise<TeamAgent> {
    const current = this.holder.get(task.id);
    if (current === agent.id) return agent;
    if (!this.locks.claim(agent.id, task.id)) {
      // The agent this task had is let go before it waits: two tasks that swap agents at the same moment would
      // otherwise each hold what the other waits for, and the run would never end.
      if (current) { this.locks.release(current, task.id); this.holder.delete(task.id); }
      this.set(task, "queued", agent.id, attempt, `Queued: waiting for ${agent.name} to be free.`);
      await this.locks.acquire(agent.id, task.id);
      if (this.stopped) { this.locks.release(agent.id, task.id); throw new Stopped(); }
    } else if (current) this.locks.release(current, task.id);
    this.holder.set(task.id, agent.id);
    return agent;
  }

  private async runTask(task: PlanTask, assigned: { agent: TeamAgent; workers: TeamAgent[] }): Promise<void> {
    // One start per task at a time (phase 5): a second start of a task that is already running (a repeated event, two
    // assignments at once) is counted and dropped, never run.
    if (this.inTask.has(task.id)) { this.duplicateStarts += 1; return; }
    this.inTask.add(task.id);
    this.startsOf.set(task.id, (this.startsOf.get(task.id) ?? 0) + 1);
    try {
      await this.runTaskOnce(task, assigned);
    } finally {
      this.inTask.delete(task.id);
    }
  }

  // Tool mode: a task's copy of the project lives as long as this start of the task (all its attempts).
  private async runTaskOnce(task: PlanTask, assigned: { agent: TeamAgent; workers: TeamAgent[] }): Promise<void> {
    try {
      await this.runTaskSteps(task, assigned);
    } finally {
      this.taskCopies.get(task.id)?.remove();
      this.taskCopies.delete(task.id);
    }
  }

  // Tool mode (tool-workspace.ts): the copy this agent works in for this task, brought up to date with the project, or
  // null when the agent answers in text (tool mode off, an AI without tools, a project too large to copy). In solo mode
  // the lead builder keeps one copy for the whole run; in a team each task has its own.
  private toolCopyFor(task: PlanTask, agent: TeamAgent): { copy: ToolCopy; lead: boolean } | null {
    if (!this.o.agentTools || !adapterOf(this.o.adapters, agent.tool).runsTools) return null;
    // The lead builder's tasks (work-mode.ts: every task in lead mode; the skeleton and the closing tasks with specialists)
    // run in its one copy, with its conversation continued. A specialist's copy is made from the project as it is when
    // its task starts, so it builds on the lead's skeleton; the lead's copy is brought up to date with the merged
    // specialist deliveries (sync) before its closing task.
    const lead = this.isLeadTask(task) && agent.id === this.soloAgent;
    if (lead) this.widenLeadTask(task);
    let copy = lead ? this.leadCopy : this.taskCopies.get(task.id);
    try {
      if (copy) copy.sync(this.o.workspace);
      else {
        const allowed = lead ? this.o.plan.tasks.flatMap((t) => [...t.deliverables, ...(t.extra ?? [])]) : [...task.deliverables, ...(task.extra ?? [])];
        copy = ToolCopy.create(this.o.workspace, { ...(this.o.toolCopies ? { root: this.o.toolCopies } : {}), label: copyLabel(lead ? "lead" : `task-${task.id}`), allowed });
        if (lead) this.leadCopy = copy;
        else this.taskCopies.set(task.id, copy);
      }
    } catch (error) {
      // Too large, or the copy could not be made (disk, permissions): this attempt runs as before, in text.
      this.notices.push(`${task.title}: ${error instanceof CopyTooLarge ? error.message : `A copy of the project for ${agent.name}'s tools could not be made (${(error as Error).message}).`} ${agent.name} answered in text instead.`);
      return null;
    }
    // What the agent is shown is the project as it is now (the copy was just brought up to date), so a file another task
    // writes meanwhile is merged or asked about exactly as for a text answer.
    const paths = task.open ? listFiles(this.o.workspace) : [...task.deliverables, ...(task.extra ?? [])];
    this.bases.show(task.id, paths);
    for (const p of paths) this.bases.setBuilt(task.id, p, undefined);
    return { copy, lead };
  }

  // Whole-product responsibility: a lead task may also change what the tasks before it wrote (the lead's own earlier tasks,
  // or the specialists' areas it integrates), as researched files are (task.extra): it delivers only those it changes.
  private widenLeadTask(task: PlanTask): void {
    const own = new Set(writeSet(task));
    const earlier = ancestors(this.o.plan, task).filter((t) => ["done", "unverified", "reviewing"].includes(this.status.get(t.id) ?? ""))
      .flatMap((t) => [...(this.outputs.get(t.id)?.files ?? t.deliverables), ...(t.extra ?? [])]).filter((p) => !own.has(p.toLowerCase()) && safeRelativePath(p) === p);
    const there = fileVersions(this.o.workspace, [...new Set(earlier)]);
    const added = [...new Set(earlier)].filter((p) => there.get(p.toLowerCase()));
    if (added.length) task.extra = [...(task.extra ?? []), ...added];
  }

  // Tool mode: a reviewer's own copy of the project with the delivery applied. It may run the tests, build and start the
  // product there; whatever it changes is thrown away with the copy.
  private reviewCopyFor(task: PlanTask, reviewer: TeamAgent): ToolCopy | null {
    if (!this.o.agentTools || !adapterOf(this.o.adapters, reviewer.tool).runsTools) return null;
    try {
      return ToolCopy.create(this.o.workspace, { ...(this.o.toolCopies ? { root: this.o.toolCopies } : {}), label: copyLabel(`review-${task.id}`), allowed: [...task.deliverables, ...(task.extra ?? [])] });
    } catch {
      // Too large, or the copy could not be made: the reviewer reviews from the message, as before.
      return null;
    }
  }

  private async runTaskSteps(task: PlanTask, assigned: { agent: TeamAgent; workers: TeamAgent[] }): Promise<void> {
    const { plan, workspace } = this.o;
    const agents = this.team();
    const workers = assigned.workers;
    this.workingOn.set(task.id, assigned.agent.id);
    // A direct request (no plan, no handoff) may touch any file, so its agent reads the project (up to the limit).
    let existing = task.open ? listFiles(workspace) : [];
    // Gemini, Copilot and Kimi take the prompt on the command line, which holds less: an agent that may do this task on
    // one of them gets less of the project in its first prompt (the rest when it asks, like any agent).
    const tries = task.panel ? Math.max(this.limits.maxAttempts, PANEL_ROUNDS) : this.limits.maxAttempts;
    const budget = contextBudget([...workers.slice(0, tries), ...(this.pooled(workers[0]) ? (this.o.pool ?? []).map((tool) => ({ tool })) : [])], this.limits.contextChars);
    let openContext = task.open ? readFiles(workspace, existing, budget) : [];
    if (task.open) this.bases.show(task.id, existing);
    const handoffBudget = budget;
    // The handoff, with its references resolved now that the tasks before it have finished. A
    // reference that cannot be resolved stops the task here: no agent is asked without it.
    // A discovery task may get files from the code graph as references first (no model call).
    await this.useGraph(task, workers[0]);
    let resolved = resolveHandoff(plan, task, workspace, this.outputs, budget, this.o.virtualResources, this.mayReadWorkspace(assigned.agent), this.libraryReader(assigned.agent));
    this.addGraphSource(task, resolved);
    this.addResearchedFiles(task, resolved);
    this.addCommunication(task, resolved);
    // Phase 7: the files this task asked for in an earlier start (a retry, a resume after an answer, a redo), reused
    // while they are unchanged and the agent's access is the same; and the versions of what it builds on.
    this.reuseContext(task, assigned.agent, resolved);
    this.noteReads(task, resolved);
    // The versions the agent is about to be shown, taken before anything is awaited.
    this.showTargets(task, resolved);
    this.pictures.set(task.id, (resolved.pictures ?? []).slice(0, MAX_TASK_PICTURES));
    if (resolved.problems.length) {
      this.set(task, "blocked", null, 0, `Missing context: ${resolved.problems.join(" ")}`, { kind: "needs_context", title: "This task is missing context it needs before an agent can start.", detail: resolved.problems.join(" "), needs: resolved.problems, role: task.role });
      return;
    }
    // Phase 5: the files this task writes must be confirmed for this run (the team's reservation and the task's shared
    // claim) before an agent is asked, so no request is spent on work that could not be written. The same check runs
    // again right before writing. Solo projects have no guard.
    const writes = task.open ? [] : [...task.deliverables, ...(task.extra ?? [])];
    if (this.o.writeGuard && writes.length) {
      try {
        await this.o.writeGuard.authorize(writes, task.id);
      } catch (error) {
        if (error instanceof Stopped) throw error;
        const conflicts = ((error as { conflicts?: ReservationConflict[] }).conflicts ?? []);
        this.notices.push(`${task.title}: ${(error as Error).message}`);
        this.set(task, "blocked", null, 0, (error as Error).message, {
          kind: "reservation", title: conflicts.length ? `${conflicts.map((c) => c.name).join(", ")} reserved files this task writes, so it did not start.` : "Your team's reservation for these files could not be confirmed, so the task did not start.",
          detail: (error as Error).message, conflicts,
        });
        return;
      }
      if (this.stopped) throw new Stopped();
    }
    // Context requests (Stage 2): answered once each, in a bounded number of rounds.
    const asked = new Set<string>();
    let rounds = 0;
    // A retry of this task starts from the last findings and the last submitted files.
    const delivery = this.checkpoints.get(task.id);
    const pending = delivery?.pendingReview;
    if (pending && delivery) {
      const worker = this.o.agents.find(a => a.id === delivery.agentId);
      const brief = this.outputs.get(task.id)?.brief;
      const versions = fileVersions(workspace, delivery.files);
      if (!worker || !brief || pending.versions.some(([file, version]) => versions.get(file) !== version)) {
        this.checkpoint(task, {pendingReview: null});
        this.set(task, "blocked", null, 0, "The delivery changed. Retry to rebuild it.", {kind:"unknown", title:"The delivery changed. Retry to rebuild it.", detail:"The saved review no longer matches the files or author."});
        return;
      }
      const selected = this.selected.get(task.id);
      const reviewers = this.reviewersFor(task, worker);
      if (selected) {
        const replacement = this.team().find(a => a.id === selected);
        if (!replacement || !this.canReplace(task, replacement)) throw new Error("That reviewer is unavailable.");
        reviewers.reviewers = [replacement, ...reviewers.reviewers.filter(r => r.id !== selected &&
          !(reviewers.kinds.get(r.id) ?? []).every(k => pending.kinds.includes(k)))];
        reviewers.kinds.set(selected, pending.kinds);
        reviewers.options.set(selected, [replacement]);
        reviewers.missing = reviewers.missing.filter(label => !pending.kinds.includes(label === "security review" ? "security-review" : "review"));
      }
      if (!reviewers.reviewers.length || reviewers.missing.length) {
        this.set(task, "blocked", null, 0, "Review paused", {kind:"usage_limit", title:"An independent reviewer with available usage is needed.", detail:"Review paused.", suggestions:this.replacements(task, this.team())});
        return;
      }
      this.release(task);
      const changes = readFiles(workspace, delivery.files, Number.MAX_SAFE_INTEGER).map(f => ({...f, diff:null, isNew:false}));
      const rejected = await this.reviewDelivery(task, worker, delivery.attempt, resolved, changes, pending.checks, brief, reviewers, "");
      if (!rejected) return;
      this.carry.set(task.id, {problems: rejected.problems, files: changes});
      if (!this.team().some(a => a.id === worker.id && a.ready !== false && qualifies(a, needsOf(task)))) {
        this.set(task, "blocked", worker.id, delivery.attempt, "The review needs changes.", rejected.lastReason ??
          {kind:"unknown", title:"The review needs a response.", detail:rejected.problems.join(" ")});
        return;
      }
    }
    const carried = this.carry.get(task.id);
    this.carry.delete(task.id);
    let problems: string[] = carried?.problems ?? [];
    // The latest submitted version: a retry fixes it instead of starting over (Stage 3).
    let current: { path: string; content: string }[] = carried?.files ?? [];
    // A kept file that is exactly what the project holds now is built on it.
    for (const f of current) {
      const now = baseOf(workspace, f.path);
      if (now.content === f.content) this.bases.setBuilt(task.id, f.path, now);
    }
    // Files an earlier answer delivered whole and correct while others were missing (an answer cut off at the model's
    // output limit, seen with three web files in the Commercial padel test): kept, so the retry only adds what is missing.
    const partial = this.unwritten.get(task.id) ?? new Map<string, { path: string; content: string }>();
    this.unwritten.set(task.id, partial);
    // Why the last attempt did not pass, for the card if this task fails.
    let lastReason: TaskReason | null = null;
    const stuck = new Set<string>();
    // The AIs that failed this task for a technical reason: the next attempts go to others while any can take it.
    const failedTools = new Set<string>();
    let technical = 0;
    const started = this.checkpoints.get(task.id);
    if (!started) this.checkpoint(task, { step: "started", pending: [task.open ? "Answer the request or change the files it needs" : `Deliver ${task.deliverables.join(", ")}`, task.quick ? "Pass the app's checks" : "Pass review"] });
    // The agent that continues this task: a backup after a usage limit, or the one the user chose on Retry.
    const chosen = this.pin.get(task.id);
    this.pin.delete(task.id);
    let pinned: TeamAgent | null = chosen ? agents.find((a) => a.id === chosen && a.role === task.role) ?? null : null;
    // Kept apart: the review step below has its own "chosen" (the reviewers).
    const continuedBy = Boolean(chosen);
    // A task continued from a checkpoint (after a switch or a restart) gets it with its handoff.
    let resumeNote: string | null = this.resumed.has(task.id) || pinned ? checkpointPrompt(this.checkpoints.get(task.id)!) : null;
    this.resumed.delete(task.id);
    // Unfinished work of the project's previous run on the same files (the Manager's next round): built on, not redone.
    const earlierNote = this.earlierNoteFor(task);
    // Why the task changes hands at the next attempt, when the runner knows (see the takeover note below).
    let handoverWhy: string | null = null;
    // Agents this task already went to after a usage limit, so it never switches back and forth.
    const tried = new Set<string>();
    const primary = workers[0]!;
    // A retry escalates among the agents that would not start billing the person did not ask for (billsNothingNew).
    const rotation = workers.filter((w) => this.billsNothingNew(primary.tool, w.tool));
    const maxAttempts = task.panel ? Math.max(this.limits.maxAttempts, PANEL_ROUNDS) : this.limits.maxAttempts;
    // The AI of the last attempt: a retry goes to another AI when the pool has one, for a fresh look.
    let lastTool: string | null = null;
    let lastWorker: TeamAgent | null = null;
    let rebasedNote: string | null;
    let concurrencyRetries = 0;
    let continuations = 0;
    // Answers that changed nothing (every file exactly as it was), caught before any review.
    let unchanged = 0;
    // Times a file changed under the agent and only the places concerned were asked again, without using an attempt.
    let conflictRounds = 0;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      rebasedNote = null;
      // A retry goes to the next agent with the same role, if there is one (escalation by priority).
      // A retry goes to the next qualified agent when it is free (escalation by priority); otherwise the same agent
      // continues. The agent is held while it works, so no other task uses it at the same time (phase 3).
      const rotated = pinned ?? rotation[(attempt - 1) % rotation.length]!;
      let next = pinned || attempt === 1 || !this.locks.busy(rotated.id) || this.locks.holds(rotated.id, task.id) ? rotated : agents.find((a) => a.id === (this.holder.get(task.id) ?? primary.id)) ?? primary;
      // Before every attempt (phase 5): the run still works, the budget covers a request, and the agent is still in the
      // team as it is now with the capability and permission the task needs. One that lost them is replaced by another
      // qualified agent; with none, only this task (and the ones waiting for it) is blocked.
      if (attempt > 1 || pinned) {
        const now = this.team();
        const fit = (a: TeamAgent) => { const cur = now.find((x) => x.id === a.id); return cur && cur.ready !== false && qualifies(cur, needsOf(task)) && this.matchesTaskCapabilities(task, cur) ? cur : null; };
        const replacement = fit(next) ?? rotation.map(fit).find((a): a is TeamAgent => Boolean(a)) ?? null;
        if (replacement && replacement.id !== next.id) handoverWhy ??= `${next.name} can no longer do this task in the team as it is now`;
        const check = mayAttempt({ attempt, maxAttempts, callsLeft: this.outOfBudget() ? 0 : this.requests.left(this.committed), stopped: this.stopped, qualified: Boolean(replacement) });
        if (!check.ok && check.why === "stopped") throw new Stopped();
        if (!check.ok && check.why === "budget") throw new Error(this.budgetMessage());
        if (!check.ok && check.why === "permission") {
          const missing = missingText(now, needsOf(task)) || "A required skill or tool is unavailable to the qualified agents.";
          this.carry.set(task.id, { problems, files: current });
          this.set(task, "blocked", null, attempt, missing, { kind: "agent_missing", title: `No agent in the team may do this task now. ${missing}`, detail: missing, role: task.role });
          return;
        }
        next = replacement!;
      }
      const held = await this.hold(task, next, attempt);
      const worker: TeamAgent = task.handoff?.tools?.length ? held : this.seat(held, [...new Set([...(attempt > 1 && lastTool ? [lastTool] : []), ...failedTools])], task, attempt);
      // Another agent or AI takes the task over (a backup, another AI in the pool, a stand-in after a failure, a retry or a
      // resume on another agent): it gets the checkpoint, so it continues from what was done, decided and found instead
      // of starting cold. A switch the checkpoint recorded (onUsageLimit) keeps the note that names it.
      const taken = this.checkpoints.get(task.id);
      const prior = lastWorker ? { id: lastWorker.id, name: lastWorker.name, tool: lastWorker.tool as string, model: lastWorker.model ?? null } : taken?.agentId ? { id: taken.agentId, name: taken.agentName ?? "The earlier agent", tool: null, model: null } : null;
      if (prior && hasProgress(taken) && (prior.id !== worker.id || (prior.tool !== null && (prior.tool !== worker.tool || prior.model !== (worker.model ?? null))))) {
        const recorded = taken.switches.at(-1);
        const same = prior.id === worker.id;
        const label = (name: string, tool: string | null) => (same && tool ? `${name} on ${toolLabel({ tool })}` : name);
        resumeNote = recorded && recorded.fromId === prior.id && recorded.toId === worker.id && !handoverWhy ? checkpointPrompt(taken)
          : checkpointPrompt(taken, { from: label(prior.name, prior.tool), to: label(worker.name, worker.tool), reason: handoverWhy ?? (lastWorker && problems[0] ? firstLine(problems[0]) : null) });
      }
      handoverWhy = null;
      lastTool = worker.tool;
      lastWorker = worker;
      this.toolNow.set(task.id, worker.tool);
      this.workingOn.set(task.id, worker.id);
      tried.add(worker.id);
      // Its tool's usage limit was already reported in this run: switch without spending a request.
      if (this.exhausted.has(worker.tool)) {
        const next = this.onUsageLimit(task, primary, worker, tried, problems, current, attempt, this.exhausted.get(worker.tool) ?? null, `${toolLabel(worker)} reached its usage limit earlier in this run`);
        if (!next) return;
        pinned = next.agent;
        resumeNote = next.note;
        attempt -= 1;
        continue;
      }
      // A file this task builds on changed since it was last read: the handoff is read again before asking.
      if (this.readsChanged(task)) {
        resolved = this.readAgain(task, worker, handoffBudget);
        asked.clear();
        rounds = 0;
      }
      this.attemptsStarted += 1;
      this.set(task, "working", worker.id, attempt, problems.length ? `Fixing: ${problems[0]}` : undefined);
      let text: string;
      // Tool mode: this attempt runs in the agent's own copy of the project, with tools.
      const tool = this.toolCopyFor(task, worker);
      try {
        if (attempt > 1) this.ledger.retries += 1;
        // Phase 6: only what this mission needs beyond its handoff (nothing for a plain mission; see missionHeader).
        const extra = [missionHeader(missionOf(plan, task, this.o.runId ?? "run"), resolved.earlier.length > 0 || resolved.provided.length > 0), followUpFormat(task, plan, this.team()), shareFormat(plan, task), this.checksHint(), this.webHint()].filter(Boolean).join("\n");
        const workSkills = this.skills(task, worker, "work");
        const resume = [resumeNote, earlierNote].filter(Boolean).join("\n\n") || null;
        const sent = problems.length || resume ? current : [];
        const workerContext = this.indexHandoff(worker, resolved, workSkills);
        const indexed = [this.resourceHint(task, worker, workerContext),
          this.capabilityHint(task, worker, workSkills.length > 0),
        ].filter(Boolean).join("\n");
        const workParts = workerPromptParts(plan, task, worker, { ...workerContext, shared: this.sharedDocs() }, problems, sent, { context: openContext, files: existing }, workSkills);
        const base = withComputer(workParts.text, this.o.computer?.describe(worker.agentKey));
        const prompt = extra ? `${base}\n\n${extra}` : base;
        const full = resume ? `${prompt}\n\n${resume}` : prompt;
        const fixed = workParts.stable ? workParts.stable.length + 2 : 0;
        if ((resolved.virtualReads || resolved.attachments.some((a) => a.version)) && !this.mayReadWorkspace(worker)) {
          throw new Error("The agent no longer has read permission for the workspace files.");
        }
        if (tool) {
          // No answer format for files and no context requests: the agent reads and changes its copy itself.
          const parts = toolWorkerPromptParts(plan, task, worker, { ...workerContext, shared: this.sharedDocs() }, problems, workSkills, (p) => tool.copy.has(p), task.open ? existing : [], tool.lead ? "lead" : this.mode?.work === "lead_specialists" && !this.isLeadTask(task) ? "specialist" : undefined);
          const toolExtra = [missionHeader(missionOf(plan, task, this.o.runId ?? "run"), resolved.earlier.length > 0 || resolved.provided.length > 0), followUpFormat(task, plan, this.team()), shareFormat(plan, task)].filter(Boolean).join("\n");
          const toolText = [parts.text, toolExtra, resume].filter(Boolean).join("\n\n");
          text = await this.ask(worker, { stable: parts.stable, text: toolText }, { taskId: task.id, kind: "worker", attempt, model: task.model, effort: task.effort, sections: { tools: parts.stable.length + 2 + toolText.length }, tools: { folder: tool.copy.dir, session: tool.lead } });
        } else text = await this.ask(worker, { stable: workParts.stable, text: indexed ? `${full}\n\n${indexed}` : full }, { taskId: task.id, kind: "worker", attempt, model: task.model, effort: task.effort, sections: workSections(fixed + full.length + (indexed ? indexed.length + 2 : 0), plan, task, workerContext, { skills: workSkills, problems, current: sent, open: openContext, resume, extra }) });
      } catch (error) {
        if (error instanceof Stopped) throw error;
        this.noteToolFailure(error, worker);
        // Phase 7: the provider refused the request for having too many at once. One fewer at once with that provider
        // for the rest of the run, and the same attempt again (twice at most per task); not a failed attempt.
        if (error instanceof ProviderFailure && error.reason === "provider_error" && CONCURRENCY_ERROR.test(error.message) && concurrencyRetries < 2) {
          concurrencyRetries += 1;
          const n = this.gate.lower(worker.tool);
          this.notices.push(`${toolLabel(worker)} refused a request for having too many at once; this run now sends it at most ${n} at a time.`);
          attempt -= 1;
          continue;
        }
        // What the failure may lead to is decided in code (orchestration.ts failureAction).
        const action = failureAction(error instanceof ProviderFailure ? error : { message: (error as Error).message }, this.stopped);
        if (action === "stop") throw error;
        // The provider's usage limit: a configured backup continues from the checkpoint. Whatever the
        // agent wrote before it stopped is unfinished and is not used.
        if (error instanceof ProviderFailure && action === "switch") {
          if (!error.limitModel) this.exhausted.set(error.provider, error.resetsAt);
          // With the AI pool, another free AI continues the task at once (not a failed attempt).
          if (!error.limitModel && this.pooled(worker) && this.poolLeft()) {
            this.notices.push(`${toolLabel(worker)} reached its usage limit during ${task.title}; another AI in the pool continued.`);
            handoverWhy = `${toolLabel(worker)} reached its usage limit`;
            attempt -= 1;
            continue;
          }
          const next = this.onUsageLimit(task, primary, worker, tried, problems, current, attempt, error.resetsAt, `${toolLabel(worker)} reached its usage limit`, error);
          if (!next) return;
          pinned = next.agent;
          resumeNote = next.note;
          attempt -= 1;
          continue;
        }
        // A technical failure is not a failed attempt when another AI can take the task (Gemini, 27 December): the next try
        // goes to another AI in the pool, or to another agent who may do the task, and nothing of the failure is sent on.
        if (error instanceof ProviderFailure && action === "retry" && this.o.replaceAgents !== false && TECHNICAL_FAILURES.has(error.reason) && technical < MAX_TECHNICAL_SWITCHES) {
          failedTools.add(worker.tool);
          const other = this.standIn(task, held, workers, failedTools, continuedBy);
          if (other) {
            technical += 1;
            lastReason = providerReason(error);
            this.notices.push(`${toolLabel(worker)} could not answer for ${worker.name} on ${task.title}; ${other.agent ? other.agent.name : "another AI"} continued.`);
            handoverWhy = lastReason.title.replace(/[.\s]+$/, "");
            if (other.agent) this.replaced(task, worker, other.agent, error.message);
            if (other.agent) pinned = other.agent;
            attempt -= 1;
            continue;
          }
        }
        problems = [(error as Error).message];
        lastReason = error instanceof ProviderFailure ? providerReason(error) : { kind: "unknown", title: `${worker.name} did not answer.`, detail: (error as Error).message, agentId: worker.id, agentName: worker.name };
        // Signed out or out of usage: asking the same tool again cannot help.
        if (action === "next-agent" && isStuck(error)) {
          // With the AI pool: this AI sits out the rest of the run and another one takes the task (not a failed attempt).
          if (this.pooled(worker)) {
            this.out.add(worker.tool);
            if (this.poolLeft()) {
              this.notices.push(`${toolLabel(worker)} could not work (${lastReason.title.replace(/[.\s]+$/, "")}); the other AIs in the pool continued.`);
              handoverWhy = lastReason.title.replace(/[.\s]+$/, "");
              attempt -= 1;
              continue;
            }
          }
          stuck.add(worker.id);
          if (workers.every((w) => stuck.has(w.id))) {
            this.carry.set(task.id, { problems: [], files: current });
            this.set(task, "failed", worker.id, attempt, lastReason.title, lastReason);
            return;
          }
        }
        continue;
      }
      const needs = tool ? [] : parseNeeds(text);
      if (needs.length) {
        this.finishWorkerRouting(task.id, attempt, null);
        rounds += 1;
        const blocker = await this.answerNeeds(task, worker, needs, asked, resolved, rounds);
        if (blocker === WAIT_FOR_OWNER) {
          // Not a failed attempt: the task waits for the task that writes what it asked for, then starts again.
          this.set(task, "waiting", null, attempt - 1, this.waitNote.get(task.id));
          return;
        }
        if (blocker === NEEDS_ACCESS) {
          const title = `${worker.name} may not read your project folder.`;
          const what = "Allow it in Computer access (Read for this agent, or Every agent may read for the folder), then press Retry.";
          this.set(task, "blocked", worker.id, attempt, `${title} ${what}`, { kind: "access", title, detail: `${what} Asked for: ${needs.map((n) => n.ref).join("; ")}`, needs: [what], agentId: worker.id, agentName: worker.name, role: task.role });
          return;
        }
        if (blocker === USER_INPUT) {
          // Phase 6: a question for the person, shown in the Manager chat without a model call. Only this task (and the
          // ones waiting for it) waits; its answer reaches it by code.
          const qs = this.pendingAsks.get(task.id) ?? [];
          this.pendingAsks.delete(task.id);
          this.set(task, "blocked", worker.id, attempt, `Waiting for your answer: ${qs.map((q) => q.question).join(" ")}`, { kind: "user_input", title: `${worker.name} asks you: ${qs.map((q) => q.question).join(" ")}`, detail: qs.map((q) => `${q.question}${q.why ? ` (${q.why})` : ""}`).join(" "), needs: qs.map((q) => q.question), agentId: worker.id, agentName: worker.name, role: task.role });
          return;
        }
        if (blocker) {
          const asks = blocker.replace(/^Needs the Manager or you: /, "");
          this.set(task, "blocked", worker.id, attempt, blocker, { kind: "needs_context", title: `${worker.name} needs something from the Manager or you before it can continue.`, detail: blocker, needs: [asks], agentId: worker.id, agentName: worker.name, role: task.role });
          return;
        }
        // Asking for context is not a failed attempt.
        attempt -= 1;
        problems = [];
        continue;
      }
      // Tool mode: the delivery is what the agent changed in its copy, read as whole files; changes outside the task's
      // files (and deletions, and files that are not text) are not applied and are put back in the copy.
      let answer: ReturnType<typeof parseFiles>;
      if (tool) {
        // Dependencies an agent added (package.json, the lockfile) are merged in; the lead builder may add new files that
        // no other task delivers (tool-workspace.ts toolDelivery). Both are then this task's to write, as task.extra.
        const taken = new Set(plan.tasks.filter((t) => t.id !== task.id).flatMap((t) => writeSet(t)));
        const delivery = toolDelivery(task, tool.copy, tool.copy.changes(), { workspace, dependencies: true, ...(tool.lead ? { create: { taken } } : {}) });
        if (delivery.added.length) {
          task.extra = [...(task.extra ?? []), ...delivery.added.filter((p) => !writeSet(task).includes(p.toLowerCase()))];
          this.bases.show(task.id, delivery.added);
          this.notices.push(`${task.title}: also delivers ${delivery.added.join(", ")} (${delivery.added.some((p) => /package\.json$|lock/i.test(p)) ? "dependencies it added, merged with the project's" : "new files by the lead builder"}).`);
        }
        for (const note of delivery.notes) this.notices.push(`${task.title}: merged dependencies, ${note}.`);
        const refused = refusedText(delivery.refused);
        if (refused) {
          tool.copy.revert(workspace, delivery.refused.map((r) => r.path));
          this.notices.push(`${task.title}: ${refused}`);
        }
        // The copy holds the agent's unwritten work from an earlier attempt, so nothing is kept apart from it.
        partial.clear();
        answer = { summary: [toolSummary(text), refused, delivery.notes.length ? `Dependencies merged with the project's, keeping its values where they differ: ${delivery.notes.join(" ")}` : null].filter(Boolean).join("\n\n"), files: delivery.files, edits: [] };
      } else answer = parseFiles(text);
      const { summary, files: whole, edits } = answer;
      // Edit blocks apply, in code, to the last submitted version of a file, else the project file (edits.ts).
      const allowed = task.open ? [] : [...task.deliverables, ...(task.extra ?? [])];
      // Edit blocks applied to the project file (not to a kept proposal): what they were applied to.
      const onDisk = new Map<string, { base: Base; body: string }>();
      const patched = applyAnswerEdits(edits, (p) => {
        const key = p.replace(/\\/g, "/").toLowerCase();
        const mine = current.find((f) => f.path.toLowerCase() === key);
        if (mine) return mine.content;
        const name = task.open ? safeRelativePath(p) : allowed.find((d) => d.toLowerCase() === key);
        const content = name ? readFiles(workspace, [name], Number.MAX_SAFE_INTEGER)[0]?.content : undefined;
        if (name && content !== undefined) onDisk.set(name.toLowerCase(), { base: baseOf(workspace, name), body: edits.find((e) => e.path === p)!.body });
        return name ? content ?? this.libraryText(task, worker, name) : null;
      });
      const delivered = [...whole, ...patched.files];
      const files = [...delivered, ...[...partial.entries()].filter(([key]) => !delivered.some((f) => f.path.replace(/\\/g, "/").toLowerCase() === key)).map(([, f]) => f)];
      // What a proposed file is built on: the project file its edits were applied to, the kept proposal it changes,
      // or what the agent was shown.
      const origin = (name: string): Base | undefined => {
        const key = name.toLowerCase();
        return onDisk.get(key)?.base ?? (partial.has(key) || current.some((c) => c.path.toLowerCase() === key) ? this.bases.built(task.id, key) : undefined) ?? this.bases.shown(task.id, key);
      };
      // A direct request may only change files when its agent may (phase 3 permissions).
      if (task.open && files.length && !permissionsOf(worker).includes("write")) patched.problems.push(`${worker.name} may not change project files; answer in text, or give ${worker.name} the permission to change files.`);
      // Deterministic checks first (missing or extra files, empty files, broken JSON or JavaScript):
      // a reviewer is only asked about output that passes them.
      const delivery = [...patched.problems, ...deliveryProblems(task, files)];
      // A direct request answered without files: nothing to write or review.
      if (!delivery.length && task.open && !files.length) {
        this.finishWorkerRouting(task.id, attempt, null);
        this.set(task, "done", worker.id, attempt, "Answered without changing files.");
        return;
      }
      const outgoing = delivery.length ? [] : task.open
        ? files.map((f) => ({ path: safeRelativePath(f.path)!, content: f.content }))
        : files.map((f) => ({ path: [...task.deliverables, ...(task.extra ?? [])].find((d) => d.toLowerCase() === f.path.replace(/\\/g, "/").toLowerCase())!, content: f.content }));
      const invalid = delivery.length ? [] : outputProblems(outgoing);
      for (const f of outgoing) this.bases.setBuilt(task.id, f.path, origin(f.path));
      if (delivery.length || invalid.length) {
        this.finishWorkerRouting(task.id, attempt, false);
        problems = [...delivery, ...invalid];
        const keptBefore = partial.size;
        const kept = task.open || !delivery.length ? [] : keepWholeFiles(task, files, partial);
        for (const f of delivered) {
          const own = partial.get(f.path.replace(/\\/g, "/").toLowerCase());
          if (own) this.bases.setBuilt(task.id, own.path, origin(own.path));
        }
        if (kept.length) {
          problems.push(`Received and kept: ${kept.join(", ")}. Deliver only the missing files now, each whole; do not send the kept files again.`);
          this.checkpoint(task, { proposals: this.proposalsOf(task, [...partial.values()], partial) });
        }
        // An answer that delivered new whole files and only left others out (cut off at the output limit, or split on
        // purpose) is a part of the delivery, not a failed attempt: the same agent continues, at most once per file.
        if (partial.size > keptBefore && delivery.every((p) => / is missing\.$/.test(p)) && continuations < task.deliverables.length && !this.outOfBudget() && !this.stopped) {
          continuations += 1;
          this.finishWorkerRouting(task.id, attempt, null);
          this.checkpoint(task, { findings: problems, agentId: worker.id, agentName: worker.name, attempt, ...this.answerNotes(task, text) });
          if (outgoing.length) current = outgoing;
          attempt -= 1;
          continue;
        }
        this.failedChecks.set(task.id, problems.map((p) => `The app's delivery check: ${p}`));
        lastReason = { kind: "review_rejected", title: "The delivered files did not pass the app's checks.", detail: problems.join(" "), findings: problems, reviewer: "The app's checks", agentId: worker.id, agentName: worker.name };
        if (outgoing.length) current = outgoing;
        this.checkpoint(task, { findings: problems, agentId: worker.id, agentName: worker.name, attempt });
        continue;
      }
      // What the files were before this answer, so the reviewer can read the change.
      const previous = new Map(readFiles(workspace, outgoing.map((f) => f.path), Number.MAX_SAFE_INTEGER).map((f) => [f.path.toLowerCase(), f.content]));
      for (const f of outgoing) {
        const base = previous.has(f.path.toLowerCase()) ? null : this.libraryText(task, worker, f.path);
        if (base !== null) previous.set(f.path.toLowerCase(), base);
      }
      // A re-check after a dependency changed that found nothing to change: the files are exactly the reviewed ones, so
      // the task keeps the status it had, without another review.
      const recheckOf = this.rechecking.get(task.id);
      this.rechecking.delete(task.id);
      if (recheckOf && outgoing.length && outgoing.every((f) => previous.get(f.path.toLowerCase()) === f.content)) {
        partial.clear();
        this.finishWorkerRouting(task.id, attempt, true);
        this.set(task, recheckOf, worker.id, attempt, "Re-checked after a task it builds on changed: nothing to change.");
        return;
      }
      // An answer that changes nothing: every file it sends is exactly the version a review or the project's checks
      // already rejected. Seen here in code, at no cost, instead of a reviewer reading a diff of "(no changes)" and
      // rejecting it again, attempt after attempt. The next attempt is told so (by the next agent with the role, as every
      // retry); another such answer ends the task with the problems found, without a review.
      const judged = this.rejectedVersion.get(task.id);
      const same = judged && outgoing.length && outgoing.every((f) => judged.files.get(f.path.toLowerCase()) === f.content) ? judged : null;
      // Only the project's tests sent it back, and the author stands by the files: a failing test may be another task's
      // unfinished work or one the project already had. Failing tests alone do not send this version back again: the
      // review reads it, and the tests at the end of the run decide.
      const stoodBy = Boolean(same?.testsOnly);
      if (stoodBy) {
        this.rejectedVersion.delete(task.id);
      } else if (same) {
        unchanged += 1;
        this.finishWorkerRouting(task.id, attempt, false);
        const names = outgoing.map((f) => f.path).join(", ");
        const open = problems.filter((p) => !p.startsWith(NO_CHANGE));
        const note = `${NO_CHANGE} ${names} ${outgoing.length === 1 ? "is" : "are"} exactly the version that was rejected. Fix the problems below in the files.`;
        // The next attempt's own checks stop at the run's budget, as for every retry.
        if (unchanged < 2 && attempt < maxAttempts) {
          problems = [note, ...open];
          this.failedChecks.set(task.id, problems.map((p) => `The app's delivery check: ${p}`));
          lastReason = { kind: "review_rejected", title: "The answer changed nothing.", detail: problems.join(" "), findings: problems, reviewer: "The app's checks", agentId: worker.id, agentName: worker.name };
          this.checkpoint(task, { findings: problems, agentId: worker.id, agentName: worker.name, attempt });
          this.set(task, "working", worker.id, attempt, "Trying again: the last answer changed nothing");
          continue;
        }
        // It ends with what was found, by whoever found it (the reviewer's name and findings).
        problems = open.length ? open : [note];
        const title = "The problems found were not fixed: the answer changed nothing.";
        lastReason = same.reason ? { ...same.reason, title } : { kind: "review_rejected", title, detail: problems.join(" "), findings: problems, reviewer: "The app's checks", agentId: worker.id, agentName: worker.name };
        break;
      }
      if (this.o.writeGuard) {
        try {
          await this.o.writeGuard.authorize(outgoing.map((f) => f.path), task.id);
        } catch (error) {
          if (error instanceof Stopped) throw error;
          this.finishWorkerRouting(task.id, attempt, null);
          // A teammate's reservation (or lost coordination): nothing is written; the answer is kept for a retry.
          const conflicts = ((error as { conflicts?: ReservationConflict[] }).conflicts ?? []);
          this.carry.set(task.id, { problems: [`Nothing was written: ${(error as Error).message} Your answer is below; send it again, changed only where the files have changed since.`], files: outgoing });
          this.notices.push(`${task.title}: ${(error as Error).message}`);
          this.set(task, "blocked", worker.id, attempt, (error as Error).message, {
            kind: "reservation", title: conflicts.length ? `${conflicts.map((c) => c.name).join(", ")} reserved files this task writes, so nothing was written.` : "Your team's reservation for these files could not be confirmed, so nothing was written.",
            detail: (error as Error).message, conflicts, agentId: worker.id, agentName: worker.name,
          });
          return;
        }
        if (this.stopped) throw new Stopped();
      }
      // Phase 7: a file this task was given while it ran (approved research named it) that another running task holds:
      // wait for that task to finish first, then the version check below sees its change.
      const unclaimed = outgoing.map((f) => f.path).filter((p) => this.claims.holder(p) !== task.id);
      if (unclaimed.length) {
        const holders = [...new Set(unclaimed.map((p) => this.claims.holder(p)).filter(Boolean))];
        if (holders.length) { this.stats.claimWaits += 1; this.notices.push(`${task.title}: waited for task ${holders.join(", ")} to finish ${unclaimed.join(", ")} before writing.`); }
        await this.claims.whenFree(task.id, unclaimed);
        if (this.stopped) throw new Stopped();
      }
      // Right before publishing: a file that changed since the agent saw it is never written over. The newer version is
      // merged with the answer where the changes do not meet; otherwise the agent is asked about those places.
      const reads = this.readSeen.get(task.id) ?? new Map<string, string | null>();
      const targets = new Set(outgoing.map(({ path }) => path.toLowerCase()));
      const cachedReads = fileVersions(workspace, [...reads.keys()].filter((file) => !targets.has(file.toLowerCase())));
      // Phase 7: a file this task builds on (a reference, an import) that changed while it worked: its answer may rest on
      // the old version (a functional dependency between different files), so the agent looks again.
      const changedReads = [...reads].filter(([p, v]) => !targets.has(p.toLowerCase()) && cachedReads.get(p.toLowerCase()) !== v).map(([p]) => p);
      const integrated: string[] = [];
      const clashes: { path: string; text: string }[] = [];
      for (const f of outgoing) {
        const now = baseOf(workspace, f.path);
        const base = this.bases.built(task.id, f.path);
        const shown = this.bases.shown(task.id, f.path);
        const moved = shown !== undefined && shown.version !== now.version;
        // Unchanged since the answer was built (or a new file).
        if (base ? now.version === base.version : now.version === null) {
          if (moved) integrated.push(f.path);
          continue;
        }
        if (now.content === f.content) continue;
        // Edit blocks applied to the project file are applied to its newer version when they all still fit.
        const edit = onDisk.get(f.path.toLowerCase());
        const again = edit && now.content !== undefined ? applyEdits(f.path, now.content, edit.body) : null;
        const merged = !again || !("content" in again) ? (base?.content !== undefined && now.content !== undefined ? merge3(base.content, f.content, now.content) : null) : null;
        if (again && "content" in again) f.content = again.content;
        else if (merged?.ok) f.content = merged.content;
        else {
          // What the file holds now is only shown to an agent that may read the project.
          clashes.push({ path: f.path, text: now.content === undefined ? `${f.path} was deleted since you read it. Deliver it again only if the task still needs it.`
            : !this.mayReadWorkspace(worker) ? `${f.path} changed since your answer was made. You may not read the project files, so its current content is not shown.`
            : conflictText(f.path, merged && !merged.ok ? merged.conflicts : [{ mine: f.content, theirs: now.content }]) });
          continue;
        }
        previous.set(f.path.toLowerCase(), now.content!);
        this.bases.setBuilt(task.id, f.path, now);
        integrated.push(f.path);
      }
      if (clashes.length || changedReads.length) {
        this.finishWorkerRouting(task.id, attempt, null);
        const names = [...new Set([...clashes.map((c) => c.path), ...changedReads])];
        const message = `${names.join(", ")} changed after ${worker.name} read ${names.length === 1 ? "it" : "them"} (another agent, a teammate's sync or an editor), so this answer was not written over the newer version.`;
        this.notices.push(`${task.title}: ${message}`);
        lastReason = { kind: "stale_version", title: `${names.join(", ")} changed while the agent worked, so nothing was written.`, detail: message, agentId: worker.id, agentName: worker.name };
        // The answer is kept: what could be merged stays, and only the places that could not be are asked about.
        const clashing = new Set(clashes.map((c) => c.path.toLowerCase()));
        current = outgoing.filter((f) => !clashing.has(f.path.toLowerCase()));
        partial.clear();
        for (const f of current) partial.set(f.path.toLowerCase(), f);
        this.checkpoint(task, { proposals: this.proposalsOf(task, current, partial) });
        problems = [
          `${message} Redo the task on the current version of ${names.join(", ")}: ${clashes.length ? "make your change to the version that is there now and keep what the others changed" : "change your files only where this affects them"}.`,
          ...clashes.map((c) => c.text),
          ...(current.length ? [`${clashes.length ? "Your other files are" : "Your answer is"} kept (${current.map((f) => f.path).join(", ")}); send a file again only to change it.`] : []),
        ];
        const free = conflictRounds < MAX_CONFLICT_ROUNDS;
        if (free) conflictRounds += 1;
        else if (attempt >= maxAttempts) {
          this.carry.set(task.id, { problems, files: current });
          this.checkpoint(task, { findings: problems, agentId: worker.id, agentName: worker.name, attempt, proposals: this.proposalsOf(task, outgoing, partial) });
          this.set(task, "blocked", worker.id, attempt, `${message} Retry to redo the task on the current files.`, lastReason);
          return;
        }
        resolved = this.readAgain(task, worker, handoffBudget);
        // A direct request is shown the project as it is now, as readAgain does for a planned task's files. Without
        // this, its answer would still count as built on the version from before and could never be written.
        if (task.open && this.mayReadWorkspace(worker)) {
          existing = listFiles(workspace);
          openContext = readFiles(workspace, existing, budget);
          this.bases.show(task.id, existing);
        }
        // The re-read handoff no longer holds earlier answers: the agent may ask again (and gets the current version).
        asked.clear();
        rounds = 0;
        // A file in question that the handoff does not show is given as it is now.
        for (const c of clashes) {
          if (resolved.attachments.some((a) => a.path.toLowerCase() === c.path.toLowerCase()) || !this.mayReadWorkspace(worker)) continue;
          const now = baseOf(workspace, c.path).content;
          if (now !== undefined) resolved.provided.push(`${c.path} as it is now:\n${now}`);
        }
        if (free) attempt -= 1;
        continue;
      }
      if (integrated.length) {
        const by = [...new Set(integrated.map((p) => this.writerOf.get(p.toLowerCase())).filter((id) => id && id !== task.id))];
        this.stats.rebased += 1;
        this.notices.push(`${task.title}: ${integrated.join(", ")} changed meanwhile${by.length ? ` (task ${by.join(", ")})` : ""}; the changes did not meet, so both were kept.`);
        rebasedNote = `Integrated on the newer version of ${integrated.join(", ")}${by.length ? ` (changed by task ${by.join(", ")})` : ""}: both sets of changes kept`;
      }
      if (!this.matchesTaskCapabilities(task, worker)) {
        this.set(task, "blocked", worker.id, attempt, "A required skill or tool is no longer available for this task.");
        return;
      }
      this.o.snapshot?.before(outgoing.map((f) => f.path));
      const saved = writeFiles(workspace, outgoing);
      this.versions.set(task.id, (this.versions.get(task.id) ?? 0) + 1);
      this.failedChecks.delete(task.id);
      const approvedText = text;
      this.bases.wrote(task.id, outgoing);
      if (this.connecting?.taskId === task.id) {
        this.connecting.wrote = [...fileVersions(workspace, this.connecting.files.map((f) => f.path))];
        // Saved before the checks of what was written: the app may be closed during them.
        this.persist();
      }
      // Written now: nothing is held back for a later answer.
      partial.clear();
      current = outgoing;
      const first = this.unseen.get(task.id);
      const changes = outgoing.map((f) => {
        const key = f.path.toLowerCase();
        const before = first?.has(key) ? first.get(key) : previous.get(key);
        return { path: f.path, content: f.content, diff: before === undefined ? null : unifiedDiff(f.path, before, f.content), isNew: before === undefined };
      });
      for (const f of saved) {
        this.written.set(f.path.toLowerCase(), f);
        if (!this.writerOf.has(f.path.toLowerCase()) && !previous.has(f.path.toLowerCase())) this.created.add(f.path.toLowerCase());
        this.connectDirty = true;
        this.writerOf.set(f.path.toLowerCase(), task.id);
        this.testsDirty = true;
        if (isCode(f.path)) { this.codeWriters.set(f.path.toLowerCase(), task.id); this.integrationDirty = true; }
      }
      this.o.emit({ type: "files", taskId: task.id, files: saved });
      // Step 1: the author's own check before review. With the project's checks available (Docker, or local checks the
      // project turned on), the app runs the type check (and the tests, when this task writes tests) on what was just
      // delivered; errors in this task's own files go back to it as its next attempt, before any reviewer reads it.
      const own = await this.selfCheck(task, saved.map((f) => f.path));
      // An error of its own in files it stands by for the tests still goes back: the end of the run has no type check.
      if (own.failed.length && !(stoodBy && own.testsOnly) && (this.selfFixes.get(task.id) ?? 0) < MAX_SELF_FIXES && attempt < maxAttempts && !this.outOfBudget()) {
        this.selfFixes.set(task.id, (this.selfFixes.get(task.id) ?? 0) + 1);
        this.rejectedVersion.set(task.id, { files: new Map(outgoing.map((f) => [f.path.toLowerCase(), f.content])), reason: null, testsOnly: own.testsOnly });
        // No reviewer has read this version: the next one is shown against what was there before it.
        if (!this.unseen.has(task.id)) this.unseen.set(task.id, new Map(outgoing.map((f) => [f.path.toLowerCase(), previous.get(f.path.toLowerCase())])));
        this.finishWorkerRouting(task.id, attempt, null);
        problems = [`The project's checks fail on your files (run by the app on what you delivered):\n${own.failed.join("\n\n")}`, "Fix your files so these checks pass; keep the rest as it is.", ...(own.testsOnly ? ["A failing test may not be yours to fix: another task's unfinished work, or a test that already failed. If so, send your files back unchanged."] : [])];
        // Saved too: after a restart the author is still told what failed.
        this.checkpoint(task, { findings: problems, files: saved.map((f) => f.path), agentId: worker.id, agentName: worker.name, attempt, proposals: undefined });
        this.set(task, "working", worker.id, attempt, `Fixing before review: ${own.notes.join(", ")}`);
        continue;
      }
      // A quick fix has no reviewer to weigh failing checks: still failing once the fixes allowed are used, it ends with
      // what the checks found, and is never done on failing checks.
      if (task.quick && own.failed.length) {
        this.finishWorkerRouting(task.id, attempt, false);
        problems = [`The project's checks fail on your files (run by the app on what you delivered):\n${own.failed.join("\n\n")}`];
        lastReason = { kind: "review_rejected", title: "The quick fix does not pass the project's checks.", detail: own.failed.join("\n\n"), findings: own.notes, reviewer: "The app's checks", agentId: worker.id, agentName: worker.name };
        break;
      }
      // It goes on to whoever reads it now.
      this.unseen.delete(task.id);
      this.o.computer?.delivered(task.id, worker.agentKey, worker.name, saved.map((f) => f.path));
      this.deliveredBy.set(task.id, worker);
      const observed = [`Delivered ${saved.map((f) => f.path).join(", ")}: the expected files, none empty, no others.`];
      const brief = completeBrief(parseBrief(text, task.id, plan.tasks.map((t) => t.id)), task.id, summary, saved.map((f) => f.path), observed);
      this.outputs.set(task.id, { title: task.title, role: task.role, summary: brief.summary, files: saved.map((f) => f.path), brief });
      // Dependents that finished on the version this one replaces check their work against it (a fixed review).
      this.markStaleDependents(task, saved.map((f) => f.path), problems);
      // Review matched to risk (fix 5): how many reviewers this version needs, from its files, the plan and earlier
      // rejections. A direct request and a panel task keep their reviews.
      const lastReviewed = this.reviewedFiles.get(task.id);
      const followUp = this.followUpRedo.has(task.id);
      this.followUpRedo.delete(task.id);
      const rejectedBefore = (this.rejectedBy.get(task.id)?.length ?? 0) > 0 || (this.reviewNotes.get(task.id)?.length ?? 0) > 0;
      const risk = task.quick ? QUICK_FIX_REVIEW : task.open || task.panel || !this.o.reviewByRisk ? null : reviewLevel({ files: outgoing, planned: task.review ?? [], rejectedBefore, ...(lastReviewed ? { previous: lastReviewed } : {}), followUp });
      if (risk?.level === 0) {
        // An approval of an earlier version is not this one's.
        this.approvedBy.delete(task.id);
        this.reviewBasis.delete(task.id);
        this.finishWorkerRouting(task.id, attempt, true);
        this.keepBrief(task, brief);
        this.checkpoint(task, { step: "reviewed", agentId: worker.id, agentName: worker.name, attempt, files: saved.map((f) => f.path), summary: brief.summary, completed: [...(this.checkpoints.get(task.id)?.completed ?? []), `Delivered ${saved.map((f) => f.path).join(", ")}; no review needed (${risk.why}).`], pending: [], findings: [], proposals: undefined });
        this.passedChecks.set(task.id, [`Delivery check: ${saved.map((f) => f.path).join(", ")} delivered, none empty`, ...(outgoing.some((f) => /\.(json|c?js)$/i.test(f.path)) ? ["Syntax check of the JSON and JavaScript files (compiled, not run)"] : []), ...(task.quick && own.ran.length ? [`The project's checks: ${own.notes.join(", ")}`] : [])]);
        this.set(task, "done", worker.id, attempt, `${NO_REVIEW_NEEDED}${risk.why}. The app's delivery check passed.`);
        const shares = parseShares(text);
        if (shares.length) this.receiveShares(task.id, shares, this.versions.get(task.id) ?? 0, worker.name);
        const proposals = parseFollowUps(text);
        if (proposals.length) this.receiveFollowUps(task.id, proposals, this.versions.get(task.id) ?? 0, worker.name);
        return;
      }
      // Step 4, solo mode: one builder, its own checks, and one review of the whole job at the end (finalReview). Until
      // then the task is delivered with its review pending (the next task builds on it), never done.
      if (this.mode?.mode === "solo") {
        this.finishWorkerRouting(task.id, attempt, null);
        this.keepBrief(task, brief);
        this.release(task);
        // What was delivered and decided, as for a reviewed task: whoever fixes it after the whole-job review is told.
        const before = this.checkpoints.get(task.id);
        this.checkpoint(task, {
          step: "delivered", agentId: worker.id, agentName: worker.name, attempt, files: saved.map((f) => f.path), summary: brief.summary,
          decisions: [...(before?.decisions ?? []), ...brief.decisions], unresolved: brief.unresolved, findings: [], proposals: undefined, pending: ["Pass the review of the whole job"],
          completed: [...(before?.completed ?? []), `Delivered ${saved.map((f) => f.path).join(", ")} (attempt ${attempt}, ${worker.name}); the app's checks passed.`],
        });
        this.passedChecks.set(task.id, [`Delivery check: ${saved.map((f) => f.path).join(", ")} delivered, none empty`, ...(rebasedNote ? [rebasedNote] : [])]);
        this.soloPending.add(task.id);
        this.finalDirty = true;
        this.set(task, "reviewing", worker.id, attempt, "Delivered; one review at the end checks the whole job");
        this.provisional.add(task.id);
        { const w = this.wakeUp; this.wakeUp = null; w?.(); }
        return;
      }
      // A panel has one reviewer per AI; the usual reviewer takes a free AI from the pool other than the author's.
      // A review's author is never its own reviewer.
      // Step 3: a fix goes back only to the reviewer(s) who rejected it, when they can still review; else as usual.
      const rechecking = risk?.recheck ? (this.rejectedBy.get(task.id) ?? []).map((id) => this.team().find((a) => a.id === id && a.ready !== false && !this.exhausted.has(a.tool) && a.id !== worker.id)).filter((a): a is TeamAgent => Boolean(a)) : [];
      const chosen = rechecking.length
        ? { reviewers: rechecking, kinds: new Map(rechecking.map((r) => [r.id, this.rejectedKinds.get(`${task.id}:${r.id}`) ?? (["review"] as Capability[])])), missing: [] as string[], options: new Map<string, TeamAgent[]>() }
        : this.reviewersFor(task, worker, risk?.level ?? null);
      // Phase 7.1: the planned reviewer per kind of review; the agent that actually reviews is the first free one among
      // the qualified reviewers for that kind (chosen.options), picked when the review starts.
      const panel = chosen.reviewers;
      const reviewNext = panel.length > 0;
      const before = this.checkpoints.get(task.id);
      this.checkpoint(task, {
        step: "delivered", agentId: worker.id, agentName: worker.name, attempt, files: saved.map((f) => f.path), summary: brief.summary,
        decisions: [...(before?.decisions ?? []), ...brief.decisions], unresolved: brief.unresolved,
        completed: [...(before?.completed ?? []), `Delivered ${saved.map((f) => f.path).join(", ")} (attempt ${attempt}, ${worker.name}); the app's checks passed.`],
        pending: reviewNext ? ["Pass review"] : [], findings: [], proposals: undefined,
      });

      this.missingReviews.set(task.id, chosen.missing.map((k) => `${k[0]!.toUpperCase()}${k.slice(1)}`));
      this.passedChecks.set(task.id, [
        `Delivery check: ${saved.map((f) => f.path).join(", ")} delivered, none empty`,
        ...(outgoing.some((f) => /\.(json|c?js)$/i.test(f.path)) ? ["Syntax check of the JSON and JavaScript files (compiled, not run)"] : []),
        ...(rebasedNote ? [rebasedNote] : []),
      ]);
      this.blockedChecks.delete(task.id);
      // Phase 7.1: an earlier approval never carries over to new code; this version is reviewed again.
      this.approvedBy.delete(task.id);
      this.reviewBasis.delete(task.id);
      if (!panel.length) {
        this.finishWorkerRouting(task.id, attempt, null);
        this.keepBrief(task, brief);
        this.set(task, "unverified", worker.id, attempt, chosen.missing.length ? `No agent in the team can do the ${chosen.missing.join(" and ")} this task needs, so it was not checked.` : "No reviewer in the tree, so this was not checked.");
        return;
      }
      // The author's agent is free while the reviewers work; a fix waits for it again (no task holds two agents).
      this.release(task);
      const checks = [
        `Delivery check passed: ${outgoing.map((f) => f.path).join(", ")} delivered, none empty${task.open ? "" : ", no other files"}.`,
        ...(patched.applied.length ? [`Edits applied by the app to ${patched.applied.join(", ")}: only the SEARCH/REPLACE pairs changed, the rest of each file is unchanged.`] : []),
        ...(outgoing.some((f) => /\.(json|c?js)$/i.test(f.path)) ? ["Syntax check passed for the JSON and JavaScript files (compiled, not run)."] : []),
        ...(attempt > 1 ? [`This is attempt ${attempt}; the problems found last time were sent to the author.`] : []),
        ...(panel.length > 1 ? [`${panel.length} reviewers (${panel.map((r) => TOOL_NAME[r.tool] ?? r.tool).join(", ")}) review this at the same time; the author gets all your points together. Approve only when you would hand this in as it is.`] : []),
        ...(stoodBy ? ["The author was told of the failing tests and sent the files back unchanged: judge whether this change causes them."] : []),
        ...(own.ran.length ? [`The app ran the project's checks on this version (${this.o.checks?.mode === "local" ? "on this computer" : "in a locked container"}): ${own.notes.join(", ")}.`] : tool ? [] : ["No code was run: agents cannot run tools in this version, so any test results in the author's brief are agent-reported."]),
        ...(tool ? [TOOL_CHECKS_NOTE] : []),
      ];
      // Delivered and waiting for review: after a restart, or a stop during the review, only the review is asked for.
      this.checkpoint(task, { pendingReview: { kinds: [...new Set(chosen.reviewers.flatMap((r) => chosen.kinds.get(r.id) ?? (["review"] as Capability[])))], versions: [...fileVersions(workspace, saved.map((f) => f.path))], checks } });
      const rejected = await this.reviewDelivery(task, worker, attempt, resolved, changes, checks, brief, chosen, approvedText, rechecking);
      if (!rejected) return;
      this.rejectedVersion.set(task.id, { files: new Map(outgoing.map((f) => [f.path.toLowerCase(), f.content])), reason: rejected.lastReason });
      problems = rejected.problems;
      lastReason = rejected.lastReason;
    }
    this.carry.set(task.id, { problems, files: current });
    if (this.recover(task, problems, current, lastReason, lastWorker)) return;
    this.set(task, "failed", null, maxAttempts, problems[0] ?? "Not approved.", lastReason ?? { kind: "unknown", title: "The task did not pass.", detail: problems.join(" ") || "Not approved." });
  }

  // One more round for a failed task that others wait for, with something changed: another AI or agent when there is
  // one, and the reasons it failed stated first. Once per task, and never for a problem only the person can fix.
  private recover(task: PlanTask, problems: string[], files: { path: string; content: string }[], reason: TaskReason | null, last: TeamAgent | null): boolean {
    if (!this.o.recovery || this.stopped || task.panel || this.recovered.has(task.id)) return false;
    if (!this.o.plan.tasks.some((t) => t.dependsOn.includes(task.id))) return false;
    if (reason && !["review_rejected", "unknown", "stale_version"].includes(reason.kind)) return false;
    if (this.outOfBudget()) return false;
    this.recovered.add(task.id);
    const others = last ? this.candidates(task).filter((a) => a.id !== last.id && this.billsNothingNew(last.tool, a.tool)) : [];
    const next = this.o.replaceAgents === false ? null : others.find((a) => a.tool !== last!.tool && !this.exhausted.has(a.tool)) ?? others.find((a) => !this.exhausted.has(a.tool)) ?? null;
    if (next && last) {
      this.pin.set(task.id, next.id);
      this.replaced(task, last, next, "Earlier attempts did not pass.");
    }
    this.carry.set(task.id, { problems: [RECOVERY_NOTE, ...problems], files });
    this.rejectedVersion.delete(task.id);
    this.notices.push(`${task.title} did not pass; it gets one more round${next ? ` with ${next.name}` : ""} and a different approach, because other tasks wait for it.`);
    this.set(task, "waiting", null, 0, "Recovering: trying again with a different approach");
    return true;
  }

  // Answers not written yet, as the checkpoint keeps them.
  private proposalsOf(task: PlanTask, files: { path: string; content: string }[], kept: Map<string, unknown>) {
    return files.map((f) => {
      const built = this.bases.built(task.id, f.path);
      return { path: f.path, content: f.content, base: built?.content ?? null, version: built?.version ?? null, kept: kept.has(f.path.toLowerCase()) };
    });
  }

  // An agent taking a task over from another, for the task's card.
  private replaced(task: PlanTask, from: TeamAgent, to: TeamAgent, reason: string): void {
    const step = this.checkpoints.get(task.id)?.step ?? "started";
    this.o.emit({ type: "switch", taskId: task.id, fromId: from.id, fromName: from.name, fromTool: from.tool, toId: to.id, toName: to.name, toTool: to.tool, reason: reason.slice(0, 200), resetsAt: null, step: step === "switching" ? "started" : step });
  }

  private async reviewDelivery(task: PlanTask, worker: TeamAgent, attempt: number, resolved: ResolvedHandoff,
    changes: {path: string; content: string; diff: string | null; isNew: boolean}[], checks: string[], brief: ReturnBrief,
    chosen: ReturnType<TeamRun["reviewersFor"]>, approvedText: string, rechecking: TeamAgent[] = [], avoid: string[] = [], tries = 0): Promise<{ problems: string[]; lastReason: TaskReason | null } | undefined> {
      const workspace = this.o.workspace;
      const plan = this.o.plan;
      const panel = chosen.reviewers;
      let problems: string[];
      // Delivered, review pending: the tasks that build on it may start now; it is done only when the review approves.
      const waitingOnThis = plan.tasks.filter((t) => t.dependsOn.includes(task.id)).length;
      this.set(task, "reviewing", panel[0]!.id, attempt, [panel.length > 1 ? `Reviewed at the same time by ${panel.map((r) => r.name).join(", ")}` : "", waitingOnThis ? "Delivered, review pending: the tasks that build on it have started" : ""].filter(Boolean).join(". ") || undefined);
      this.provisional.add(task.id);
      { const w = this.wakeUp; this.wakeUp = null; w?.(); }
      // Every reviewer at once. A reviewer that fails (a limit, an error) is noted, not waited for.
      // Phase 7.1: the reviewer keeps the full context (phase 7). A compact context was measured in an A/B test and gave no
      // proven benefit (docs/manager-fas7-1-reviewer-optimization-performance.md), so it was not kept.
      const reviewResolved = resolved;
      type SlotResult = { reviewer: TeamAgent; kinds: Capability[]; review: ReturnType<typeof parseReview> | null; error: Error | null };
      // skip: the AIs this review slot already found out of usage. The slot then goes to another reviewer that may do it,
      // with the same handoff and changes (nothing is built again), until none is left.
      const runSlot = async (planned: TeamAgent, skip: string[] = []): Promise<SlotResult> => {
        const slotKinds = chosen.kinds.get(planned.id) ?? (["review"] as Capability[]);
        let reviewer: TeamAgent = planned;
        const may = task.panel ? [planned] : (chosen.options.get(planned.id) ?? [planned]).filter((o) => o.id === planned.id || this.billsNothingNew(planned.tool, o.tool));
        try {
          // Phase 7.1: a reviewer reviews one task at a time. The review goes to the first free reviewer that may do this
          // kind of review (in the team's order), or waits for whichever of them is given back first.
          const owner = `${task.id}:review`;
          // A reviewer whose AI just failed this review is not asked again while another may do it, and one whose AI
          // keeps failing is left out the same way. (An agent in the AI pool is moved to another AI by seat() instead.)
          // The review never moves from a subscription (or a local model) to a metered API by itself, also after a failure.
          const prefer = (list: TeamAgent[], keep: (o: TeamAgent) => boolean) => { const kept = list.filter((o) => this.pooled(o) || keep(o)); return kept.length ? kept : list; };
          const options = prefer(prefer(may.filter((o) => !skip.includes(o.tool)), (o) => !avoid.includes(o.tool)), (o) => !this.unreliable(o.tool));
          const got = this.locks.acquireAny(options.map((o) => o.id), owner);
          let id: string;
          if ("now" in got) id = got.now;
          else {
            const at = Date.now();
            this.reviewStats.waits += 1;
            this.reviewStats.maxQueue = Math.max(this.reviewStats.maxQueue, ++this.reviewQueue);
            this.reviewStats.peakAuthors = Math.max(this.reviewStats.peakAuthors, [...this.status.values()].filter((x) => x === "working" || x === "waiting_context").length + 1);
            this.set(task, "reviewing", planned.id, attempt, `Review queued: waiting for ${options.map((o) => o.name).join(" or ")} to be free.`);
            try { id = await got.wait; } finally { this.reviewQueue -= 1; }
            const waited = Date.now() - at;
            this.reviewStats.waitMs += waited;
            if (slotKinds.includes("security-review")) this.reviewStats.securityWaitMs += waited;
          }
          if (this.stopped || !id) { if (id) this.locks.release(id, owner); throw new Stopped(); }
          const base = options.find((o) => o.id === id) ?? planned;
          reviewer = task.panel ? base : this.seat(base, [worker.tool, ...avoid, ...skip], task, attempt);
          // A review that waited in the queue is active now: the card shows who reviews, without the queue note.
          if (!("now" in got) && panel.length === 1) this.set(task, "reviewing", base.id, attempt);
          this.reviewersSeen.add(base.id);
          if (slotKinds.includes("review")) this.codeReviewersSeen.add(base.id);
          this.reviewStats.reviews += 1;
          const started = Date.now();
          let reviewCopy: ToolCopy | null = null;
          try {
          const verifyReviewSources = (record = false) => {
            const resources = this.o.virtualResources;
            const canRecord = record && this.o.memory && resources && !task.open && this.mayReadWorkspace(reviewer) &&
              !reviewResolved.indexNotes?.some(({ workspaceId }) => workspaceId !== "app") &&
              !reviewResolved.attachments.some(({ path }) => GRANTED_REF.test(path)) &&
              !reviewResolved.externalEvidence;
            if (!canRecord && !reviewResolved.virtualReads && !reviewResolved.attachments.some((a) => a.version)) return;
            if (!this.mayReadWorkspace(reviewer)) throw new Error("The reviewer no longer has read permission for the workspace files.");
            const reviewVersions = new Map(this.readSeen.get(task.id));
            for (const change of changes) reviewVersions.set(change.path, fileVersion(Buffer.from(change.content)));
            const paths = new Set(reviewVersions.keys());
            const before = canRecord ? this.workspaceStamps(paths) : undefined;
            const currentVersions = fileVersions(workspace, [...paths]);
            if ([...reviewVersions].some(([file, version]) => currentVersions.get(file.toLowerCase()) !== version)) {
              throw new Error("Workspace files changed while the review was queued. Rebuild the handoff before reviewing.");
            }
            if (before && paths.size <= 16) {
              const after = this.workspaceStamps(paths);
              const basis = [...paths].flatMap((path) => {
                const stamp = after.get(path);
                const version = currentVersions.get(path.toLowerCase());
                return stamp && stamp === before.get(path) && version ? [{ path, version, stamp }] : [];
              });
              if (basis.length === paths.size) this.reviewBasis.set(task.id, basis);
              else this.reviewBasis.delete(task.id);
            }
          };
          verifyReviewSources();
          const reviewSkills = this.skills(task, reviewer, "review");
          const reviewContext = this.indexHandoff(reviewer, reviewResolved, reviewSkills);
          reviewCopy = this.reviewCopyFor(task, reviewer);
          const textParts = reviewPromptParts(plan, task, reviewer, worker, changes, { ...reviewContext, shared: this.sharedDocs() }, checks, brief, reviewSkills, slotKinds, this.reviewNotes.get(task.id) ?? [], this.checksRun.get(task.id) ?? [], rechecking.length > 0);
          const reviewParts = reviewCopy ? toolReviewParts(textParts) : textParts;
          const reviewTools = reviewCopy ? { tools: { folder: reviewCopy.dir } } : {};
          const reviewBase = withComputer(reviewParts.text, this.o.computer?.describe(reviewer.agentKey));
          const reviewerHints = [this.resourceHint(task, reviewer, reviewContext, true),
            this.capabilityHint(task, reviewer),
          ].filter(Boolean).join("\n");
          const reviewerPromptText = reviewerHints ? `${reviewBase}\n\n${reviewerHints}` : reviewBase;
          const folderReplies: ResolvedHandoff[] = [];
          let reviewText = await this.ask(reviewer, { stable: reviewParts.stable, text: reviewerPromptText }, { taskId: task.id, kind: "review", attempt, sections: reviewSections(reviewParts.stable.length + 2 + reviewerPromptText.length, plan, task, reviewContext, changes, checks, this.reviewNotes.get(task.id) ?? []), ...reviewTools });
          // A reviewer with computer access may read the checkout or run an approved check, then review. Any reviewer that
          // asks for a file of the task, or an item the author was given (#n), gets it in code (phase 7.1), within the task.
          for (let round = 0; round < 2; round += 1) {
            const wants = parseNeeds(reviewText).filter((n) => (n.kind === "check" && n.ref.startsWith("/tools/")) || (this.o.virtualResources && n.kind === "search" && n.ref.startsWith(RESOURCE_INDEX)) || (this.o.computer && (n.kind === "computer" || n.kind === "check" || n.kind === "search")) || n.kind === "file");
            if (!wants.length) break;
            this.ledger.contextRequests += wants.length;
            this.reviewStats.contextRequests += wants.length;
            const answers: string[] = [];
            const currentFolderReplies: ResolvedHandoff[] = [];
            const folderKeys = new Set<string>();
            for (const need of wants) {
              if (!task.open) {
                const capabilityReply: ResolvedHandoff = { handoff: reviewResolved.handoff, attachments: [], earlier: [], problems: [], provided: [], dependents: [] };
                if (await this.answerCapabilityNeed(task, reviewer, need, capabilityReply)) {
                  if (capabilityReply.externalEvidence) reviewResolved.externalEvidence = true;
                  folderReplies.push(capabilityReply);
                  currentFolderReplies.push(capabilityReply);
                  continue;
                }
              }
              if (this.o.virtualResources && !task.open && (need.kind === "search" || need.kind === "file") && isAgentFolderRef(need.ref)) {
                const key = needKey({ ...need, ref: normalizeFolderRef(need.ref) });
                if (folderKeys.has(key)) continue;
                folderKeys.add(key);
                const reply: ResolvedHandoff = { handoff: reviewResolved.handoff, attachments: [], earlier: [], problems: [], provided: [], dependents: [] };
                if (need.kind === "search" && need.ref.startsWith(RESOURCE_INDEX)) this.giveIndexResult(task, reviewer, need, reply, true);
                else this.giveFolderResult(task, reviewer, need, reply, true);
                if (reply.virtualReads) reviewResolved.virtualReads = true;
                folderReplies.push(reply);
                currentFolderReplies.push(reply);
              } else {
                const inLibrary = need.kind === "file" ? this.libraryRef(task, reviewer, need.ref) : null;
                if (need.kind === "computer" || need.kind === "search" || GRANTED_REF.test(need.ref) || inLibrary) reviewResolved.externalEvidence = true;
                answers.push(inLibrary ? await this.computerNeed(task, reviewer, { ...need, kind: "computer", ref: inLibrary })
                  : need.kind === "file" && !(this.o.computer && GRANTED_REF.test(need.ref)) ? answerReviewerNeed(need.ref, reviewContext.provided, (p) => this.reviewReadable(task, p)) : await this.computerNeed(task, reviewer, need.kind === "file" ? { ...need, kind: "computer" } : need));
              }
            }
            if (this.indexHandoff(reviewer, reviewResolved, reviewSkills).provided.length !== reviewContext.provided.length) throw new Error(INDEX_EVIDENCE_REFUSED);
            for (const reply of currentFolderReplies) answers.push(...this.indexHandoff(reviewer, reply, reviewSkills).provided);
            reviewText = await this.ask(reviewer, { stable: reviewParts.stable, text: `${reviewerPromptText}\n\n## What you asked for\n${answers.join("\n\n")}\n\nNow give your review.` }, { taskId: task.id, kind: "review", attempt, ...reviewTools });
          }
          verifyReviewSources(true);
          this.indexHandoff(reviewer, reviewResolved);
          for (const reply of folderReplies) this.indexHandoff(reviewer, reply);
          return { reviewer, kinds: slotKinds, review: parseReview(reviewText), error: null as Error | null };
          } finally { reviewCopy?.remove(); this.reviewStats.execMs += Date.now() - started; this.locks.release(base.id, owner); }
        } catch (error) {
          if (error instanceof Stopped) throw error;
          // Out of usage: another reviewer that may do this review, on an AI with usage, takes it over. Never a metered
          // API that the team did not already pay for (may), and only once per AI. With no one left, the review pauses.
          if (error instanceof ProviderFailure && error.reason === "usage_limit" && !this.stopped) {
            if (!error.limitModel) this.exhausted.set(error.provider, error.resetsAt);
            const out = [...skip, reviewer.tool];
            const next = may.find((o) => !out.includes(o.tool) && !this.outOfUsage(o));
            if (next) {
              this.notices.push(`${toolLabel(reviewer)} is out of usage; ${next.name} reviews ${task.title} instead.`);
              return runSlot(planned, out);
            }
          }
          return { reviewer, kinds: slotKinds, review: null, error: error as Error };
        }
      };
      const results = await Promise.all(panel.map((planned) => runSlot(planned)));
      const limited = results.find(r => r.error instanceof ProviderFailure && r.error.reason === "usage_limit");
      if (limited && limited.error instanceof ProviderFailure) {
        const error = limited.error;
        if (!error.limitModel) this.exhausted.set(error.provider, error.resetsAt);
        const pendingReview = { kinds: limited.kinds,
          versions: [...fileVersions(this.o.workspace, changes.map(c => c.path))], checks };
        this.checkpoint(task, {pendingReview});
        const suggestions = this.replacements(task, this.team());
        this.set(task, "blocked", limited.reviewer.id, attempt, "Review paused. Out of usage.", {
          ...providerReason(error), suggestions, title: toolLabel(limited.reviewer) + " is out of usage. Switch reviewer to continue."
        });
        return;
      }
      this.checkpoint(task, {pendingReview: null});
      const budget = results.find((r) => r.error && RESOURCE_LIMIT.test(r.error.message));
      if (budget) {
        // The delivery is kept: resuming asks only for the review, not for the work again.
        this.checkpoint(task, { pendingReview: { kinds: budget.kinds, versions: [...fileVersions(this.o.workspace, changes.map((c) => c.path))], checks } });
        throw budget.error!;
      }
      for (const r of results) if (r.error) this.noteToolFailure(r.error, r.reviewer);
      const answered = results.filter((r) => r.review);
      // No reviewer could answer for a technical reason (its provider failed, its tool crashed): the work is not sent
      // back as if the review had found problems. The review is asked again on another AI where the pool has one; with
      // still no answer the work is kept, marked not verified, and the tasks after it go on.
      const technical = !answered.length && results.every((r) => r.error instanceof ProviderFailure && TECHNICAL_FAILURES.has(r.error.reason) && !CONCURRENCY_ERROR.test(r.error.message));
      if (technical && tries < MAX_TECHNICAL_SWITCHES && !this.stopped) {
        this.notices.push(`${results.map((r) => `${toolLabel(r.reviewer)} could not review for ${r.reviewer.name}`).join("; ")} on ${task.title}; the review was asked again.`);
        return this.reviewDelivery(task, worker, attempt, resolved, changes, checks, brief, chosen, approvedText, rechecking, [...new Set([...avoid, ...results.map((r) => r.reviewer.tool)])], tries + 1);
      }
      if (technical) {
        this.finishWorkerRouting(task.id, attempt, null);
        const why = results.map((r) => (r.error!.message.startsWith(`${r.reviewer.name}: `) ? r.error!.message : `${r.reviewer.name}: ${r.error!.message}`).slice(0, 160)).join("; ");
        this.blockedChecks.set(task.id, [`Review could not run (${why})`]);
        this.keepBrief(task, brief);
        this.set(task, "unverified", worker.id, attempt, `Built, but no reviewer could answer (${why}), so this is not verified. Retry to review it.`);
        return;
      }
      if (!answered.length) {
        this.finishWorkerRouting(task.id, attempt, null);
        if (results.some((r) => r.error?.message === INDEX_EVIDENCE_REFUSED)) {
          this.keepBrief(task, brief);
          this.set(task, "unverified", worker.id, attempt, INDEX_EVIDENCE_REFUSED);
          return;
        }
        // A provider failure's message already starts with the reviewer's name.
        problems = results.map((r) => (r.error?.message.startsWith(`${r.reviewer.name}: `) ? r.error.message : `${r.reviewer.name}: ${r.error?.message ?? "no review"}`));
        return { problems, lastReason: null };
      }
      for (const r of answered) this.o.emit({ type: "review", taskId: task.id, reviewerId: r.reviewer.id, approved: r.review!.approved, problems: r.review!.problems });
      const approvedBy = answered.filter((r) => r.review!.approved).map((r) => r.reviewer);
      // Phase 7: every kind of review the task needs must have an answer. A security review whose reviewer did not
      // answer is not covered by an approving code review: the task is approved but not verified (the check is blocked).
      // A re-check covers the kinds of review that rejected the last version; the others approved it already.
      const wantedKinds = (rechecking.length ? [...new Set([...chosen.kinds.values()].flat())] : task.review?.length ? task.review : (["review"] as Capability[])).filter((k) => !chosen.missing.includes(k === "security-review" ? "security review" : "code review"));
      const covered = new Set(answered.flatMap((r) => r.kinds));
      const uncovered = wantedKinds.filter((k) => !covered.has(k));
      if (approvedBy.length === answered.length && uncovered.length) {
        const missedBy = results.filter((r) => !r.review).map((r) => `${r.reviewer.name}: ${(r.error?.message ?? "no answer").slice(0, 120)}`).join("; ");
        const labels = uncovered.map((k) => (k === "security-review" ? "Security review" : "Code review"));
        this.blockedChecks.set(task.id, labels.map((l) => `${l} could not run (${missedBy || "no answer"})`));
        this.approvedBy.set(task.id, approvedBy.map((r) => r.name));
        this.keepBrief(task, brief);
        this.set(task, "unverified", worker.id, attempt, `Approved by ${approvedBy.map((r) => r.name).join(", ")}, but the ${labels.join(" and ").toLowerCase()} could not run, so this is not verified. Retry to run it.`);
        return;
      }
      // Approved when every reviewer that answered approves.
      if (approvedBy.length === answered.length) {
        this.finishWorkerRouting(task.id, attempt, true);
        const names = approvedBy.map((r) => r.name).join(", ");
        const missed = results.filter((r) => !r.review).map((r) => `${r.reviewer.name} (${r.error?.message ?? "no answer"})`);
        const reviewed = { ...brief, verified: [{ text: `Reviewed and approved by ${approvedBy.map((r) => `${r.name} (${r.role})`).join(", ")}.`, source: "runner" as const }, ...brief.verified] };
        this.outputs.set(task.id, { ...this.outputs.get(task.id)!, brief: reviewed });
        this.keepBrief(task, reviewed);
        if (missed.length) this.notices.push(`Task ${task.id}: not reviewed by ${missed.join(", ")}.`);
        this.checkpoint(task, { step: "reviewed", completed: [...(this.checkpoints.get(task.id)?.completed ?? []), `Approved by ${names}.`], pending: [], findings: [] });
        const one = approvedBy[0]!;
        this.approvedBy.set(task.id, approvedBy.map((r) => r.name));
        this.rejected.delete(task.id);
        this.rejectedBy.delete(task.id);
        this.reviewedFiles.set(task.id, changes.map((f) => ({ path: f.path, content: f.content })));
        if (chosen.missing.length) {
          this.set(task, "unverified", worker.id, attempt, `Approved by ${names}, but no agent in the team can do the ${chosen.missing.join(" and ")} this task needs.`);
          return;
        }
        this.set(task, "done", worker.id, attempt, approvedBy.length > 1 ? `Approved by all ${approvedBy.length} reviewers: ${names}.` : `Approved by ${one.name}${one.tool === worker.tool ? " (same tool as the author)" : ""}.`);
        // Follow-ups only from approved work, with the version they build on (phase 6).
        const shares = parseShares(approvedText);
        if (shares.length) this.receiveShares(task.id, shares, this.versions.get(task.id) ?? 0, worker.name);
        const proposals = parseFollowUps(approvedText);
        if (proposals.length) this.receiveFollowUps(task.id, proposals, this.versions.get(task.id) ?? 0, worker.name);
        return;
      }
      const against = answered.filter((r) => !r.review!.approved);
      this.finishWorkerRouting(task.id, attempt, false);
      problems = against.flatMap((r) => (r.review!.problems.length ? r.review!.problems : ["Not approved."]).map((p) => (panel.length > 1 ? `${r.reviewer.name}: ${p}` : p)));
      this.rejected.set(task.id, problems);
      // Step 3: who rejected this version, and the version they saw, so the fix is re-checked by them from the diff.
      this.rejectedBy.set(task.id, against.map((r) => r.reviewer.id));
      for (const r of against) this.rejectedKinds.set(`${task.id}:${r.reviewer.id}`, chosen.kinds.get(r.reviewer.id) ?? ["review"]);
      this.reviewedFiles.set(task.id, changes.map((f) => ({ path: f.path, content: f.content })));
      this.reviewNotes.set(task.id, [...(this.reviewNotes.get(task.id) ?? []), ...problems.map((p) => `Attempt ${attempt} (${against.map((r) => r.reviewer.name).join(", ")}): ${p}`)].slice(-12));
      this.checkpoint(task, { findings: problems, pending: ["Fix the review findings", "Pass review"] });
      const who = against.map((r) => r.reviewer.name).join(", ");
      const lastReason: TaskReason = { kind: "review_rejected", title: `${who} did not approve the work after ${attempt} attempt${attempt === 1 ? "" : "s"}.`, detail: problems.join(" ") || "Not approved.", findings: problems, reviewer: who, agentId: worker.id, agentName: worker.name };
      return { problems, lastReason };
  }

  // A usage limit on a task's agent. Only the backups configured for the task's primary agent are
  // considered, in their order, skipping any already tried, any on a tool whose limit was reported in
  // this run (same account) and any the app knows is not ready. The checkpoint is saved first. Returns
  // the backup to continue with (auto), or null when the task paused (ask) or failed (no backup).
  private onUsageLimit(task: PlanTask, primary: TeamAgent, worker: TeamAgent, tried: Set<string>, problems: string[], current: { path: string; content: string }[], attempt: number, resetsAt: number | null, why: string, error?: ProviderFailure): { agent: TeamAgent; note: string } | null {
    const agents = this.team();
    // A backup must meet the same requirements as the task (capability and permission, phase 3) besides the rule it
    // always had (same role); when to use one is unchanged: after a usage limit, in the order the person set.
    const configured = (primary.backups ?? []).map((id) => agents.find((a) => a.id === id)).filter((a): a is TeamAgent => Boolean(a) && a!.role === task.role && a!.id !== primary.id && qualifies(a!, needsOf(task)) && this.matchesTaskCapabilities(task, a!));
    const skipped: string[] = [];
    let next: TeamAgent | null = null;
    for (const b of configured) {
      if (tried.has(b.id)) continue;
      if (this.exhausted.has(b.tool)) { skipped.push(`${b.name} uses ${toolLabel(b)}, which reached its limit too (same account)`); continue; }
      if (b.ready === false) { skipped.push(`${b.name} is not ready (${toolLabel(b)} is not installed or signed out)`); continue; }
      if (this.locks.busy(b.id) && !this.locks.holds(b.id, task.id)) { skipped.push(`${b.name} is busy with another task`); continue; }
      next = b;
      break;
    }
    const suggestions = this.replacements(task, agents).filter(a => !tried.has(a.id));
    const base = providerReason(error ?? new ProviderFailure(why, "usage_limit", worker.tool, worker.id, worker.name, worker.model, resetsAt));
    this.carry.set(task.id, { problems, files: current });
    const sw = next ? { fromId: worker.id, fromName: worker.name, toId: next.id, toName: next.name, reason: `${why}`, at: new Date().toISOString() } : null;
    const prev = this.checkpoints.get(task.id);
    const cp = this.checkpoint(task, { step: "switching", ...(sw ? { switches: [...(prev?.switches ?? []), sw] } : {}), findings: problems, files: current.map((f) => f.path).length ? current.map((f) => f.path) : prev?.files ?? [] });
    const resets = resetsAt ? { resetsAt } : {};
    if (next && this.billing(next.tool) !== "Metered API" && (primary.backupMode ?? "auto") === "auto") {
      this.o.emit({ type: "switch", taskId: task.id, fromId: worker.id, fromName: worker.name, fromTool: worker.tool, toId: next.id, toName: next.name, toTool: next.tool, reason: why, resetsAt, step: prev?.step === "switching" ? "started" : prev?.step ?? "started" });
      this.set(task, "working", next.id, attempt, `${toolLabel(worker)} reached its usage limit. ${next.name} resumed from the last checkpoint.`);
      return { agent: next, note: checkpointPrompt(cp) };
    }
    if (next) {
      this.set(task, "blocked", worker.id, attempt, `${toolLabel(worker)} reached its usage limit. ${next.name} can continue from the last checkpoint.`, {
        ...base, suggestions, ...resets, kind: "usage_limit", title: `${toolLabel(worker)} reached its usage limit. ${next.name} can continue from the last checkpoint when you switch.`, backup: { id: next.id, name: next.name, tool: next.tool },
      });
      return null;
    }
    const detail = [base.detail, configured.length ? "" : "No backup agents are set for this agent.", ...skipped].filter(Boolean).join(" ");
    this.set(task, "blocked", worker.id, attempt, `${toolLabel(worker)} reached its usage limit and no backup agent can continue.`, {
      ...base, suggestions, ...resets, kind: "usage_limit", detail, title: configured.length ? `${toolLabel(worker)} reached its usage limit, and none of ${primary.name}'s backup agents can continue.` : `${toolLabel(worker)} reached its usage limit, and ${primary.name} has no backup agents.`,
    });
    return null;
  }

  // The skills a task's handoff names that this agent has: their full instructions, loaded now. A
  // named skill the agent does not have is not loaded (an agent can only use its own skills), and
  // the run details show both.
  // Discovery (graph.ts isDiscovery): the agent finds the code itself, read-only. With a checkout the user
  // granted it (main/access), it searches and reads line ranges through the access gate, which checks the
  // permission, the folder and the exclusions at each use and records it. Without one, it may ask for any
  // team-workspace file. With the code graph (agent has the Graphify skill, a graph exists), it also gets a
  // short map and excerpts of where to look; only its worker gets the map, the reviewer gets the excerpts.
  private async useGraph(task: PlanTask, agent: TeamAgent | undefined): Promise<void> {
    const graphWanted = Boolean(this.o.graph && agent && task.handoff && wantsGraph(task, agent.skills ?? []));
    if (!isDiscovery(task) && !graphWanted) return;
    task.discovery = true;
    const gate = this.o.computer;
    const folder = agent && gate ? gate.folders(agent.agentKey)[0] : undefined;
    const root = folder?.path ?? this.o.workspace;
    const prefix = folder ? `${folder.id}/` : "";
    const read = folder && gate && agent
      ? (rel: string) => { const r = gate.read(agent.agentKey, agent.name, `${folder.id}/${rel}`); return r.ok ? r.content.replace(/^--- [^\n]* ---\n/, "") : null; }
      : fileReader(root);
    const howTo = folder
      ? `Find the code yourself in the checkout (folder ${folder.id}): search with a need of kind "search" (a symbol, a word or part of a file name), then read only the lines you need with kind "computer" and ref "${folder.id}/<path>#L<from>-<to>". Put several needs in one answer. In your brief, cite each finding as path, symbol and line range, for example "${folder.id}/team/plan.ts#L40-60 parsePlan".`
      : `You may ask for any of these project files (read-only) with <orqestra-need> kind "file". Ask once, for all you need:\n${this.knownFiles().join(", ")}`;
    this.graphNotes.set(task.id, { id: "discovery", name: "Finding the code", instructions: howTo });
    if (!graphWanted) return;
    const ctx = await this.o.graph!.context(root, graphQuestion(task), { wantTests: wantsTests(task) })
      .catch((error: unknown) => ({ status: "unavailable" as const, files: [], lines: [], refreshed: false, ms: 0, note: `Graphify could not answer (${String((error as Error)?.message ?? error).slice(0, 120)}).` }));
    this.o.emit({ type: "graph", taskId: task.id, status: ctx.status, files: ctx.files, refreshed: ctx.refreshed, ms: ctx.ms, note: ctx.note });
    if (ctx.status !== "used" || !ctx.files.length) return;
    const tests = relatedTests(read, ctx.files, codeFiles(root, SKIP));
    this.graphFound.set(task.id, [...graphExcerpts(read, ctx.files, ctx.spots ?? []), ...tests].map((e) => ({ path: `${prefix}${e.path}`, content: e.content })));
    const lines = [...ctx.lines, ...tests.map((t) => `- ${t.path}: tests that import the files above`)].map((l) => l.replace(/^- /, `- ${prefix}`));
    this.graphNotes.set(task.id, { id: "graphify-map", name: "Code map (Graphify)", instructions: `${graphInstructions({ ...ctx, lines })}\n\n${howTo}` });
  }

  // The graph's excerpts go in as source the agent works from, so the reviewer gets the same lines as evidence.
  private addGraphSource(task: PlanTask, resolved: ResolvedHandoff): void {
    for (const e of this.graphFound.get(task.id) ?? []) {
      if (resolved.attachments.some((a) => a.path.toLowerCase() === e.path.toLowerCase())) continue;
      resolved.attachments.push({ path: e.path, content: e.content, source: "an excerpt the code graph found", why: "Where the code graph points; verify it", full: false });
    }
  }

  // Files approved research before this task names beyond its deliverables: it may read (on request) and change
  // them, and delivers only those it changes. Told once, in the handoff; the reviewer reviews them like the rest.
  private addResearchedFiles(task: PlanTask, resolved: ResolvedHandoff): void {
    if (task.open || task.discovery) return;
    const { plan, workspace } = this.o;
    const research = ancestors(plan, task).filter((t) => t.discovery && this.outputs.has(t.id));
    if (!research.length) return;
    const text = readFiles(workspace, research.flatMap((t) => this.outputs.get(t.id)!.files), Number.MAX_SAFE_INTEGER).map((f) => f.content).join("\n");
    const extra = researchedFiles(text, listFiles(workspace), plan, task);
    if (!extra.length) return;
    task.extra = extra;
    this.notices.push(`Task ${task.id} may also change ${extra.join(", ")}: named by the approved research (${research.map((t) => t.id).join(", ")}).`);
    resolved.provided.push(`The approved research (${research.map((t) => t.id).join(", ")}) also names these existing files. You may change any of them if the change needs it; deliver only the ones you change (as an edit block). Ask for their content with kind "file": ${extra.join(", ")}`);
  }

  // Phase 7 (execution.ts ContextMemo): earlier answers to this task's file requests, still valid for this agent's access.
  private reuseContext(task: PlanTask, agent: TeamAgent, resolved: ResolvedHandoff): void {
    if (!this.memo.size(task.id)) return;
    const access = accessFingerprint(agent, this.o.computer?.describe(agent.agentKey));
    const { reused, dropped } = this.memo.take(task.id, access, (paths) => fileVersions(this.o.workspace, paths));
    this.stats.contextReused += reused.length;
    this.stats.contextDropped += dropped;
    for (const e of reused) if (!resolved.provided.includes(e.text)) resolved.provided.push(`${e.text}\n(Given to this task earlier in this run; the file has not changed since.)`);
  }

  // Phase 7: the versions of the project files this task builds on but does not write (its references and the files it
  // was given), checked again right before it writes (a parallel task's change to them means redo, not overwrite).
  private noteReads(task: PlanTask, resolved: ResolvedHandoff): void {
    if (task.open) return;
    const writes = new Set(writeSet(task));
    // Tool mode: the dependency manifest and lockfile are merged, not written over (tool-workspace.ts toolDelivery), so a
    // sibling that adds a library does not send this task back to redo its work.
    const merged = (p: string) => Boolean(this.o.agentTools) && (MANIFEST.test(p) || LOCKFILE.test(p));
    const sources = resolved.attachments.filter((a) => !writes.has(a.path.toLowerCase()) && !GRANTED_REF.test(a.path) && !merged(a.path));
    const fallback = fileVersions(this.o.workspace, sources.filter((a) => !a.version).map((a) => a.path));
    this.readSeen.set(task.id, new Map(sources.map((a) => [a.path, a.version ?? fallback.get(a.path.toLowerCase()) ?? null])));
  }

  // The files the task writes, as its agent is shown them now (file-bases.ts).
  private showTargets(task: PlanTask, resolved: ResolvedHandoff): void {
    if (task.open) return;
    const versions = new Map(resolved.attachments.flatMap((a) => a.version ? [[a.path.toLowerCase(), a.version] as const] : []));
    this.bases.show(task.id, [...task.deliverables, ...(task.extra ?? [])], versions);
  }

  private readsChanged(task: PlanTask): boolean {
    const reads = [...(this.readSeen.get(task.id) ?? [])].filter(([p]) => this.writerOf.get(p.toLowerCase()) !== task.id);
    const now = fileVersions(this.o.workspace, reads.map(([p]) => p));
    return reads.some(([p, v]) => now.get(p.toLowerCase()) !== v);
  }

  // The handoff resolved on the files as they are now.
  private readAgain(task: PlanTask, worker: TeamAgent, budget: number): ResolvedHandoff {
    const resolved = resolveHandoff(this.o.plan, task, this.o.workspace, this.outputs, budget, this.o.virtualResources, this.mayReadWorkspace(worker), this.libraryReader(worker));
    this.pictures.set(task.id, (resolved.pictures ?? []).slice(0, MAX_TASK_PICTURES));
    this.addGraphSource(task, resolved);
    this.addResearchedFiles(task, resolved);
    this.addCommunication(task, resolved);
    this.noteReads(task, resolved);
    this.showTargets(task, resolved);
    return resolved;
  }

  // Phase 7: why a task may not start next to the running ones (execution.ts clashWith), or null.
  private clash(task: PlanTask, running: Iterable<string>, files: Set<string>): { taskId: string; file: string; kind: "file" | "dependency" } | null {
    const read = (p: string) => readFiles(this.o.workspace, [p], Number.MAX_SAFE_INTEGER)[0]?.content ?? null;
    const shape = (t: PlanTask) => ({ id: t.id, writes: [...new Set([...writeSet(t), ...this.claims.held(t.id)])], reads: readSet(t, read, files) });
    const others = [...running].map((id) => this.o.plan.tasks.find((t) => t.id === id)).filter((t): t is PlanTask => Boolean(t)).map(shape);
    if (!others.length) return null;
    const me = shape(task);
    // A task whose files are written and under review may be read: only writing the same file waits. If its review
    // rejects, the fix changes the files and a dependent that read them redoes or re-checks its work (version checks).
    const inReview = others.filter((o) => this.provisional.has(o.id));
    for (const o of inReview) { const same = me.writes.find((f) => o.writes.includes(f)); if (same) return { taskId: o.id, file: same, kind: "file" }; }
    return clashWith(me, others.filter((o) => !this.provisional.has(o.id)));
  }

  // The task a review rejected and none has approved since: this one, or one it builds on (directly or through others);
  // null when there is none. A task that failed, is blocked or was stopped is left to the dependency rule in schedule.
  private rejectedUnder(id: string, seen = new Set<string>()): PlanTask | null {
    if (seen.has(id)) return null;
    seen.add(id);
    const task = this.o.plan.tasks.find((t) => t.id === id);
    if (!task) return null;
    if (this.rejected.has(id) && ["waiting", "queued", "working", "waiting_context", "reviewing"].includes(this.status.get(id) ?? "")) return task;
    for (const d of task.dependsOn) { const found = this.rejectedUnder(d, seen); if (found) return found; }
    return null;
  }

  // Ready for a dependent: finished, or delivered and under its first review (the review runs alongside; see provisional),
  // and not resting on work a review rejected.
  private readyForDependents(id: string): boolean {
    const status = this.status.get(id) ?? "";
    return (["done", "unverified"].includes(status) || (status === "reviewing" && this.provisional.has(id))) && !this.rejectedUnder(id);
  }

  // After a task wrote a new version: every dependent that already finished on an older version of a file it read is
  // told what changed and why, and checks its own work against it (recheck). A dependent still working sees the change
  // in the version check before it writes, and redoes its answer then.
  private markStaleDependents(task: PlanTask, written: string[], why: string[]): void {
    const now = fileVersions(this.o.workspace, written);
    for (const t of this.o.plan.tasks) {
      if (!t.dependsOn.includes(task.id)) continue;
      const state = this.status.get(t.id);
      if (!["reviewing", "done", "unverified"].includes(state ?? "")) continue;
      const reads = this.readSeen.get(t.id);
      const touched = written.filter((p) => reads?.has(p) && reads.get(p) !== now.get(p.toLowerCase()));
      if (!touched.length) continue;
      const note = `Task "${task.title}" changed ${touched.join(", ")} after you used ${touched.length === 1 ? "it" : "them"}${why.length ? `, because a review found: ${why.slice(0, 4).join("; ")}` : ""}. Check your files against the new version and change only what this affects. If nothing you wrote depends on the change, deliver your files unchanged.`;
      this.recheck.set(t.id, [...(this.recheck.get(t.id) ?? []), note]);
      this.notices.push(`${t.title}: re-checked after ${task.title} changed ${touched.join(", ")}.`);
      const version = this.versions.get(task.id) ?? 0;
      this.o.emit({ type: "share", share: { key: `recheck-${task.id}-${t.id}-${version}`, from: task.id, fromAgent: task.title.slice(0, 48), to: [t.id], topic: "note", title: `${task.title} changed after review`.slice(0, 100), content: note.slice(0, 1200), files: touched, version } });
    }
  }

  // Dependents marked for a re-check start again once they are not running: with the change as their problem, and their
  // own files as the version to check. Returns true when one was reopened.
  private reopenRechecks(running: Map<string, Promise<void>>): boolean {
    let reopened = false;
    for (const [id, notes] of [...this.recheck]) {
      if (running.has(id)) continue;
      const t = this.o.plan.tasks.find((x) => x.id === id);
      const state = this.status.get(id);
      this.recheck.delete(id);
      if (!t || (state !== "done" && state !== "unverified")) continue;
      const files = readFiles(this.o.workspace, [...t.deliverables, ...(t.extra ?? [])], Number.MAX_SAFE_INTEGER).map((f) => ({ path: f.path, content: f.content }));
      this.carryBack(t, notes, files);
      this.rechecking.set(id, state);
      this.set(t, "waiting", null, 0, `Re-checking: ${notes[0]!.slice(0, 200)}`);
      reopened = true;
    }
    return reopened;
  }

  // Phase 7: the run's code changes checked together (execution.ts integrationCheck), once the run has nothing running.
  // A problem goes back to the task that should fix it (once per task, within the budget, and reviewed again); with no
  // redo left the task fails with the problem. Returns true when a task was reopened.
  // The project's tests, run by the app (test-check.ts) after the run's tasks passed. A failing test sends the tasks
  // whose files the output names (else the ones that wrote the tests) back once, with the output; then the tests run
  // again. Returns true when a task was sent back.
  // A fix that cannot be asked for because the budget is spent: the task waits with what was found, and a resume
  // makes the fix. Running out of requests is not a failed task.
  private holdForBudget(task: PlanTask, problems: string[]): void {
    this.checkpoint(task, { findings: problems, files: this.outputs.get(task.id)?.files ?? [], pending: ["Fix the findings", "Pass review"] });
    this.carry.set(task.id, { problems, files: readFiles(this.o.workspace, this.outputs.get(task.id)?.files ?? [], Number.MAX_SAFE_INTEGER).map((f) => ({ path: f.path, content: f.content })) });
    const message = this.budgetMessage();
    this.set(task, "blocked", null, 0, message, { kind: "limit", title: "Paused: the budget is used up before this task's problems could be fixed.", detail: `${message} ${problems.join(" ")}`.slice(0, 1500) }, "halted");
  }

  // A run whose project does not build is not done, however its reviews went.
  private async checkBuild(): Promise<boolean> {
    const { workspace } = this.o;
    if (!this.o.checks || !availableChecks(workspace).includes("build")) return false;
    const r = await this.runCheck("build");
    // No code (checks switched off, no sandbox): the build did not run, and the run says so.
    this.build = r.code === null ? null : r;
    const label = `The project's build, run by the app ${this.o.checks.mode === "local" ? "on this computer (local checks on)" : "in a locked container"}: ${r.note}`.slice(0, 300);
    if (r.code === null || r.ok) {
      for (const id of new Set(this.writerOf.values())) {
        const into = r.ok ? this.passedChecks : this.blockedChecks;
        into.set(id, [...(into.get(id) ?? []).filter((c) => !c.startsWith("The project's build")), label]);
      }
      return false;
    }
    const written = [...this.writerOf.keys()];
    const blamed = blamedFiles({ state: "failed", note: r.note, suites: [{ kind: "node", root: "", files: [], state: "failed", passed: 0, failed: 0, output: r.output, note: r.note }] }, written).map((f) => this.writerOf.get(f.toLowerCase())!).filter(Boolean);
    const owners = [...new Set(blamed.length ? blamed : [...this.codeWriters.values()])];
    return this.sendBack(owners, this.buildRedone, `The project's build fails when the app runs it (${r.note}). Output:\n${r.output.slice(-1800)}`, "Fix your files so the project builds; keep the rest as it is.", `The project's build fails: ${r.note}`, { title: "The project's build fails when the app runs it.", detail: r.output, finding: r.note, by: "The project's build" });
  }

  // The tasks responsible for a failing check of the whole project are sent back once with its output; with no round left
  // they fail (or wait, when only the budget holds the round back). A failing check is never shown as finished.
  private sendBack(owners: string[], redone: Set<string>, problem: string, fix: string, summary: string, failed: { title: string; detail: string; finding: string; by: string }): boolean {
    const { workspace, plan } = this.o;
    let reopened = false;
    for (const id of owners) {
      const t = plan.tasks.find((x) => x.id === id);
      if (!t || !["done", "unverified"].includes(this.status.get(id) ?? "")) continue;
      const problems = [problem, fix];
      this.failedChecks.set(id, problems.slice(0, 1));
      if (this.active_ && !redone.has(id) && !this.outOfBudget() && !this.stopped) {
        redone.add(id);
        this.followUpRedo.add(id);
        const files = readFiles(workspace, this.outputs.get(id)?.files ?? [], Number.MAX_SAFE_INTEGER).map((f) => ({ path: f.path, content: f.content }));
        if (!this.reviewedFiles.has(id)) this.reviewedFiles.set(id, files);
        this.carryBack(t, problems, files);
        this.set(t, "waiting", null, 0, summary.slice(0, 300));
        reopened = true;
        continue;
      }
      if (this.active_ && !redone.has(id) && !this.stopped && this.outOfBudget()) { this.holdForBudget(t, problems); continue; }
      this.set(t, "failed", null, 0, summary.slice(0, 300), { kind: "review_rejected", title: failed.title, detail: failed.detail.slice(-1500), findings: [failed.finding.slice(0, 300)], reviewer: failed.by });
    }
    return reopened;
  }

  private async checkTests(): Promise<boolean> {
    this.testsDirty = false;
    if (!this.o.tests && !this.o.checks) return false;
    if (await this.checkBuild()) return true;
    const { workspace, plan } = this.o;
    const files = listFiles(workspace, 2000);
    const suites = findSuites(files, (p) => readFiles(workspace, [p], 200_000)[0]?.content ?? null);
    if (!suites.length) return false;
    this.o.emit({ type: "tests", running: true });
    // Without Docker, the same runner the authors use (step 1) when the project turned local checks on; else not run.
    const local = this.o.checks?.mode === "local" && !this.o.tests?.docker?.available() && availableChecks(workspace).includes("test");
    const result = local ? await this.localTests(suites) : await runTests(this.o.tests?.docker ?? null, workspace, suites, this.o.tests?.extraInstall ?? []);
    this.tests = result;
    this.o.emit({ type: "tests", result });
    const label = `The project's tests, run by the app ${local ? "on this computer (local checks on)" : "in a locked container without network"}: ${result.note}`.slice(0, 300);
    const touched = [...new Set([...this.writerOf.values()])];
    if (result.state !== "failed") {
      for (const id of touched) {
        const t = plan.tasks.find((x) => x.id === id);
        const status = this.status.get(id) ?? "";
        if (!t || !["done", "unverified"].includes(status)) continue;
        if (result.state === "passed") this.passedChecks.set(id, [...(this.passedChecks.get(id) ?? []).filter((c) => !c.startsWith("The project's tests")), label]);
        else this.blockedChecks.set(id, [...(this.blockedChecks.get(id) ?? []).filter((c) => !c.startsWith("The project's tests")), label]);
        this.publishResult(t, status);
      }
      return false;
    }
    const written = [...this.writerOf.keys()];
    const blamed = blamedFiles(result, written).map((f) => this.writerOf.get(f.toLowerCase())!).filter(Boolean);
    const testWriters = result.suites.filter((s) => s.state === "failed").flatMap((s) => s.files).map((f) => this.writerOf.get(f.toLowerCase())).filter((x): x is string => Boolean(x));
    const owners = [...new Set(blamed.length ? blamed : testWriters.length ? testWriters : [...this.codeWriters.values()])];
    const output = result.suites.filter((s) => s.state === "failed").map((s) => `${s.root || "project"}:\n${s.output.slice(-1800)}`).join("\n\n");
    return this.sendBack(owners, this.testsRedone, `The project's tests fail when the app runs them (${result.note}). Output:\n${output}`, "Fix your files so the tests pass. Change a test only if it is yours and it is wrong; keep the rest as it is.", `The project's tests fail: ${result.note}`, { title: "The project's tests fail when the app runs them.", detail: output, finding: result.note, by: "The project's tests" });
  }

  private integrate(): boolean {
    this.integrationDirty = false;
    const { workspace, plan } = this.o;
    const files = listFiles(workspace, 2000);
    const real = new Map(files.map((f) => [f.toLowerCase(), f]));
    const read = (p: string) => readFiles(workspace, [real.get(p.toLowerCase()) ?? p], Number.MAX_SAFE_INTEGER)[0]?.content ?? null;
    let result = integrationCheck({ files, read, written: this.codeWriters });
    const notPassed = plan.tasks.filter((t) => ["failed", "blocked", "stopped"].includes(this.status.get(t.id) ?? "") && writeSet(t).some(isCode));
    if (result.state !== "failed" && notPassed.length && result.state !== "not_run") result = { ...result, state: "blocked", note: `${result.note} Task ${notPassed.map((t) => t.id).join(", ")} did not pass, so the combined result cannot be verified yet.` };
    this.integration = result;
    this.o.emit({ type: "integration", result });
    const writers = [...new Set(this.codeWriters.values())];
    const owners = new Map<string, string[]>();
    for (const p of result.problems) {
      if (p.owner) owners.set(p.owner, [...(owners.get(p.owner) ?? []), p.text]);
      else this.notices.push(`Integration check: ${p.text}`);
    }
    let reopened = false;
    for (const id of writers) {
      const t = plan.tasks.find((x) => x.id === id);
      if (!t) continue;
      const status = this.status.get(id) ?? "";
      if (!["done", "unverified"].includes(status)) continue;
      const mine = owners.get(id);
      const label = `Integration check of the run's files together (${result.checked} import${result.checked === 1 ? "" : "s"})`;
      const keep = (this.passedChecks.get(id) ?? []).filter((c) => !c.startsWith("Integration check"));
      this.blockedChecks.set(id, (this.blockedChecks.get(id) ?? []).filter((c) => !c.startsWith("Integration check")));
      if (!mine) {
        if (result.state === "passed") this.passedChecks.set(id, [...keep, label]);
        if (result.state === "blocked") this.blockedChecks.set(id, [...(this.blockedChecks.get(id) ?? []), `Integration check: ${result.note}`.slice(0, 200)]);
        if (result.state === "passed" || result.state === "blocked") this.publishResult(t, status);
        continue;
      }
      this.passedChecks.set(id, keep);
      const problems = mine.map((m) => `The app's integration check: ${m}`);
      if (this.active_ && !this.integrationRedone.has(id) && !this.outOfBudget() && !this.stopped) {
        this.integrationRedone.add(id);
        this.followUpRedo.add(id);
        if (!this.reviewedFiles.has(id)) this.reviewedFiles.set(id, readFiles(workspace, this.outputs.get(id)?.files ?? [], Number.MAX_SAFE_INTEGER).map((f) => ({ path: f.path, content: f.content })));
        this.integrationPending.add(id);
        this.stats.integrationRedos += 1;
        const files = readFiles(workspace, this.outputs.get(id)?.files ?? [], Number.MAX_SAFE_INTEGER).map((f) => ({ path: f.path, content: f.content }));
        this.carryBack(t, [...problems, "Fix it in your files so they fit the project's other files; keep the rest as it is."], files);
        this.failedChecks.set(id, problems);
        this.set(t, "waiting", null, 0, `The integration check found a problem: ${mine[0]}`);
        reopened = true;
        continue;
      }
      this.failedChecks.set(id, problems);
      if (this.active_ && !this.integrationRedone.has(id) && !this.stopped && this.outOfBudget()) { this.holdForBudget(t, problems); continue; }
      this.set(t, "failed", null, 0, mine[0], { kind: "review_rejected", title: "The app's integration check found that this task's files do not fit the project's other files.", detail: mine.join(" "), findings: mine, reviewer: "The app's integration check" });
    }
    return reopened;
  }

  // New files that nothing in the product uses (unused.ts): a feature built, approved and never connected. Once per run
  // one task is sent back to connect them all: the one that made a file the product starts from, else the last one that
  // made an unused file, which may then change those start files too. Nothing here fails a task: what is still not
  // connected is said in the run's result. Returns true when a task was sent back.
  private connect(): boolean {
    this.connectDirty = false;
    this.unconnected = [];
    this.connection = { checked: false, unconnected: [], entries: [] };
    const { workspace, plan } = this.o;
    for (const [id, checks] of this.blockedChecks) this.blockedChecks.set(id, checks.filter((c) => !c.startsWith("Not connected")));
    const settled = (t: PlanTask) => ["done", "unverified"].includes(this.status.get(t.id) ?? "") || (this.soloPending.has(t.id) && this.status.get(t.id) === "reviewing");
    // A task that did not pass may be the one that connects the rest; a direct request to one agent is the person's own.
    if (!plan.tasks.every((t) => !t.open && settled(t))) return false;
    const files = listFiles(workspace, 5000, { skip: SKIP, depth: 12 });
    if (files.length >= 5000) return false;
    const read = (p: string) => readFiles(workspace, [p], 400_000)[0]?.content ?? null;
    const { unused, entries } = unusedFiles({ files, read, created: this.created });
    // No start files: nothing to judge (no new code) or the product loads files by pattern, so "connected" is never claimed.
    this.connection = { checked: entries.length > 0, unconnected: unused.map((u) => u.path).slice(0, 20), entries: entries.slice(0, 3) };
    if (!unused.length) return false;
    const makerOf = (p: string) => plan.tasks.find((t) => t.id === this.writerOf.get(p.toLowerCase()));
    const makers = unused.map((u) => makerOf(u.path)).filter((t): t is PlanTask => Boolean(t));
    const from = entries.find((e) => makerOf(e));
    const task = from ? makerOf(from) : [...plan.tasks].reverse().find((t) => makers.includes(t));
    // In a shared project a file outside the plan may be a teammate's: it is not taken here.
    const mayAsk = task && (from || !this.o.writeGuard) && !this.connectTried && this.active_ && !this.stopped && !this.outOfBudget() && this.requests.left(this.committed) >= CONNECT_RESERVE;
    if (task && mayAsk) {
      this.connectTried = true;
      if (!from) {
        const own = new Set(writeSet(task));
        task.extra = [...(task.extra ?? []), ...entries.filter((e) => !own.has(e.toLowerCase())).slice(0, 3)];
        // The versions it works from now include those files.
        this.bases.forget(task.id);
        this.notices.push(`Task ${task.id} may also change ${task.extra.join(", ")}, to connect what this run built.`);
      }
      const mine = from ? entries.filter((e) => makerOf(e) === task) : task.extra!;
      const list = unused.slice(0, 8).map((u) => {
        const content = read(u.path) ?? "";
        const names = isCode(u.path) ? [...exportsOf(content).names].slice(0, 12) : [];
        return `- ${u.path}${u.onlyTests ? " (only a test uses it)" : ""}${names.length ? `, which exports ${names.join(", ")}` : ""}${makerOf(u.path) === task ? "" : `:\n${content.slice(0, 3000)}`}`;
      });
      const problems = [
        `The app's check of the whole result: this run made files that nothing in the product uses, so what they do cannot be reached by the person who uses it:\n${list.join("\n")}`,
        `Connect them from ${mine.slice(0, 4).join(", ")}: import, link or call them where the product should use them, so the feature works for the person. Keep the rest as it is. If the plan says that one of them is to be connected later or used on its own, leave it and say so.`,
      ];
      const delivered = readFiles(workspace, [...new Set([...(this.outputs.get(task.id)?.files ?? []), ...(task.extra ?? [])])], Number.MAX_SAFE_INTEGER).map((f) => ({ path: f.path, content: f.content }));
      // With one builder nothing has been reviewed yet, so the change does not count as a small one to reviewed work.
      if (!this.soloPending.has(task.id)) {
        this.followUpRedo.add(task.id);
        if (!this.reviewedFiles.has(task.id)) this.reviewedFiles.set(task.id, delivered);
      }
      const kept = Object.fromEntries(Object.entries(this.approvedVersion()).flatMap(([name, map]) => (map.has(task.id) ? [[name, map.get(task.id)]] : [])));
      const by = this.deliveredBy.get(task.id)?.id;
      this.connecting = { taskId: task.id, status: this.status.get(task.id)!, files: delivered, versions: [...fileVersions(workspace, delivered.map((f) => f.path))], kept: { ...kept, ...(by ? { by } : {}) } };
      this.soloPending.delete(task.id);
      this.stats.integrationRedos += 1;
      this.carryBack(task, problems, delivered);
      this.set(task, "waiting", null, 0, `Connecting ${unused.map((u) => u.path).join(", ")}: nothing in the product uses ${unused.length === 1 ? "it" : "them"} yet`.slice(0, 300));
      return true;
    }
    this.unconnected = unused;
    const text = (u: UnusedFile) => `${u.path} is not connected: ${u.onlyTests ? "only a test uses it" : "nothing in the product uses it"}.`;
    const was = this.integration;
    this.integration = {
      state: was?.state === "failed" ? "failed" : "blocked", checked: was?.checked ?? 0,
      problems: [...(was?.problems ?? []), ...unused.map((u) => ({ file: u.path, target: null, text: text(u), owner: makerOf(u.path)?.id ?? null }))],
      note: [was?.state === "failed" ? was.note : "", `${unused.length} new file${unused.length === 1 ? " is" : "s are"} not connected to the product.`].filter(Boolean).join(" "),
    };
    this.o.emit({ type: "integration", result: this.integration });
    for (const t of new Set(makers)) {
      this.blockedChecks.set(t.id, [...(this.blockedChecks.get(t.id) ?? []), `Not connected: ${unused.filter((u) => makerOf(u.path) === t).map((u) => u.path).join(", ")}`.slice(0, 200)]);
      const status = this.status.get(t.id) ?? "";
      if (["done", "unverified"].includes(status)) this.publishResult(t, status);
    }
    return false;
  }

  // The attempt to connect a feature ended. If it did not pass, the task's earlier version, which had passed, is put back
  // and the task keeps the status it had; a file somebody else changed meanwhile is left as it is.
  private keepApproved(task: PlanTask): void {
    const was = this.connecting;
    const status = this.status.get(task.id) ?? "";
    if (was?.taskId !== task.id || ["waiting", "queued", "waiting_context", "working", "stopped"].includes(status)) return;
    this.connecting = null;
    // Saved at once: an attempt that is over is not made again after a restart.
    this.persist();
    if (!["failed", "blocked"].includes(status)) return;
    const { workspace } = this.o;
    const paths = was.files.map((f) => f.path);
    const now = fileVersions(workspace, paths);
    const current = new Map(readFiles(workspace, paths, Number.MAX_SAFE_INTEGER).map((f) => [f.path.toLowerCase(), f.content]));
    const back = was.files.filter((f) => { const k = f.path.toLowerCase(); return current.get(k) !== f.content && now.get(k) === this.bases.shown(task.id, k)?.version; });
    if (back.length) {
      this.o.snapshot?.before(back.map((f) => f.path));
      const saved = writeFiles(workspace, back);
      for (const f of saved) this.written.set(f.path.toLowerCase(), f);
      this.bases.wrote(task.id, back);
      this.versions.set(task.id, (this.versions.get(task.id) ?? 0) + 1);
      this.o.emit({ type: "files", taskId: task.id, files: saved });
      this.integrationDirty = true;
      this.testsDirty = true;
    }
    for (const [name, map] of Object.entries(this.approvedVersion())) {
      const value = (was.kept as Record<string, unknown>)[name];
      if (value === undefined) map.delete(task.id); else map.set(task.id, value);
    }
    const by = this.o.agents.find((a) => a.id === was.kept.by);
    if (by) this.deliveredBy.set(task.id, by); else this.deliveredBy.delete(task.id);
    // Review changes compares the files with what was delivered last: record the version put back, and that it was
    // approved, else it says the files changed after the run and they can never be applied.
    const author = this.deliveredBy.get(task.id) ?? this.o.agents.find((a) => a.id === this.holderOf.get(task.id));
    // Only the task's own delivery: a start file it was also allowed to change for the connection was never reviewed.
    const own = new Set((this.outputs.get(task.id)?.files ?? []).map((p) => p.toLowerCase()));
    const reviewed = back.filter((f) => own.has(f.path.toLowerCase()));
    if (reviewed.length) this.o.computer?.delivered(task.id, author?.agentKey, author?.name ?? "", reviewed.map((f) => f.path));
    for (const name of this.approvedBy.get(task.id) ?? []) {
      const reviewer = this.o.agents.find((a) => a.name === name);
      if (reviewer) this.o.emit({ type: "review", taskId: task.id, reviewerId: reviewer.id, approved: true, problems: [] });
    }
    this.failedChecks.delete(task.id);
    this.connectDirty = true;
    if (was.status === "reviewing") { this.soloPending.add(task.id); this.provisional.add(task.id); this.finalDirty = true; }
    this.set(task, was.status as TaskStatus, this.holderOf.get(task.id) ?? null, 0, "Connecting the new files did not pass, so the version from before was kept.");
  }

  // Phase 7.1: a file a reviewer may read on request (compact context): the task's own files and the files its handoff
  // makes readable, as they are now in the project; nothing else.
  private reviewReadable(task: PlanTask, ref: string): string | null {
    const key = ref.replace(/\\/g, "/").toLowerCase();
    const allowed = new Set([...readableFiles(this.o.plan, task), ...writeSet(task)].map((f) => f.toLowerCase()));
    if (!allowed.has(key)) return null;
    const real = listFiles(this.o.workspace, 2000).find((f) => f.toLowerCase() === key);
    return real ? readFiles(this.o.workspace, [real], this.limits.contextChars)[0]?.content ?? null : null;
  }

  // Whether an agent runs on the AI pool: a pool of two or more AIs, and the agent not on an Add AI connection
  // (an API key the person chose for it, billed per use, stays with that agent).
  private pooled(agent: TeamAgent | undefined): boolean {
    return Boolean(agent) && (this.o.pool?.length ?? 0) > 1 && !isConnectionId(agent!.tool);
  }

  private poolLeft(): boolean {
    return (this.o.pool ?? []).some((t) => this.allowed(t) && !this.exhausted.has(t) && !this.out.has(t));
  }

  // The AI an agent works on for this request (see RunOptions.pool).
  private seat(agent: TeamAgent, avoid: string[] = [], task?: PlanTask, attempt = 1): TeamAgent {
    if (!this.pooled(agent) || (task && this.selected.get(task.id) === agent.id)) return agent;
    if (this.o.routing === "automatic" && task && this.o.router) {
      const left = this.o.usageLeft?.() ?? {};
      const candidates = (this.o.pool ?? []).filter((tool) => this.allowed(tool) && !avoid.includes(tool) && !this.exhausted.has(tool as ToolId) && !this.out.has(tool)).flatMap((tool) => {
        const models = this.o.toolModels?.[tool] ?? [];
        const available = models.filter((model) => this.allowed(tool, model.id) && model.id !== "auto" && model.id !== "default");
        const strengths: NonNullable<RoutingCandidate["strengths"]> = tool === "codex" ? ["code", "test", "security", "data"] : tool === "claude" ? ["chat", "writing", "research", "design", "security"] : tool === "gemini" ? ["chat", "research"] : ["chat"];
        return (available.length ? available : [{ id: "default", efforts: [] }]).map((model) => ({
          provider: tool, model: model.id, efforts: model.efforts, tier: model.id === "default" ? "standard" as const : modelTier(model.id),
          quotaRemaining: left[tool as ProviderId] ?? null,
          activeRequests: this.load.get(tool) ?? 0,
          requestsUsed: this.used.get(tool) ?? 0,
          strengths,
        }));
      });
      const need = routingNeed("automatic", task, "worker", Math.max(0, attempt - 1), this.o.projectNeed?.need);
      const choice = this.o.router.choose({ surface: "team", text: [task.title, task.goal, ...task.deliverables].join("\n"), deliverables: task.deliverables.length, dependencies: task.dependsOn.length, acceptanceChecks: task.handoff?.acceptance.length ?? 0, review: Boolean(task.review?.length), discovery: Boolean(task.discovery), panel: Boolean(task.panel), retryLevel: Math.max(0, attempt - 1), explicitNeed: need }, candidates, { avoid, minEffort: effortFloor(task, "worker", Math.max(0, attempt - 1), this.o.projectNeed?.need) });
      if (choice) return { ...agent, tool: choice.provider as ToolId, model: choice.model === "default" ? null : choice.model, effort: choice.effort, models: [], ready: true };
    }
    const tool = pickAI(this.o.pool!, { preferred: agent.tool, avoid, load: this.load, used: this.used, unavailable: (t) => !this.allowed(t as ToolId) || this.exhausted.has(t as ToolId) || this.out.has(t) });
    if (!tool || tool === agent.tool) return agent;
    // Another AI: its own default model and effort (the agent's are for its own AI).
    return { ...agent, tool, model: null, effort: null, models: [], ready: true };
  }

  // Who reviews a task: the tree's reviewer, and for a panel task one reviewer per connected AI, so Claude,
  // Codex and Gemini all read it at once. An AI with no agent in the tree reviews as "<AI> reviewer".
  private reviewersFor(task: PlanTask, worker: TeamAgent, level: ReviewLevel | null = null): { reviewers: TeamAgent[]; kinds: Map<string, Capability[]>; missing: string[]; options: Map<string, TeamAgent[]> } {
    const agents = this.team().filter(a => this.approvedForRetry(task,a));
    const reviewSkills = task.handoff?.reviewSkills ?? [];
    // A metered API reviewer does not stand in for one that ran out of usage (unless the person chose it on Retry).
    const paid = (a: TeamAgent) => this.selected.get(task.id) !== a.id && this.paidStandIn(a, { capabilities: ["review"], permissions: [], role: "Reviewer" });
    const usable = (a: TeamAgent) => a.ready !== false && !this.exhausted.has(a.tool) && !paid(a) &&
      (!this.o.playbook || !this.o.virtualResources || this.mayReadWorkspace(a)) &&
      reviewSkills.every((id) => this.liveSkills(a).some((skill) => skill.id === id));
    const planned: Capability[] = task.review?.length ? task.review : ["review"];
    // One reviewer: the code review only (a security review is planned, or the files call for one, at level 2).
    const wanted: Capability[] = level === 1 ? (planned.includes("review") ? ["review"] : planned.slice(0, 1)) : planned;
    const kinds = new Map<string, Capability[]>();
    const missing: string[] = [];
    const reviewers: TeamAgent[] = [];
    // One reviewer per kind of review, by capability; an agent with several review capabilities covers them at once.
    // A configured backup reviewer only after its primary's usage limit (phase 5 rule, phase 7.1 for reviews too): also
    // when the backup is on another tool than the author's, the primary reviews while it can.
    const reserve = (a: TeamAgent) => agents.some((p) => p.id !== a.id && (p.backups ?? []).includes(a.id) && !this.exhausted.has(p.tool));
    for (const kind of wanted) {
      const covering = reviewers.find((r) => capabilitiesOf(r).includes(kind));
      const r = covering ?? reviewerFor(worker, agents, kind, (a) => usable(a) && !reserve(a)) ?? reviewerFor(worker, agents, kind, usable);
      if (!r) { missing.push(kind === "security-review" ? "security review" : "code review"); continue; }
      if (!covering) reviewers.push(r);
      kinds.set(r.id, [...(kinds.get(r.id) ?? []), kind]);
    }
    // Two reviewers at level 2: a second, independent review by another agent that may review (another tool when there
    // is one) when the planned kinds gave only one.
    if (level === 2 && reviewers.length === 1) {
      const first = reviewers[0]!;
      const second = agents.filter((a) => a.id !== worker.id && a.id !== first.id && usable(a) && !reserve(a) && capabilitiesOf(a).some((k) => k === "review" || k === "security-review"))
        .sort((a, b) => Number(a.tool === worker.tool) - Number(b.tool === worker.tool) || Number(a.tool === first.tool) - Number(b.tool === first.tool) || byPriority(a, b))[0];
      if (second) { reviewers.push(second); kinds.set(second.id, capabilitiesOf(second).includes("review") ? ["review"] : ["security-review"]); }
    }
    // Phase 7.1: every qualified reviewer for a slot's kinds, in the order reviewerFor prefers (another tool than the
    // author's, the standard role, the configured priority). Never the author, never a reviewer that has a slot of its
    // own in this task (no duplicate review), and a configured backup only after its primary's usage limit.
    const options = new Map<string, TeamAgent[]>();
    for (const r of reviewers) {
      const need = kinds.get(r.id) ?? [];
      const others = new Set(reviewers.filter((x) => x.id !== r.id).map((x) => x.id));
      const list = qualified(agents.filter((a) => a.id !== worker.id && usable(a) && !others.has(a.id) && !reserve(a) && need.every((k) => capabilitiesOf(a).includes(k))), { capabilities: need, permissions: [], role: need.includes("security-review") ? "Security Reviewer" : "Reviewer" });
      const ordered = [...list.filter((a) => a.tool !== worker.tool), ...list.filter((a) => a.tool === worker.tool)];
      // Spread the plain code reviews (fix 5): when the code reviewers are busy, another free agent whose role reviews
      // (a Security Reviewer) may take one, so no review waits while a fitting reviewer is free.
      const family = need.length === 1 && need[0] === "review"
        ? agents.filter((a) => a.id !== worker.id && usable(a) && !others.has(a.id) && !reserve(a) && !list.includes(a) && capabilitiesOf(a).includes("security-review"))
        : [];
      options.set(r.id, [r, ...ordered.filter((a) => a.id !== r.id), ...family.filter((a) => a.id !== r.id)]);
    }
    if (!task.panel || reviewSkills.length) return { reviewers, kinds, missing, options };
    // A panel task: one reviewer per connected AI (Claude, Codex, Gemini), each with the review capability when the
    // tree has one on that AI. An AI with no such agent reviews as "<AI> reviewer".
    const usual = reviewers[0] ?? null;
    const tools = [...new Set([...(this.o.panelTools ?? []), ...(usual ? [usual.tool] : [])])];
    const panel: TeamAgent[] = [];
    for (const tool of tools) {
      if (!this.allowed(tool)) continue;
      const own = (usual && usual.tool === tool ? usual : null)
        ?? agents.filter((a) => a.tool === tool && a.id !== worker.id && capabilitiesOf(a).includes("review")).sort(byPriority)[0]
        ?? agents.filter((a) => a.tool === tool && a.id !== worker.id).sort(byPriority)[0];
      panel.push(own ?? { id: `panel-${tool}`, name: `${TOOL_NAME[tool] ?? tool} reviewer`, role: "Reviewer", priority: 9, tool, model: null, effort: null } as TeamAgent);
    }
    for (const r of panel) if (!kinds.has(r.id)) kinds.set(r.id, ["review"]);
    return { reviewers: panel.length ? panel : reviewers, kinds, missing, options: new Map() };
  }

  private skills(task: PlanTask, agent: TeamAgent, kind: "work" | "review"): LoadedSkill[] {
    const note = kind === "work" ? this.graphNotes.get(task.id) : undefined;
    const own = this.liveSkills(agent);
    const named = kind === "review" ? task.handoff?.reviewSkills ?? task.handoff?.skills ?? [] : [...(task.handoff?.skills ?? []), ...(task.handoff?.requiredSkills ?? [])];
    const wanted = kind === "work" ? neededSkills(own, `${task.title} ${task.goal}`, named) : [...new Set(named)];
    if (!wanted.length && !note) return [];
    const allowed = new Set(own.map((s) => s.id));
    const load = this.o.loadSkill ?? loadSkill;
    const loaded: LoadedSkill[] = note ? [note] : [];
    const refused: string[] = [];
    for (const id of wanted) {
      // Graphify's own instructions are for agents that run commands; the runner queries the graph instead.
      if (own.some((s) => s.id === id && isGraphSkill(s))) continue;
      const s = allowed.has(id) ? load(id) : null;
      if (s) loaded.push({ id, ...s });
      else refused.push(id);
    }
    this.o.emit({ type: "skills", taskId: task.id, agentId: agent.id, kind, loaded: loaded.map((s) => ({ id: s.id, name: s.name })), refused });
    return loaded;
  }

  // The brief goes to the window (the run card, and the Manager's next turn) and to later tasks.
  private keepBrief(task: PlanTask, brief: ReturnBrief): void {
    this.o.emit({ type: "brief", taskId: task.id, brief });
  }

  // Answers an agent's requests for context. Returns why the task cannot continue, or null when
  // everything was answered (or refused) and the agent can go on.
  private async answerNeeds(task: PlanTask, worker: TeamAgent, needs: ContextNeed[], asked: Set<string>, resolved: ResolvedHandoff, round: number): Promise<string | null> {
    const { plan, agents, workspace } = this.o;
    const waiting = needs.map((n) => n.ref).join("; ");
    this.ledger.contextRequests += needs.length;
    this.set(task, "waiting_context", worker.id, 0, `Waiting for context: ${waiting}`);
    // Reading a real codebase takes more looks than asking an earlier task.
    // A task with many source files gets more rounds: they are handed over in batches of up to six.
    const batches = Math.ceil(Math.max(0, (task.handoff?.references.length ?? 0) - 6) / 6);
    const maxRounds = task.discovery ? Math.max(DISCOVERY_ROUNDS, MAX_CONTEXT_ROUNDS + batches) : Math.max(this.o.computer || task.handoff?.tools?.length ? MAX_COMPUTER_ROUNDS : MAX_CONTEXT_ROUNDS, MAX_CONTEXT_ROUNDS + batches);
    // Discovery can always ask for one more file: after its last round it gets one turn to answer with what
    // it found, its gaps listed as unresolved, before the task escalates (item 5 benchmark, task D, round 6).
    if (task.discovery && round === maxRounds + 1) {
      resolved.provided.push(`${FINAL_TURN} Not given: ${waiting}.`);
      return null;
    }
    if (round > maxRounds) {
      return this.escalate(task, `Still missing after ${maxRounds} rounds of questions: ${waiting}`);
    }
    const briefs = new Map([...this.outputs].flatMap(([id, out]) => (out.brief ? [[id, out.brief] as const] : [])));
    const blockers: string[] = [];
    const userAsks: ContextNeed[] = [];
    const who = `${task.id}:${worker.id}`;
    const refusedBefore = new Set(this.accessRefused.get(who));
    let refusedAgain = false;
    // The first refusal is told to the agent, which may deliver without; asking for more of the same stops the task.
    const noAccess = (key: string) => {
      this.accessRefused.set(who, new Set([...(this.accessRefused.get(who) ?? []), key]));
      if (refusedBefore.size) refusedAgain = true;
    };
    // A file another, unfinished task writes is not refused and not asked for again: the task waits for that task and
    // starts again with the file (benchmark quality run, B-3: a test task asked three times for code still being written).
    const { wait: owners, adopt } = this.waitForOwners(task, needs, asked);
    // Already delivered (done, or under review): it becomes an earlier task of this one, so the file is given now. Built on
    // a version still under review, this task follows that review like any dependent (startedOnProvisional).
    for (const o of adopt) {
      task.dependsOn.push(o.owner.id);
      if (this.provisional.has(o.owner.id)) this.startedOnProvisional.add(task.id);
      this.o.emit({ type: "dependency-added", taskId: task.id, dependsOn: o.owner.id, file: o.file, reason: `task ${task.id} asked for ${o.file} during the run, which task ${o.owner.id} has delivered` });
    }
    if (owners.length) {
      for (const o of owners) {
        task.dependsOn.push(o.owner.id);
        this.o.emit({ type: "dependency-added", taskId: task.id, dependsOn: o.owner.id, file: o.file, reason: `task ${task.id} asked for ${o.file} during the run, which task ${o.owner.id} writes and has not finished` });
      }
      this.waitNote.set(task.id, `Waiting for ${owners.map((o) => `task ${o.owner.id}, which writes ${o.file}`).join(" and ")}; it starts again with the file once it is delivered.`);
      return WAIT_FOR_OWNER;
    }
    for (let need of needs) {
      if ((need.kind === "question" || need.kind === "decision") && !need.options?.length) { const options = optionsFromText(need.ref); if (options.length) need = { ...need, ref: withoutOptions(need.ref), options }; }
      const key = needKey(need.kind === "file" && this.o.virtualResources
        ? { ...need, ref: normalizeFolderRef(need.ref) } : need);
      if (asked.has(key)) {
        if (refusedBefore.has(key)) { refusedAgain = true; continue; }
        // A question it was told to look up itself and asks again: the granted folders did not have it, so the person is asked.
        // Phase 7 (found in the real app): likewise a decision asked again after the plan's text was given as its answer
        // (the plan only said to ask): without this it went round 8 times and then to the Manager.
        // PR 712: asked again, a decision with security, money, law or data at stake goes to the person, and a minor or
        // technical detail gets the Manager's decision again (the same one): neither goes round again.
        if ((need.kind === "question" || need.kind === "decision") && this.routeByMeaning(task, worker, need, workspace, resolved.provided, userAsks)) continue;
        if ((need.kind === "question" || need.kind === "decision") && this.codeAnswer(task, worker, need, workspace, briefs, resolved.provided)) continue;
        if ((need.kind === "question" || need.kind === "decision") && (need.kind === "decision" || this.lookedUp.get(task.id)?.has(key)) && this.o.decisions && this.o.projectId && routeQuestion(need.ref, need.options ?? []) === "simple") { userAsks.push(need); continue; }
        resolved.provided.push(`You asked again for ${need.ref}; it was answered above. Continue with what you have.`);
        continue;
      }
      asked.add(key);
      // Step 1: one of the project's fixed checks (install, typecheck, test), when they can run here. Any other "check" goes
      // on to the person's approved commands as before.
      if (need.kind === "check" && isCheckId(need.ref.trim().toLowerCase())) {
        const id = need.ref.trim().toLowerCase() as CheckId;
        if (!this.o.checks) { resolved.provided.push(`Not run: the project's checks cannot run here (no Docker, and local checks are off for this project). Deliver; the reviewer checks the code by reading it.`); continue; }
        const r = await this.runCheck(id);
        this.checksRun.set(task.id, [...(this.checksRun.get(task.id) ?? []), { label: r.note, ok: r.ok }].slice(-6));
        resolved.provided.push(`You asked to run ${id}: ${r.note}.\n${r.output}`);
        continue;
      }
      if (!task.open && await this.answerCapabilityNeed(task, worker, need, resolved)) continue;
      if (this.o.virtualResources && !task.open && need.kind === "file" && isAgentFolderRef(need.ref) && !need.ref.startsWith(RESOURCE_INDEX)) {
        this.giveFolderResult(task, worker, need, resolved);
        continue;
      }
      if ((need.kind === "search" || need.kind === "file") && need.ref.startsWith(RESOURCE_INDEX)) {
        this.giveIndexResult(task, worker, need, resolved);
        continue;
      }
      if (need.kind === "web") {
        resolved.provided.push(await this.webNeed(task, worker, need));
        continue;
      }
      if (need.kind === "computer" || need.kind === "check" || need.kind === "search") {
        if (need.kind !== "check") resolved.externalEvidence = true;
        resolved.provided.push(await this.computerNeed(task, worker, need, () => noAccess(key)));
        continue;
      }
      // A file asked for inside a granted folder ("<folder id>/path") is a computer read, whatever kind
      // the agent wrote: agents often call it a file.
      if (this.o.computer && need.kind === "file" && GRANTED_REF.test(need.ref)) {
        resolved.externalEvidence = true;
        resolved.provided.push(await this.computerNeed(task, worker, { ...need, kind: "computer" }, () => noAccess(key)));
        continue;
      }
      // A file the run folder does not have but the shared Workspace Library does: read there, with this agent's access.
      const inLibrary = need.kind === "file" ? this.libraryRef(task, worker, need.ref) : null;
      if (inLibrary) {
        resolved.externalEvidence = true;
        resolved.provided.push(await this.computerNeed(task, worker, { ...need, kind: "computer", ref: inLibrary }));
        continue;
      }
      // The same file when the folder is not shared and this agent may not read it.
      const unshared = need.kind === "file" ? safeRelativePath(need.ref.replace(/#L\d.*$/, "")) : null;
      if (unshared && !fileOwner(plan, unshared) && fileVersions(workspace, [unshared]).get(unshared.toLowerCase()) == null && this.o.library?.unshared(unshared)) {
        noAccess(key);
        resolved.provided.push(`Not given: ${unshared} is in the person's project folder, which ${worker.name} may not read. ${ONLY_PERSON}`);
        continue;
      }
      // Phase 6: first what other specialists shared that this task may see, then a still valid answer the person gave
      // earlier (no model call for either).
      if (need.kind !== "file") {
        const shared = fromShares(this.visibleShares(task), need.ref);
        if (shared) { resolved.provided.push(`You asked for ${need.ref}; task ${shared.from} (${shared.fromAgent}) shared [${shared.topic}] ${shared.title}: ${shared.content}${shared.files.length ? ` (files: ${shared.files.join(", ")})` : ""}`); continue; }
      }
      // A question that names its own task (or one that is not earlier) has nobody in the plan to answer it: with the
      // person's decisions available it goes to the person, instead of being refused (seen with a real model, R3).
      if ((need.kind === "decision" || need.kind === "question") && need.task && this.o.decisions && !ancestors(plan, task).some((t) => t.id === need.task)) need = { ...need, task: null };
      if ((need.kind === "decision" || need.kind === "question") && this.o.decisions && this.o.projectId) {
        // PR 712: the project's memory answers the same question also when it is asked in other words.
        const earlier = this.o.decisions.recall(this.o.projectId, need.ref, need.options ?? [], (paths) => fileVersions(workspace, paths));
        if (earlier) { resolved.provided.push(`You asked: ${need.ref}\n${earlier.by === "manager" ? "The Manager decided earlier" : "The user decided earlier"}${earlier.question !== need.ref ? ` (asked as "${earlier.question.slice(0, 200)}")` : ""}: ${earlier.answer}`); continue; }
      }
      // A file a teammate made may have reached this computer's copy of a shared project since the run started.
      if (need.kind === "file" && safeRelativePath(need.ref) && fileVersions(workspace, [need.ref]).get(need.ref.toLowerCase()) == null) this.pullShared();
      let r = resolveNeed(plan, task, need, workspace, briefs, contextBudget([worker], this.limits.contextChars), this.o.virtualResources, this.mayReadWorkspace(worker));
      // PR 712: a decision with security, money, law or data at stake is never left to another agent.
      if (r.kind === "route" && this.o.decisions && this.o.projectId && classifyQuestion(need.ref, this.knownFiles(2000), need.options ?? [], need.kind === "decision").stakes) r = { kind: "escalate", key: r.key, message: `Has a question only the person can decide: ${need.ref}` };
      if (r.kind === "provided") {
        if (r.picture) this.addPicture(task.id, r.picture);
        const given = `You asked for ${r.label}${need.why ? ` (${need.why})` : ""}:\n${r.content}`;
        resolved.provided.push(given);
        if (r.workspaceFile) {
          resolved.virtualReads = true;
          const reads = this.readSeen.get(task.id) ?? new Map<string, string | null>();
          if (!reads.has(r.workspaceFile.path)) reads.set(r.workspaceFile.path, r.workspaceFile.version);
          this.readSeen.set(task.id, reads);
          if (writeSet(task).includes(r.workspaceFile.path.toLowerCase())) this.bases.show(task.id, [r.workspaceFile.path]);
        }
        // Phase 7: a project file given on request is kept for a later start of this task (while it is unchanged).
        if (need.kind === "file" && safeRelativePath(need.ref)) this.memo.add(task.id, { label: key, text: given, files: r.workspaceFile ? { [r.workspaceFile.path]: r.workspaceFile.version } : Object.fromEntries(fileVersions(workspace, [need.ref])), access: accessFingerprint(worker, this.o.computer?.describe(worker.agentKey)) });
      }
      else if (r.kind === "refused") {
        resolved.provided.push(`Not given: ${r.message}${need.kind === "question" || need.kind === "finding" ? " Do not ask this again: decide it yourself with the facts you have, state your assumption under \"unresolved\" in your brief, and deliver." : ""}`);
        this.notices.push(`Task ${task.id} asked for something outside its scope: ${r.message}`);
      } else if (r.kind === "escalate" && (need.kind === "decision" || need.kind === "question") && this.routeByMeaning(task, worker, need, workspace, resolved.provided, userAsks)) {
        // PR 712: classified by what it means (communication.ts: classifyQuestion). A decision with something at stake
        // went to the person at once; a minor or technical detail was decided by the Manager.
      } else if (r.kind === "escalate" && (need.kind === "decision" || need.kind === "question") && this.o.decisions && this.o.projectId && !this.lookedUp.get(task.id)?.has(key) && this.mayReadWorkspace(worker) && this.projectFilesFor(task).length) {
        // Files other agents made (this run or an earlier round) often answer it: in the Commercial padel test the web page's
        // agent asked the person for the API's status codes while padel/app/main.py was in the project folder. It gets one
        // round to read them; asked again, the question goes to the person.
        this.lookedUp.set(task.id, new Set([...(this.lookedUp.get(task.id) ?? []), key]));
        resolved.provided.push(`Not given yet: no earlier task has the answer to "${need.ref.slice(0, 200)}". The project folder already has these files, made by other agents or the person: ${this.projectFilesFor(task).join(", ")}. If one of them answers it (for example the code your work calls or builds on), ask for it with kind "file" and follow it. Only if no file can answer it, ask the same question again: it then goes to the person.`);
      } else if (r.kind === "escalate" && (need.kind === "decision" || need.kind === "question") && this.codeAnswer(task, worker, need, workspace, briefs, resolved.provided)) {
        // How the code works is never a question for the person (codeAnswer gave the files and told the agent to decide).
      } else if (r.kind === "escalate" && (need.kind === "decision" || need.kind === "question") && this.o.decisions && this.o.projectId && routeQuestion(need.ref, need.options ?? []) === "simple" && (!this.o.computer || need.kind === "decision" || (need.options?.length ?? 0) > 0 || round > 1)) {
        // Phase 6: the person's input, as a card in the Manager chat. With computer access a plain question first gets one
        // round to look it up in the granted folders; a decision, a choice with options or a question asked again goes to
        // the person (found in the real app: without this the question went round 8 times and then to the Manager).
        userAsks.push(need);
      } else if (r.kind === "escalate" && this.o.computer && need.kind !== "decision") {
        // With computer access the agent can look it up itself instead of waiting for the user.
        this.lookedUp.set(task.id, new Set([...(this.lookedUp.get(task.id) ?? []), key]));
        resolved.provided.push(`Not given: ${r.message}. No earlier task has it. Find it yourself: list and read the granted folders with needs of kind "computer", then continue.`);
      } else if (r.kind === "escalate") blockers.push(r.message);
      else {
        // The earlier task's agent answers the one question, from its own task and brief.
        const from = plan.tasks.find((t) => t.id === r.taskId)!;
        const answerer = agentsFor(from.role, agents)[0];
        if (!answerer) {
          blockers.push(`Task ${from.id} would know (${need.ref}), but no agent has its role.`);
          continue;
        }
        const reply = parseAnswer(await this.ask(answerer, followUpPrompt(plan, from, briefs.get(from.id), task, r.question), { taskId: task.id, kind: "follow-up", attempt: 0 }));
        if (reply) resolved.provided.push(`You asked task ${from.id} (${from.title}): ${need.ref}\nAnswer from ${answerer.name}: ${reply}`);
        else blockers.push(`Task ${from.id} could not answer: ${need.ref}`);
      }
    }
    if (refusedAgain) return NEEDS_ACCESS;
    if (blockers.length) return this.escalate(task, blockers.join(" "));
    if (userAsks.length) { this.askUser(task, worker, userAsks); return USER_INPUT; }
    if (task.discovery && round === maxRounds) resolved.provided.push(`That was your last round of requests. ${FINAL_TURN}`);
    return null;
  }

  // The files a task asks for that another task writes and has not finished, when waiting for it is possible (it does not
  // wait for this task in turn). A question asked a second time counts too when it names such a file.
  private waitForOwners(task: PlanTask, needs: ContextNeed[], asked: Set<string>): { wait: { owner: PlanTask; file: string }[]; adopt: { owner: PlanTask; file: string }[] } {
    const { plan } = this.o;
    const before = new Set(ancestors(plan, task).map((t) => t.id));
    const finished = (id: string) => this.readyForDependents(id);
    const out: { owner: PlanTask; file: string }[] = [];
    const adopt: { owner: PlanTask; file: string }[] = [];
    for (const need of needs) {
      const files = need.kind === "file" ? [need.ref.replace(new RegExp(`^${WORKSPACE_FILES}/`), "").replace(/#L\d.*$/, "")]
        : (need.kind === "question" || need.kind === "decision") && asked.has(needKey(need)) ? [...need.ref.matchAll(/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.[A-Za-z][A-Za-z0-9]{0,5}\b/g)].map((m) => m[0]) : [];
      for (const f of files) {
        const file = safeRelativePath(f);
        const owner = file ? fileOwner(plan, file) : null;
        if (!file || !owner || owner.id === task.id || before.has(owner.id)) continue;
        if (ancestors(plan, owner).some((a) => a.id === task.id)) continue;
        if (["failed", "blocked", "stopped"].includes(this.status.get(owner.id) ?? "")) continue;
        const list = finished(owner.id) ? adopt : out;
        if (!list.some((o) => o.owner.id === owner.id)) list.push({ owner, file });
      }
    }
    return { wait: out, adopt };
  }

  // One project check, never two at once (they share the workspace and its node_modules). The install runs first when
  // package.json or its lock file changed since the last one.
  private runCheck(id: CheckId): Promise<CheckOutcome> {
    const runner = this.o.checks!;
    const { workspace } = this.o;
    const next = this.checkQueue.then(async () => {
      if (id !== "install" && availableChecks(workspace).includes("install")) {
        const stamp = ["package.json", "package-lock.json"].map((f) => readFiles(workspace, [f], 400_000)[0]?.content ?? "").join("\u0000");
        if (stamp !== this.installedFor) {
          const install = await runner.run("install", workspace);
          this.o.emit({ type: "check", check: "install", ok: install.ok, note: install.note, mode: runner.mode });
          if (!install.ok) return { ...install, id, note: `${install.note}, so ${id} did not run` };
          this.installedFor = stamp;
        }
      }
      const r = await runner.run(id, workspace);
      this.o.emit({ type: "check", check: id, ok: r.ok, note: r.note, mode: runner.mode });
      return r;
    });
    this.checkQueue = next.catch(() => undefined);
    return next;
  }

  // The author's own check of what it just delivered (step 1): the type check, limited to its own files, and the tests
  // when it writes tests. Evidence for the review either way.
  private async selfCheck(task: PlanTask, files: string[]): Promise<{ ran: string[]; failed: string[]; notes: string[]; testsOnly: boolean }> {
    // testsOnly: whatever failed is the project's tests, which can fail for reasons outside this task's files.
    const out = { ran: [] as string[], failed: [] as string[], notes: [] as string[], testsOnly: true };
    if (!this.o.checks || (task.open && !task.quick) || !files.some((f) => /\.(m?[jt]sx?|cjs|cts|mts|json)$/i.test(f))) return out;
    const offered = availableChecks(this.o.workspace);
    const wanted: CheckId[] = [...(offered.includes("typecheck") ? ["typecheck" as const] : []), ...(offered.includes("test") && files.some((f) => /(^|\/)(tests?|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$/i.test(f)) ? ["test" as const] : [])];
    for (const id of wanted) {
      const r = await this.runCheck(id);
      out.ran.push(id);
      // The type check counts only errors in this task's own files: another task may still be writing its part.
      const mine = id === "typecheck" && !r.ok ? errorsIn(r.output, files) : [];
      const failed = id === "typecheck" ? mine.length > 0 : !r.ok;
      const note = id === "typecheck" && !r.ok && !mine.length ? "typecheck clean in this task's files" : r.note;
      out.notes.push(note);
      this.checksRun.set(task.id, [...(this.checksRun.get(task.id) ?? []), { label: note, ok: !failed }].slice(-6));
      if (failed) out.failed.push(`--- ${id} (${r.note}) ---\n${id === "typecheck" ? mine.join("\n") : r.output}`);
      if (failed && id !== "test") out.testsOnly = false;
    }
    return out;
  }

  // The project's tests on this computer (local checks), as one suite for the project folder.
  private async localTests(suites: TestSuite[]): Promise<TestResult> {
    const r = await this.runCheck("test");
    const counts = countResults(r.output);
    const state: TestResult["state"] = r.ok ? "passed" : r.code === null ? "not_run" : "failed";
    const files = suites.flatMap((s) => s.files);
    return { state, suites: [{ kind: "node", root: "", files, state, ...counts, output: r.output, note: r.note }], note: `the project: ${r.note} (run on this computer)` };
  }

  // What a worker is told about web search (only when the person allowed it for the project).
  private webHint(): string {
    if (!this.o.webSearch) return "";
    return `You may search the web for current or specific facts (versions, documentation, prices, news) when the task needs them, at most ${WEB_SEARCHES_PER_TASK} times: <orqestra-need>[{"kind": "web", "ref": "what to find, with exact names", "why": "..."}]</orqestra-need>. Cite the sources you use; never invent facts the search did not give.`;
  }

  // A web search an agent asked for: Orqestra searches (the service checks the person's approval), at most a few per task.
  private async webNeed(task: PlanTask, agent: TeamAgent, need: ContextNeed): Promise<string> {
    if (!this.o.webSearch) return "Not given: web search is not allowed in this project. Work from what you have and list what you could not check as unresolved.";
    const used = this.webSearches.get(task.id) ?? 0;
    if (used >= WEB_SEARCHES_PER_TASK) return `Not given: this task has used its ${WEB_SEARCHES_PER_TASK} web searches. Work from what you found.`;
    this.webSearches.set(task.id, used + 1);
    const r = await this.o.webSearch(need.ref, { taskId: task.id, agentName: agent.name, why: need.why }).catch((e: unknown) => ({ ok: false as const, message: e instanceof Error ? e.message : String(e) }));
    if (this.stopped) throw new Stopped();
    if (r.ok) return `You searched the web for ${need.ref}${need.why ? ` (${need.why})` : ""}:\n${r.text}`;
    this.notices.push(`Task ${task.id}: web search not made (${r.message.replace(/[.\s]+$/, "")})`);
    return `Not given: ${r.message}`;
  }

  // What a worker is told about the checks it may ask for (only when they can run).
  private checksHint(): string {
    if (!this.o.checks) return "";
    const ids = availableChecks(this.o.workspace);
    if (!ids.length) return "";
    return `The project's checks can run on your work (${ids.join(", ")}): the app runs the type check, and the tests when you write tests, on what you deliver and sends failures back to you before review. You may also ask for one before delivering: <orqestra-need>[{"kind": "check", "ref": "typecheck", "why": "..."}]</orqestra-need>.`;
  }

  // Step 2: one continuing conversation per agent and kind of request (its work, its reviews) with the same fixed part,
  // so the provider reuses the earlier turns from its cache. Never two requests of one conversation at once (Claude Code
  // docs: concurrent resumes of one session can lose messages): a busy one means this request goes without. A
  // conversation that grew past SESSION_MAX_CHARS ends and a fresh one starts (every prompt carries its whole task).
  private sessionFor(agent: TeamAgent, kind: CallKind, adapter: ProviderAdapter, stable: string, chars: number, cwd?: string): { key: string; id: string; resume: boolean; pictures: Set<string> } | null {
    if (this.o.sessions === false || !adapter.takesSession || (kind !== "worker" && kind !== "review")) return null;
    const key = `${agent.tool}:${agent.id}:${kind}:${createHash("sha256").update(stable).digest("hex").slice(0, 16)}${cwd ? `:${cwd}` : ""}`;
    let s = this.sessions.get(key);
    if (s?.busy) return null;
    if (s && s.chars + chars > SESSION_MAX_CHARS) { this.endSession(key); s = undefined; }
    if (!s) { s = { id: randomUUID(), tool: agent.tool, turns: 0, chars: 0, busy: false, pictures: new Set(), ...(cwd ? { cwd } : {}) }; this.sessions.set(key, s); }
    s.busy = true;
    return { key, id: s.id, resume: s.turns > 0, pictures: s.pictures };
  }

  private sessionDone(key: string, ok: boolean, chars: number): void {
    const s = this.sessions.get(key);
    if (!s) return;
    s.busy = false;
    // A failed or stopped request may have left the conversation half-written: the next one starts fresh.
    if (ok) { s.turns += 1; s.chars += chars; } else this.endSession(key);
  }

  private endSession(key: string): void {
    const s = this.sessions.get(key);
    this.sessions.delete(key);
    if (s && s.turns + (s.busy ? 1 : 0) > 0) void adapterOf(this.o.adapters, s.tool).endSession?.(s.id, s.cwd ?? this.o.cwd).catch(() => undefined);
  }

  // Step 2: the project documents the tasks work from (files two or more tasks reference in full and no task writes,
  // such as SPEC.md), put in every prompt's fixed part, so each request reuses them from the cache. Read again only when
  // one of them changed (a teammate's sync or the person's editor): a redo always sees the current version.
  private sharedDocs(): { path: string; content: string }[] {
    const { plan, workspace } = this.o;
    // Documents two or more tasks work from (a spec): one task's own reference stays with that task.
    const uses = new Map<string, number>();
    for (const t of plan.tasks) for (const f of new Set((t.handoff?.references ?? []).filter((r) => r.file && r.full).map((r) => r.file!))) uses.set(f, (uses.get(f) ?? 0) + 1);
    const names = [...uses].filter(([f, n]) => n >= 2 && !fileOwner(plan, f)).map(([f]) => f).sort();
    const stamp = JSON.stringify([...fileVersions(workspace, names)]);
    if (this.shared && this.sharedStamp === stamp) return this.shared;
    this.sharedStamp = stamp;
    const out: { path: string; content: string }[] = [];
    let total = 0;
    for (const f of names) {
      const [read] = readFiles(workspace, [f], SHARED_DOC_CHARS);
      if (!read || total + read.content.length > SHARED_DOC_CHARS) continue;
      total += read.content.length;
      out.push({ path: read.path, content: read.content });
    }
    this.shared = out;
    return out;
  }

  // G8, team mode: the tasks the one review of the whole product looks at, once every task of the plan is finished (a
  // product with a failed part is not whole) and at least two wrote files (one task's own review already saw all of it),
  // and only when a file changed since that review last read it. Its rounds and their cap are the solo review's.
  // A product whose parts all needed no reviewer (notes, a plain page: review by risk) gets none as a whole either, and a
  // product the review settled (approved, or it could not run) is not reviewed again until a file changes; that is kept
  // with the checkpoint (wholeSettled), so a resumed run does not repeat it.
  private wholeProductTasks(): PlanTask[] {
    if (this.mode?.mode !== "team") return [];
    const tasks = this.o.plan.tasks.filter((t) => !t.open);
    if (!tasks.length || tasks.length !== this.o.plan.tasks.length || !tasks.every((t) => ["done", "unverified"].includes(this.status.get(t.id) ?? ""))) return [];
    const writers = tasks.filter((t) => (this.outputs.get(t.id)?.files.length ?? 0) > 0);
    if (writers.length < 2) return [];
    const signature = this.productSignature(writers);
    if (signature === this.wholeSettled) return [];
    if (!writers.some((t) => this.approvedBy.has(t.id))) { this.wholeSettled = signature; return []; }
    return writers;
  }

  private productSignature(tasks: PlanTask[]): string {
    const files = readFiles(this.o.workspace, [...new Set(tasks.flatMap((t) => this.outputs.get(t.id)?.files ?? []))], Number.MAX_SAFE_INTEGER);
    const hash = createHash("sha256");
    for (const f of [...files].sort((a, b) => a.path.localeCompare(b.path))) hash.update(`${f.path}\0${f.content}\0`);
    return hash.digest("hex").slice(0, 32);
  }

  // Step 4: one review of the whole job, after the integration and test checks, by one reviewer: in solo mode the only
  // review, in team mode (G8) the review of the whole product after each part passed its own, against the person's words,
  // the brief and its rubric. Approved: every task waiting for it is done. Not approved: the tasks whose files the problems
  // name (else the last one) fix them, and the reviewer re-checks the diff. At most MAX_FINAL_ROUNDS rounds; after that
  // the tasks fail, never done.
  private async finalReview(): Promise<boolean> {
    this.finalDirty = false;
    const { plan, workspace } = this.o;
    const teamMode = this.mode?.mode === "team";
    const waiting = teamMode ? this.wholeProductTasks() : plan.tasks.filter((t) => this.soloPending.has(t.id) && this.status.get(t.id) === "reviewing");
    if (!waiting.length) return false;
    const last = waiting[waiting.length - 1]!;
    // The agents in the tree now: one removed during the run is never asked to fix the whole job.
    const now = this.team();
    // Team mode: the agent that built the most of it stands for the team (a reviewer is never the builder).
    const holders = waiting.map((t) => this.holderOf.get(t.id)).filter((id): id is string => Boolean(id));
    const most = [...new Set(holders)].sort((a, b) => holders.filter((h) => h === b).length - holders.filter((h) => h === a).length)[0];
    const builder = now.find((a) => a.id === (teamMode ? most : this.soloAgent)) ?? now.find((a) => a.id === this.holderOf.get(last.id)) ?? now.find((a) => a.role === last.role) ?? now[0] ?? this.o.agents[0]!;
    const paths = [...new Set(waiting.flatMap((t) => this.outputs.get(t.id)?.files ?? []))];
    let files = readFiles(workspace, paths, Number.MAX_SAFE_INTEGER).map((f) => ({ path: f.path, content: f.content }));
    // A team's product can be large: what fits one review, the rest named.
    let left: string[] = [];
    if (teamMode) {
      let total = 0;
      const fit = files.filter((f) => (total += f.content.length) <= WHOLE_PRODUCT_CHARS);
      left = files.filter((f) => !fit.includes(f)).map((f) => f.path);
      files = fit;
    }
    const whole: PlanTask = { id: WHOLE_JOB, title: teamMode ? "The whole product" : "The whole job", role: last.role, goal: plan.goal, dependsOn: [], deliverables: files.map((f) => f.path),
      handoff: { deliverable: teamMode ? `The whole product as the person will use it, its parts working together: ${plan.goal}` : plan.goal, decisions: [], rules: [], findings: [], references: [], acceptance: waiting.flatMap((t) => t.handoff?.acceptance ?? []).slice(0, 24), verify: "" } };
    const picked = this.reviewersFor(last, builder, 1);
    // Team mode: a reviewer of another model family than the builders' when the team has one (fresh eyes on the whole).
    const builtWith = new Set(waiting.map((t) => now.find((a) => a.id === this.holderOf.get(t.id))?.tool).filter(Boolean));
    const first = picked.reviewers[0];
    const reviewer = teamMode && first ? (picked.options.get(first.id) ?? [first]).find((a) => !builtWith.has(a.tool)) ?? first : first;
    if (!reviewer) {
      if (teamMode) { this.wholeSettled = this.productSignature(waiting); return false; }
      for (const t of waiting) { this.soloPending.delete(t.id); this.set(t, "unverified", null, 0, "No reviewer in the team, so the whole job was not checked."); }
      return false;
    }
    const recheck = this.finalRounds > 0;
    const changes = files.map((f) => {
      const before = this.finalSeen.get(f.path.toLowerCase());
      return { path: f.path, content: f.content, diff: before === undefined ? null : unifiedDiff(f.path, before, f.content), isNew: before === undefined };
    }).filter((c) => !recheck || c.isNew || this.finalSeen.get(c.path.toLowerCase()) !== c.content);
    const evidence = [
      teamMode ? `Delivered by the team, each part approved in its own review: ${waiting.map((t) => `${t.id} (${now.find((a) => a.id === this.holderOf.get(t.id))?.name ?? t.role}: ${(this.outputs.get(t.id)?.files ?? []).join(", ")})`).join("; ")}.` : `Delivered by ${builder.name}: ${files.map((f) => f.path).join(", ")}.`,
      ...(left.length ? [`Not shown, too long for one review: ${left.join(", ")}.`] : []),
      ...waiting.flatMap((t) => this.checksRun.get(t.id) ?? []).slice(-6).map((c) => `Check ${c.label} run by the app: ${c.ok ? "passed" : "failed"}.`),
      ...(this.integration ? [`Integration check: ${this.integration.note}`] : []),
      ...(this.tests ? [`The project's tests: ${this.tests.note}`] : []),
    ];
    const resolved = { handoff: whole.handoff!, attachments: [], earlier: waiting.map((t) => `Task ${t.id} (${t.title}): ${this.outputs.get(t.id)?.summary ?? ""}`), problems: [], provided: [], dependents: [], shared: this.sharedDocs() };
    this.o.emit({ type: "task", taskId: last.id, status: "reviewing", agentId: reviewer.id, attempt: this.finalRounds + 1, note: recheck ? "One review of the whole job: re-checking the fixes" : "One review of the whole job" } as TeamEvent);
    const parts = reviewPromptParts(plan, whole, reviewer, teamMode ? { id: "team", name: "The team", role: "several agents" } : builder, changes, resolved, evidence, undefined, [], ["review"], this.finalNotes, [], recheck);
    // Tool mode: the reviewer of the whole gets its own copy of the project as delivered, so it can install, build, start
    // and try the product as the person will, not only read the files. Whatever it changes is thrown away with the copy.
    const wholeCopy = this.reviewCopyFor({ ...whole, deliverables: paths, extra: [] }, reviewer);
    let text: string;
    try {
      text = await this.ask(reviewer, wholeCopy ? toolReviewParts(parts) : parts, { taskId: last.id, kind: "review", attempt: this.finalRounds + 1, ...(wholeCopy ? { tools: { folder: wholeCopy.dir } } : {}) });
    } catch (error) {
      // Stopped: the parts still wait for the review, and the run ends as stopped like any other.
      if (error instanceof Stopped) return false;
      // Team mode: each part passed its own review, so they stay done; the card says the whole was not checked.
      if (teamMode) {
        if (error instanceof ProviderFailure && error.reason === "usage_limit" && !error.limitModel) this.exhausted.set(error.provider, error.resetsAt);
        this.wholeSettled = this.productSignature(waiting);
        this.set(last, this.status.get(last.id) ?? "done", this.holderOf.get(last.id) ?? null, 0, `The review of the whole product could not run: ${(error as Error).message}`.slice(0, 300));
        return false;
      }
      if (error instanceof ProviderFailure && error.reason === "usage_limit") {
        if (!error.limitModel) this.exhausted.set(error.provider, error.resetsAt);
        for (const t of waiting) {
          this.soloPending.delete(t.id);
          const delivered = this.outputs.get(t.id)?.files ?? [];
          const author = this.holderOf.get(t.id) ?? builder.id;
          this.checkpoint(t, {step:"delivered", agentId:author, files:delivered, attempt:1, pendingReview:{
            kinds:["review"], versions:[...fileVersions(workspace,delivered)], checks:["Delivery checks passed before the final review."]
          }});
          this.set(t, "blocked", reviewer.id, 1, "Review paused. Out of usage.", {
            ...providerReason(error), suggestions:this.replacements(t,this.team())
          });
        }
        return false;
      }
      if (RESOURCE_LIMIT.test((error as Error).message)) {
        for (const t of waiting) {
          this.soloPending.delete(t.id);
          const delivered = this.outputs.get(t.id)?.files ?? [];
          this.checkpoint(t, { step: "delivered", agentId: this.holderOf.get(t.id) ?? builder.id, files: delivered, attempt: 1, pendingReview: {
            kinds: ["review"], versions: [...fileVersions(workspace, delivered)], checks: ["Delivery checks passed before the final review."],
          } });
          this.set(t, "blocked", null, 1, "Review paused. The budget is used up.", { kind: "limit", title: "Paused: the budget is used up before the review of the whole job.", detail: (error as Error).message }, "halted");
        }
        return false;
      }
      for (const t of waiting) { this.soloPending.delete(t.id); this.set(t, "unverified", null, 0, `The review of the whole job could not run: ${(error as Error).message}`.slice(0, 300)); }
      return false;
    } finally {
      wholeCopy?.remove();
    }
    const review = parseReview(text);
    // Approved, it covers every task of the job: Review changes ticks only the files of tasks a reviewer approved, so a task
    // left out here would leave its files behind (a server.js applied without the match.js it imports).
    for (const t of review.approved ? waiting : [last]) this.o.emit({ type: "review", taskId: t.id, reviewerId: reviewer.id, approved: review.approved, problems: review.problems });
    for (const f of files) this.finalSeen.set(f.path.toLowerCase(), f.content);
    if (review.approved) {
      if (teamMode) this.wholeSettled = this.productSignature(waiting);
      for (const t of waiting) { this.soloPending.delete(t.id); this.set(t, "done", this.holderOf.get(t.id) ?? null, 0, `Approved by ${reviewer.name} in one review of the whole job.`); }
      return false;
    }
    this.finalRounds += 1;
    this.finalNotes = [...this.finalNotes, ...review.problems.map((p) => `Round ${this.finalRounds} (${reviewer.name}): ${p}`)].slice(-12);
    const named = (t: PlanTask) => (this.outputs.get(t.id)?.files ?? []).some((f) => review.problems.some((p) => p.includes(f) || p.includes(f.split("/").pop()!)));
    const owners = waiting.filter(named);
    const fix = owners.length ? owners : [last];
    // Team mode: the parts that are not sent back stay done; the card of the one that carried the review says so.
    if (teamMode && !fix.includes(last)) this.set(last, this.status.get(last.id) ?? "done", this.holderOf.get(last.id) ?? null, 0, `The review of the whole product sent ${fix.map((t) => t.id).join(", ")} back to fix.`);
    if (this.finalRounds <= MAX_FINAL_ROUNDS && !this.stopped && this.outOfBudget()) {
      for (const t of teamMode ? fix : waiting) {
        this.soloPending.delete(t.id);
        this.holdForBudget(t, wholeJobFindings(reviewer.name, review.problems));
      }
      return false;
    }
    if (this.finalRounds > MAX_FINAL_ROUNDS || this.stopped) {
      const rounds = `${this.finalRounds} review${this.finalRounds === 1 ? "" : "s"}`;
      for (const t of teamMode ? fix : waiting) {
        this.soloPending.delete(t.id);
        // The task names who built it (not the reviewer, who held it last), as a task the review of its own rejected.
        const author = now.find((a) => a.id === this.holderOf.get(t.id)) ?? builder;
        this.wholeJob.set(t.id, { fix: fix.includes(t), problems: review.problems, reviewer: reviewer.name });
        // Kept with the task's checkpoint too: after a restart, a retry of the task still gets what the reviewer asked for.
        if (fix.includes(t)) this.checkpoint(t, { step: "delivered", agentId: author.id, agentName: author.name, files: this.outputs.get(t.id)?.files ?? [], findings: wholeJobFindings(reviewer.name, review.problems), pending: ["Fix the review findings", "Pass review"] });
        this.set(t, "failed", author.id, 0, review.problems[0] ?? "Not approved.", { kind: "review_rejected", title: `${reviewer.name} did not approve the whole job after ${rounds}.`, detail: review.problems.join(" ") || "Not approved.", findings: review.problems, reviewer: reviewer.name, agentId: author.id, agentName: author.name });
      }
      return false;
    }
    for (const t of fix) {
      const own = readFiles(workspace, this.outputs.get(t.id)?.files ?? [], Number.MAX_SAFE_INTEGER).map((f) => ({ path: f.path, content: f.content }));
      // Team mode: a done part's fix is reviewed again like any redo (as sendVisual), before the whole is re-checked.
      if (teamMode) { this.followUpRedo.add(t.id); if (!this.reviewedFiles.has(t.id)) this.reviewedFiles.set(t.id, own); }
      this.carryBack(t, wholeJobFindings(reviewer.name, review.problems), own);
      this.soloPending.delete(t.id);
      this.set(t, "waiting", null, 0, `The review of the whole job found problems: ${review.problems[0] ?? "Not approved."}`.slice(0, 300));
    }
    return true;
  }

  // Visual quality control (visual-check.ts), once the run's other checks passed: each product the run wrote and the app
  // can show is captured (desktop and phone pictures, console errors, failed requests) and looked at by a reviewer whose
  // AI takes pictures. Findings go back to the tasks that wrote the product (reviewed again after the fix) and the product
  // is looked at again, at most VISUAL_ROUNDS times; then it is reported with what remains, never failed. A fix the
  // budget cannot pay for waits (holdForBudget). Returns true when a task was reopened.
  private async checkVisual(): Promise<boolean> {
    const capture = this.o.captureProduct;
    const { plan, workspace } = this.o;
    if (!capture || !this.active_) return false;
    const written = [...this.written.values()].map((w) => w.path);
    const read = (rel: string) => readFiles(workspace, [rel], 400_000).find((f) => f.path.toLowerCase() === rel.toLowerCase())?.content ?? null;
    // A plan that names no product: the pages and apps the run wrote are looked for in the folder as the preview finds them
    // (preview/products.ts). Documents are products only when the plan names them (notes a code run updates are not).
    let products = plan.products ?? [];
    if (!products.length) {
      try { products = findProducts(workspace).filter((p) => p.kind !== "document").map((p) => ({ id: p.id, name: p.name, folder: p.folder })); } catch { products = []; }
    }
    const { targets, skipped } = visualTargets(products, written, read);
    // Never silent: a run with nothing to look at says so once, with why.
    if (!targets.length && !skipped.length) {
      if (!this.visual.has(NO_PRODUCT)) this.noteVisual({ id: NO_PRODUCT, name: "the product", state: "skipped", rounds: 0, fixed: 0, problems: [], note: plan.products?.length ? "the run changed none of the files of the products the plan names" : "the plan names no product, and the run wrote no page, app or document the app can show", retry: true });
      return false;
    }
    for (const s of skipped) if (!this.visual.has(s.id)) this.noteVisual({ id: s.id, name: s.name, state: "skipped", rounds: 0, fixed: 0, problems: [], note: s.reason });
    const filesOf = (id: string) => this.outputs.get(id)?.files ?? [];
    const finished = (id: string) => ["done", "unverified"].includes(this.status.get(id) ?? "");
    const due = targets.filter((t) => {
      const v = this.visual.get(t.id);
      if (v && (v.state === "approved" || v.state === "reported" || (v.state === "skipped" && !v.retry))) return false;
      // A product with a part that did not finish is not looked at (that part's own problem is reported), and says so; it is
      // looked at when the part finishes later.
      if (visualOwners(t, plan.tasks, this.writerOf, filesOf, []).every(finished)) return true;
      if (!v) this.noteVisual({ id: t.id, name: t.name, state: "skipped", rounds: 0, fixed: 0, problems: [], note: "a part of it did not finish, so it was not looked at", retry: true });
      return false;
    });
    if (!due.length) return false;
    const reviewer = visualReviewer(this.team(), (a) => Boolean(adapterOf(this.o.adapters, a.tool).takesImages), (a) => a.ready !== false && !this.exhausted.has(a.tool));
    if (!reviewer) {
      for (const t of due) this.noteVisual({ id: t.id, name: t.name, state: "skipped", rounds: this.visual.get(t.id)?.rounds ?? 0, fixed: 0, problems: [], note: "no reviewer in the team can look at pictures (a Reviewer on an AI that takes images, such as Claude or Codex)" });
      return false;
    }
    let reopened = false;
    for (const t of due) {
      if (this.stopped) return false;
      const before = this.visual.get(t.id);
      const round = before?.state === "fixing" ? before.rounds : 0;
      const owners = visualOwners(t, plan.tasks, this.writerOf, filesOf, []);
      const anchor = owners[owners.length - 1] ?? plan.tasks[plan.tasks.length - 1]!.id;
      const carried = { rounds: round, fixed: before?.fixed ?? 0, earlier: before?.earlier ?? [] };
      // The fix changed none of the product's files: another look would only repeat the findings.
      const signature = productSignature(workspace, t.folder);
      if (before?.state === "fixing" && before.seen === signature) {
        this.noteVisual({ id: t.id, name: t.name, state: "reported", problems: before.problems, ...carried });
        continue;
      }
      this.noteVisual({ id: t.id, name: t.name, state: "checking", problems: [], ...carried });
      let shot: Awaited<ReturnType<CaptureProduct>> = null;
      let why = "";
      try {
        // An app is started in the sandbox by its script (capture.ts), a built page is served from its build folder, and a
        // page that moves is exercised after its pictures (the interaction probe).
        shot = await capture({ workspace, folder: t.root ?? t.folder, entry: t.entry, kind: t.kind, shots: shotsFor(t), productId: t.id, probe: t.interactive, ...(this.o.projectId ? { projectId: this.o.projectId } : {}), ...(t.script ? { script: t.script } : {}) });
      } catch (error) {
        why = (error as Error).message;
      }
      if (this.stopped) return false;
      if (shot?.unavailable) {
        this.noteVisual({ id: t.id, name: t.name, state: "skipped", problems: [], ...carried, note: shot.unavailable.slice(0, 300), retry: true });
        continue;
      }
      // An app that did not install or start is the product's problem: it goes back to its authors like a finding.
      const startFailure = shot?.startFailure ?? null;
      if (!startFailure && !shot?.shots.length) {
        this.noteVisual({ id: t.id, name: t.name, state: "skipped", problems: [], ...carried, note: `the app could not show it${why ? ` (${why.slice(0, 200)})` : ""}` });
        continue;
      }
      let problems: string[] = startFailure ? [`It did not start in the app's sandbox (npm run ${t.script ?? "start"}): ${startFailure.slice(0, 1200)}`] : [];
      if (!startFailure && shot) {
        const parts = withProbeFacts(visualReviewParts({ plan, target: t, shots: shot.shots, consoleErrors: shot.consoleErrors, failedRequests: shot.failedRequests, round, earlier: carried.earlier, probe: shot.probe ?? null }), probeFacts(t, shot));
        let text: string;
        try {
          text = await this.ask(reviewer, parts, { taskId: anchor, kind: "review", attempt: round + 1, pictures: shot.shots });
        } catch (error) {
          if (error instanceof Stopped) return false;
          const message = (error as Error).message;
          if (error instanceof ProviderFailure && error.reason === "usage_limit" && !error.limitModel) this.exhausted.set(error.provider, error.resetsAt);
          const note = RESOURCE_LIMIT.test(message) ? "the budget was used up before it could be looked at" : `${reviewer.name} could not look at it (${message.slice(0, 200)})`;
          this.noteVisual({ id: t.id, name: t.name, state: "skipped", problems: [], ...carried, note });
          continue;
        }
        const parsed = parseReview(text);
        if (parsed.approved) {
          this.noteVisual({ id: t.id, name: t.name, state: "approved", problems: [], ...carried });
          continue;
        }
        if (!parsed.readable) {
          this.noteVisual({ id: t.id, name: t.name, state: "skipped", problems: [], ...carried, note: `${reviewer.name}'s answer could not be read` });
          continue;
        }
        problems = parsed.problems;
      }
      if (round >= VISUAL_ROUNDS) {
        this.noteVisual({ id: t.id, name: t.name, state: "reported", problems, ...carried });
        continue;
      }
      const fix = visualOwners(t, plan.tasks, this.writerOf, filesOf, problems).filter(finished);
      const findings = startFailure ? startFindings(t, startFailure) : visualFindings(reviewer.name, t, problems);
      const next = { id: t.id, name: t.name, state: "fixing" as const, problems, rounds: round + 1, fixed: carried.fixed + problems.length, earlier: problems, seen: signature };
      if (this.outOfBudget()) {
        // The fix waits for more budget: a resume makes it (the findings are kept with each task).
        for (const id of fix) this.holdForBudget(plan.tasks.find((x) => x.id === id)!, findings);
        this.noteVisual({ ...next, rounds: round });
        continue;
      }
      if (!this.sendVisual(fix, findings)) {
        this.noteVisual({ id: t.id, name: t.name, state: "reported", problems, ...carried });
        continue;
      }
      this.noteVisual(next);
      reopened = true;
    }
    return reopened;
  }

  // The tasks that wrote a product get the visual findings as a fix round, reviewed again like any redo (as sendBack).
  private sendVisual(owners: string[], findings: string[]): boolean {
    const { workspace, plan } = this.o;
    let reopened = false;
    for (const id of owners) {
      const t = plan.tasks.find((x) => x.id === id);
      if (!t || this.stopped || !this.active_) continue;
      this.followUpRedo.add(id);
      const files = readFiles(workspace, this.outputs.get(id)?.files ?? [], Number.MAX_SAFE_INTEGER).map((f) => ({ path: f.path, content: f.content }));
      if (!this.reviewedFiles.has(id)) this.reviewedFiles.set(id, files);
      this.carryBack(t, findings, files);
      this.set(t, "waiting", null, 0, `The visual check of the finished product found problems: ${findings[1]?.replace(/^- /, "") ?? ""}`.slice(0, 300));
      reopened = true;
    }
    return reopened;
  }

  private noteVisual(o: VisualOutcome & { earlier?: string[]; retry?: boolean; seen?: string }): void {
    this.visual.set(o.id, { ...o, earlier: o.earlier ?? [] });
    this.o.emit({ type: "visual", productId: o.id, name: o.name, state: o.state, round: o.rounds, fixed: o.fixed, problems: o.problems.slice(0, 8), ...(o.note ? { note: o.note } : {}) });
  }

  private indexHandoff(agent: TeamAgent, resolved: ResolvedHandoff, loaded: LoadedSkill[] = []): ResolvedHandoff {
    const notes = resolved.indexNotes ?? [];
    const folderNotes = resolved.folderNotes?.filter((note) => note.agentId === agent.id) ?? [];
    const capabilityNotes = resolved.capabilityNotes?.filter((note) => note.agentId === agent.id) ?? [];
    if (!notes.length && !folderNotes.length && !capabilityNotes.length) return resolved;
    const mayRead = this.mayReadWorkspace(agent);
    const external = new Map((mayRead ? this.o.indexSources?.(agent, true) ?? [] : []).map((source) => [source.id, source.resources]));
    const provided = [...resolved.provided];
    for (const note of capabilityNotes) {
      const current = this.team().find((member) => member.id === agent.id);
      const task = this.o.plan.tasks.find((candidate) => candidate.id === note.taskId);
      if (!current || !task) continue;
      const allowed = this.canUseCapability(task, current, note.ref);
      if (!allowed || this.capabilityVersion(current, note.ref, allowed) !== note.version) continue;
      const duplicate = loaded.some(({ id, instructions }) => id === note.skillInstructions &&
        note.content.slice(note.content.indexOf("\n") + 1) === instructions.slice(0, 12_000));
      provided.push(duplicate ? note.ref + " instructions are already included." : note.content);
    }
    for (const note of folderNotes) {
      const current = this.team().find((member) => member.id === agent.id);
      const task = this.o.plan.tasks.find((candidate) => candidate.id === note.taskId);
      if (current && task) provided.push(this.folderViewText(task, current, note.ref, note.review));
    }
    for (const note of notes) {
      const resources = note.workspaceId === "app" && mayRead ? this.o.virtualResources : external.get(note.workspaceId);
      if (note.file && (!resources || resources.listResources(new Set([note.file.path]))[0]?.stamp !== note.file.stamp)) {
        throw new Error(INDEX_EVIDENCE_REFUSED);
      }
      if (resources) provided.push(note.content);
    }
    return { ...resolved, provided };
  }

  // Who answers a question, by what it means (PR 712; communication.ts: classifyQuestion, plain code, no model call).
  // - Security, money, law, access or data at stake: the person, at once (no look in the folders first, never the
  //   Manager model, which could decide it in the person's place), also when the question names code.
  // - A minor presentation detail or a technical choice: the Manager decides, so the person is not interrupted. With
  //   options it takes the first (agents give their recommendation first) and records it in the project's decisions, so
  //   every task that asks gets the same answer and the person can change it; without, the asking agent decides it from
  //   the project's existing work and says so in its brief.
  // Returns false for everything else: how the code works (codeAnswer) and the person's product decisions go on as before.
  private routeByMeaning(task: PlanTask, worker: TeamAgent, need: ContextNeed, workspace: string, provided: string[], userAsks: ContextNeed[]): boolean {
    const { decisions, projectId } = this.o;
    const c = classifyQuestion(need.ref, this.knownFiles(2000), need.options ?? [], need.kind === "decision");
    if (c.stakes) {
      if (!decisions || !projectId) return false;
      if (!userAsks.includes(need)) userAsks.push(need);
      return true;
    }
    if (c.route !== "minor" && c.route !== "technical") return false;
    const what = c.route === "minor" ? "a minor detail of how the product looks or is ordered" : "a technical choice about how to build it";
    const options = need.options ?? [];
    // Only a minor detail is decided by the Manager on the spot (its first option, kept so every task gets the same).
    // A technical choice with options is the asking agent's: it has the code and the plan in front of it, and the
    // first option is no reason (PR 712 integration review).
    if (options.length && c.route === "minor") {
      const refs = (task.handoff?.references ?? []).flatMap((ref) => (ref.file ? [ref.file] : []));
      const asker = { taskId: task.id, missionId: missionIdOf(this.o.runId ?? "run", task.id), agentId: worker.id, agentName: worker.name };
      const answer = decisions && projectId
        ? decisions.decide({ key: questionKey(need.ref, options), projectId, runId: this.o.runId ?? "run", question: need.ref, why: `The Manager decided it: ${what}.`, blocker: "", options, route: "simple", basis: Object.fromEntries(fileVersions(workspace, refs)), asker, answer: options[0]! }).answer!
        : options[0]!;
      provided.push(`You asked: ${need.ref}\nThe Manager decided: ${answer}. It is ${what}, which the team decides, not the person${decisions && projectId ? "; it is kept in the project's decisions, so every task gets the same answer, and the person can change it" : ""}. Continue with it.`);
      this.notices.push(`Task ${task.id}: the Manager decided "${need.ref.replace(/\s+/g, " ").slice(0, 120)}" → ${answer} (${what}).`);
      return true;
    }
    provided.push(`Not asked: "${need.ref.slice(0, 200)}" is ${what}, which the team decides, not the person. Decide it yourself so it fits the plan and the project's existing ${c.route === "minor" ? "design" : "code and conventions"}; if a task beside yours depends on it, share your choice (<orqestra-share> with topic "decision"). State your choice under "unresolved" in your brief, and deliver. Do not ask this again.`);
    return true;
  }

  // The project files a task may read on request that it does not write itself (other agents' work and the person's
  // files; never a file a later task will write), at most 60, without installed packages.
  // Philip, 30 December 2026: the menu designer asked the person how game.js calls createAudio and setWeather. A question
  // about how the code works (communication.ts: codeQuestion) never goes to the person, who asked for the product and not
  // for its code: the project files it names are given, and the agent is told to decide the rest itself from the code.
  // Returns false when the question is not about code (or the agent may not read the project).
  private codeAnswer(task: PlanTask, worker: TeamAgent, need: ContextNeed, workspace: string, briefs: Map<string, ReturnBrief>, provided: string[]): boolean {
    if (!this.mayReadWorkspace(worker)) return false;
    const named = codeQuestion(need.ref, this.knownFiles(2000), need.options ?? [], need.kind === "decision");
    if (!named) return false;
    for (const ref of named) {
      const f = resolveNeed(this.o.plan, task, { ...need, kind: "file", ref, options: [] }, workspace, briefs, contextBudget([worker], this.limits.contextChars), this.o.virtualResources, true);
      if (f.kind === "provided") provided.push(`You asked about ${ref}. Here it is:\n${f.content}`);
    }
    const files = this.projectFilesFor(task).slice(0, 12).join(", ");
    provided.push(`Not asked: "${need.ref.slice(0, 200)}" is about how the code works, and the person does not answer questions about code. ${named.length ? "Read the files above" : files ? `Read the project's files (${files}) with needs of kind "file"` : "Read the project's files with needs of kind \"file\""} and decide it yourself; state your assumption under "unresolved" in your brief, and deliver. Do not ask this again.`);
    return true;
  }

  private projectFilesFor(task: PlanTask): string[] {
    const own = new Set(task.deliverables.map((f) => f.toLowerCase()));
    const existing = this.knownFiles(2000).filter((f) => !own.has(f.toLowerCase()) && !/(^|\/)(node_modules|\.deps|\.git|__pycache__|\.venv|venv)(\/|$)/.test(f));
    return [...discoverableWorkspaceFiles(this.o.plan, task, existing)].slice(0, 60);
  }

  private discoverySources(task: PlanTask, agent: TeamAgent, review = false, appOnly = false): IndexSource[] {
    const resources = this.o.virtualResources;
    if (!resources || task.open || !this.mayReadWorkspace(agent)) return [];
    const plan = this.o.plan;
    const paths = discoverableWorkspaceFiles(plan, task, task.discovery && !review
      ? indexableWorkspaceFiles(this.o.workspace) : readablePaths(plan, task));
    return [{ id: "app", resources, paths }, ...(review || appOnly ? [] : this.o.indexSources?.(agent) ?? [])];
  }

  private resourceHint(task: PlanTask, agent: TeamAgent, resolved: ResolvedHandoff, review = false): string {
    const current = this.team().find((member) => member.id === agent.id);
    if (!current) return "";
    const sources = this.discoverySources(task, current, review, !task.discovery);
    if (!sources.length) return "";
    const listed = new Set([...resolved.attachments.map(({ path }) => path), ...task.deliverables,
      ...(task.handoff?.references ?? []).flatMap(({ file }) => file ? [file] : [])].map((file) => file.toLowerCase()));
    const priorEvidence = resolved.provided.join("\n");
    const eligible = sources.map((source) => ({
      ...source, paths: source.id === "app" ? new Set([...source.paths].filter((file) => !listed.has(file.toLowerCase()))) : source.paths,
    }));
    const mission = [task.title, task.goal, ...(task.handoff?.acceptance ?? [])].join(" ");
    const scope = task.deliverables.length + (task.extra?.length ?? 0) + (task.handoff?.references.length ?? 0);
    const limit = scope >= 6 && contextBudget([current], this.limits.contextChars) >= 12_000 ? 8 : 4;
    const refs = this.resourceIndex.search(eligible, "path:" + mission)
      .map(({ ref }) => ref).filter((ref) => !priorEvidence.includes(ref)).slice(0, limit);
    if (task.discovery && !review) {
      return [
        "Local Resource Index: use a search need for /index/path:<term>, /index/text:<term>, /index/symbol:<name>, /index/deps:<file> or /index/tests:<file>. Use a file need for a returned reference.",
        ...(refs.length ? ["Relevant file references: " + refs.join(", ")] : []),
      ].join("\n");
    }
    return refs.length ? "Relevant file references (request only if needed): " + refs.join(", ") : "";
  }

  private capabilityHint(task: PlanTask, agent: TeamAgent, hasSkills = false): string {
    const current = this.team().find((member) => member.id === agent.id);
    if (!current || task.open) return "";
    const assigned = task.handoff?.tools ?? [];
    const entries = assigned.length || this.o.computer
      ? this.capabilityState(task, current).entries.filter((entry) => entry.available)
      : [];
    const hints = entries.filter((entry) => assigned.includes(entry.ref)).slice(0, 4).map((entry) => {
      const usage = entry.kind === "resource" ? "file need" : entry.origin === "app" ? "check need (fixed arguments)" : "file need " + entry.ref + "/schema if needed, then check need";
      return entry.ref + " (" + entry.name + "; " + usage + ")";
    });
    return [
      ...(hints.length ? ["Assigned capabilities: " + hints.join(", ")] : []),
      ...(entries.some((entry) => entry.origin === "app" && !assigned.includes(entry.ref)) ? ["Approved checks: request /tools with a file need."] : []),
      ...(hasSkills ? ["Additional assigned skill resources: file need /skills."] : []),
    ].join("\n");
  }
  private workspaceStamps(paths: ReadonlySet<string>): Map<string, string> {
    return new Map(this.o.virtualResources?.listResources(paths)
      .map(({ path, stamp }) => [path.slice(WORKSPACE_FILES.length + 1), stamp]));
  }

  private relatedDecisions(task: PlanTask, agent: TeamAgent): UserQuestion[] {
    const { decisions, projectId, virtualResources } = this.o;
    if (!decisions || !projectId) return [];
    const scope = new Set(readablePaths(this.o.plan, task));
    const query = [task.title, task.goal, ...scope].join(" ");
    return relevantDecisions(decisions.decided(projectId).filter((q) => decisions.get(projectId, q.key) === q), query, (q) => {
      const paths = Object.keys(q.basis);
      if (!paths.length) return true;
      if (!virtualResources || !this.mayReadWorkspace(agent) || !paths.every((file) => scope.has(file) && q.basis[file])) return false;
      const allowed = new Set(paths);
      const references = virtualResources.listResources(allowed);
      return references.length === paths.length && references.every((file) => {
        const version = q.basis[file.path.slice(WORKSPACE_FILES.length + 1)];
        return Boolean(version && virtualResources.readResource(file, allowed, 1, { version }));
      });
    });
  }

  private decisionsCurrent(versions: Record<string, number> = {}): boolean {
    const { decisions, projectId } = this.o;
    return Object.entries(versions).every(([key, version]) => {
      const current = projectId ? decisions?.get(projectId, key) : undefined;
      return current?.status === "answered" && current.visibility === "project" && decisionVersion(current) === version;
    });
  }

  private memoriesFor(task: PlanTask, agent: TeamAgent, ref?: string) {
    const { projectId, memory, virtualResources } = this.o;
    if (!projectId || !memory || !virtualResources || !this.mayReadWorkspace(agent)) return [];
    const scope = new Set(readablePaths(this.o.plan, task));
    const candidates = memory(projectId).filter((result) => isVerified(result) && result.memory?.projectId === projectId &&
      this.decisionsCurrent(result.memory.decisionVersions) &&
      (!ref || memoryRef(result) === ref))
      .map((result) => ({ result, score: memoryMatch(result, task, agent, scope) }))
      .filter(({ score }) => score > 0).sort((a, b) => b.score - a.score).slice(0, 8);
    if (!candidates.length) return [];
    const stamps = this.workspaceStamps(new Set(candidates.flatMap(({ result }) => result.memory!.sources.map(({ path }) => path))));
    const chosen = new Map<string, (typeof candidates)[number]["result"]>();
    for (const { result } of candidates) {
      const entry = result.memory!;
      if (!entry.sources.every(({ path, stamp }) => stamps.get(path) === stamp)) continue;
      const key = entry.category + ":" + entry.sources.map(({ path }) => path).sort().join(",");
      if (!chosen.has(key)) chosen.set(key, result);
      if (chosen.size >= 2) break;
    }
    return [...chosen.values()].map((result) => ({
      ref: memoryRef(result), category: result.memory!.category, summary: result.memory!.title,
      ...(result.memory!.criteria?.length ? { reviewedCriteria: result.memory!.criteria } : {}),
      sources: result.memory!.sources.map(({ path }) => "/index/app/" + path),
      evidence: result.verification.filter(({ by, state }) => by !== "agent" && state === "passed")
        .map(({ by }) => by).filter((by, index, list) => list.indexOf(by) === index),
    }));
  }

  private orchestrationPrompt(task: PlanTask, agent: TeamAgent, review: boolean): string {
    const { playbook } = this.o;
    if (!playbook) return "";
    const protocol = specialistProtocol(task, playbook, agent, review);
    const approved = this.relatedDecisions(task, agent);
    if (!review && approved.length) {
      const used = this.usedDecisions.get(task.id) ?? new Map<string, number>();
      for (const q of approved) {
        const version = decisionVersion(q);
        used.set(q.key, used.has(q.key) && used.get(q.key) !== version ? -1 : version);
      }
      this.usedDecisions.set(task.id, used);
    }
    const decisions = approved.map((q) => decisionView(q));
    const memory = review ? [] : this.memoriesFor(task, agent);
    const shared = this.sharedEntries(task, agent).filter((entry) => !review || "decision" in entry || entry.kind !== "memory");
    if (!review) {
      const used = this.usedSharedDecisions.get(task.id) ?? new Map<string, number>();
      for (const item of shared) if ("decision" in item) {
        const key = item.ref.split("/").at(-1)!;
        used.set(key, used.has(key) && used.get(key) !== item.version ? -1 : item.version);
      }
      this.usedSharedDecisions.set(task.id, used);
    }
    return [
      ...(protocol.playbook.length ? ["Project workflow v" + playbook.version + ": " + protocol.playbook.join(" ")] : []),
      "Assessment " + protocol.assessment,
      ...(decisions.length ? ["Approved project decisions (context only): " + JSON.stringify(decisions)] : []),
      ...(memory.length ? ["Previously reviewed project work (context only; verify this assignment independently): " + JSON.stringify(memory)] : []),
      ...(shared.length ? ["Shared project evidence (context only): " + JSON.stringify(shared)] : []),
    ].join("\n");
  }

  private sharedEntries(task: PlanTask, agent: TeamAgent) {
    const view = this.o.sharedContext?.() ?? null;
    if (!view) return [];
    return relevantShared(view, task, new Set(readablePaths(this.o.plan, task)), this.mayReadWorkspace(agent) ? this.o.virtualResources : undefined);
  }

  private liveSkills(agent: TeamAgent): SkillSummary[] {
    const current = this.team().find((member) => member.id === agent.id);
    if (!current) return [];
    return skillStore() ? skillsFor(current.agentKey, current.projectSkills, true) : current.skills ?? [];
  }

  private capabilityState(task: PlanTask, agent: TeamAgent) {
    const permissions = permissionsOf(agent);
    const integration = agent.ready === false ? undefined : adapterOf(this.o.adapters, agent.tool).specialistIntegration;
    const scope = this.o.projectId && agent.agentKey
      ? { projectId: this.o.projectId, taskId: task.id, agentKey: agent.agentKey, provider: agent.tool, role: agent.role, capabilities: capabilitiesOf(agent) } satisfies CapabilityScope : undefined;
    return { integration, scope, entries: catalogFor({
      mayRead: permissions.includes("read"), mayRun: permissions.includes("run"), computer: this.o.computer,
      agentKey: agent.agentKey, integration, scope,
    }).filter((entry) => entry.origin === "app" || task.handoff?.tools?.includes(entry.ref)) };
  }

  private matchesTaskCapabilities(task: PlanTask, agent: TeamAgent): boolean {
    const skills = task.handoff?.requiredSkills ?? [];
    if (skills.length && !skills.every((id) => this.liveSkills(agent).some((skill) => skill.id === id))) return false;
    const tools = task.handoff?.tools ?? [];
    if (!tools.length) return true;
    const entries = this.capabilityState(task, agent).entries;
    return tools.every((ref) => entries.some((entry) => entry.ref === ref && entry.available));
  }

  private canUseCapability(task: PlanTask, agent: TeamAgent, ref: string): CapabilityEntry | true | undefined {
    if (ref.startsWith("/skills/")) {
      return this.liveSkills(agent).some((skill) => skill.id === ref.split("/")[2]) || undefined;
    }
    const entry = this.capabilityState(task, agent).entries.find((item) => item.ref === ref);
    return entry?.available ? entry : undefined;
  }

  private capabilityVersion(agent: TeamAgent, ref: string, entry: CapabilityEntry | true): string | undefined {
    return entry === true ? this.liveSkills(agent).find((skill) => skill.id === ref.split("/")[2])?.version : entry.version;
  }

  private async answerCapabilityNeed(task: PlanTask, agent: TeamAgent, need: ContextNeed, resolved: ResolvedHandoff): Promise<boolean> {
    const search = need.kind === "search" ? /^\/index\/(skills|tools|resources):(.*)$/.exec(need.ref) : null;
    if (search) {
      const namespace = search[1] === "resources" ? "resources/connectors" : search[1];
      this.giveFolderResult(task, agent, { ...need, ref: `/${namespace}/search/${search[2]}` }, resolved);
      return true;
    }
    const ref = need.ref;
    if (need.kind === "file" && /^\/(?:skills|tools|resources\/connectors)(?:\/search\/.*)?$/.test(ref)) {
      this.giveFolderResult(task, agent, need, resolved);
      return true;
    }
    const schema = need.kind === "file" && ref.startsWith("/tools/") && ref.endsWith("/schema");
    const connector = need.kind === "file" && /^\/resources\/connectors\/[\w-]+$/.test(ref);
    const check = need.kind === "check" && /^\/tools\/[\w-]+$/.test(ref);
    const skill = need.kind === "file" && /^\/skills\/[a-z\d-]+(?:\/(?!search\/).+)?$/.test(ref) && !ref.startsWith("/skills/search/");
    if (!schema && !connector && !check && !skill) return false;
    const current = this.team().find((member) => member.id === agent.id);
    const key = schema ? ref.slice(0, -"/schema".length) : ref;
    const allowed = current && this.canUseCapability(task, current, key);
    let content: string | null = null;
    try {
      if (current && allowed === true) {
        const [, , id, ...parts] = ref.split("/");
        const info = this.liveSkills(current).find((item) => item.id === id)!;
        const store = skillStore();
        content = parts.length === 0 ? JSON.stringify({ ...info, resources: store?.resources(info.id).map((file) => `/skills/${info.id}/${file}`) ?? [] })
          : parts.join("/") === "instructions" ? (this.o.loadSkill ?? loadSkill)(info.id)?.instructions ?? null
          : store?.resource(info.id, parts.join("/")) ?? null;
      } else if (current && typeof allowed === "object") {
        const { integration, scope } = this.capabilityState(task, current);
        if (schema) {
          const value = allowed.origin === "app" ? FIXED_CHECK_SCHEMA : scope ? integration?.schema(scope, allowed.id) : undefined;
          content = value === undefined ? null : JSON.stringify(value);
        } else if (allowed.origin === "app" && check) {
          content = await this.computerNeed(task, current, { ...need, ref: allowed.id });
        } else if (scope && integration) {
          resolved.externalEvidence = true;
          const result = await integration.use(scope, allowed.id);
          if (check) this.checksRun.set(task.id, [...(this.checksRun.get(task.id) ?? []), { label: allowed.name, ok: result.ok }].slice(-6));
          content = result.ok ? result.text : "The approved capability reported a failure.";
        }
      }
    } catch { /* No configuration, credentials or provider error body enters a prompt. */ }
    const version = current && allowed ? this.capabilityVersion(current, key, allowed) : undefined;
    if (content !== null) (resolved.capabilityNotes ??= []).push({
      taskId: task.id, agentId: agent.id, ref: key, ...(version ? { version } : {}),
      ...(skill && ref.endsWith("/instructions") ? { skillInstructions: ref.split("/")[2]! } : {}), content: `--- ${ref} ---\n${content.slice(0, 12_000)}`,
    });
    else resolved.provided.push("Not given: that capability is unavailable or not permitted for this task.");
    return true;
  }

  private giveFolderResult(task: PlanTask, agent: TeamAgent, need: ContextNeed, resolved: ResolvedHandoff, review = false): void {
    const current = this.team().find((member) => member.id === agent.id);
    if (!current) {
      resolved.provided.push("Not given: that folder is unavailable to this agent.");
      return;
    }
    const ref = need.ref;
    if (ref.startsWith(`${PROJECT_VIEW}/`) || ref.startsWith(RESOURCE_INDEX)) {
      const file = normalizeFolderRef(ref);
      this.giveIndexResult(task, current, { ...need, ref: file }, resolved, review);
      return;
    }
    (resolved.folderNotes ??= []).push({ agentId: current.id, taskId: task.id, ref, review });
  }

  private folderViewText(task: PlanTask, current: TeamAgent, ref: string, review: boolean): string {
    const sources = this.o.virtualResources && !task.open && this.mayReadWorkspace(current);
    const skills = this.liveSkills(current)
      .map(({ id, name }) => ({ id, name }));
    const tools = this.capabilityState(task, current).entries.filter(({ kind }) => kind === "tool").map((entry) => ({ id: entry.id, label: entry.name }));
    const matches = /^\/(skills|tools|resources\/connectors)(?:\/search\/(.*))?$/.exec(ref);
    if (matches) {
      const [, kind, query] = matches;
      const taskRefs = task.handoff?.tools ?? [];
      const skills = this.liveSkills(current).map((skill) => ({
        ...skill, ref: `/skills/${skill.id}`, installed: true, assigned: true, available: true,
        required: task.handoff?.requiredSkills?.includes(skill.id) ?? false,
      }));
      const entries = kind === "skills" ? skills : this.capabilityState(task, current).entries
        .filter((entry) => entry.kind === (kind === "tools" ? "tool" : "resource"))
        .map((entry) => ({ ...entry, installed: true, assigned: true, required: taskRefs.includes(entry.ref) }));
      return `${ref}\n${JSON.stringify(searchCapabilities(entries, query ?? ""))}`;
    }
    const { playbook } = this.o;
    if (playbook) {
      const shared = this.o.sharedContext?.() ?? null;
      if (shared && (ref === "/orchestration/shared" || ref === "/orchestration/shared/playbook" ||
        ref.startsWith("/memory/shared") || ref.startsWith("/shared/resources") || ref.startsWith("/shared/decisions/vf7."))) {
        const entries = this.sharedEntries(task, current);
        const currentBook = sharedBook(shared);
        const value = ref === "/orchestration/shared/playbook" && currentBook?.version === playbook.version
          ? orchestrationResource(PLAYBOOK_REF, task, playbook, this.results.get(task.id), current, review)
          : ref === "/orchestration/shared" ? {
            status: shared.status, version: currentBook?.version ?? null, pinnedVersion: playbook.version,
            resources: entries.map(({ ref }) => ref),
          } : ref === "/memory/shared" || ref === "/shared/resources"
            ? entries.filter((entry) => entry.ref.startsWith(ref + "/")).map(({ ref }) => ref)
            : entries.find((entry) => entry.ref === ref) ?? null;
        return value === null ? "Not given: that resource is unavailable to this task." : ref + "\n" + JSON.stringify(value);
      }
      const related = ref === DECISIONS_REF || ref.startsWith(DECISIONS_REF + "/") ? this.relatedDecisions(task, current) : [];
      const dependency = ref.startsWith("/tasks/") && !ref.includes("/", "/tasks/".length)
        ? ancestors(this.o.plan, task).find(({ id }) => ref === "/tasks/" + id) : undefined;
      const value = dependency ? {
        id: dependency.id, status: this.status.get(dependency.id) ?? "waiting",
        verified: Boolean(this.results.get(dependency.id) && isVerified(this.results.get(dependency.id)!)),
        ...(sources ? { files: (this.outputs.get(dependency.id)?.files ?? []).map((file) => "/index/app/" + file) } : {}),
      } : ref === MEMORY_REF ? this.memoriesFor(task, current).map(({ ref, category }) => ({ ref, category }))
        : ref.startsWith(MEMORY_REF + "/") ? this.memoriesFor(task, current, ref)[0] ?? null
        : ref === DECISIONS_REF ? related.map(({ key }) => decisionRef(key))
        : ref.startsWith(DECISIONS_REF + "/") ? related.filter(({ key }) => decisionRef(key) === ref).map((q) => decisionView(q))[0] ?? null
        : ref === "/tasks/" + task.id + "/handoff" ? {
          task: task.id, dependsOn: task.dependsOn.map((id) => "/tasks/" + id), deliverables: sources ? task.deliverables : [],
          handoff: this.visibleShares(task).map(({ from, topic, version }) => ({ taskId: from, topic, version })),
          result: "/tasks/" + task.id + "/assessment",
        } : orchestrationResource(ref, task, playbook, this.results.get(task.id), current, review);
      if (value !== undefined) return value === null ? "Not given: that resource is unavailable to this task." : ref + "\n" + JSON.stringify(value);
    }
    const output = readAgentFolder(ref, {
      actor: current,
      task: { id: task.id, title: task.title, role: task.role, status: this.status.get(task.id) ?? "waiting", dependsOn: task.dependsOn },
      context: { goal: task.goal, acceptance: task.handoff?.acceptance ?? [], ...(task.handoff?.verify ? { verify: task.handoff.verify } : {}),
        ...(playbook ? { assessment: "/tasks/" + task.id + "/assessment", handoff: "/tasks/" + task.id + "/handoff" } : {}) },
      ...(sources ? {
        listProject: () => {
          const app = this.discoverySources(task, current, review, true)[0];
          return app?.resources.listResources(app.paths).slice(0, 12).map(({ path, stamp }) => ({ ref: `${PROJECT_VIEW}${path.slice(WORKSPACE_FILES.length)}`, stamp })) ?? [];
        },
        listResources: () => [{ workspaceId: "app", ref: "/index/app/" },
          ...(review ? [] : this.o.indexSources?.(current, true) ?? []).map(({ id }) => ({ workspaceId: id, ref: `/index/${id}/` })), ...(this.capabilityState(task, current).entries.some((entry) => entry.kind === "resource") ? [{ ref: "/resources/connectors" }] : [])],
      } : {}),
      skills, tools, shared: this.visibleShares(task).slice(0, 8).map(({ from, topic }) => ({ taskId: from, topic })),
      orchestration: (path) => {
        const roles = this.roleIndex();
        const view = roles.read(path, { taskId: task.id,
          requesterCapabilities: { skills: this.liveSkills(current).slice(0, 8).map((skill) => skill.id),
            availableTools: this.capabilityState(task, current).entries.filter((entry) => entry.kind === "tool" && entry.available).slice(0, 8).map(({ ref }) => ref) },
          eligible: roles.candidates(task, needsOf(task), (member) => this.matchesTaskCapabilities(task, member))
          .filter((member) => member.ready !== false && !this.exhausted.has(member.tool)).map((member) => member.id) });
        return playbook && path === "/orchestration/index" ? {
          ...view as object, playbook: PLAYBOOK_REF, workflows: WORKFLOW_REF, distribution: DISTRIBUTION_REF,
          assessment: ASSESSMENT_REF, tasks: "/tasks", handoff: "/tasks/" + task.id + "/handoff",
          decisions: DECISIONS_REF, ...(sources ? { memory: MEMORY_REF } : {}),
          ...(this.o.sharedContext?.() ? { shared: "/orchestration/shared" } : {}),
        } : view;
      },
    });
    return output === null ? "Not given: that folder is unavailable to this agent." : `${ref}\n${JSON.stringify(output)}`;
  }

  private giveIndexResult(task: PlanTask, agent: TeamAgent, need: ContextNeed, resolved: ResolvedHandoff, review = false): void {
    const sources = this.discoverySources(task, agent, review);
    if (need.kind === "search") {
      const hits = this.resourceIndex.search(sources, need.ref.slice(RESOURCE_INDEX.length));
      if (!hits.length) resolved.provided.push("No available resource matched.");
      for (const workspaceId of new Set(hits.map((hit) => hit.resource.workspaceId))) {
        (resolved.indexNotes ??= []).push({ workspaceId,
          content: `Local resource matches:\n${formatIndexHits(hits.filter((hit) => hit.resource.workspaceId === workspaceId))}` });
      }
      if (hits.length) resolved.virtualReads = true;
      return;
    }
    const read = this.resourceIndex.read(sources, need.ref, Math.min(12_000, contextBudget([agent], this.limits.contextChars)));
    if (!read) {
      resolved.provided.push("Not given: the requested resource is unavailable to this task.");
      return;
    }
    resolved.virtualReads = true;
    if (read.workspaceId === "app") {
      const reads = this.readSeen.get(task.id) ?? new Map<string, string | null>();
      if (!reads.has(read.relative)) reads.set(read.relative, read.version);
      this.readSeen.set(task.id, reads);
    }
    (resolved.indexNotes ??= []).push({ workspaceId: read.workspaceId, file: { path: read.relative, stamp: read.stamp },
      content: `--- ${need.ref} ---\n${read.content}` });
  }

  // A read of a granted folder or an approved check. Without access it is refused and noted; the
  // permission is checked by main/access at this moment, so a revoke during the run applies at once.
  private async computerNeed(task: PlanTask, agent: TeamAgent, need: ContextNeed, noAccess: () => void = () => {}): Promise<string> {
    const gate = this.o.computer;
    const current = this.team().find((member) => member.id === agent.id);
    const r = need.kind === "check" && (!current || !permissionsOf(current).includes("run"))
      ? { ok: false as const, message: "This agent may not run checks." }
      : !gate ? { ok: false as const, message: "No computer access in this project." }
      : need.kind === "check" ? await gate.check(agent.agentKey, agent.name, need.ref)
      : need.kind === "search" ? gate.search(agent.agentKey, agent.name, need.ref)
      : gate.read(agent.agentKey, agent.name, need.ref);
    if (this.stopped) throw new Stopped();
    if (r.ok && need.kind === "check") {
      const code = /Exit code (-?\d+)/.exec(r.content)?.[1];
      this.checksRun.set(task.id, [...(this.checksRun.get(task.id) ?? []), { label: r.label.replace(/^the check /, ""), ok: code === "0" }].slice(-6));
    }
    const picture = r.ok ? (r as { picture?: Picture }).picture : undefined; // only a read gives one
    if (picture) this.addPicture(task.id, picture);
    if (r.ok) return `You asked for ${r.label}${need.why ? ` (${need.why})` : ""}:\n${r.content}`;
    this.notices.push(`Task ${task.id}: ${r.message}`);
    if ("person" in r && r.person) { noAccess(); return `Not given: ${r.message} ${ONLY_PERSON}`; }
    return `Not given: ${r.message}`;
  }

  // The files a plan may name as the project's: the run folder's, and those the shared Library adds.
  private knownFiles(max = 200): string[] {
    const own = listFiles(this.o.workspace, max);
    const have = new Set(own.map((f) => f.toLowerCase()));
    return [...own, ...(this.o.library?.sharedFiles(LIBRARY_NAMES) ?? []).filter((f) => !have.has(f.toLowerCase()))];
  }

  private addPicture(taskId: string, picture: Picture): void {
    const list = this.pictures.get(taskId) ?? [];
    if (list.length < MAX_TASK_PICTURES && !list.some((p) => p.path === picture.path)) this.pictures.set(taskId, [...list, picture]);
  }

  private libraryReader(agent: TeamAgent): LibraryReader | undefined {
    const library = this.o.library;
    return library ? (file, maxChars) => library.file(agent.name, file, maxChars) : undefined;
  }

  // A plain file name an agent asked for ("docs/spec.md", with "#L1-9" for lines) as a computer reference into the
  // Library, when the run folder lacks it, no other task writes it and the agent may read it there.
  private libraryRef(task: PlanTask, agent: TeamAgent, ref: string): string | null {
    if (!this.o.library) return null;
    const range = /#L\d{1,6}(?:-L?\d{1,6})?$/.exec(ref);
    const file = safeRelativePath(range ? ref.slice(0, range.index) : ref);
    const owner = file ? fileOwner(this.o.plan, file) : null;
    if (!file || (owner && owner.id !== task.id)) return null;
    if (listFiles(this.o.workspace, 2000).some((f) => f.toLowerCase() === file.toLowerCase())) return null;
    const found = this.o.library.ref(agent.agentKey, file);
    return found ? `${found}${range?.[0] ?? ""}` : null;
  }

  // The Library's version of a text file this task writes and the run folder does not have yet: what edits and the
  // review diff start from. Office files and PDFs are read as text only, so they are no base to write back.
  private libraryText(task: PlanTask, agent: TeamAgent, file: string): string | null {
    const owner = fileOwner(this.o.plan, file);
    if (!this.o.library || (owner && owner.id !== task.id) || /\.(pdf|docx|pptx|xlsx)$/i.test(file)) return null;
    const found = this.o.library.file(agent.name, file, Number.MAX_SAFE_INTEGER);
    return found && !found.picture ? found.content : null;
  }

  // Shown in the run card and the Manager chat: what the task needs from the user or the Manager.
  private escalate(task: PlanTask, message: string): string {
    this.escalations.push(`${task.id} (${task.title}): ${message}`);
    return `Needs the Manager or you: ${message}`;
  }

  async start(): Promise<void> {
    // A run starts once (a repeated start, for example after a reconnect, never runs its tasks twice).
    if (this.begun) throw new Error("This run has already started.");
    this.begun = true;
    const agents = this.team();
    // A task that needs capabilities no single agent has together is split into parts the team can do (splitForTeam),
    // before anything is assigned, so no task waits for an agent that could never take it.
    const fitted = splitForTeam(this.o.plan, agents);
    if (fitted.adjusted.length) {
      this.o.plan = fitted.plan;
      this.notices.push(`Split to fit the team: ${fitted.adjusted.join("; ")}`);
    }
    const { plan, emit } = this.o;
    const assignments = plan.tasks.map((t) => {
      const agent = this.candidates(t).find(a => a.ready !== false);
      return { id: t.id, title: t.title, role: t.role, agentId: agent?.id ?? "", agentName: agent?.name ?? "", deliverables: t.deliverables };
    });
    emit({ type: "run-started", tasks: assignments });
    // What the plan is expected to need, counted from its tasks, before the first request; a warning when the budget
    // cannot grow that far.
    const estimate = estimateRequests(plan.tasks).total;
    emit({ type: "budget", estimate, ...this.requests.snapshot(this.calls) });
    if (estimate > this.requests.most) this.notices.push(`This plan was expected to need about ${estimate} requests and the limit is ${this.requests.most}, so it may pause before it is done.`);
    // Dependencies the engine adds itself (dependencies.ts): when the plan was parsed, and again here for a plan built
    // any other way. Each one is logged with its reason.
    for (const d of [...(plan.addedDependencies ?? []), ...enforceDependencies(plan).added]) {
      emit({ type: "dependency-added", taskId: d.taskId, dependsOn: d.dependsOn, file: d.file, reason: d.reason });
    }
    // Step 4: the team size fits the task. Solo: the tasks one after another, preferably by one builder.
    // Agent tools on: the work mode (work-mode.ts) decides: one lead builder, or a lead with specialists (team-mode.ts).
    if (this.o.mode && !this.mode) {
      this.mode = chooseRunMode(plan, this.o.mode, this.workSignals());
      emit({ type: "mode", mode: this.mode.mode, why: this.mode.why, source: this.mode.source, shape: this.mode.shape, ...(this.mode.work ? { work: this.mode.work } : {}), ...(this.mode.lead?.length ? { lead: this.mode.lead } : {}) });
      if (this.mode.mode === "solo") chainInOrder(plan);
    }
    // No qualified agent for a task (capability or permission, phase 3): that task is blocked with what is missing, and
    // so are the tasks that wait for it (the scheduler marks them). Independent tasks run (phase 5). The Manager never
    // does the work instead; it is asked to decide (re-plan or ask the person) once, when the run has nothing else to do.
    const lacking = unassignable(plan, agents);
    this.lastTeam = teamSignature(agents);
    for (const t of plan.tasks) {
      const gap = lacking.find((u) => u.task.id === t.id);
      if (t.coordinationDeferred) this.set(t, "blocked", null, 0, t.coordinationDeferred, {
        kind: "reservation", title: t.coordinationDeferred, detail: "Retry when the shared dependency or reservation clears.",
      }, t.dependsOn.some((id) => plan.tasks.some((before) => before.id === id && before.coordinationDeferred)) ? "dependency" : "own");
      else if (gap) this.set(t, "blocked", null, 0, gap.missing, { kind: "agent_missing", title: `No agent in the team may do this task (${t.title}). ${gap.missing}`, detail: gap.missing, role: t.role });
      else this.set(t, "waiting", null, 0);
    }
    if (lacking.length) this.notices.push(`No agent in the team may do: ${lacking.map((u) => `${u.task.title} (${u.missing.replace(/\.$/, "")})`).join("; ")}. Add or change an agent, then Retry`);
    await this.schedule();
  }

  // The tasks a resource limit holds (the budget, or a subscription's usage): what a resume runs again.
  limited(): string[] {
    return this.o.plan.tasks.filter((t) => ["failed", "blocked"].includes(this.status.get(t.id) ?? "") && ["limit", "usage_limit"].includes(this.reasonOf.get(t.id) ?? "")).map((t) => t.id);
  }

  // What a resume continues: the tasks a resource limit holds and, after a restart, the ones the closed app left
  // unfinished.
  resumable(): string[] {
    const held = new Set(this.limited());
    return this.o.plan.tasks.filter((t) => held.has(t.id) || (this.interrupted.has(t.id) && this.status.get(t.id) === "stopped")).map((t) => t.id);
  }

  // Whether every part is finished but the run never reached its end (the app closed while its checks ran): a resume
  // then runs just those, with retry([]).
  checksPending(): boolean {
    const written = (id: string) => ["done", "unverified"].includes(this.status.get(id) ?? "") || (this.soloPending.has(id) && this.status.get(id) === "reviewing");
    return !this.active_ && !this.ended && this.written.size > 0 && this.o.plan.tasks.every((t) => written(t.id));
  }

  // The person undid the run: the files are as they were before it, so nothing it wrote is left to check, and a later
  // resume or retry checks only what it writes itself.
  undone(): void {
    this.written.clear();
    this.writerOf.clear();
    this.codeWriters.clear();
    this.created.clear();
    this.testsDirty = this.connectDirty = this.integrationDirty = false;
    // Nothing of an unfinished attempt is put back either.
    this.connecting = null;
    this.unseen.clear();
    // And nothing resumes it on its own (a usage pause's automatic resume would write the files again).
    this.undoneAt_ = Date.now();
    this.persist();
  }

  // When the person undid the run, until they retry or resume it themselves.
  get undoneAt(): number | null {
    return this.undoneAt_;
  }

  // Retry (run card): runs one failed or blocked task again, with the agents as they are now, and
  // then the tasks that were waiting for it. Finished tasks keep their output and never run again.
  async retry(taskIds: string | string[], agents: TeamAgent[], writeGuard?: { authorize(paths: string[]): Promise<void> }, options: { switchTo?: string; keepBudget?: boolean; settings?: RunSettings } = {}): Promise<void> {
    const { plan } = this.o;
    if (this.active_) throw new Error("The team is still working on this run.");
    // keepBudget is the app's automatic resume: never after the person undid the run. A retry or resume the person asks
    // for is their decision to run it again.
    if (options.keepBudget && this.undoneAt_ !== null) throw new Error("This run was undone, so it is not resumed on its own. Resume it to run it again.");
    // Several tasks at once: the ones an answer from the person was waiting for (phase 6).
    const asked = Array.isArray(taskIds) ? taskIds : [taskIds];
    const taskId = asked[0];
    // No task: only the run's checks are left (checksPending).
    if (taskId === undefined) {
      if (!this.checksPending()) throw new Error("Nothing in this run is waiting to continue.");
      // All of them: one that was running when the run stopped has not finished.
      this.testsDirty = this.connectDirty = this.written.size > 0;
      this.integrationDirty = this.codeWriters.size > 0;
    } else {
      for (const other of asked.slice(1)) if (!["failed", "blocked", "stopped"].includes(this.status.get(other) ?? "")) throw new Error("Only a task that failed or is blocked can be retried.");
      const task = plan.tasks.find((t) => t.id === taskId);
      if (!task) throw new Error("Unknown task.");
      if (!["failed", "blocked", "stopped"].includes(this.status.get(taskId) ?? "")) throw new Error("Only a task that failed or is blocked can be retried.");
      const lacking = unassignable({ ...plan, tasks: [task] }, agents);
      if (lacking.length) throw new Error(lacking[0]!.missing);
      this.selected.delete(taskId);
      if (options.switchTo) {
        const to = withoutManager(agents).find((a) => a.id === options.switchTo);
        if (!to || !this.canReplace(task, to)) throw new Error("That backup agent does not have this task's role, capability or permission.");
        if (!this.checkpoints.get(taskId)?.pendingReview) this.pin.set(taskId, to.id);
        this.selected.set(taskId, to.id);
        this.resumed.add(taskId);
      }
    }
    this.o.agents = withoutManager(agents);
    // Solo mode: the one review did not approve the whole job, so a retry of any of its tasks retries the whole job. The
    // tasks the findings concern get them with their files, as in a round of the review (finalReview); the others keep
    // what they delivered and wait for the review again. Without this a retried task waited for the others, which
    // stayed failed, so the run could not finish.
    const whole = asked.some((id) => this.wholeJob.has(id)) ? [...this.wholeJob.entries()] : [];
    const keep = new Set(whole.filter(([, w]) => !w.fix).map(([id]) => id));
    const ids = [...new Set([...asked.filter((id) => !this.wholeJob.has(id)), ...whole.filter(([, w]) => w.fix).map(([id]) => id)])];
    for (const [id, w] of whole) {
      this.wholeJob.delete(id);
      if (!w.fix) continue;
      const own = readFiles(this.o.workspace, this.outputs.get(id)?.files ?? [], Number.MAX_SAFE_INTEGER).map((f) => ({ path: f.path, content: f.content }));
      this.carry.set(id, { problems: wholeJobFindings(w.reviewer, w.problems), files: own });
    }
    // A retry asks the tools again: a usage limit may have reset since.
    this.exhausted.clear();
    // And waits again for a teammate's file for the full time.
    this.awaitingFiles.clear();
    // The person asked for it (perhaps with another reviewer, agent or instruction): every answer is reviewed again,
    // even one that is exactly a version rejected before.
    for (const id of ids) this.rejectedVersion.delete(id);
    if (writeGuard) this.o.writeGuard = writeGuard;
    else delete this.o.writeGuard;
    this.stopped = false;
    this.stopResumable = false;
    this.undoneAt_ = null;
    this.applySettings(options.settings);
    // A fresh request budget for a retry the person asked for; usage keeps adding up for the whole run. An automatic
    // resume continues within what is left: it never opens a new allowance.
    if (!options.keepBudget) this.requests.renew(this.calls);
    this.budgetStop = null;
    this.pauseState = null;
    // Likewise a fresh cost budget, counted from what the run has spent so far (the person asked for the retry).
    if (this.o.budget && !options.keepBudget) this.o.budget = { maxMicros: this.o.budget.maxMicros, spentMicros: -this.micros };
    // The task, and every task that waited for it (directly or through others) or never started
    // because the run halted. Tasks blocked for their own reasons stay as they are.
    const again = new Set(ids);
    let grew = true;
    while (grew) {
      grew = false;
      for (const t of plan.tasks) {
        if (again.has(t.id)) continue;
        const s = this.status.get(t.id);
        const cause = this.cause.get(t.id);
        if (!["blocked", "stopped", "waiting"].includes(s ?? "") || cause === "own") continue;
        if (cause === "halted" || s === "stopped" || t.dependsOn.some((d) => again.has(d))) { again.add(t.id); grew = true; }
      }
    }
    for (let i = this.escalations.length - 1; i >= 0; i -= 1) if ([...again].some((id) => this.escalations[i]!.startsWith(`${id} (`))) this.escalations.splice(i, 1);
    this.notices.length = 0;
    this.o.emit({ type: "run-resumed", taskIds: [...again] });
    // Started again: what stopped them before is over, so only a new stop by the app makes them resumable again.
    for (const t of plan.tasks) if (again.has(t.id)) { this.interrupted.delete(t.id); this.set(t, "waiting", null, 0); }
    for (const t of plan.tasks) {
      if (keep.has(t.id)) {
        this.soloPending.add(t.id);
        this.provisional.add(t.id);
      } else if (!this.soloPending.has(t.id) || this.status.get(t.id) !== "reviewing") continue;
      // Also what a restart left waiting for the review: the card hears it is waiting, not stopped.
      this.set(t, "reviewing", this.holderOf.get(t.id) ?? null, 0, "Delivered; one review at the end checks the whole job");
    }
    if (this.soloPending.size) this.finalDirty = true;
    await this.schedule();
  }

  private async schedule(): Promise<void> {
    const { plan } = this.o;
    this.active_ = true;
    this.ended = false;
    const running = new Map<string, Promise<void>>();
    let failure: string | null = null;
    try {
      while (true) {
        if (this.teamDirty && !this.stopped) this.reopenForTeam();
        if (!this.stopped && !failure) this.reopenRechecks(running);
        const finished = (id: string) => this.readyForDependents(id);
        for (const t of plan.tasks) {
          const failedDeps = t.dependsOn.filter((d) => ["failed", "blocked", "stopped"].includes(this.status.get(d) ?? ""));
          if (!this.stopped && ["waiting", "queued"].includes(this.status.get(t.id) ?? "") && failedDeps.length) {
            const names = failedDeps.map((d) => plan.tasks.find((x) => x.id === d)?.title ?? d);
            this.set(t, "blocked", null, 0, "An earlier task it needs did not finish.", { kind: "dependency", title: `Waiting for ${names.join(", ")} to pass. Retry that task first.`, detail: `Depends on ${failedDeps.join(", ")}.`, after: failedDeps }, "dependency");
          }
          // A dependent that finished on a version still under review, whose review then never passed: its work rests on
          // rejected work, so it is not done either (it waits for that task, like one that never started).
          // A task held only by a resource (a usage limit or the budget, its review still to come) was not rejected:
          // the work on it is kept, and is judged once that review has run (PR 712, valid work is not thrown away).
          const rejectedDeps = failedDeps.filter((d) => !(this.status.get(d) === "blocked" && ["limit", "usage_limit"].includes(this.reasonOf.get(d) ?? "")));
          if (!this.stopped && rejectedDeps.length && !running.has(t.id) && this.startedOnProvisional.has(t.id) && ["done", "unverified", "failed"].includes(this.status.get(t.id) ?? "") && this.cause.get(t.id) !== "dependency") {
            const names = rejectedDeps.map((d) => plan.tasks.find((x) => x.id === d)?.title ?? d);
            this.set(t, "blocked", null, 0, `Built on ${names.join(", ")}, which did not pass review.`, { kind: "dependency", title: `Built on ${names.join(", ")}, which did not pass review. Retry that task first.`, detail: `Depends on ${rejectedDeps.join(", ")}.`, after: rejectedDeps }, "dependency");
          }
        }
        if (!this.stopped && !failure) {
          const files = new Set([...listFiles(this.o.workspace, 2000), ...plan.tasks.flatMap((x) => x.deliverables)].map((f) => f.toLowerCase()));
          for (const t of startOrder(plan.tasks)) {
            if (running.size >= this.limits.maxParallel) break;
            // A budget that cannot grow keeps a request for each running task's review before another starts.
            if (running.size && !this.requests.canGrow && this.requests.left(this.committed) < 2 * (running.size + 1)) break;
            const state = this.status.get(t.id);
            if ((state !== "waiting" && state !== "queued") || running.has(t.id)) continue;
            // Built on work a review rejected: it waits for the approval, and the card says for which task.
            const rejected = t.dependsOn.map((d) => this.rejectedUnder(d)).find((x) => x) ?? null;
            if (rejected) {
              const note = `Queued: a review rejected "${rejected.title}", so this waits until it is approved.`;
              if (state !== "queued" || this.heldNote.get(t.id) !== note) { this.heldNote.set(t.id, note); this.set(t, "queued", null, 0, note); }
              continue;
            }
            this.heldNote.delete(t.id);
            if (!t.dependsOn.every(finished)) continue;
            // Near the request limit a pending integration-check fix comes first: no other task starts until it has.
            if (this.integrationPending.size && !this.integrationPending.has(t.id) && this.requests.left(this.committed) <= FIX_FIRST_RESERVE) continue;
            // Assignment, checked again right before the start (phase 3): a free qualified agent, else the queue, else
            // the person's decision. No model is asked who should do it, and the Manager is never woken for it.
            // Phase 6: the mission is validated before an agent is chosen (goal, files, dependencies, references).
            let invalid = validateMission(plan, t, this.knownFiles());
            // A shared project: a file only a teammate has made may reach this computer while the run works. The task
            // waits for it (bounded, the newest shared files looked at meanwhile) instead of being given up.
            const absent = this.o.sharedFiles ? missingFiles(plan, t, this.knownFiles()) : [];
            if (absent.length && invalid.length && invalid.every((x) => absent.some((f) => x === `${f} is not in the project folder.`))) {
              if (this.pullShared().length) invalid = validateMission(plan, t, this.knownFiles());
              // A teammate's run that is making the file keeps the wait open: it ends fileWait after that run ends.
              let coming = false;
              try { coming = this.o.sharedFiles!.coming(absent); } catch { /* unknown: the time limit decides */ }
              const since = coming ? Date.now() : this.awaitingFiles.get(t.id) ?? Date.now();
              if (invalid.length && Date.now() - since < this.fileWait.maxMs) {
                this.awaitingFiles.set(t.id, since);
                const note = `Waiting for ${absent.join(", ")} from the shared project: ${absent.length === 1 ? "it is" : "they are"} not on this computer yet.`;
                if (state !== "queued" || this.fileNote.get(t.id) !== note) { this.fileNote.set(t.id, note); this.set(t, "queued", null, 0, note); }
                continue;
              }
              const waited = this.fileWait.maxMs >= 60_000 ? `${Math.round(this.fileWait.maxMs / 60_000)} minutes` : `${Math.round(this.fileWait.maxMs / 1000)} seconds`;
              if (invalid.length) invalid = [...invalid, `${absent.length === 1 ? "It" : "They"} did not reach this computer from the shared project in ${waited}. If a teammate made ${absent.length === 1 ? "it" : "them"}, ask them to apply their changes, then retry.`];
            }
            this.awaitingFiles.delete(t.id);
            this.fileNote.delete(t.id);
            if (invalid.length) {
              this.set(t, "blocked", null, 0, `The mission is not valid: ${invalid.join(" ")}`, { kind: "needs_context", title: "This task's mission is not valid, so no agent was given it.", detail: invalid.join(" "), needs: invalid, role: t.role });
              continue;
            }
            // Phase 7: never next to a running task that writes the same file or a file this one builds on (or the
            // other way round); it waits in the queue and starts when that task ends. Independent tasks run.
            const clash = this.clash(t, running.keys(), files);
            if (clash) {
              const note = `Queued: waiting for task ${clash.taskId}, which ${clash.kind === "file" ? "writes" : "changes or uses"} ${clash.file}.`;
              if (state !== "queued" || this.clashNote.get(t.id) !== note) { this.stats.clashes += 1; this.clashNote.set(t.id, note); this.set(t, "queued", null, 0, note); }
              continue;
            }
            this.clashNote.delete(t.id);
            const pick = this.assign(t);
            if ("queued" in pick) {
              if (state !== "queued") this.set(t, "queued", null, 0, pick.queued);
              continue;
            }
            if ("missing" in pick) {
              const exhausted = qualified(withoutManager(this.o.agentsNow?.() ?? this.o.agents), needsOf(t))
                .find(a => (!plan.codexOnly || a.tool === "codex") && sharedLimits.limit(a.tool, a.model));
              if (exhausted) {
                this.checkpoint(t, {step:"switching"});
                this.set(t, "blocked", exhausted.id, 0, "Out of usage", {
                  kind:"usage_limit", title:toolLabel(exhausted) + " is out of usage. Switch agent to continue.",
                  detail:pick.missing, provider:exhausted.tool, agentId:exhausted.id,
                  resetsAt:sharedLimits.limit(exhausted.tool, exhausted.model)?.reset ?? null,
                  suggestions:this.replacements(t, this.team())
                });
                continue;
              }
              this.set(t, "blocked", null, 0, pick.missing, { kind: pick.unavailable ? "signed_out" : "agent_missing", title: pick.unavailable ? pick.missing : `No agent in the team may do this task now. ${pick.missing}`, detail: pick.missing, role: t.role });
              continue;
            }
            this.integrationPending.delete(t.id);
            const job = this.runTask(t, pick).catch((error: unknown) => {
              if (error instanceof Stopped) this.set(t, "stopped", null, 0);
              else {
                const message = (error as Error).message;
                const limit = RESOURCE_LIMIT.test(message);
                // Only the run's limits stop the whole run. Any other error fails this task alone: the tasks that do not
                // depend on it go on (a dependent task waits for it as for any failed task).
                // Nor does the extra work of connecting finished parts: they are kept as they were (keepApproved).
                if (limit && this.connecting?.taskId !== t.id) failure = message;
                // Resources running out is never a failure of the task: it waits, and a resume goes on from here.
                if (limit) this.set(t, "blocked", null, 0, message, { kind: "limit", title: /cost budget/.test(message) ? "Paused: the work reached its cost budget before this task passed." : "Paused: the run reached its limit of agent requests before this task passed.", detail: message }, "halted");
                else this.set(t, "failed", null, 0, message, { kind: "unknown", title: "The task stopped with an error the app did not expect.", detail: message });
              }
            }).then(() => this.keepApproved(t)).finally(() => { running.delete(t.id); this.workingOn.delete(t.id); this.release(t); this.locks.releaseAll(`${t.id}:review`); this.claims.release(t.id); });
            this.claims.claim(t.id, writeSet(t));
            if (t.dependsOn.some((d) => this.provisional.has(d))) this.startedOnProvisional.add(t.id);
            running.set(t.id, job);
            this.stats.peakTasks = Math.max(this.stats.peakTasks, running.size);
          }
        }
        if (running.size === 0) {
          // Phase 7: the combined result of the run's code changes, checked in code before the run ends.
          if (!this.stopped && !failure && this.integrationDirty && this.integrate()) continue;
          if (!this.stopped && !failure && this.connectDirty && this.connect()) continue;
          if (!this.stopped && !failure && this.testsDirty && await this.checkTests()) continue;
          if (!this.stopped && !failure && (this.finalDirty || this.wholeProductTasks().length)) {
            // A part that waited for this review's approval runs next.
            if (await this.finalReview() || plan.tasks.some((t) => ["waiting", "queued"].includes(this.status.get(t.id) ?? ""))) continue;
          }
          // The finished product, looked at once everything else passed (visual-check.ts); its findings reopen the tasks
          // that wrote it, and the loop checks and looks again after the fix.
          if (!this.stopped && !failure && this.o.captureProduct && await this.checkVisual()) continue;
          // Only a teammate's file is missing: look again in a moment (Stop ends the wait), until fileWait runs out.
          const waits = [...this.awaitingFiles.entries()].filter(([id]) => this.status.get(id) === "queued");
          if (!this.stopped && !failure && waits.length) {
            const left = Math.min(...waits.map(([, since]) => since + this.fileWait.maxMs - Date.now()));
            await new Promise<void>((resolve) => { const timer = setTimeout(resolve, Math.max(0, Math.min(this.fileWait.pollMs, left))); this.wakeUp = () => { clearTimeout(timer); resolve(); }; });
            this.wakeUp = null;
            this.lastPull = 0;
            continue;
          }
          break;
        }
        // Wake when a task ends or an agent is given back (a queued task may start then), and now and then while a task
        // waits for a teammate's file.
        const fileWaits = [...this.awaitingFiles.keys()].some((id) => this.status.get(id) === "queued");
        await Promise.race([...running.values(), new Promise<void>((resolve) => { this.wakeUp = resolve; if (fileWaits) setTimeout(resolve, this.fileWait.pollMs).unref?.(); })]);
      }
      for (const t of plan.tasks) {
        if (this.status.get(t.id) === "waiting" || this.status.get(t.id) === "queued") {
          if (this.stopped) this.set(t, "stopped", null, 0, undefined, undefined, "halted");
          else this.set(t, "blocked", null, 0, failure ?? undefined, { kind: "dependency", title: "Not started: the run stopped before this task.", detail: failure ?? "The run stopped.", after: [] }, "halted");
        }
      }
    } finally {
      this.active_ = false;
    }
    if (this.stopped) return this.finish("stopped", "Stopped. Files already written stay in the project folder.");
    const all = plan.tasks.map((t) => this.status.get(t.id));
    const ok = all.every((s) => s === "done" || s === "unverified");
    const done = all.filter((s) => s === "done").length;
    const unverified = all.filter((s) => s === "unverified").length;
    const parts = [`${done + unverified} of ${plan.tasks.length} tasks finished`];
    if (unverified) parts.push(`${unverified} not reviewed`);
    if (this.unconnected.length) parts.push(`Not connected to the product yet: ${this.unconnected.slice(0, 5).map((u) => u.path).join(", ")}${this.unconnected.length > 5 ? ` and ${this.unconnected.length - 5} more` : ""}`);
    const pause = this.pauseOf();
    this.pauseState = pause;
    if (pause) this.persist();
    // PR 712 review: "Nothing failed" only when nothing did. Parts a resource holds and parts that failed are both said.
    const ownFailures = this.ownFailures();
    if (pause) parts.push(ownFailures.length
      ? `${pause.reason === "usage" ? "Waiting for usage" : "Budget reached"}: ${this.limited().length} part${this.limited().length === 1 ? "" : "s"} wait${this.limited().length === 1 ? "s" : ""} for ${pause.reason === "usage" ? "usage to be available again" : "more budget"}, and resume continues ${this.limited().length === 1 ? "it" : "them"}. ${ownFailures.length} part${ownFailures.length === 1 ? "" : "s"} failed for ${ownFailures.length === 1 ? "a reason of its own" : "reasons of their own"}`
      : pause.reason === "usage" ? "Paused: waiting for usage to be available again. Nothing failed because of this; resume continues from here" : "Paused: the budget is used up. Nothing failed because of this; resume continues from here");
    if (failure) parts.push(String(failure).replace(/[.\s]+$/, ""));
    if (this.escalations.length) parts.push(`Needs the Manager or you: ${this.escalations.join("; ").replace(/[.\s]+$/, "")}`);
    if (this.notices.length) parts.push(this.notices.join(" ").replace(/[.\s]+$/, ""));
    parts.push(...visualSummary([...this.visual.values()]).map((l) => l.replace(/[.\s]+$/, "")));
    // The project's own build and tests decide too: a run whose checks fail is not done, however its reviews went.
    if (this.build) parts.push(this.build.ok ? "The project builds" : "The project's build fails");
    if (this.tests?.state === "failed") parts.push(`The project's tests fail (${this.tests.note.replace(/[.\s]+$/, "")})`);
    else if (this.tests?.state === "passed") parts.push(`The project's tests pass (${this.tests.note.replace(/[.\s]+$/, "")})`);
    else if (this.tests?.suites.length) parts.push(`The project's tests were not run (${this.tests.note.replace(/[.\s]+$/, "")})`);
    // Code that was neither built nor tested is said to be so, never reported as verified.
    const codeWritten = [...this.written.values()].some((f) => isCode(f.path));
    const ran = Boolean(this.build) || this.tests?.state === "passed" || this.tests?.state === "failed";
    if (codeWritten && !ran) parts.push("Nothing was built or run by the app, so the code is not verified to work");
    return this.finish(pause && !ownFailures.length ? "paused" : ok && this.tests?.state !== "failed" && this.build?.ok !== false ? "done" : "failed", `${parts.join(". ")}.`, pause);
  }

  // The parts that failed or are blocked for a reason of their own: not a resource limit, and not only waiting for
  // another part.
  private ownFailures(): PlanTask[] {
    return this.o.plan.tasks.filter((t) => ["failed", "blocked"].includes(this.status.get(t.id) ?? "") && !["limit", "usage_limit", "dependency", "user_input", "access"].includes(this.reasonOf.get(t.id) ?? ""));
  }

  // What a resource holds: a spent budget, or tasks that only a usage limit holds. It is kept whether or not other parts
  // failed (finish says which): those parts resume beside the failure, which a re-plan or the person handles.
  private pauseOf(): RunPause | null {
    const held = this.o.plan.tasks.filter((t) => ["failed", "blocked"].includes(this.status.get(t.id) ?? ""));
    const limited = held.filter((t) => this.reasonOf.get(t.id) === "limit");
    if (limited.length) return { reason: "budget", why: this.budgetStop ?? "fixed", detail: this.budgetMessage(), resetsAt: null };
    const usage = held.filter((t) => this.reasonOf.get(t.id) === "usage_limit");
    if (!usage.length) return null;
    const resets = [...this.exhausted.values()].filter((x): x is number => typeof x === "number" && x > 0);
    return { reason: "usage", detail: `Out of usage: ${[...this.exhausted.keys()].join(", ") || "the agents' subscriptions"}.`, resetsAt: resets.length ? Math.min(...resets) : null };
  }

  // What the app itself checked (not a model's word): the build, the tests and how many finished tasks were reviewed.
  private verification(): RunVerification {
    const all = this.o.plan.tasks.map((t) => this.status.get(t.id));
    return {
      build: this.build ? (this.build.ok ? "passed" : "failed") : "not_run",
      tests: this.tests?.state ?? "not_run",
      reviewed: all.filter((s) => s === "done").length,
      unreviewed: all.filter((s) => s === "unverified").length,
    };
  }

  private finish(status: "done" | "failed" | "stopped" | "paused", summary: string, pause: RunPause | null = null): void {
    // A stopped run did not reach its end: quitting the app stops runs too, and a resume then runs what was left.
    this.ended = status !== "stopped";
    this.persist();
    // Step 2: the run's conversations are removed from disk when it ends.
    for (const key of [...this.sessions.keys()]) this.endSession(key);
    // Tool mode: the lead builder's copy goes with it (a retry makes a new one from the project).
    this.leadCopy?.remove();
    this.leadCopy = null;
    const totals = this.ledger.totals();
    const decisions = status === "stopped" ? [] : this.decisions.report();
    const starts = { tasks: [...this.startsOf.values()].reduce((a, b) => a + b, 0), attempts: this.attemptsStarted, duplicates: this.duplicateStarts, repeatedDecisions: this.decisions.repeats };
    this.o.emit({ type: "run-finished", status, ...(status === "stopped" && this.stopResumable ? { interrupted: true } : {}), ...(pause && status !== "stopped" ? { pause } : {}), verification: this.verification(), summary, files: [...this.written.values()], calls: this.calls + this.priorCalls - this.chainCalls, usage: { inputTokens: totals.inputTokens, outputTokens: totals.outputTokens }, totals, decisions, starts, ...(this.integration ? { integration: this.integration } : {}), connection: this.connection, parallel: { ...this.stats }, reviews: { ...this.reviewStats, reviewers: this.reviewersSeen.size }, capacity: bottlenecks({ ...this.reviewStats, reviewers: this.codeReviewersSeen.size }, { waits: this.stats.providerWaits, waitMs: this.stats.providerWaitMs }, { reviewers: [...this.codeReviewersSeen].map((id) => this.o.agents.find((a) => a.id === id)?.name ?? id) }), slowCalls: this.slowCalls });
  }

  // The decision points raised in this run (tests and the measurements).
  get decisionLog(): DecisionLog {
    return this.decisions;
  }
}

// A problem in a few words: why a task changed hands, for the takeover note.
const firstLine = (text: string) => { const line = text.split("\n")[0]!.trim().replace(/[.\s]+$/, ""); return line.length > 160 ? `${line.slice(0, 159)}…` : line; };
// Phase 7: where a worker prompt's characters go (execution.ts sectionSizes). Sizes only; the rest is instructions.
const chars = (items: { path: string; content: string }[]) => items.reduce((n, f) => n + f.path.length + f.content.length + 10, 0);
function workSections(total: number, plan: Plan, task: PlanTask, resolved: ResolvedHandoff, o: { skills: LoadedSkill[]; problems: string[]; current: { path: string; content: string }[]; open: { path: string; content: string }[]; resume: string | null; extra: string }): Record<string, number> {
  const mine = new Set(o.current.map((f) => f.path.toLowerCase()));
  const codebase = resolved.attachments.filter((a) => !mine.has(a.path.toLowerCase())).reduce((n, a) => n + attachmentHeader(a).length + a.content.length + 2, 0) + chars(o.open);
  const toolResults = resolved.provided.reduce((n, p) => n + p.length + 2, 0);
  const mission = task.open ? task.goal.length : Math.max(0, handoffText(plan, task, resolved).length - toolResults) + o.extra.length;
  const parts: Partial<Record<PromptSection, number>> = { mission, codebase, toolResults, skills: o.skills.length ? skillsText(o.skills).length : 0, retry: o.problems.reduce((n, p) => n + p.length + 3, 0) + chars(o.current), resume: o.resume?.length ?? 0 };
  return sectionSizes(total, parts);
}
function reviewSections(total: number, plan: Plan, task: PlanTask, resolved: ResolvedHandoff, changes: { path: string; content: string; diff: string | null; isNew: boolean }[], checks: string[], earlier: string[]): Record<string, number> {
  const toolResults = resolved.provided.reduce((n, p) => n + p.length + 2, 0);
  const changed = new Set(changes.map((c) => c.path.toLowerCase()));
  const sources = resolved.attachments.filter((a) => !changed.has(a.path.toLowerCase()));
  const sourceChars = sources.reduce((n, a) => n + a.content.length, 0);
  const parts: Partial<Record<PromptSection, number>> = {
    mission: Math.max(0, handoffText(plan, task, resolved, true).length - toolResults), toolResults, changes: changesText(changes).length,
    codebase: sourceChars <= 6000 ? sources.reduce((n, a) => n + attachmentHeader(a).length + a.content.length + 2, 0) : 0,
    findings: earlier.reduce((n, e) => n + e.length + 3, 0), checks: checks.reduce((n, c) => n + c.length + 3, 0),
  };
  return sectionSizes(total, parts);
}

// The agent's computer access, after its prompt (nothing when it has none in this project).
function withComputer(prompt: string, access: string | null | undefined): string {
  return access ? `${prompt}\n\n${access}` : prompt;
}

// The agent a task starts on, given how much each tool has left: the first agent keeps the task unless
// its tool has under 25% left and another agent with the same role has at least 30 points more.
// Same-role selection (acceptance criteria AC-21): a task starts on the highest-priority agent of its role that is
// free right now, so tasks that run at the same time go to different agents (and AIs). When every one is busy it
// stays with the first. A task the Manager or the user gave to one agent keeps that agent.
export function freeFirst(workers: TeamAgent[], task: PlanTask, busy: Set<string>, exhausted: Map<string, unknown>): TeamAgent[] {
  const first = workers[0];
  if (!first || task.agent || task.open || !busy.has(first.id)) return workers;
  const free = workers.find((w) => !busy.has(w.id) && w.ready !== false && !exhausted.has(w.tool));
  return free ? [free, ...workers.filter((w) => w.id !== free.id)] : workers;
}

// The AI for the next request from the pool: one that can work, not one to avoid (the author's AI for a review, the
// last attempt's AI for a retry) when another can, then the one with the fewest requests going on now, then the one
// used least in this run, then the agent's own AI, then the pool's order. Null when no AI in the pool can work.
export function pickAI(pool: readonly ProviderId[], o: { preferred: string; avoid: string[]; load: Map<string, number>; used: Map<string, number>; unavailable: (tool: string) => boolean }): ProviderId | null {
  const can = pool.filter((t) => !o.unavailable(t));
  if (!can.length) return null;
  const key = (t: ProviderId) => [o.avoid.includes(t) ? 1 : 0, o.load.get(t) ?? 0, o.used.get(t) ?? 0, t === o.preferred ? 0 : 1, pool.indexOf(t)];
  return [...can].sort((a, b) => {
    const x = key(a), y = key(b);
    for (let i = 0; i < x.length; i += 1) if (x[i] !== y[i]) return x[i]! - y[i]!;
    return 0;
  })[0]!;
}

// Tools that take the prompt on the command line (about 24 000 characters on Windows) instead of on stdin.
export const SHORT_PROMPT_TOOLS = new Set(["gemini", "copilot", "kimi"]);
export const SHORT_CONTEXT_CHARS = 14_000;
export function contextBudget(workers: { tool: string }[], full: number): number {
  return workers.some((w) => SHORT_PROMPT_TOOLS.has(w.tool)) ? Math.min(full, SHORT_CONTEXT_CHARS) : full;
}

export function balanceWorkers(workers: TeamAgent[], left: Partial<Record<string, number>>): { workers: TeamAgent[]; note: string | null } {
  const first = workers[0];
  if (!first || workers.length < 2) return { workers, note: null };
  const mine = left[first.tool];
  if (typeof mine !== "number" || mine >= 25) return { workers, note: null };
  const better = workers.slice(1).map((w) => ({ w, v: left[w.tool] })).filter((x): x is { w: TeamAgent; v: number } => typeof x.v === "number" && x.v >= mine + 30).sort((a, b) => b.v - a.v)[0];
  if (!better) return { workers, note: null };
  const name = (t: string) => TOOL_NAME[t] ?? t;
  return {
    workers: [better.w, ...workers.filter((w) => w.id !== better.w.id)],
    note: `${better.w.name} took it instead of ${first.name}: ${name(first.tool)} has ${mine}% left, ${name(better.w.tool)} ${better.v}%.`,
  };
}
