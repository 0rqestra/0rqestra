// How a hosted project's container is made: the docker arguments, the limits and the names. Plain functions, so the
// isolation is the same in a test as on the server, and nothing here runs docker itself (controller.ts does).
//
// A hosted project is held tighter than a person's run: its own internal network (no way out, and no way in except
// through the reverse proxy that reaches its address), a read-only system and a read-only project folder, no Linux
// capabilities, no new privileges, never root, and no published ports. Secrets are not supported yet (H7).

import type { HostingPlan } from "./detect";

export const HOST_IMAGE = "node:22-bookworm";
// The user every hosted container runs as: never root, so a worker that runs as root uses a plain one.
export const hostUser = (): string => {
  const uid = process.getuid?.() ?? 1000;
  return uid === 0 ? "1000:1000" : `${uid}:${process.getgid?.() ?? uid}`;
};
export const APP_DIR = "/app";

// The same shape as a cloud run's project id, so one id names a project in both places.
export const PROJECT_ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface HostLimits {
  cpus: number;
  memoryMb: number;
  pids: number;
  tmpMb: number;
  // The project's files (node_modules and builds included) at deploy time.
  diskMb: number;
}

export const HOST_DEFAULTS: HostLimits = { cpus: 0.5, memoryMb: 512, pids: 128, tmpMb: 128, diskMb: 500 };
// What no project may exceed, whatever it asks. Small on purpose: a 4 GB machine is shared with other projects and runs.
export const HOST_CEILING: HostLimits = { cpus: 1, memoryMb: 1024, pids: 256, tmpMb: 256, diskMb: 2048 };

export function clampLimits(asked: Partial<HostLimits> = {}): HostLimits {
  const out = { ...HOST_DEFAULTS };
  for (const key of Object.keys(HOST_DEFAULTS) as (keyof HostLimits)[]) {
    const v = asked[key];
    if (typeof v === "number" && Number.isFinite(v) && v > 0) out[key] = Math.min(v, HOST_CEILING[key]);
  }
  return out;
}

export const containerName = (project: string, version: number): string => `orq-host-${project}-v${version}`;
export const buildName = (project: string, version: number): string => `orq-build-${project}-v${version}`;
export const checkName = (project: string, version: number): string => `orq-check-${project}-v${version}`;
export const networkName = (project: string): string => `orq-hnet-${project}`;

// Every container and network is labelled with the worker that made it, so two workers on one machine (Dev and Commercial) never clean up,
// list or touch each other's. A worker id is letters, digits, dot, dash and underscore only (the same rule the database has).
const WORKER = /^[A-Za-z0-9_.-]{1,64}$/;
const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
const RESERVED = /^(PATH|HOME|USER|SHELL|PWD|TMPDIR|TEMP|TMP|PORT|HOST|HOSTNAME|IFS|LANG|TZ|NODE_OPTIONS|NODE_PATH|NODE_EXTRA_CA_CERTS|NODE_TLS_REJECT_UNAUTHORIZED|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY|SSL_CERT_FILE|SSL_CERT_DIR|REQUESTS_CA_BUNDLE|PYTHONPATH|PYTHONHOME|PYTHONSTARTUP|RUBYOPT|RUBYLIB|PERL5LIB|PERL5OPT|JAVA_TOOL_OPTIONS|BASH_ENV|ENV|GCONV_PATH)$|^(ORQ_|LD_|DOCKER_|NPM_CONFIG_|YARN_|PNPM_|BASH_FUNC_|DYLD_)/;
// A variable name a project may be given: a plain name, and not one that changes how the worker or the box behaves. The same rule as the
// database's (hosting_secret_name_ok): checked again here, so a value the database should have refused still never reaches a container.
export const secretNameOk = (name: string): boolean => ENV_NAME.test(name) && !RESERVED.test(name);
const LABELS = (project: string, worker?: string): string[] => [
  "--label", "dev.orqestra.host=1", "--label", `dev.orqestra.project=${project}`,
  ...(worker !== undefined && WORKER.test(worker) ? ["--label", `dev.orqestra.worker=${worker}`] : []),
];

