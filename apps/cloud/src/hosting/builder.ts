// Where a hosted project's install and build run, when they need packages: in the same kind of box a run's commands run in
// (run-box.ts): its own internal network with no way out, a firewall that opens only the package mirror, a read-only system,
// no capabilities, never root, limits on CPU, memory, processes and disk. An install may read packages from the mirror, and nothing
// else may leave the box; a build step gets no network at all. Without this a project's `npm ci` has nowhere to go.

import type { Docker } from "../docker";
import type { EgressProxy } from "../egress-proxy";
import type { IptablesRun } from "../firewall";
import { clampLimits as clampRunLimits, type CloudLimits } from "../limits";
import type { RegistryMirror } from "../registry-mirror";
import { RunBox } from "../run-box";
import { scrubHost } from "./failure";
import type { HostLimits } from "./host-box";

export interface BuildRequest {
  project: string;
  version: number;
  // The version's folder on the worker; it is the box's project folder, so what is installed and built stays in it.
  dir: string;
  steps: string[][];
  limits: HostLimits;
  timeoutMs: number;
}
export interface BuildResult {
  ok: boolean;
  error: string | null;
  log: string[];
}
export type Builder = (req: BuildRequest) => Promise<BuildResult>;

// Only an install reads packages; nothing else a build runs touches the network.
export const needsNetwork = (step: string[]): boolean => step[0] === "npm" && (step[1] === "ci" || step[1] === "install");

// How a project's build boxes are named (with the version after it): letters, digits and dashes only, as a run's id must be.
export const boxId = (project: string): string => `hb-${project}`.replace(/[^A-Za-z0-9-]/g, "-");

const LOG_LINES = 200;
// eslint-disable-next-line no-control-regex
const clean = (text: string): string[] => text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").split("\n").filter(Boolean).slice(-LOG_LINES);

export interface BoxBuilderOptions {
  docker: Docker;
  egress: { proxy: EgressProxy; port: number };
  mirror?: { mirror: RegistryMirror; port: number };
  firewall?: IptablesRun;
  runtime?: string;
  image?: string;
  // The worker's id, so a container this worker leaves behind can be found and removed.
  owner?: string;
  needsNetwork?: (step: string[]) => boolean;
  // The whole error, for the worker's own log.
  onError?: (what: string, error: unknown) => void;
}

export function boxBuilder(o: BoxBuilderOptions): Builder {
  const network = o.needsNetwork ?? needsNetwork;
  return async (req) => {
    // One run id per version, so two builds never share a box.
    const runId = `${boxId(req.project)}-v${req.version}`.slice(0, 64);
    const limits: CloudLimits = clampRunLimits({ cpus: req.limits.cpus, memoryMb: Math.max(req.limits.memoryMb, 1024), pids: Math.max(req.limits.pids, 256), diskMb: req.limits.diskMb, tmpMb: Math.max(req.limits.tmpMb, 256), runMs: 30 * 60_000, commandMs: req.timeoutMs, egressBytes: 500_000_000 });
    o.egress.proxy.open(runId, limits.egressBytes);
    o.mirror?.mirror.open(runId, (n) => o.egress.proxy.spend(runId, n));
    const box = new RunBox({
      runId, folder: req.dir, limits, docker: o.docker, egress: o.egress,
      ...(o.mirror ? { mirror: o.mirror } : {}), ...(o.firewall ? { firewall: o.firewall } : {}),
      ...(o.runtime ? { runtime: o.runtime } : {}), ...(o.image ? { image: o.image } : {}), ...(o.owner ? { owner: o.owner } : {}),
    });
    const log: string[] = [];
    try {
      try {
        await box.start();
      } catch (e) {
        o.onError?.(`build box ${runId}`, e);
        return { ok: false, error: `The build box could not start: ${e instanceof Error ? scrubHost(e.message).slice(0, 200) : "unknown"}`, log };
      }
      const run = box.runner();
      for (const step of req.steps) {
        const command = step.join(" ");
        const r = await run(command, { cwd: req.dir, timeoutMs: req.timeoutMs, signal: new AbortController().signal, network: network(step) });
        log.push(`$ ${command}`, ...clean(r.output));
        if (r.code !== 0) return { ok: false, error: r.ended ? `${command} was stopped: ${r.ended}` : `${command} failed (exit ${r.code ?? "none"}).`, log };
      }
      return { ok: true, error: null, log };
    } finally {
      await box.stop().catch(() => undefined);
      o.egress.proxy.end(runId);
      o.mirror?.mirror.end(runId);
    }
  };
}
