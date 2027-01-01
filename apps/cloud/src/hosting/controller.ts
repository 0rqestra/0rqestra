// The Hosting Controller: keeps a project running after the run that made it has ended, and changes what runs without
// breaking what is running. Plain program code, no AI calls, with docker, the clock and the health probe passed in, so
// every path (a good deploy, a failed build, a project that never answers, a rollback) is tested without a server.
//
// A deploy copies the project's files to a version folder, installs and builds them in a throwaway container, starts the
// new version next to the old one, waits until it answers, and only then stops the old one. If anything fails the old
// version keeps running and the failed one is removed, so the last working version is never lost.

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { Docker } from "../docker";
import { folderBytes, openToContainer } from "../run-box";
import { checkApp, requiredIds, VERIFICATION_STATES, type AppBrowser, type AppTarget, type CheckResult, type Verification, type VerificationState } from "./app-checks";
import { isHostingPlan, type HostingPlan } from "./detect";
import { buildBoxFault, diagnoseBuild, diagnoseStart, failureLine, safeCause, scrubHost, scrubSecrets, type ContainerEnd, type Failure } from "./failure";
import { checkIntegrity } from "./integrity";
import { DEFAULT_RESTART, nextRestart, type RestartPolicy } from "./restart-policy";
import { boxId, type Builder, type BuildResult } from "./builder";
import { secretNameOk, buildArgs, buildName, clampLimits, containerName, hostUser, networkArgs, networkName, PROJECT_ID, serveArgs, type BoxInput, type HostLimits } from "./host-box";
import type { BrowserTarget } from "./browser-box";
import { publishStatic } from "./publish";

export type HostState = "not_deployed" | "queued" | "building" | "starting" | "running" | "updating" | "stopped" | "failed";

export interface HostEvent {
  at: number;
  project: string;
  type: "deploy_started" | "deploy_ok" | "deploy_failed" | "checks_failed" | "stopped" | "started" | "rolled_back" | "refused" | "crashed" | "restarting" | "restarted" | "gave_up" | "purged";
  version: number | null;
  detail: string;
}

// Something the caller did wrong or asked too much of; nothing was changed.
export class HostingError extends Error {}

export interface Live {
  version: number;
  kind: "container" | "files";
  // The container's address on its project network (the reverse proxy reaches it there); null for a page of files.
  address: string | null;
  port: number;
  // The folder to serve when kind is "files".
  root: string | null;
  since: number;
}

// What a running project takes right now, against what it may take. A figure that could not be read is left out, never shown as zero.
export interface Usage {
  cpuPercent?: number;
  memoryMb?: number;
  memoryLimitMb: number;
  diskMb: number;
  diskLimitMb: number;
}

// One line of `docker stats --format "{{.CPUPerc}};{{.MemUsage}}"`, as "0.07%;12.3MiB / 512MiB".
export function parseStats(line: string): { cpuPercent?: number; memoryMb?: number } {
  const [cpu = "", memory = ""] = line.trim().split(";");
  const c = /^([0-9]+(?:\.[0-9]+)?)%$/.exec(cpu);
  const m = /^([0-9]+(?:\.[0-9]+)?)\s*(B|KiB|MiB|GiB)\s*\//.exec(memory);
  const unit = { B: 1 / 1024 / 1024, KiB: 1 / 1024, MiB: 1, GiB: 1024 };
  return { ...(c ? { cpuPercent: Math.round(Number(c[1])) } : {}), ...(m ? { memoryMb: Math.round(Number(m[1]) * unit[m[2] as keyof typeof unit]) } : {}) };
}

export interface HostStatus {
  project: string;
  state: HostState;
  current: Live | null;
  lastError: string | null;
  versions: number[];
  buildLog: string[];
  // Stopped for being idle: it starts again by itself when someone opens it (wake).
  asleep?: boolean;
  // Which version a paused project wakes into (nothing of it runs, so `current` is null).
  paused?: { version: number; kind: Kind };
  // Which attempt the build log is of, and whether that build worked (null: no build has been made).
  build?: { attempt: number; ok: boolean } | null;
  // Why the last start or deploy failed, or why the running one stopped. Gone once a start works again.
  failure?: ProjectFailure;
  // What the checks of the latest started version found. It counts for the running version only when `attempt` is that version.
  verification?: ProjectVerification;
  // The newest kept version whose checks passed, or null: the one that is known to have worked.
  verifiedVersion?: number | null;
}

export interface ProjectVerification {
  attempt: number;
  at: number;
  state: VerificationState | "running";
  checks: CheckResult[];
}

// attempt: the version that failed.
// byHand: a person chose to run that version (rollback, start, restart), so nothing repairs it unasked.
export type ProjectFailure = Failure & { attempt: number; at: number; byHand?: true };

interface Version {
  version: number;
  dir: string;
  plan: HostingPlan;
  limits: HostLimits;
  // What its checks said when it was started. A version that failed them does not protect itself from being replaced.
  verification?: VerificationState;
  // Which required check it failed, without the project's secrets: told again each time this version runs.
  failedCheck?: { title: string; detail: string };
  // Every check's result, so that going back to this version shows what was found then.
  checks?: CheckResult[];
  byHand?: true;
  // Required checks that it, or a version before it, took away and no person has accepted.
  gone?: string[];
}

type Kind = Live["kind"];
const kindOf = (plan: HostingPlan): Kind => (plan.start ? "container" : "files");

export interface Capacity {
  used: number;
  max: number;
  perUser: number;
}

interface Entry {
  // What is being started for it now: it holds a slot of that kind from the moment the capacity was checked.
  pending?: Kind | null;
  state: HostState;
  versions: Version[];
  current: Live | null;
  // The version to start again after a stop.
  lastGood: number | null;
  lastError: string | null;
  buildLog: string[];
  // Which attempt (its version number) the build log is of, and whether it worked.
  lastBuild?: { attempt: number; ok: boolean } | null;
  failure?: ProjectFailure | null;
  verification?: ProjectVerification | null;
  next: number;
  // When the project's container stopped on its own, newest last; and when it is due to start again.
  crashes: number[];
  restartAt: number | null;
  // The last lines of the container that stopped, kept because the container is removed.
  crashLog: string[];
  // The last time anyone opened the project (touch), or when it was started.
  lastUsed: number;
  // Stopped for being idle, not by anyone: a visit starts it again.
  asleep?: boolean;
}

