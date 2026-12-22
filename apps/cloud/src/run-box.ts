import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { OUTPUT_LIMIT, type CommandResult, type CommandRunner } from "../../desktop/src/main/tool-engine/permissions";
import type { Sandbox } from "../../desktop/src/main/tool-engine/isolation";
import type { Docker } from "./docker";
import type { EgressProxy } from "./egress-proxy";
import type { RunEnvironment, RunUsage } from "./environment";
import { bridgeName, RunFirewall, type IptablesRun } from "./firewall";
import { REGISTRY_HOSTS, type CloudLimits } from "./limits";
import { RegistryMirror } from "./registry-mirror";

// One run's container: the place where every command of every agent of the run is executed. The Tool Engine itself
// (the models, the file tools, the budget) runs in the worker, outside it; the container gets the project folder at
// /work and nothing else of the worker.
//
// Isolation, all set when the container is created and none of it changeable from inside:
// - its own internal network (no route out); the only reachable address is the egress proxy, which needs a pass that
//   only a command approved for the network gets (egress-proxy.ts);
// - CPU, memory (no swap), number of processes, and memory-backed /tmp and home of a fixed size;
// - a read-only system, no Linux capabilities, no new privileges, and never root;
// - no keys: commands get a clean environment (CI, HOME, PATH), never the worker's;
// - with `firewall`, the run's bridge reaches the worker only on the proxy's and the mirror's ports (firewall.ts);
// - with `mirror`, an approved install reads packages through the read-only mirror (registry-mirror.ts) and gets no
//   tunnel at all, so nothing can be published or sent out through a registry.
// The project folder's size is watched from outside while commands run (diskBytes); with a disk of its own
// (disk-quota.ts) the kernel stops writes at the limit as well.

export const RUN_IMAGE = "node:22-bookworm";
const WORK = "/work";
const RUN_ID = /^[A-Za-z0-9-]{1,64}$/;

export interface RunBoxOptions {
  runId: string;
  // The run's project folder on the worker (the engine's folder).
  folder: string;
  limits: CloudLimits;
  docker: Docker;
  egress: { proxy: EgressProxy; port: number };
  image?: string;
  // A container runtime with its own kernel, such as gVisor ("runsc"), for production; Docker's default when unset.
  runtime?: string;
  // Checks the folder's size this often while a command runs.
  diskEveryMs?: number;
  mirror?: { mirror: RegistryMirror; port: number };
  // Runs iptables (as root) for the run's firewall; without it the network is internal but the worker's other ports
  // are reachable from the container (test machines only).
  firewall?: IptablesRun;
  // The worker that made the container and network (a label), so it can remove what it left behind after a crash.
  owner?: string;
}

// Bytes under a folder, without following links; stops counting once it is past `stopAt`.
export function folderBytes(root: string, stopAt = Number.POSITIVE_INFINITY): number {
  let total = 0;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      try {
        const st = fs.lstatSync(p);
        total += st.isDirectory() ? 4096 : st.size;
        if (st.isDirectory()) stack.push(p);
      } catch {
        // Gone while counting.
      }
      if (total > stopAt) return total;
    }
  }
  return total;
}

// A worker running as root (a test machine): the container's user 1000 must be able to write what the worker put in
// the folder. Production workers are not root and share their user with the container instead.
export function openToContainer(root: string): void {
  const stack = [root];
  while (stack.length) {
    const p = stack.pop()!;
    const st = fs.lstatSync(p);
    if (st.isSymbolicLink()) continue;
    fs.chmodSync(p, st.isDirectory() ? 0o777 : 0o666 | (st.mode & 0o111));
    if (st.isDirectory()) for (const e of fs.readdirSync(p)) stack.push(path.join(p, e));
  }
}

export class RunBox implements RunEnvironment {
  readonly name: string;
  readonly network: string;
  private gateway: string | null = null;
  private address: string | null = null;
  private readonly user: string;
  private wall: RunFirewall | null = null;
  // Why the run must stop (the disk limit), once that happened.
  overLimit: string | null = null;

