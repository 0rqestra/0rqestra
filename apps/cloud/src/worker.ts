import fs from "node:fs";
import path from "node:path";
import { DEFAULT_HOSTS, ToolEngine, type EngineEvent, type EngineResult } from "../../desktop/src/main/tool-engine/engine";
import { parseJournal, type JournalStore, type RunJournal } from "../../desktop/src/main/tool-engine/journal";
import type { OfferedModel } from "../../desktop/src/main/tool-engine/router";
import type { ModelClient } from "../../desktop/src/main/tool-engine/standard";
import { findProducts } from "../../desktop/src/main/preview/products";
import { cloudApprover } from "./approvals";
import { LoopDisk } from "./disk-quota";
import type { Docker } from "./docker";
import type { EgressProxy } from "./egress-proxy";
import { measuredUsage, type EnvironmentFactory, type RunEnvironment } from "./environment";
import type { IptablesRun } from "./firewall";
import { cloneRepo, repoToken, type GitHubApp, type GitRun } from "./github-app";
import { clampLimits, GITHUB_HOSTS, type CloudLimits } from "./limits";
import type { PreviewServer } from "./preview";
import { StorageCopyError, type ProjectFiles, type Published } from "./project-files";
import type { ClaimedRun, CloudQueue, EndStatus } from "./queue";
import type { RegistryMirror } from "./registry-mirror";
import { RunBox } from "./run-box";

// The cloud worker: takes one run at a time from the queue and does it with the desktop app's Tool Engine, the same
// agents, router, tools, permissions, budget and run journal as on a computer. What is different:
// - every command runs in the run's own container (run-box.ts), never on the worker;
// - questions go to the person through the queue, and wait for an answer (approvals.ts);
// - the journal is saved to the queue after every step, together with a checkpoint of the files, so a run whose
//   worker disappears is resumed by another worker where it stopped;
// - the result is saved to the person's project, with previews of what was made.
// The worker holds no AI keys: the model client calls Orqestra AI's gateway for the person, within the run's budget.

export interface WorkerOptions {
  id: string;
  queue: CloudQueue;
  files: ProjectFiles;
  docker: Docker;
  egress: { proxy: EgressProxy; port: number };
  // Where run folders are made (one per run, removed afterwards).
  workRoot: string;
  // Orqestra AI for this person and run (the gateway, with the run's budget as its cap), and the models on offer.
  client: (run: ClaimedRun, limits: CloudLimits) => ModelClient;
  models: (run: ClaimedRun) => Promise<OfferedModel[]>;
  // The project's memory (what earlier runs and the person noted about it).
  memory?: (run: ClaimedRun) => Promise<string[]>;
  previews?: PreviewServer;
  image?: string;
  // See RunBoxOptions.runtime.
  runtime?: string;
  // Production isolation (each needs a worker that runs as root; docs/molnkorning.md): the read-only package mirror,
  // the run's firewall, and a disk of its own per run.
  mirror?: { mirror: RegistryMirror; port: number };
  firewall?: IptablesRun;
  diskQuota?: boolean | LoopDiskFactory;
  // Orqestra's GitHub App: private repositories are cloned by the worker with a read token for that one repository
  // (github-app.ts). Without it, public repositories are cloned in the container through the proxy.
  github?: GitHubApp & { git?: GitRun };
  // Another place to run commands than a Docker container on this worker (environment.ts); RunBox when unset.
  environment?: EnvironmentFactory;
  // The most a run may use on this machine (limits.ts ceilingFor); CLOUD_CEILING when unset.
  ceiling?: CloudLimits;
  leaseSeconds?: number;
  heartbeatMs?: number;
  approvalWaitMs?: number;
  approvalPollMs?: number;
  log?: (line: string) => void;
}

export type LoopDiskFactory = (root: string, sizeMb: number) => LoopDisk;

export interface RunOutcome {
  runId: string;
  status: EndStatus;
  summary: string;
  published: Published | null;
  previews: { name: string; kind: string; token: string | null; entry: string }[];
  resumed: boolean;
}