export interface HostingOptions {
  docker: Docker;
  // Where version folders are kept: <root>/<project>/v<N>.
  root: string;
  // The user the containers run as (never root).
  user?: string;
  runtime?: string;
  image?: string;
  now?: () => number;
  // True when the project answers at this URL. Default: any HTTP answer below 500.
  probe?: (url: string) => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
  healthAttempts?: number;
  healthEveryMs?: number;
  // A docker network that reaches the package mirror for install and build; without it those steps have no network.
  buildNetwork?: string;
  buildTimeoutMs?: number;
  // Where install and build run when they need packages: a box with a firewall and the package mirror (builder.ts). Without it they run in
  // a throwaway container with no network at all, which is enough for a project with nothing to install.
  builder?: Builder;
  // Server apps (containers) that may run at once on the machine, and for one person; static sites take no container slot and have their own.
  maxProjects?: number;
  maxPerUser?: number;
  maxSites?: number;
  maxSitesPerUser?: number;
  // Whose project it is. Without it only the machine's totals are checked.
  ownerOf?: (project: string) => string | null;
  // Something broke while a project was being watched.
  onError?: (what: string, error: unknown) => void;
  // This worker's id: it labels what it makes, and cleans up only what carries its own label (Dev and Commercial may share one machine).
  worker?: string;
  // The project's own secrets (name to value), asked for when a version starts. Held in memory only: never written to the state file, a folder or a log.
  secretsFor?: (project: string) => Promise<Record<string, string> | null>;
  keepVersions?: number;
  // When and how often a project that stops on its own is started again (restart-policy.ts).
  restart?: RestartPolicy;
  // Stop a project nobody has used for this long (ms). Off when not set. The next visit starts it again (wake).
  idleStopMs?: number;
  onEvent?: (e: HostEvent) => void;
  // Looks at a started version before it takes over (app-checks.ts).
  check?: (o: Parameters<typeof checkApp>[0]) => Promise<Verification>;
  // A browser for the checks (browser-box.ts). Without one, what needs a browser waits.
  browser?: (app: BrowserTarget) => AppBrowser;
  // Something worth telling while a deploy is still going on: the checks have begun.
  onProgress?: (project: string) => void;
}

const LOG_LINES = 200;
const DELETED = "The project was deleted.";
const SERVER_OUTPUT = "--- the server's output ---";
const CHECKS_OUTPUT = "--- checks of the started app ---";
const CHECKS_ACTION = "Fix what the check found, then deploy again.";
const checkLines = (v: Verification): string[] => (v.checks.length ? [CHECKS_OUTPUT, ...v.checks.map((c) => `${c.status} ${c.id}: ${c.detail}`)] : []);
const isVerificationState = (s: unknown): s is VerificationState => (VERIFICATION_STATES as readonly unknown[]).includes(s);

// How a visit that found no room is told to the owner (status().lastError); it goes away when the project starts or is stopped.
const NOT_WOKEN = "Not started when someone opened it. ";

const lastVerified = (e: { versions: { version: number; verification?: VerificationState }[] }): number | null => e.versions.findLast((v) => v.verification === "passed")?.version ?? null;

// A saved verification, taken back only when it looks like one.
function savedVerification(raw: unknown): ProjectVerification | null {
  const v = raw as Partial<ProjectVerification> | null | undefined;
  if (!v || !Number.isInteger(v.attempt) || typeof v.at !== "number" || !isVerificationState(v.state) || !Array.isArray(v.checks)) return null;
  const checks = (v.checks as unknown[]).slice(0, 20).filter((c): c is CheckResult => {
    const x = c as Partial<CheckResult> | null;
    return Boolean(x) && typeof x!.id === "string" && typeof x!.title === "string" && typeof x!.detail === "string" && typeof x!.required === "boolean" && ["passed", "failed", "waiting"].includes(x!.status as string);
  });
  return { attempt: v.attempt!, at: v.at, state: v.state, checks };
}

function savedCheck(raw: unknown): { title: string; detail: string } | null {
  const c = raw as { title?: unknown; detail?: unknown } | null | undefined;
  return typeof c?.title === "string" && typeof c.detail === "string" ? { title: c.title.slice(0, 300), detail: c.detail.slice(0, 2000) } : null;
}

function savedChecks(raw: unknown): CheckResult[] | null {
  if (!Array.isArray(raw)) return null;
  return raw.slice(0, 50).filter((c): c is CheckResult => typeof c?.id === "string" && typeof c.title === "string" && typeof c.detail === "string" && ["passed", "failed", "waiting"].includes(c.status))
    .map((c) => ({ id: c.id.slice(0, 64), title: c.title.slice(0, 300), required: c.required !== false, status: c.status, detail: c.detail.slice(0, 400) }));
}

// Why the latest attempt failed, taken back only when it looks like what snapshot() writes. An older snapshot has none of it.
function savedTrouble(raw: unknown): { failed: boolean; error: string | null; failure: ProjectFailure | null } {
  const t = raw as { failed?: unknown; error?: unknown; failure?: Partial<ProjectFailure> | null } | null | undefined;
  const f = t?.failure;
  const whole = f && typeof f.kind === "string" && typeof f.summary === "string" && typeof f.action === "string" && (f.file === null || typeof f.file === "string") && Number.isInteger(f.attempt) && typeof f.at === "number";
  return {
    failed: t?.failed === true,
    error: typeof t?.error === "string" ? t.error.slice(0, 2000) : null,
    failure: whole ? { kind: f.kind!, summary: f.summary!.slice(0, 2000), action: f.action!.slice(0, 2000), file: f.file!, attempt: f.attempt!, at: f.at! } : null,
  };
}

// One version's start: what runs, or why not (with what the container printed, when it got that far).
type Launch = { ok: true; live: Live } | { ok: false; error: string; failure?: Failure; log?: string[]; passing?: boolean };

// The hosting machine could not start it: nothing in the project's code would change that.
const notStarted = (error: string): Launch => ({ ok: false, passing: true, error, failure: { kind: "start", file: null, summary: scrubSecrets(error).slice(0, 300), action: "Try again. If it repeats, the hosting machine needs attention." } });

// The last `n` lines of some output, without control characters (a project's own log is text from outside).
const tail = (n: number, ...parts: string[]): string[] =>
  // eslint-disable-next-line no-control-regex
  parts.join("\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").split("\n").filter(Boolean).slice(-n);

function probeHttp(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 2_000 }, (res) => {
      res.resume();
      resolve((res.statusCode ?? 500) < 500);
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(false));
  });
}

export class HostingController {
  private readonly entries = new Map<string, Entry>();
  // The projects' secrets as last given to a container, by project: in memory only.
  private readonly secrets = new Map<string, Record<string, string>>();

  // Anything a project printed or an error repeated, with the project's secret values taken out. A value shorter than four characters is
  // not hidden (it would be everywhere); the database refuses nothing so short that matters, and names are always safe to show.
  private redact(project: string, text: string): string {
    const values = Object.values(this.secrets.get(project) ?? {}).filter((v) => v.length >= 4).sort((a, b) => b.length - a.length);
    let out = text;
    for (const v of values) out = out.split(v).join("***");
    return out;
  }
  private redactAll(project: string, lines: string[]): string[] {
    return lines.map((l) => this.redact(project, l));
  }
  private readonly busy = new Set<string>();
  // Wakes under way: every visitor who comes meanwhile waits for the same one.
  private readonly waking = new Map<string, Promise<boolean>>();
  // Projects being removed for good: nothing new starts for them, and what is under way stops at its next step.
  private readonly leaving = new Set<string>();
  // Automatic starts after a crash that are under way: a stop waits for them.
  private readonly restarting = new Map<string, Promise<void>>();
  private readonly user: string;

  constructor(private readonly o: HostingOptions) {
    // The worker may run as root; the containers never do.
    this.user = o.user ?? hostUser();
  }

