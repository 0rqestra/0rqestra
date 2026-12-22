import type { CommandRunner } from "../../desktop/src/main/tool-engine/permissions";
import type { Sandbox } from "../../desktop/src/main/tool-engine/isolation";
import type { CloudLimits } from "./limits";

// Where a run's commands are executed, behind one interface, so the worker does not depend on how. Today: a Docker
// container on the worker (RunBox, with gVisor as its runtime in production). Later, the same interface over a
// hosted sandbox (E2B, Daytona, Fly Machines): start, a command runner for the engine, the worker's own commands, an
// address for previews, what was used, stop. Whatever the provider, the rules stay: no keys inside, no network except
// what the worker grants, and the files are the worker's to publish.

export interface RunUsage {
  // CPU time the run's commands used, and their highest memory use; null when the provider does not report them.
  cpuSeconds: number | null;
  memoryPeakBytes: number | null;
}

export interface RunEnvironment {
  readonly sandbox: Sandbox;
  // The environment's address, where the worker reaches a preview server (null before start or when there is none).
  readonly ip: string | null;
  // Why the run must stop (a hard limit was reached), once that happened.
  readonly overLimit: string | null;
  start(): Promise<void>;
  stop(): Promise<void>;
  runner(): CommandRunner;
  exec(argv: string[], o?: { hosts?: string[]; timeoutMs?: number; detach?: boolean }): Promise<{ code: number | null; output: string }>;
  usage(): Promise<RunUsage>;
}

export interface EnvironmentRequest {
  runId: string;
  // The run's folder on the worker: the environment works on it (a mount, or a copy synced back by the provider).
  folder: string;
  limits: CloudLimits;
}

export type EnvironmentFactory = (r: EnvironmentRequest) => RunEnvironment;

// The numbers a cost line is made of (cloud_run_finish's `measured`): what the run held (memory and disk, reserved for
// its whole time) and what it used (CPU, network).
export function measuredUsage(u: RunUsage, limits: CloudLimits, wallMs: number, networkBytes: number): Record<string, number> {
  const seconds = Math.max(0, wallMs) / 1000;
  return {
    wall_seconds: Math.round(seconds),
    cpu_seconds: Math.round((u.cpuSeconds ?? seconds * limits.cpus) * 100) / 100,
    memory_gb_seconds: Math.round((limits.memoryMb / 1024) * seconds * 100) / 100,
    storage_gb_hours: Math.round((limits.diskMb / 1024) * (seconds / 3600) * 10_000) / 10_000,
    network_bytes: Math.max(0, Math.round(networkBytes)),
    ...(u.memoryPeakBytes !== null ? { memory_peak_bytes: u.memoryPeakBytes } : {}),
    ...(u.cpuSeconds === null ? { cpu_estimated: 1 } : {}),
  };
}