  constructor(private readonly o: RunBoxOptions) {
    if (!RUN_ID.test(o.runId)) throw new Error("Invalid run id.");
    this.name = `orq-run-${o.runId}`;
    this.network = `orq-net-${o.runId}`;
    // The worker runs as an ordinary user in production, and the container as the same user so both can write the
    // folder. A worker that runs as root (a test machine) never gives root to the container: it uses 1000.
    const uid = typeof process.getuid === "function" ? process.getuid() : 1000;
    const gid = typeof process.getgid === "function" ? process.getgid() : 1000;
    this.user = uid === 0 ? "1000:1000" : `${uid}:${gid}`;
  }

  // The engine's sandbox (isolation.ts): commands are required to run in one, and this container is it. Commands
  // reach it through runner(), never through wrap().
  get sandbox(): Sandbox {
    return {
      kind: "docker",
      label: "an isolated cloud container",
      wrap: () => {
        throw new Error("Cloud commands run through the run's container.");
      },
    };
  }

  get containerUser(): string {
    return this.user;
  }

  // The container's own address on its network (previews are reached there), once started.
  get ip(): string | null {
    return this.address;
  }

  get proxyAddress(): string | null {
    return this.gateway;
  }

  async start(): Promise<void> {
    const { docker, limits } = this.o;
    if (this.user === "1000:1000" && process.getuid?.() === 0) openToContainer(this.o.folder);
    const label = ["--label", "dev.orqestra.cloud=1", "--label", `dev.orqestra.run=${this.o.runId}`,
      ...(this.o.owner ? ["--label", `dev.orqestra.owner=${this.o.owner}`] : [])];
    // An earlier attempt of this run on this machine, whose worker was killed, may have left its container and network:
    // the run is this worker's now (its lease), so they go first.
    await docker.run(["rm", "-f", this.name]);
    await docker.run(["network", "rm", this.network]);
    const bridge = ["-o", `com.docker.network.bridge.name=${bridgeName(this.o.runId)}`];
    const net = await docker.run(["network", "create", "--internal", ...bridge, ...label, this.network]);
    if (net.code !== 0) throw new Error(`Could not create the run's network: ${net.stderr.trim()}`);
    if (this.o.firewall) {
      this.wall = new RunFirewall(this.o.firewall, bridgeName(this.o.runId), [this.o.egress.port, ...(this.o.mirror ? [this.o.mirror.port] : [])]);
      try {
        await this.wall.apply();
      } catch (e) {
        await this.stop();
        throw e;
      }
    }
    const info = await docker.run(["network", "inspect", this.network, "--format", "{{(index .IPAM.Config 0).Gateway}}"]);
    this.gateway = info.stdout.trim() || null;
    if (!this.gateway) throw new Error("The run's network has no gateway address.");
    const args = [
      "run", "-d", "--init", "--name", this.name, ...label,
      ...(this.o.runtime ? ["--runtime", this.o.runtime] : []),
      "--network", this.network,
      "--cpus", String(limits.cpus), "--memory", `${limits.memoryMb}m`, "--memory-swap", `${limits.memoryMb}m`,
      "--pids-limit", String(limits.pids),
      "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", this.user,
      "--tmpfs", `/tmp:rw,nosuid,nodev,size=${limits.tmpMb}m,mode=1777`,
      "--tmpfs", `/home/run:rw,nosuid,nodev,size=${limits.tmpMb}m,mode=1777`,
      "-v", `${this.o.folder}:${WORK}`, "-w", WORK,
      "-e", "HOME=/home/run", "-e", "CI=1",
      this.o.image ?? RUN_IMAGE, "sleep", "infinity",
    ];
    const run = await docker.run(args, { timeoutMs: 120_000 });
    if (run.code !== 0) {
      await this.stop();
      throw new Error(`Could not start the run's container: ${run.stderr.trim()}`);
    }
    const ip = await docker.run(["inspect", this.name, "--format", `{{(index .NetworkSettings.Networks "${this.network}").IPAddress}}`]);
    this.address = ip.stdout.trim() || null;
  }

  async stop(): Promise<void> {
    await this.o.docker.run(["rm", "-f", this.name]);
    await this.o.docker.run(["network", "rm", this.network]);
    await this.wall?.remove();
    this.wall = null;
  }