  status(project: string): HostStatus {
    const e = this.entries.get(project);
    const byHand = e?.failure ? e.versions.find((v) => v.version === e.failure!.attempt)?.byHand === true : false;
    // A warning written while a version ran stays when it is paused or stopped: then it is not said to be running.
    const said = e?.lastError == null ? null : e.current ? e.lastError : e.lastError.replace(/^(Version \d+) is running, but it failed its checks\./, "$1 failed its checks.");
    const paused = e?.asleep && !e.current ? e.versions.find((v) => v.version === e.lastGood) : undefined;
    return { project, state: e?.state ?? "not_deployed", current: e?.current ?? null, lastError: said === null ? null : this.redact(project, said), versions: (e?.versions ?? []).map((v) => v.version), verifiedVersion: e ? lastVerified(e) : null, buildLog: this.redactAll(project, e?.buildLog ?? []), build: e?.lastBuild ?? null, ...(e?.failure ? { failure: { ...e.failure, summary: this.redact(project, e.failure.summary), ...(byHand ? { byHand: true as const } : {}) } } : {}), ...(e?.verification ? { verification: { ...e.verification, checks: e.verification.checks.map((c) => ({ ...c, detail: this.redact(project, c.detail) })) } } : {}), ...(e?.asleep ? { asleep: true } : {}), ...(paused ? { paused: { version: paused.version, kind: kindOf(paused.plan) } } : {}) };
  }

  // acceptChecks: a person accepted the checks that this running version had taken away.
  async deploy(project: string, source: string, plan: HostingPlan, asked?: Partial<HostLimits>, o: { acceptChecks?: number | undefined } = {}): Promise<HostStatus> {
    this.assertProject(project);
    this.assertStays(project);
    if (this.busy.has(project)) this.refuse(project, "A deploy is already running for this project.");
    if (plan.framework === "unknown" || (!plan.start && plan.staticDir === null)) this.refuse(project, "Nothing here says how to run it. Set the start command first.");
    const limits = clampLimits(asked);
    this.assertRoom(project, kindOf(plan));
    if (folderBytes(source, limits.diskMb * 1024 * 1024 + 1) > limits.diskMb * 1024 * 1024) this.refuse(project, `The project is over its ${limits.diskMb} MB limit.`);
    // No await between the capacity check and the reservation, so two requests cannot take the same slot.
    return this.reserved(project, this.entry(project), kindOf(plan), () => this.runDeploy(project, source, plan, limits, o.acceptChecks));
  }

  // A deploy that ended before there was anything to build (its files could not be copied): kept as that attempt's build log.
  noteAttempt(project: string, line: string): void {
    this.assertProject(project);
    const e = this.entry(project);
    // A deploy or a start under way keeps its own log.
    if (this.busy.has(project)) return;
    e.buildLog = [line];
    e.lastBuild = { attempt: e.next++, ok: false };
  }

  // Back to the version before the current one (or the newest older one that is still kept).
  async rollback(project: string): Promise<HostStatus> {
    this.assertProject(project);
    this.assertStays(project);
    const e = this.entry(project);
    if (this.busy.has(project)) this.refuse(project, "A deploy is already running for this project.");
    const from = e.current?.version ?? e.lastGood ?? Number.POSITIVE_INFINITY;
    const target = [...e.versions].reverse().find((v) => v.version < from && fs.existsSync(v.dir));
    if (!target) this.refuse(project, "There is no earlier version to go back to.");
    this.assertRoom(project, kindOf(target!.plan));
    return this.reserved(project, e, kindOf(target!.plan), async () => {
      const was = e.current;
      this.phase(e, "starting");
      target!.byHand = true;
      const r = await this.tryLaunch(project, e, target!);
      if (!r.ok) return this.failed(project, e, null, r, target!.version);
      await this.retire(project, was);
      e.lastGood = target!.version;
      // The same files as when it was checked, so what was found then still holds.
      e.verification = target!.verification ? { attempt: target!.version, at: this.now(), state: target!.verification, checks: target!.checks ?? [] } : null;
      this.up(e, r.live);
      this.emit(project, "rolled_back", target!.version, `Back to version ${target!.version}.`);
      return this.status(project);
    });
  }

  async stop(project: string): Promise<HostStatus> {
    this.assertProject(project);
    // A start after a crash that is under way ends first; then what it started is stopped.
    const restart = this.restarting.get(project);
    if (restart) await restart.catch(() => undefined);
    const e = this.entry(project);
    if (this.busy.has(project)) this.refuse(project, "A deploy is running for this project; wait for it.");
    await this.halt(project, e, false);
    return this.status(project);
  }

  private async halt(project: string, e: Entry, asleep: boolean): Promise<void> {
    this.busy.add(project);
    try {
      await this.retire(project, e.current);
      if (e.current) e.lastGood = e.current.version;
      e.current = null;
      // What was said about a start that is no longer coming.
      if (e.restartAt !== null || e.lastError?.startsWith(NOT_WOKEN)) e.lastError = null;
      e.restartAt = null;
      e.crashes = [];
      e.asleep = asleep;
      e.state = "stopped";
      this.emit(project, "stopped", e.lastGood, "Stopped.");
    } finally {
      this.busy.delete(project);
    }
  }

  // A visit to a project that was paused for being idle: start it. True when it runs. Anything else (stopped by a person, never deployed,
  // no room on the machine) is left as it is.
  wake(project: string): Promise<boolean> {
    let under = this.waking.get(project);
    if (!under) {
      const e = this.entries.get(project);
      if (!e?.asleep || this.busy.has(project) || this.leaving.has(project)) return Promise.resolve(e?.state === "running");
      under = this.start(project, false)
        .then((s) => s.state === "running")
        .catch((error: unknown) => {
          const why = this.roomFor(project);
          if (why) e.lastError = NOT_WOKEN + why;
          if (error instanceof HostingError) return false;
          throw error;
        })
        .finally(() => this.waking.delete(project));
      this.waking.set(project, under);
    }
    return under;
  }

  // Whether a paused project cannot be woken now for lack of room (the server's limit or the owner's).
  noRoom(project: string): boolean {
    return this.roomFor(project) !== null;
  }

  private roomFor(project: string): string | null {
    const e = this.entries.get(project);
    const v = e?.asleep && !e.current ? e.versions.find((x) => x.version === e.lastGood) : undefined;
    return v ? this.full(project, kindOf(v.plan)) : null;
  }

  // The project's use of the machine now; null when it has no container running.
  async usage(project: string): Promise<Usage | null> {
    const e = this.entries.get(project);
    const c = e?.current;
    const v = c?.kind === "container" ? e!.versions.find((x) => x.version === c.version) : undefined;
    if (!e || !c || !v || e.state !== "running") return null;
    const r = await this.o.docker.run(["stats", "--no-stream", "--format", "{{.CPUPerc}};{{.MemUsage}}", containerName(project, c.version)]);
    const limit = v.limits.diskMb * 1024 * 1024;
    return { ...(r.code === 0 ? parseStats(r.stdout) : {}), memoryLimitMb: v.limits.memoryMb, diskMb: Math.ceil((fs.existsSync(v.dir) ? folderBytes(v.dir, limit * 2) : 0) / 1024 / 1024), diskLimitMb: v.limits.diskMb };
  }

  // Starts the last version that ran, after a stop.
  async start(project: string, byHand = true): Promise<HostStatus> {
    this.assertProject(project);
    this.assertStays(project);
    const e = this.entry(project);
    if (this.busy.has(project)) this.refuse(project, "A deploy is already running for this project.");
    if (e.current) return this.status(project);
    const v = this.startable(project, e, e.lastGood);
    this.assertRoom(project, kindOf(v.plan));
    if (byHand) v.byHand = true;
    return this.reserved(project, e, kindOf(v.plan), () => this.run(project, e, v));
  }