// What the worker keeps in the queue's journal column: the engine's journal, the attempt whose checkpoint matches it,
// and that checkpoint's digest (project-files.ts), so a checkpoint changed in storage is never resumed from.
export function savedJournal(raw: unknown): { attempt: number; journal: RunJournal; checkpoint: string | null } | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { attempt?: unknown; journal?: unknown; checkpoint?: unknown };
  const journal = parseJournal(r.journal);
  const checkpoint = typeof r.checkpoint === "string" && /^[0-9a-f]{64}$/.test(r.checkpoint) ? r.checkpoint : null;
  return journal && typeof r.attempt === "number" && Number.isInteger(r.attempt) && r.attempt >= 1 ? { attempt: r.attempt, journal, checkpoint } : null;
}

export class CloudWorker {
  constructor(private readonly o: WorkerOptions) {}

  // Takes one run from the queue and does it. null: nothing was waiting.
  async runOnce(): Promise<RunOutcome | null> {
    const run = await this.o.queue.claim(this.o.id, this.o.leaseSeconds ?? 120);
    if (!run) return null;
    return this.runClaimed(run);
  }

  async runClaimed(run: ClaimedRun): Promise<RunOutcome> {
    const o = this.o;
    const log = o.log ?? (() => {});
    const asked = clampLimits(run.limits, o.ceiling);
    const limits = { ...asked, budgetMicros: Math.min(asked.budgetMicros, run.budgetMicros) };
    const root = path.join(o.workRoot, run.id);
    const started = Date.now();
    await new LoopDisk(root, limits.diskMb).destroy().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    // A disk of its own when the worker can make one; otherwise the folder on the worker's disk, watched.
    let disk: LoopDisk | null = null;
    let folder = path.join(root, "work");
    if (o.diskQuota) {
      disk = typeof o.diskQuota === "function" ? o.diskQuota(root, limits.diskMb) : new LoopDisk(root, limits.diskMb);
      const uid = process.getuid?.() ?? 1000;
      folder = await disk.create(uid === 0 ? { uid: 1000, gid: 1000 } : { uid, gid: process.getgid?.() ?? 1000 });
    } else fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    // A run tried before goes on from its journal and the checkpoint saved with it (when the checkpoint is exactly
    // what the journal says); otherwise it starts again from the project, without the journal.
    const saved = savedJournal(run.journal);
    const restored = Boolean(run.attempt > 1 && saved && (await o.files.restore(run.id, saved.attempt, folder, saved.checkpoint ?? undefined)));
    const resumed = restored;
    const journal = resumed ? saved!.journal : null;
    if (!resumed) {
      try {
        await o.files.pull(run.userId, run.projectId, folder, run.id);
      } catch (e) {
        // The files cannot be had whole, and another attempt would not change that: the run says why. Other errors are tried again.
        if (!(e instanceof StorageCopyError)) throw e;
        const summary = `The run could not start: ${e.message}`;
        await o.queue.finish(run.id, o.id, "failed", summary, { files: [], published: null, previews: [], usage: null, egress: [], attempt: run.attempt });
        await disk?.destroy().catch(() => {});
        fs.rmSync(root, { recursive: true, force: true });
        return { runId: run.id, status: "failed", summary, published: null, previews: [], resumed };
      }
    }
    o.egress.proxy.open(run.id, limits.egressBytes);
    o.mirror?.mirror.open(run.id, (n) => o.egress.proxy.spend(run.id, n));
    const box: RunEnvironment = o.environment
      ? o.environment({ runId: run.id, folder, limits })
      : new RunBox({ runId: run.id, folder, limits, docker: o.docker, egress: o.egress, ...(o.image ? { image: o.image } : {}), ...(o.runtime ? { runtime: o.runtime } : {}),
        ...(o.mirror ? { mirror: o.mirror } : {}), ...(o.firewall ? { firewall: o.firewall } : {}), owner: o.id });
    let engine: ToolEngine | null = null;
    let lost = false;
    let stopReason = null as "person" | "time" | null; // set from callbacks: not narrowed
    const events: Promise<unknown>[] = [];
    const send = (kind: Parameters<CloudQueue["event"]>[2], data: unknown) => {
      events.push(o.queue.event(run.id, o.id, kind, data).catch(() => false));
    };
    const beat = setInterval(() => {
      void o.queue.heartbeat(run.id, o.id, o.leaseSeconds ?? 120).then((h) => {
        if (!h) { lost = true; engine?.stop(); }
        else if (h.stop) { stopReason = "person"; engine?.stop(); }
      }).catch(() => {});
    }, o.heartbeatMs ?? 30_000);
    const wall = setTimeout(() => { stopReason = "time"; engine?.stop(); }, limits.runMs);
    let result: EngineResult | null = null;
    let failure: string | null = null;
    try {
      let cloned = false;
      if (run.repoUrl && !resumed && o.github) {
        // Before the container exists: the worker's own git, a read token for this one repository, never an agent.
        const name = run.repoUrl.split("/").pop()!.replace(/\.git$/, "");
        const target = fs.readdirSync(folder).length ? path.join(folder, name) : folder;
        try {
          const t = await repoToken(o.github, run.repoUrl, "read");
          const c = await cloneRepo(t.token, run.repoUrl, target, o.github.git);
          send("step", { agent: "Orqestra", text: c.ok ? `Cloned ${run.repoUrl}.` : `Could not clone ${run.repoUrl}: ${c.output.slice(-300)}` });
        } catch (e) {
          send("step", { agent: "Orqestra", text: `Could not clone ${run.repoUrl}: ${e instanceof Error ? e.message : String(e)}` });
        }
        cloned = true;
      }
      await box.start();
      send("status", { text: resumed ? `Resumed (attempt ${run.attempt}).` : "Started in an isolated container." });
      if (run.repoUrl && !resumed && !cloned) {
        // The worker clones (never an agent): only GitHub's hosts, only for this command.
        const name = run.repoUrl.split("/").pop()!.replace(/\.git$/, "");
        const target = fs.readdirSync(folder).length ? `/work/${name}` : "/work";
        const c = await box.exec(["git", "-c", "safe.directory=*", "clone", "--depth", "50", "--", `${run.repoUrl}.git`, target], { hosts: GITHUB_HOSTS, timeoutMs: 300_000 });
        send("step", { agent: "Orqestra", text: c.code === 0 ? `Cloned ${run.repoUrl}.` : `Could not clone ${run.repoUrl}: ${c.output.slice(-300)}` });
      }
      const store: JournalStore = {
        load: async () => journal,
        // The files first, then the journal: a journal never says more happened than the checkpoint holds.
        save: async (j: RunJournal) => {
          if (lost) return;
          try {
            const checkpoint = await o.files.checkpoint(run.id, run.attempt, folder);
            if (!(await o.queue.save(run.id, o.id, { attempt: run.attempt, journal: j, checkpoint }))) { lost = true; engine?.stop(); }
          } catch (e) {
            // The engine goes on when a save fails (the next step saves again), but the operator should see it.
            log(`run ${run.id}: could not save the journal: ${e instanceof Error ? e.message : String(e)}`);
            throw e;
          }
        },
      };
      engine = new ToolEngine({
        folder,
        goal: run.goal,
        client: o.client(run, limits),
        models: await o.models(run),
        commands: true,
        run: box.runner(),
        sandbox: box.sandbox,
        sandboxPolicy: "required",
        browse: true,
        allowedHosts: DEFAULT_HOSTS,
        approve: cloudApprover({ queue: o.queue, runId: run.id, worker: o.id, preapproved: run.preapproved, ...(o.approvalWaitMs ? { waitMs: o.approvalWaitMs } : {}), ...(o.approvalPollMs ? { pollMs: o.approvalPollMs } : {}) }),
        limits: { maxMicros: limits.budgetMicros, maxMs: limits.runMs },
        projectId: run.projectId,
        memory: o.memory ? await o.memory(run) : [],
        onEvent: (e: EngineEvent) => {
          if (e.type === "agent") send("agent", { id: e.agentId, parent: e.parentId, name: e.name, role: e.role, kind: e.kind, model: e.model, task: e.task, status: e.status, summary: e.summary ?? null });
          else if (e.type === "step") send("step", { agent: e.name, text: e.text.slice(0, 2000) });
        },
        journal: { store, resume: journal },
      });
      result = await engine.run();
    } catch (e) {
      failure = e instanceof Error ? e.message : String(e);
      log(`run ${run.id} failed: ${failure}`);
    } finally {
      clearInterval(beat);
      clearTimeout(wall);
    }
    // The person may have stopped the run just as it started (the gateway then refuses the run's token, which is
    // what failed): that is a stop, not a failure.
    if (failure && !stopReason && !lost) {
      const h = await o.queue.heartbeat(run.id, o.id, o.leaseSeconds ?? 120).catch(() => null);
      if (h?.stop) stopReason = "person";
    }
    // The container is stopped before anything is read from the folder: nothing in it can change the files while
    // they are published.
    const appAddress = box.ip;
    const used = await box.usage().catch(() => ({ cpuSeconds: null, memoryPeakBytes: null }));
    await box.stop().catch(() => {});
    const egressRun = o.egress.proxy.run(run.id);
    const egress = [...(egressRun?.log ?? []), ...(o.mirror?.mirror.log(run.id) ?? []).map((m) => ({ at: m.at, host: "package-mirror", port: 0, outcome: m.status < 400 ? "allowed" : "refused", bytes: m.bytes, path: m.path }))];
    const networkBytes = Math.max(0, limits.egressBytes - (egressRun?.bytesLeft ?? limits.egressBytes));
    o.egress.proxy.end(run.id);
    o.mirror?.mirror.end(run.id);
    if (appAddress) o.previews?.revokeHost(appAddress);
    await Promise.all(events);

    const cleanUp = async () => {
      await disk?.destroy().catch(() => {});
      fs.rmSync(root, { recursive: true, force: true });
    };
    if (lost) {
      // Another worker has the run now (or will): leave the checkpoint for it, publish nothing.
      await cleanUp();
      return { runId: run.id, status: "stopped", summary: "This worker lost the run.", published: null, previews: [], resumed };
    }
    let status: EndStatus = result?.status ?? "failed";
    let summary = result?.summary ?? `The run could not start: ${failure ?? "unknown error"}`;
    if (box.overLimit) { status = "limit"; summary = `${box.overLimit} ${summary}`; }
    else if (stopReason === "time") { status = "limit"; summary = `Stopped at the run's time limit (${Math.round(limits.runMs / 60_000)} minutes). ${summary}`; }
    else if (stopReason === "person") { status = "stopped"; summary = result ? `Stopped by you. ${summary}` : "Stopped by you before the work started."; }

    let published: Published | null = null;
    const previews: RunOutcome["previews"] = [];
    if (result) {
      published = await o.files.publish(run.userId, run.projectId, folder, run.id);
      // Web pages and reports are shown from a copy of the files, so the preview outlives the run's folder.
      const shown = path.join(root, "preview");
      const products = findProducts(folder).filter((x) => x.kind !== "app");
      if (o.previews && products.some((p) => p.kind === "web")) {
        fs.cpSync(folder, shown, { recursive: true, filter: (src) => !/[/\\](node_modules|\.git|\.venv)([/\\]|$)/.test(src) && !fs.lstatSync(src).isSymbolicLink() });
      }
      for (const p of products) {
        const token = o.previews && p.kind === "web" ? o.previews.link({ kind: "files", root: shown }, undefined, run.userId) : null;
        previews.push({ name: p.name, kind: p.kind, token, entry: p.entry });
      }
    }
    const usage = result ? { totals: result.totals, perAgent: result.usage.map((u) => ({ agent: u.agentName, model: u.model, turns: u.turns, chargedMicros: u.chargedMicros })) } : null;
    const measured = measuredUsage(used, limits, Date.now() - started, networkBytes);
    // The engine's list, and what was really saved to the project: a write that was under way when an earlier
    // attempt's worker was lost is in the files (the checkpoint holds it) but not always in the resumed journal.
    const files = [...new Set([...(result?.files ?? []), ...(published?.written ?? [])])];
    await o.queue.finish(run.id, o.id, status, summary, { files, published, previews, usage, egress: egress.slice(-50), attempt: run.attempt, measured });
    await o.files.dropCheckpoint(run.id);
    // The preview copy stays (it is outside the run's disk); everything else of the run goes.
    await disk?.destroy().catch(() => {});
    fs.rmSync(folder, { recursive: true, force: true });
    if (disk) fs.rmSync(disk.mountPoint, { recursive: true, force: true });
    return { runId: run.id, status, summary, published, previews, resumed };
  }
}