  // CPU time and highest memory of the container so far, from its own cgroup (v2 or v1); null where not reported.
  async usage(): Promise<RunUsage> {
    const r = await this.o.docker.run(["exec", this.name, "sh", "-c",
      "cat /sys/fs/cgroup/cpu.stat 2>/dev/null | grep usage_usec; cat /sys/fs/cgroup/cpuacct/cpuacct.usage 2>/dev/null | sed 's/^/ns /'; cat /sys/fs/cgroup/memory.peak 2>/dev/null | sed 's/^/peak /'; cat /sys/fs/cgroup/memory/memory.max_usage_in_bytes 2>/dev/null | sed 's/^/peak /'; true"]);
    const num = (re: RegExp) => { const m = re.exec(r.stdout); return m ? Number(m[1]) : null; };
    const usec = num(/usage_usec (\d+)/);
    const ns = num(/^ns (\d+)/m);
    return { cpuSeconds: usec !== null ? usec / 1e6 : ns !== null ? ns / 1e9 : null, memoryPeakBytes: num(/^peak (\d+)/m) };
  }

  // A path on the worker, inside the run's folder, as the container sees it. null: outside the folder.
  containerPath(hostPath: string): string | null {
    const rel = path.relative(this.o.folder, hostPath);
    if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
    return rel ? `${WORK}/${rel.split(path.sep).join("/")}` : WORK;
  }

  diskBytes(): number {
    return folderBytes(this.o.folder, this.o.limits.diskMb * 1_048_576 * 2);
  }

  private overDisk(): string | null {
    const used = this.diskBytes();
    return used > this.o.limits.diskMb * 1_048_576 ? `Stopped: the project folder grew past the run's disk limit of ${this.o.limits.diskMb} MB.` : null;
  }