  // Stop and start in one step, without ever giving up its slot.
  async restart(project: string): Promise<HostStatus> {
    this.assertProject(project);
    this.assertStays(project);
    const e = this.entry(project);
    if (this.busy.has(project)) this.refuse(project, "A deploy is already running for this project.");
    const v = this.startable(project, e, e.current?.version ?? e.lastGood);
    if (!e.current) this.assertRoom(project, kindOf(v.plan));
    v.byHand = true;
    return this.reserved(project, e, kindOf(v.plan), async () => {
      const was = e.current;
      e.state = "starting";
      e.restartAt = null;
      e.crashes = [];
      await this.retire(project, was);
      e.current = null;
      e.lastGood = v.version;
      return this.run(project, e, v);
    });
  }

  private startable(project: string, e: Entry, version: number | null): Version {
    const v = e.versions.find((x) => x.version === version);
    if (!v || !fs.existsSync(v.dir)) this.refuse(project, "There is nothing to start. Deploy first.");
    return v!;
  }

  private async run(project: string, e: Entry, v: Version): Promise<HostStatus> {
    e.state = "starting";
    const r = await this.tryLaunch(project, e, v);
    if (!r.ok) {
      // The server's own trouble passes: it stays asleep, so the next visit tries again. A project that cannot start has failed.
      if (!r.passing) e.asleep = false;
      return this.failed(project, e, null, r, v.version);
    }
    this.up(e, r.live);
    e.lastUsed = this.now();
    this.emit(project, "started", v.version, "Started.");
    return this.status(project);
  }

  // A kept version has taken over: nothing said about an earlier attempt or crash applies any more, only that it failed its checks.
  private up(e: Entry, live: Live): void {
    e.current = live;
    this.tellChecks(e, live.version);
    e.state = "running";
    e.asleep = false;
    e.restartAt = null;
    e.crashes = [];
  }

  // What is said about the version that now runs: nothing, or that it failed its checks.
  private tellChecks(e: Entry, version: number): void {
    const v = e.versions.find((x) => x.version === version);
    const failed = v?.verification === "failed";
    const what = failed && v.failedCheck ? `${v.failedCheck.title}: ${v.failedCheck.detail}` : null;
    e.lastError = failed ? `Version ${version} is running, but it failed its checks.${what ? ` ${what}` : ""}` : null;
    e.failure = failed ? { kind: "checks", file: null, summary: (what ? `Check failed: ${what}` : "Check failed.").slice(0, 300), action: CHECKS_ACTION, attempt: version, at: this.now() } : null;
  }

  private async reserved<T>(project: string, e: Entry, kind: Kind, work: () => Promise<T>): Promise<T> {
    this.busy.add(project);
    e.pending = kind;
    try {
      return await work();
    } finally {
      e.pending = null;
      this.busy.delete(project);
    }
  }

  // What is taken now: server apps and static sites, and by which project (this worker's name for it). held: the worker has something of it.
  capacity(): { containers: Capacity; sites: Capacity; projects: { project: string; containers: number; sites: number; held: boolean }[] } {
    const projects = [...this.entries].map(([project, e]) => ({ project, containers: Number(this.occupies(e, "container")), sites: Number(this.occupies(e, "files")), held: e.versions.length > 0 || e.state !== "not_deployed" }));
    const of = (kind: Kind): Capacity => ({ used: this.used(kind), ...this.limits(kind) });
    return { containers: of("container"), sites: of("files"), projects };
  }

  // A project takes a slot of a kind while it has a version of that kind, or one is being started for it.
  private occupies(e: Entry, kind: Kind): boolean {
    return e.pending === kind || e.current?.kind === kind;
  }

  private used(kind: Kind, except?: string, owner?: string): number {
    let n = 0;
    for (const [name, e] of this.entries) if (name !== except && this.occupies(e, kind) && (owner === undefined || this.o.ownerOf?.(name) === owner)) n++;
    return n;
  }

  private limits(kind: Kind): { max: number; perUser: number } {
    return kind === "container" ? { max: this.o.maxProjects ?? 3, perUser: this.o.maxPerUser ?? 3 } : { max: this.o.maxSites ?? 50, perUser: this.o.maxSitesPerUser ?? 10 };
  }

  // Why the project may not take a slot of this kind, or null. Never names a project or a person.
  private full(project: string, kind: Kind): string | null {
    const { max, perUser } = this.limits(kind);
    const noun = (n: number) => `${kind === "container" ? "server app" : "static site"}${n === 1 ? "" : "s"}`;
    const owner = this.o.ownerOf?.(project);
    if (owner != null) {
      const own = this.used(kind, project, owner);
      if (own >= perUser) return `You already run ${own} ${noun(own)}, which is your limit. Stop one of yours first.`;
    }
    if (this.used(kind, project) < max) return null;
    const are = max === 1 ? "is" : "are";
    return `The hosting server is full: ${max} of ${max} ${noun(max)} ${are} ${kind === "container" ? "running" : "published"}. Stop one of yours, or try again later.`;
  }

  private assertRoom(project: string, kind: Kind): void {
    const why = this.full(project, kind);
    if (why) this.refuse(project, why);
  }

  // Takes a project off this machine for good: its containers (a build or a start under way included), its networks, every version's files, and what
  // is held about it in memory. It only ever touches what carries this project's name and this worker's label, never the shared images, and it
  // throws when anything is left, so the caller asks again: running it twice, or after a worker died half-way, is the same as running it once.
  async purge(project: string): Promise<{ containers: number; networks: number; bytes: number }> {
    this.assertProject(project);
    const sleep = this.o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const folder = path.join(this.o.root, project);
    const freed = { containers: 0, networks: 0, bytes: fs.existsSync(folder) ? folderBytes(folder, Number.MAX_SAFE_INTEGER) : 0 };
    this.leaving.add(project);
    try {
      freed.containers += await this.removeContainers(project);
      // A build or a start ends by itself now that its container is gone; one that was just being made is caught by looking again.
      for (let i = 0; this.busy.has(project); i++) {
        if (i >= 120) throw new HostingError("The project is still stopping.");
        await sleep(500);
        freed.containers += await this.removeContainers(project);
      }
      freed.containers += await this.removeContainers(project);
      freed.networks = await this.removeNetworks(project);
      fs.rmSync(folder, { recursive: true, force: true });
      const left = [...(await this.ownContainers(project)), ...(await this.ownNetworks(project)), ...(fs.existsSync(folder) ? ["its files"] : [])];
      if (left.length) throw new HostingError(`Still here: ${left.join(", ")}.`);
      this.entries.delete(project);
      this.secrets.delete(project);
      this.emit(project, "purged", null, `Removed ${freed.containers} container(s), ${freed.networks} network(s) and ${Math.round(freed.bytes / 1_048_576)} MB.`);
      return freed;
    } finally {
      this.leaving.delete(project);
    }
  }