// An internal network: containers on it cannot reach the internet or other networks. Only the machine itself (the reverse
// proxy) can reach a container's address on it.
export function networkArgs(project: string, worker?: string): string[] {
  return ["network", "create", "--internal", ...LABELS(project, worker), networkName(project)];
}

// The shared lock: every hosted or build container gets it.
function locked(limits: HostLimits, user: string, runtime: string | undefined): string[] {
  return [
    ...(runtime ? ["--runtime", runtime] : []),
    "--cpus", String(limits.cpus), "--memory", `${limits.memoryMb}m`, "--memory-swap", `${limits.memoryMb}m`,
    "--pids-limit", String(limits.pids),
    "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", user,
    "--tmpfs", `/tmp:rw,nosuid,nodev,size=${limits.tmpMb}m,mode=1777`,
    "--tmpfs", `/home/run:rw,nosuid,nodev,size=${limits.tmpMb}m,mode=1777`,
    "-w", APP_DIR, "-e", "HOME=/home/run", "-e", "CI=1",
  ];
}

export interface BoxInput {
  project: string;
  version: number;
  // The project's files for this version on the host.
  folder: string;
  limits: HostLimits;
  user: string;
  runtime?: string | undefined;
  image?: string | undefined;
  // The worker that runs it (its id), for the labels.
  worker?: string | undefined;
  // Names of environment variables to hand to the container (`-e NAME`: the value comes from docker's own environment, never from an argument).
  env?: string[] | undefined;
}

// The container that serves the project: its start command, the files read-only, on the project's own internal network.
export function serveArgs(i: BoxInput, plan: HostingPlan): string[] {
  if (!plan.start) throw new Error("This plan has no start command (a page of files is served without a container).");
  return [
    "run", "-d", "--init", "--name", containerName(i.project, i.version), ...LABELS(i.project, i.worker),
    "--network", networkName(i.project),
    ...locked(i.limits, i.user, i.runtime),
    "-e", `PORT=${plan.port}`, "-e", "HOST=0.0.0.0", "-e", "NODE_ENV=production",
    // The project's own variables, by name only: the values reach the container from docker's environment (controller.launch).
    ...(i.env ?? []).filter((n) => secretNameOk(n)).flatMap((n) => ["-e", n]),
    "-v", `${i.folder}:${APP_DIR}:ro`,
    i.image ?? HOST_IMAGE, ...plan.start,
  ];
}

// The browser that checks a started version (browser-box.ts): on the app's own network, or none at all for a page of files, with
// nothing mounted but the script and its input. It is locked like any hosted container and thrown away afterwards.
export function checkArgs(i: { project: string; version: number; folder: string; network: string | null; limits: HostLimits; user: string; image: string; runtime?: string | undefined; worker?: string | undefined }): string[] {
  return [
    "run", "--rm", "--init", "--name", checkName(i.project, i.version), ...LABELS(i.project, i.worker),
    "--network", i.network ?? "none",
    // Short of memory, the server ends this check first: it shares the machine with other services.
    "--oom-score-adj", "800",
    ...locked(i.limits, i.user, i.runtime),
    "-v", `${i.folder}:/check:ro`,
    i.image, "node", "/check/runner.js", "/check/input.json",
  ];
}

// One build step (install or build), thrown away afterwards. The files are writable here and nowhere else. `network` is
// the docker network that reaches the package mirror; without one the step has no network at all.
export function buildArgs(i: BoxInput, command: string[], network: string | undefined): string[] {
  return [
    "run", "--rm", "--init", "--name", buildName(i.project, i.version), ...LABELS(i.project, i.worker),
    "--network", network ?? "none",
    ...locked(i.limits, i.user, i.runtime),
    "-v", `${i.folder}:${APP_DIR}`,
    i.image ?? HOST_IMAGE, ...command,
  ];
}