  // The engine's command runner (permissions.ts): every command in this container. git (fixed arguments from the
  // git tool) runs here too, so a hook or filter in the repository runs inside the sandbox, never in the worker.
  // gh needs a GitHub sign-in, which is never in a run's container.
  runner(): CommandRunner {
    return async (command, opts) => {
      const started = Date.now();
      const done = (output: string, code: number | null = 1, ended: string | null = null): CommandResult => ({ code, output, ended, ms: Date.now() - started });
      if (this.overLimit) return done(this.overLimit, null, this.overLimit);
      const cwd = this.containerPath(opts.cwd);
      if (!cwd) return done("The command must run in the project folder.");
      if (opts.args && command !== "git") return done(`${command} is not available in cloud runs. GitHub is reached through Orqestra's GitHub step after the run.`);
      const id = randomBytes(6).toString("hex");
      const mirror = opts.network && this.o.mirror && this.address && this.gateway ? this.o.mirror : null;
      const window = mirror ? mirror.mirror.allow(this.o.runId, this.address!) : null;
      const pass = opts.network && !mirror ? this.o.egress.proxy.grant(this.o.runId, REGISTRY_HOSTS) : null;
      const env: string[] = ["CI=1", "NO_COLOR=1", "FORCE_COLOR=0", "HOME=/home/run", "TMPDIR=/tmp"];
      if (mirror) env.push(...RegistryMirror.env(`http://${this.gateway}:${mirror.port}`));
      if (pass && this.gateway) {
        const url = `http://${pass.id}:${pass.secret}@${this.gateway}:${this.o.egress.port}`;
        for (const k of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "npm_config_https_proxy", "npm_config_proxy"]) env.push(`${k}=${url}`);
      }
      // The command runs as its own session, so a time limit or a stop ends it and everything it started; its
      // process group id is written where the kill below finds it.
      const inner = opts.args
        ? ["git", "-c", `safe.directory=${WORK}`, "-c", "core.fsmonitor=false", ...opts.args]
        : ["sh", "-c", command];
      const script = `mkdir -p /tmp/.orq && echo $$ > /tmp/.orq/${id} && exec "$@"`;
      const args = ["exec", "-i", "-w", cwd, ...env.flatMap((e) => ["-e", e]), this.name, "setsid", "-w", "sh", "-c", script, "orq", ...inner];
      const child = this.o.docker.start(args);
      let out = "";
      let ended: string | null = null;
      const add = (b: Buffer) => {
        out += b.toString("utf8");
        if (out.length > OUTPUT_LIMIT * 2) out = out.slice(-OUTPUT_LIMIT);
      };
      child.stdout?.on("data", add);
      child.stderr?.on("data", add);
      child.stdin?.end();
      const kill = (why: string) => {
        if (ended) return;
        ended = why;
        void this.o.docker.run(["exec", this.name, "sh", "-c", `kill -9 -$(cat /tmp/.orq/${id}) 2>/dev/null; true`]).then(() => child.kill("SIGKILL"));
      };
      const limit = Math.min(opts.timeoutMs, this.o.limits.commandMs);
      const timer = setTimeout(() => kill(`Stopped after ${Math.round(limit / 1000)} seconds.`), limit);
      const watch = setInterval(() => {
        const over = this.overDisk();
        if (over) {
          this.overLimit = over;
          kill(over);
        }
      }, this.o.diskEveryMs ?? 2000);
      const onAbort = () => kill("Stopped: the run was stopped.");
      opts.signal.addEventListener("abort", onAbort, { once: true });
      const code = await new Promise<number | null>((resolve) => {
        child.on("error", (e) => { out += `\n${e.message}`; });
        child.on("close", (c) => resolve(c));
      });
      clearTimeout(timer);
      clearInterval(watch);
      opts.signal.removeEventListener("abort", onAbort);
      if (pass) this.o.egress.proxy.revoke(pass.id);
      if (window) mirror!.mirror.disallow(window);
      const over = this.overLimit ?? this.overDisk();
      if (over && !ended) {
        this.overLimit = over;
        ended = over;
      }
      const output = out.length > OUTPUT_LIMIT ? `[... earlier output cut ...]\n${out.slice(-OUTPUT_LIMIT)}` : out;
      return { code: ended ? null : code, output, ended, ms: Date.now() - started };
    };
  }

  // A command the worker itself runs (clone, preview server), with a pass to the given hosts when asked.
  async exec(argv: string[], o: { hosts?: string[]; timeoutMs?: number; detach?: boolean } = {}): Promise<{ code: number | null; output: string }> {
    const pass = o.hosts?.length ? this.o.egress.proxy.grant(this.o.runId, o.hosts) : null;
    const env: string[] = ["HOME=/home/run"];
    if (pass && this.gateway) {
      const url = `http://${pass.id}:${pass.secret}@${this.gateway}:${this.o.egress.port}`;
      env.push(`HTTPS_PROXY=${url}`, `https_proxy=${url}`);
    }
    try {
      const r = await this.o.docker.run(["exec", ...(o.detach ? ["-d"] : []), ...env.flatMap((e) => ["-e", e]), this.name, ...argv], { timeoutMs: o.timeoutMs ?? 600_000 });
      return { code: r.code, output: `${r.stdout}${r.stderr}`.slice(-OUTPUT_LIMIT) };
    } finally {
      if (pass && !o.detach) this.o.egress.proxy.revoke(pass.id);
    }
  }
}


// What a worker left behind when it was killed (machine kept, worker restarted under the same id): its run containers,
// keep running agent commands with nothing watching them, their networks, and the firewall rules for their bridges.
// Only what carries this worker's own label is removed, so other workers on the same Docker are left alone.
export async function sweepLeftovers(docker: Docker, owner: string, firewall?: IptablesRun): Promise<{ containers: number; networks: number }> {
  const filter = ["--filter", `label=dev.orqestra.owner=${owner}`];
  const ids = (r: { code: number | null; stdout: string }) => (r.code === 0 ? r.stdout.split(/\s+/).filter((v) => /^[0-9a-f]{12,64}$/.test(v)) : []);
  const containers = ids(await docker.run(["ps", "-aq", ...filter]));
  if (containers.length) await docker.run(["rm", "-f", ...containers]);
  const nets = await docker.run(["network", "ls", "-q", ...filter]);
  let networks = 0;
  for (const id of ids(nets)) {
    const run = (await docker.run(["network", "inspect", id, "--format", '{{index .Labels "dev.orqestra.run"}}'])).stdout.trim();
    if ((await docker.run(["network", "rm", id])).code === 0) networks++;
    if (firewall && RUN_ID.test(run)) await RunFirewall.clear(firewall, bridgeName(run)).catch(() => 0);
  }
  return { containers: containers.length, networks };
}