  // The names of what docker has for a project: what runs it and builds it (labelled with the project), and the box its packages are installed in
  // (builder.ts, labelled with the worker and named after the project and version). An answer docker could not give is an error, never "nothing".
  private async named(args: string[], own: RegExp): Promise<string[]> {
    const r = await this.o.docker.run(args);
    if (r.code !== 0) throw new HostingError("Docker did not answer.");
    return r.stdout.split("\n").map((n) => n.trim()).filter((n) => own.test(n));
  }
  private async ownContainers(project: string): Promise<string[]> {
    const mine = this.o.worker ? ["--filter", `label=dev.orqestra.worker=${this.o.worker}`] : [];
    const boxes = this.o.worker ? await this.named(["ps", "-a", "--filter", `label=dev.orqestra.owner=${this.o.worker}`, "--format", "{{.Names}}"], new RegExp(`^orq-run-${boxId(project)}-v\\d+$`)) : [];
    return [...(await this.named(["ps", "-a", "--filter", `label=dev.orqestra.project=${project}`, ...mine, "--format", "{{.Names}}"], new RegExp(`^orq-(host|build)-${project}-v\\d+$`))), ...boxes];
  }
  private async ownNetworks(project: string): Promise<string[]> {
    const mine = this.o.worker ? ["--filter", `label=dev.orqestra.worker=${this.o.worker}`] : [];
    const boxes = this.o.worker ? await this.named(["network", "ls", "--filter", `label=dev.orqestra.owner=${this.o.worker}`, "--format", "{{.Name}}"], new RegExp(`^orq-net-${boxId(project)}-v\\d+$`)) : [];
    return [...(await this.named(["network", "ls", "--filter", `label=dev.orqestra.project=${project}`, ...mine, "--format", "{{.Name}}"], new RegExp(`^${networkName(project)}$`))), ...boxes];
  }
  private async removeContainers(project: string): Promise<number> {
    let n = 0;
    for (const name of await this.ownContainers(project)) if ((await this.o.docker.run(["rm", "-f", name])).code === 0) n++;
    return n;
  }
  private async removeNetworks(project: string): Promise<number> {
    let n = 0;
    for (const name of await this.ownNetworks(project)) if ((await this.o.docker.run(["network", "rm", name])).code === 0) n++;
    return n;
  }

  // What must survive a restart of the worker: which versions exist, which one runs, and where. The files are on disk already.
  snapshot(): unknown {
    return { v: 1, entries: [...this.entries].map(([project, e]) => ({ project, versions: e.versions, current: e.current, lastGood: e.lastGood, next: e.next, ...this.trouble(project, e), ...(e.verification && e.verification.state !== "running" ? { verification: e.verification } : {}), ...(e.asleep ? { asleep: true } : {}) })) };
  }

  // Why the latest attempt failed, so that a restart does not turn a failed project into one never deployed. Without the
  // project's secrets, as status() tells it.
  private trouble(project: string, e: Entry): { trouble?: { failed: boolean; error: string | null; failure: ProjectFailure | null } } {
    if (e.state !== "failed" && e.lastError == null && !e.failure) return {};
    const failure = e.failure ? { ...e.failure, summary: this.redact(project, e.failure.summary) } : null;
    return { trouble: { failed: e.state === "failed", error: e.lastError == null ? null : this.redact(project, e.lastError), failure } };
  }

  // Takes a snapshot back after a restart. Anything that does not look exactly like what snapshot() writes, or whose files are
  // gone, is left out; a project with a running version is "running" again and tick() looks at its container. Returns how many.
  restore(raw: unknown): number {
    const root = path.resolve(this.o.root);
    const r = raw as { v?: unknown; entries?: unknown } | null;
    if (!r || r.v !== 1 || !Array.isArray(r.entries) || r.entries.length > 500) return 0;
    let n = 0;
    for (const item of r.entries) {
      const i = item as Record<string, unknown> | null;
      if (!i || typeof i.project !== "string" || !PROJECT_ID.test(i.project) || !Array.isArray(i.versions) || this.entries.has(i.project)) continue;
      const versions: Version[] = [];
      for (const raw of i.versions.slice(0, 20)) {
        const v = raw as Record<string, unknown> | null;
        const dir = v && typeof v.dir === "string" ? path.resolve(v.dir) : "";
        if (!v || !Number.isInteger(v.version) || (v.version as number) < 1 || !dir.startsWith(root + path.sep) || !isHostingPlan(v.plan) || !fs.existsSync(dir)) continue;
        versions.push({ version: v.version as number, dir, plan: v.plan, limits: clampLimits((v.limits ?? {}) as Partial<HostLimits>), ...(isVerificationState(v.verification) ? { verification: v.verification } : {}), ...(v.byHand === true ? { byHand: true as const } : {}), ...(savedChecks(v.checks) ? { checks: savedChecks(v.checks)! } : {}), ...(savedCheck(v.failedCheck) ? { failedCheck: savedCheck(v.failedCheck)! } : {}), ...(Array.isArray(v.gone) ? { gone: v.gone.filter((x): x is string => typeof x === "string" && x.length <= 64).slice(0, 20) } : {}) });
      }
      const c = i.current as Record<string, unknown> | null;
      let live: Live | null = c && versions.some((v) => v.version === c.version) && (c.kind === "container" || c.kind === "files") && typeof c.port === "number"
        ? { version: c.version as number, kind: c.kind, address: typeof c.address === "string" && /^[0-9.]{7,15}$/.test(c.address) ? c.address : null, port: c.port, root: typeof c.root === "string" ? c.root : null, since: this.now() }
        : null;
      // A saved folder to serve is never taken as it was: it is made again, so what an earlier worker served whole is not served again.
      if (live?.kind === "files") {
        const running = versions.find((v) => v.version === live!.version)!;
        const published = publishStatic(running.dir, running.plan.staticDir ?? ".");
        live = published.ok ? { ...live, root: published.root } : null;
      }
      // Never more than the limits, which may be lower than when it was saved: the rest sleep, and a visit starts one when there is room.
      const excess = live !== null && this.full(i.project, live.kind) !== null;
      const lastGood = live?.version ?? (Number.isInteger(i.lastGood) ? (i.lastGood as number) : null);
      if (excess) live = null;
      const next = Math.max(Number.isInteger(i.next) ? (i.next as number) : 1, ...versions.map((v) => v.version + 1));
      const trouble = savedTrouble(i.trouble);
      const entry: Entry = { state: live ? "running" : trouble.failed ? "failed" : versions.length ? "stopped" : "not_deployed", versions, current: live, lastGood, lastError: trouble.error, failure: trouble.failure, buildLog: [], next, crashes: [], restartAt: null, crashLog: [], lastUsed: this.now(), asleep: excess || (!live && !trouble.failed && i.asleep === true), verification: savedVerification(i.verification) };
      this.entries.set(i.project, entry);
      // An earlier worker cleared the warning when it started a failed version again, and saved it so. It is said again, and since
      // how that version came to run is not known, it counts as chosen by a person: nothing repairs it unasked.
      const kept = versions.find((v) => v.version === lastGood);
      if (!trouble.error && !trouble.failure && kept?.verification === "failed") {
        kept.byHand = true;
        this.tellChecks(entry, kept.version);
      }
      n++;
    }
    return n;
  }

  // Someone opened the project (the gateway calls this), so it is not idle.
  touch(project: string): void {
    const e = this.entries.get(project);
    if (e) e.lastUsed = this.now();
  }

  // Removes containers this controller does not know: left behind by an earlier worker that was killed, or by a failed deploy.
  async cleanup(): Promise<number> {
    const known = new Set<string>();
    for (const [project, e] of this.entries) if (e.current?.kind === "container") known.add(containerName(project, e.current.version));
    const r = await this.o.docker.run(["ps", "-a", "--filter", "label=dev.orqestra.host=1", ...(this.o.worker ? ["--filter", `label=dev.orqestra.worker=${this.o.worker}`] : []), "--format", "{{.Names}}"]);
    if (r.code !== 0) return 0;
    let removed = 0;
    for (const name of r.stdout.split("\n").map((n) => n.trim()).filter((n) => /^orq-(host|check)-[A-Za-z0-9_-]+-v\d+$/.test(n) && !known.has(n))) {
      if ((await this.o.docker.run(["rm", "-f", name])).code === 0) removed++;
    }
    return removed;
  }

  // The project's own output (what it prints), newest last. From the container while it exists; after it stopped on its
  // own, the last lines saved when that was noticed.
  async logs(project: string, lines = 200): Promise<string[]> {
    this.assertProject(project);
    const e = this.entries.get(project);
    const n = Math.min(Math.max(1, Math.floor(Number.isFinite(lines) ? lines : 200)), 1_000);
    const v = e?.current ?? (e?.lastGood != null ? { version: e.lastGood, kind: "container" as const } : null);
    if (!e || !v || v.kind !== "container") return this.redactAll(project, e?.crashLog.slice(-n) ?? []);
    const r = await this.o.docker.run(["logs", "--tail", String(n), containerName(project, v.version)]);
    return this.redactAll(project, r.code === 0 ? tail(n, r.stdout, r.stderr) : e.crashLog.slice(-n));
  }

  // One look at every running project: has one stopped on its own? Then start it again after the policy's wait, or give up
  // when it keeps stopping. Run it every few seconds (supervise); the clock is passed in, so tests need no waiting.
  async tick(): Promise<void> {
    for (const [project, e] of [...this.entries]) {
      try {
        // Removed, or made anew, while an earlier one was looked at: this is not the project any more.
        if (this.entries.get(project) !== e) continue;
        await this.look(project, e);
      } catch (error) {
        this.o.onError?.(`project ${project}`, error);
      }
    }
  }

  private async look(project: string, e: Entry): Promise<void> {
    if (this.busy.has(project) || this.leaving.has(project)) return;
    if (e.restartAt !== null) {
      if (this.now() >= e.restartAt) await this.restartNow(project, e);
      return;
    }
    const c = e.current;
    if (!c || c.kind !== "container" || e.state !== "running") return;
    if (this.o.idleStopMs && this.now() - e.lastUsed > this.o.idleStopMs) return this.halt(project, e, true);
    const name = containerName(project, c.version);
    // Someone may stop or deploy it while docker is being asked: then what was seen no longer applies.
    const changed = () => this.busy.has(project) || e.current !== c || e.state !== "running";
    if ((await this.inspectEnd(name)).running === true || changed()) return;
    const end = await this.containerEnd(name);
    if (changed()) return;
    e.crashLog = end.log.slice(-20);
    const v = e.versions.find((x) => x.version === c.version);
    const failure = diagnoseStart({ ...end, running: false }, { port: v?.plan.port ?? c.port, memoryMb: v?.limits.memoryMb ?? 0 });
    e.failure = { ...failure, attempt: c.version, at: this.now() };
    await this.crashed(project, e, `It stopped on its own (exit ${end.exitCode ?? "gone"}). ${failure.summary}`);
  }

  // Runs tick() every `everyMs` until the returned function is called. A tick that is still running is not started twice.
  supervise(everyMs = 5_000): () => void {
    let running = false;
    const timer = setInterval(() => {
      if (running) return;
      running = true;
      void this.tick()
        .catch((error: unknown) => this.o.onError?.("supervise", error))
        .finally(() => {
          running = false;
        });
    }, everyMs);
    timer.unref();
    return () => clearInterval(timer);
  }

  private async crashed(project: string, e: Entry, why: string): Promise<void> {
    const c = e.current!;
    e.crashes.push(this.now());
    this.emit(project, "crashed", c.version, why);
    const d = nextRestart(e.crashes, this.now(), this.o.restart ?? DEFAULT_RESTART);
    if (d.restart) {
      e.state = "starting";
      e.restartAt = this.now() + d.delayMs;
      e.lastError = `${why} Starting it again in ${Math.ceil(d.delayMs / 1_000)} s.`;
      this.emit(project, "restarting", c.version, e.lastError);
      return;
    }
    await this.retire(project, c);
    // Stopped or replaced while its container was being removed.
    if (e.current !== c) return;
    e.lastGood = c.version;
    e.current = null;
    e.restartAt = null;
    e.state = "failed";
    e.lastError = d.reason;
    // Whatever its checks said, a version that keeps stopping does not work.
    const v = e.versions.find((x) => x.version === c.version);
    if (v) {
      v.verification = "failed";
      v.failedCheck = { title: "It keeps running", detail: this.redact(project, why) };
      v.checks = [{ id: "app-running", title: "It keeps running", required: true, status: "failed", detail: this.redact(project, why) }];
    }
    e.verification = { attempt: c.version, at: this.now(), state: "failed", checks: [{ id: "app-running", title: "It keeps running", required: true, status: "failed", detail: why }] };
    this.emit(project, "gave_up", c.version, d.reason);
  }

  // The automatic start after a crash. It keeps the slot the project has.
  private restartNow(project: string, e: Entry): Promise<void> {
    const c = e.current;
    e.restartAt = null;
    if (!c) return Promise.resolve();
    const v = e.versions.find((x) => x.version === c.version);
    this.busy.add(project);
    const work = (async () => {
      if (!v) return this.crashed(project, e, "The files of the running version are gone.");
      const r = await this.tryLaunch(project, e, v);
      if (!r.ok) {
        if (r.log) e.crashLog = r.log;
        if (r.failure) e.failure = { ...r.failure, attempt: v.version, at: this.now() };
        return this.crashed(project, e, r.error);
      }
      e.current = r.live;
      e.state = "running";
      this.tellChecks(e, v.version);
      this.emit(project, "restarted", v.version, "Started again.");
    })().finally(() => {
      this.busy.delete(project);
      this.restarting.delete(project);
    });
    this.restarting.set(project, work);
    return work;
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  private assertProject(project: string): void {
    if (!PROJECT_ID.test(project)) throw new HostingError("Invalid project id.");
  }

  private assertStays(project: string): void {
    if (this.leaving.has(project)) this.refuse(project, DELETED);
  }

  private entry(project: string): Entry {
    let e = this.entries.get(project);
    if (!e) {
      e = { state: "not_deployed", versions: [], current: null, lastGood: null, lastError: null, buildLog: [], next: 1, crashes: [], restartAt: null, crashLog: [], lastUsed: 0 };
      this.entries.set(project, e);
    }
    return e;
  }

  private refuse(project: string, detail: string): never {
    this.emit(project, "refused", null, detail);
    throw new HostingError(detail);
  }

  private emit(project: string, type: HostEvent["type"], version: number | null, detail: string): void {
    this.o.onEvent?.({ at: this.now(), project, type, version, detail: this.redact(project, detail) });
  }

  // The state while something new starts: "updating" when an older version is still serving.
  private phase(e: Entry, plain: HostState): void {
    e.state = e.current ? "updating" : plain;
  }

  private box(project: string, v: Version): BoxInput {
    return { project, version: v.version, folder: v.dir, limits: v.limits, user: this.user, runtime: this.o.runtime, image: this.o.image, worker: this.o.worker, env: [...(this.secrets.get(project) ? Object.keys(this.secrets.get(project)!) : [])] };
  }

  private async runDeploy(project: string, source: string, plan: HostingPlan, limits: HostLimits, accepted?: number): Promise<HostStatus> {
    const e = this.entry(project);
    this.phase(e, "queued");
    const version = e.next++;
    const dir = path.join(this.o.root, project, `v${version}`);
    this.emit(project, "deploy_started", version, `Deploying version ${version}.`);
    const v: Version = { version, dir, plan, limits };
    const log: string[] = [];
    try {
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      fs.cpSync(source, dir, { recursive: true, filter: (s) => !["node_modules", ".git"].includes(path.basename(s)) });
      // A worker that runs as root hands the files to the container's user for the build, never root itself.
      if (process.getuid?.() === 0) openToContainer(dir);
      if (this.leaving.has(project)) throw new HostingError(DELETED);
      this.phase(e, "building");
      const steps = [plan.install, plan.build].filter((x): x is string[] => x !== null);
      if (steps.length) {
        const built = await this.build(project, v, steps);
        log.push(...built.log);
        if (!built.ok) {
          const error = built.error ?? "The build failed.";
          const failure = diagnoseBuild(built.log, error);
          return this.failed(project, e, v, { ok: false, error: failure.kind === "build" ? error : `${failure.summary} ${error}`, failure }, version, log);
        }
      }
      if (this.leaving.has(project)) throw new HostingError(DELETED);
      // A server that lacks a file or a package it loads at startup is never started (integrity.ts).
      const lacking = checkIntegrity(dir, plan);
      if (lacking) {
        const error = `${lacking.failure.summary} It was not started. ${lacking.failure.action}`;
        return this.failed(project, e, v, { ok: false, error, failure: lacking.failure }, version, [...log, "--- files missing before start ---", ...lacking.problems]);
      }
      this.phase(e, "starting");
      let r = await this.launch(project, e, v);
      if (!r.ok) return this.failed(project, e, v, r, version, r.log ? [...log, SERVER_OUTPUT, ...r.log] : log);
      // Checked before it takes over, while the version that runs keeps serving.
      const checked = await this.check(project, e, v, r.live, accepted);
      log.push(...checkLines(checked));
      if (this.leaving.has(project)) {
        await this.retire(project, r.live);
        throw new HostingError(DELETED);
      }
      const was = e.current;
      const old = was ? e.versions.find((x) => x.version === was.version) : undefined;
      const wrong = checked.state === "failed" ? checked.checks.find((c) => c.required && c.status === "failed") : undefined;
      const failure: Failure | null = wrong ? { kind: "checks", file: null, summary: `Check failed: ${wrong.title}: ${wrong.detail}`.slice(0, 300), action: CHECKS_ACTION } : null;
      if (wrong && old && old.verification !== "failed") {
        await this.retire(project, r.live);
        return this.failed(project, e, v, { ok: false, error: `Version ${version} failed its checks, so version ${old.version} keeps running. ${wrong.title}: ${wrong.detail}`, failure: failure! }, version, log);
      }
      // A project's criteria may have created players or records in what they played with: what goes live is started anew.
      if (r.live.kind === "container" && checked.checks.some((c) => !c.id.startsWith("app-") && c.status !== "waiting")) {
        await this.retire(project, r.live);
        r = await this.launch(project, e, v);
        if (!r.ok) return this.failed(project, e, v, r, version, r.log ? [...log, SERVER_OUTPUT, ...r.log] : log);
      }
      v.verification = checked.state;
      v.checks = checked.checks.map((c) => ({ ...c, detail: this.redact(project, c.detail) }));
      if (wrong) v.failedCheck = { title: wrong.title, detail: this.redact(project, wrong.detail) };
      e.versions.push(v);
      e.current = r.live;
      e.lastGood = version;
      // A start that was waiting after a crash was for the version this one replaces.
      e.restartAt = null;
      e.crashes = [];
      e.lastError = wrong ? `Version ${version} is running, but it failed its checks. ${wrong.title}: ${wrong.detail}` : null;
      e.failure = failure ? { ...failure, attempt: version, at: this.now() } : null;
      e.buildLog = log;
      e.lastBuild = { attempt: version, ok: true };
      e.state = "running";
      e.asleep = false;
      e.lastUsed = this.now();
      await this.retire(project, was);
      this.prune(e);
      this.emit(project, wrong ? "checks_failed" : "deploy_ok", version, e.lastError ?? `Version ${version} is running.`);
      return this.status(project);
    } catch (err) {
      // Whatever went wrong, the project is never left half-way in a state.
      // A HostingError is written for the person; any other error is only named when its cause is a known one.
      let error = err instanceof HostingError ? err.message : null;
      if (error === null) {
        this.o.onError?.(`deploy ${project} v${version}`, err);
        const why = safeCause(err);
        error = why ? `The deploy failed: ${why}` : "Something went wrong on the hosting worker while deploying. Try again.";
      }
      return this.failed(project, e, v, { ok: false, error }, version, log);
    }
  }

  // The server's own fault (network, disk, build box) is tried once more; the project's is not.
  private async build(project: string, v: Version, steps: string[][]): Promise<BuildResult> {
    const first = await this.buildOnce(project, v, steps);
    if (first.ok || !buildBoxFault(first.log, first.error ?? "") || this.leaving.has(project)) return first;
    const second = await this.buildOnce(project, v, steps);
    return { ...second, log: ["The first try failed on the server's side and was repeated.", ...second.log] };
  }

  // Install and build, in the builder when there is one, else step by step in a throwaway container with no network.
  private async buildOnce(project: string, v: Version, steps: string[][]): Promise<BuildResult> {
    const timeoutMs = this.o.buildTimeoutMs ?? 10 * 60_000;
    if (this.o.builder) return this.o.builder({ project, version: v.version, dir: v.dir, steps, limits: v.limits, timeoutMs });
    const log: string[] = [];
    for (const step of steps) {
      const r = await this.o.docker.run(buildArgs(this.box(project, v), step, this.o.buildNetwork), { timeoutMs });
      log.push(`$ ${step.join(" ")}`, ...tail(LOG_LINES, r.stdout, r.stderr));
      if (r.code !== 0) {
        await this.o.docker.run(["rm", "-f", buildName(project, v.version)]);
        return { ok: false, error: `${step.join(" ")} failed (exit ${r.code ?? "none"}).`, log };
      }
    }
    return { ok: true, error: null, log };
  }

  // What the checks say about a started version. A checker that cannot run is not the project's fault: then nothing is verified.
  private async check(project: string, e: Entry, v: Version, live: Live, accepted?: number): Promise<Verification> {
    e.verification = { attempt: v.version, at: this.now(), state: "running", checks: [] };
    this.o.onProgress?.(project);
    const target: AppTarget = live.kind === "files" ? { kind: "files", root: live.root! } : { kind: "container", host: live.address!, port: live.port };
    const browser = this.o.browser?.(live.kind === "files"
      ? { project, version: v.version, network: null, origin: null, root: live.root! }
      : { project, version: v.version, network: networkName(project), origin: `http://${live.address}:${live.port}`, root: null });
    let found: Verification;
    // What the running version required, and what it had already taken away unless a person accepted that for it.
    const cur = e.current ? e.versions.find((x) => x.version === e.current!.version) : undefined;
    const before = cur ? [...new Set([...requiredIds(cur.dir), ...(accepted === cur.version ? [] : cur.gone ?? [])])] : [];
    const still = new Set(requiredIds(v.dir));
    const gone = before.filter((id) => !still.has(id));
    if (gone.length) v.gone = gone;
    try {
      found = await (this.o.check ?? checkApp)({ target, dir: v.dir, requiredBefore: before, ...(browser ? { browser } : {}), // Only a container that docker says has ended counts as stopped; an answer docker could not give is not evidence.
        ...(live.kind === "container" ? { alive: async () => (await this.inspectEnd(containerName(project, v.version))).running !== false } : {}) });
    } catch (error) {
      found = { state: "waiting", checks: [{ id: "app-checks", title: "The checks could run", required: true, status: "waiting", detail: scrubSecrets(error instanceof Error ? error.message : String(error)).slice(0, 200) }] };
    }
    e.verification = { attempt: v.version, at: this.now(), ...found };
    return found;
  }

  // A docker or file error is a failed start like any other, never a project left half-way.
  private tryLaunch(project: string, e: Entry, v: Version): Promise<Launch> {
    return this.launch(project, e, v).catch((error: unknown) => {
      this.o.onError?.(`start ${project} v${v.version}`, error);
      return notStarted(scrubHost(error instanceof Error ? error.message : String(error)));
    });
  }

  // Docker's own words: whole in the worker's log, without the machine's paths and secrets for the person.
  private refusedByDocker(project: string, v: Version, what: string, stderr: string): Launch {
    this.o.onError?.(`start ${project} v${v.version}`, new Error(`${what}: ${stderr.trim()}`));
    return notStarted(`${what}: ${scrubHost(stderr.trim())}`);
  }

  // Starts a version and waits until it answers. On failure nothing of it is left behind.
  private async launch(project: string, e: Entry, v: Version): Promise<Launch> {
    const { docker } = this.o;
    const since = this.now();
    e.lastUsed = since;
    if (!v.plan.start) {
      // Never the version's own folder: only what is approved to be shown (publish.ts).
      const published = publishStatic(v.dir, v.plan.staticDir ?? ".");
      if (!published.ok) return published;
      return { ok: true, live: { version: v.version, kind: "files", address: null, port: v.plan.port, root: published.root, since } };
    }
    if ((await docker.run(["network", "inspect", networkName(project)])).code !== 0) {
      const net = await docker.run(networkArgs(project, this.o.worker));
      if (net.code !== 0) return this.refusedByDocker(project, v, "Could not create the project's network", net.stderr);
    }
    const name = containerName(project, v.version);
    await docker.run(["rm", "-f", name]);
    // The values come from the database now, so a changed or removed secret is what the next start gets, and they stay in this process.
    let own: Record<string, string>;
    try {
      // Only plain names the database would also have accepted ever reach a container.
      own = Object.fromEntries(Object.entries((await this.o.secretsFor?.(project)) ?? {}).filter(([k]) => secretNameOk(k)));
    } catch {
      return notStarted("The project's secrets could not be read, so it was not started. Try again.");
    }
    this.secrets.set(project, own);
    if (this.leaving.has(project)) return { ok: false, error: DELETED };
    const run = await docker.run(serveArgs(this.box(project, v), v.plan), { timeoutMs: 120_000, ...(Object.keys(own).length ? { env: own } : {}) });
    if (run.code !== 0) return this.refusedByDocker(project, v, "Could not start the project", run.stderr);
    const ip = (await docker.run(["inspect", name, "--format", `{{(index .NetworkSettings.Networks "${networkName(project)}").IPAddress}}`])).stdout.trim();
    const fail = async (error: string): Promise<Launch> => {
      await docker.run(["rm", "-f", name]);
      return { ok: false, error };
    };
    if (!ip) return fail("The project has no address on its network.");
    const probe = this.o.probe ?? probeHttp;
    const sleep = this.o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    for (let i = 0; i < (this.o.healthAttempts ?? 30); i++) {
      if (this.leaving.has(project)) return fail(DELETED);
      if (await probe(`http://${ip}:${v.plan.port}/`)) return { ok: true, live: { version: v.version, kind: "container", address: ip, port: v.plan.port, root: null, since } };
      // A container that has ended will never answer: no reason to keep asking.
      if ((await this.inspectEnd(name)).running === false) break;
      await sleep(this.o.healthEveryMs ?? 1_000);
    }
    // The container is read before it is removed, or what it said about the failure is gone with it.
    const end = await this.containerEnd(name);
    const failure = diagnoseStart(end, { port: v.plan.port, memoryMb: v.limits.memoryMb });
    await docker.run(["rm", "-f", name]);
    return { ok: false, error: failureLine(failure, v.plan.port), failure, log: end.log.map(scrubSecrets) };
  }

  private async inspectEnd(name: string): Promise<Omit<ContainerEnd, "log">> {
    const r = await this.o.docker.run(["inspect", name, "--format", "{{.State.Running}} {{.State.ExitCode}}"]);
    const [running = "", code = ""] = r.code === 0 ? r.stdout.trim().split(" ") : [];
    return { running: running === "true" ? true : running === "false" ? false : null, exitCode: /^-?\d+$/.test(code) ? Number(code) : null, oomKilled: false };
  }

  // How a container is doing and the last lines it printed.
  private async containerEnd(name: string): Promise<ContainerEnd> {
    const state = await this.inspectEnd(name);
    const oom = await this.o.docker.run(["inspect", name, "--format", "{{.State.OOMKilled}}"]);
    const log = await this.o.docker.run(["logs", "--tail", "200", name]);
    return { ...state, oomKilled: oom.stdout.trim() === "true", log: log.code === 0 ? tail(200, log.stdout, log.stderr) : [] };
  }

  private async retire(project: string, live: Live | null): Promise<void> {
    if (live?.kind === "container") await this.o.docker.run(["rm", "-f", containerName(project, live.version)]);
  }

  // A failed deploy leaves the version that was serving as it was; with nothing serving, the project is failed.
  // v: the version of a deploy that failed (its files go and its log is kept); null for a start or rollback of a version that is kept.
  private failed(project: string, e: Entry, v: Version | null, r: Extract<Launch, { ok: false }>, attempt: number, log: string[] = []): HostStatus {
    if (v) {
      fs.rmSync(v.dir, { recursive: true, force: true });
      e.buildLog = log;
      e.lastBuild = { attempt: v.version, ok: false };
    } else if (r.log) e.crashLog = r.log;
    e.lastError = r.error;
    e.failure = r.failure ? { ...r.failure, attempt, at: this.now() } : null;
    // A sleeping project whose new deploy or rollback failed still sleeps: what it had can be woken.
    e.state = e.current ? (e.restartAt !== null ? "starting" : "running") : e.asleep ? "stopped" : "failed";
    this.emit(project, "deploy_failed", v?.version ?? null, r.error);
    return this.status(project);
  }

  // Keeps the newest few versions (and the one running); the rest are removed from disk.
  private prune(e: Entry): void {
    const keep = this.o.keepVersions ?? 3;
    const newest = e.versions.slice(-keep).map((v) => v.version);
    const verified = lastVerified(e);
    e.versions = e.versions.filter((v) => {
      // The newest version that passed its checks is kept too: it is the one known to work.
      const stay = newest.includes(v.version) || v.version === e.current?.version || v.version === verified;
      if (!stay) fs.rmSync(v.dir, { recursive: true, force: true });
      return stay;
    });
  }
}
