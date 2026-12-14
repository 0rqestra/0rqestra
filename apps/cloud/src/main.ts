import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { abilitiesOf } from "../../desktop/src/main/orqestra-ai/orqestra-ai";
import type { OfferedModel } from "../../desktop/src/main/tool-engine/router";
import { execFile, isMountPoint } from "./disk-quota";
import { dockerCli } from "./docker";
import { EgressProxy } from "./egress-proxy";
import type { GitHubApp } from "./github-app";
import { PreviewServer } from "./preview";
import { ceilingFor } from "./limits";
import { gatewayClient, RunTokens, StorageClient, SupabaseProjectFiles } from "./production";
import { SupabaseQueue, type SupabaseAuth } from "./queue";
import { RegistryMirror } from "./registry-mirror";
import { sweepLeftovers } from "./run-box";
import { CloudWorker } from "./worker";

// The cloud worker as a service (deploy/README.md): reads its settings from the environment, starts the egress proxy,
// the package mirror and the preview server, and takes runs from the queue one at a time until it is told to stop.
// It is meant for its own machine, never the web app's: a run's commands are only as far from Orqestra's other
// services as the machine they run on.

export interface WorkerConfig {
  id: string;
  supabaseUrl: string;
  // The project's public key, and the worker's own JWT (role cloud_worker). Never the service role key.
  apiKey: string;
  workerToken: string;
  workRoot: string;
  runtime: string;
  // Where the proxy and the mirror listen: an address the run containers reach (the Docker bridge's side).
  listenHost: string;
  egressPort: number;
  mirrorPort: number;
  preview: { port: number; domain: string; secret: string } | null;
  github: GitHubApp | null;
  isolation: boolean;
  pollMs: number;
}

const ID = /^[A-Za-z0-9_.-]{1,64}$/;

// The settings, or the names of the ones that are missing or wrong (never their values).
export function readConfig(env: NodeJS.ProcessEnv): { config: WorkerConfig } | { problems: string[] } {
  const problems: string[] = [];
  const need = (name: string, test: (v: string) => boolean = (v) => v.length > 0): string => {
    const v = (env[name] ?? "").trim();
    if (!test(v)) problems.push(name);
    return v;
  };
  const port = (name: string, fallback: number): number => {
    const raw = env[name];
    if (raw === undefined || raw === "") return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > 65535) problems.push(name);
    return n;
  };
  const id = need("ORQ_WORKER_ID", (v) => ID.test(v));
  const supabaseUrl = need("ORQ_SUPABASE_URL", (v) => /^https:\/\/[a-z0-9.-]+(:\d+)?\/?$/.test(v) || (env.ORQ_ALLOW_HTTP === "1" && /^http:\/\/[a-z0-9.-]+(:\d+)?\/?$/.test(v)));
  const apiKey = need("ORQ_SUPABASE_PUBLISHABLE_KEY");
  const workerToken = need("ORQ_WORKER_JWT");
  const workRoot = need("ORQ_WORK_ROOT", (v) => v.startsWith("/") && v.length > 1);
  const runtime = (env.ORQ_RUNTIME ?? "runsc").trim();
  if (!/^[a-z0-9-]{1,32}$/.test(runtime)) problems.push("ORQ_RUNTIME");
  const listenHost = (env.ORQ_LISTEN_HOST ?? "0.0.0.0").trim();
  const egressPort = port("ORQ_EGRESS_PORT", 3128);
  const mirrorPort = port("ORQ_MIRROR_PORT", 3129);
  const isolation = env.ORQ_ISOLATION !== "off";
  // Without gVisor and the root-only isolation, a run is a prototype run, not one for other people.
  if (isolation && runtime !== "runsc") problems.push("ORQ_RUNTIME (runsc is required while ORQ_ISOLATION is on)");

  let preview: WorkerConfig["preview"] = null;
  if (env.ORQ_PREVIEW_DOMAIN) {
    const domain = need("ORQ_PREVIEW_DOMAIN", (v) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(v));
    const secret = need("ORQ_PREVIEW_SECRET", (v) => v.length >= 32);
    preview = { port: port("ORQ_PREVIEW_PORT", 8080), domain, secret };
  }

  let github: GitHubApp | null = null;
  if (env.ORQ_GITHUB_APP_ID) {
    const appId = need("ORQ_GITHUB_APP_ID", (v) => /^\d{1,12}$/.test(v));
    const keyFile = need("ORQ_GITHUB_APP_KEY_FILE", (v) => v.startsWith("/"));
    let privateKey = "";
    try {
      if (keyFile) privateKey = fs.readFileSync(keyFile, "utf8");
    } catch {
      problems.push("ORQ_GITHUB_APP_KEY_FILE (unreadable)");
    }
    if (privateKey && !privateKey.includes("PRIVATE KEY")) problems.push("ORQ_GITHUB_APP_KEY_FILE (not a PEM key)");
    github = { appId, privateKey };
  }
  const pollMs = port("ORQ_POLL_MS", 3000);
  if (problems.length) return { problems };
  return { config: { id, supabaseUrl: supabaseUrl.replace(/\/+$/, ""), apiKey, workerToken, workRoot, runtime, listenHost, egressPort, mirrorPort, preview, github, isolation, pollMs } };
}

// The models the gateway offers this run's owner, read with the run's token (prices are what the person pays).
export async function gatewayModels(o: { url: string; apiKey: string; token: string; fetch?: typeof fetch }): Promise<OfferedModel[]> {
  const res = await (o.fetch ?? fetch)(`${o.url.replace(/\/+$/, "")}/functions/v1/ai-gateway/models`, {
    method: "GET",
    headers: { apikey: o.apiKey, authorization: `Bearer ${o.apiKey}`, "x-orqestra-run-token": o.token },
  });
  if (!res.ok) throw new Error(`The gateway did not list models (${res.status}).`);
  const list = ((await res.json()) as { data?: { id?: unknown; orqestra?: unknown }[] }).data ?? [];
  const price = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
  const out: OfferedModel[] = [];
  for (const m of list) {
    if (typeof m?.id !== "string" || !/^[A-Za-z0-9._:/-]{1,128}$/.test(m.id) || out.length >= 100) continue;
    const listed = (m.orqestra ?? {}) as { output_per_million?: unknown; input_per_million?: unknown };
    out.push({ id: m.id, abilities: abilitiesOf(m.orqestra), outputPrice: price(listed.output_per_million), inputPrice: price(listed.input_per_million) });
  }
  return out;
}

// Days until the worker's own token expires (from its exp claim; the signature is the database's to check), or null.
export function tokenDaysLeft(token: string, now = Date.now()): number | null {
  try {
    const exp = (JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as { exp?: unknown }).exp;
    return typeof exp === "number" ? (exp * 1000 - now) / 86_400_000 : null;
  } catch {
    return null;
  }
}

export async function startWorker(config: WorkerConfig, log: (line: string) => void = (l) => console.log(l)): Promise<{ stop: () => Promise<void> }> {
  const auth: SupabaseAuth = { url: config.supabaseUrl, apiKey: config.apiKey, workerToken: config.workerToken };
  const queue = new SupabaseQueue(auth);
  const files = new SupabaseProjectFiles(new StorageClient(auth));
  const proxy = new EgressProxy();
  await proxy.listen(config.listenHost, config.egressPort);
  const mirror = config.isolation ? new RegistryMirror() : null;
  if (mirror) await mirror.listen(config.listenHost, config.mirrorPort);
  const previews = config.preview ? new PreviewServer(Date.now, { domain: config.preview.domain, secret: config.preview.secret }) : undefined;
  if (previews && config.preview) await previews.listen("127.0.0.1", config.preview.port);
  fs.mkdirSync(config.workRoot, { recursive: true, mode: 0o700 });
  // What this worker left behind if it was killed before (same machine, same id): containers, networks, firewall
  // rules and mounted run disks. The runs themselves go back to the queue when their lease runs out.
  const docker = dockerCli();
  const iptables = config.isolation ? (args: string[]) => execFile("iptables", args) : undefined;
  const swept = await sweepLeftovers(docker, config.id, iptables);
  for (const name of fs.readdirSync(config.workRoot)) {
    const disk = path.join(config.workRoot, name, "disk");
    if (isMountPoint(disk)) await execFile("umount", ["-l", disk]);
  }
  if (swept.containers || swept.networks) log(`removed what an earlier run of this worker left: ${swept.containers} containers, ${swept.networks} networks`);
  const left = tokenDaysLeft(config.workerToken);
  if (left !== null && left < 7) log(`the worker's token expires in ${Math.max(0, Math.floor(left))} days: make a new one (apps/cloud/deploy/worker-token.mjs)`);
  log(`worker ${config.id} ready`);

  // One token holder per run, so a run's token is renewed rather than asked for on every call.
  const tokens = new Map<string, RunTokens>();
  const tokensFor = (runId: string) => {
    let t = tokens.get(runId);
    if (!t) {
      if (tokens.size > 20) tokens.clear();
      t = new RunTokens(queue, runId, config.id);
      tokens.set(runId, t);
    }
    return t;
  };

  const worker = new CloudWorker({
    id: config.id,
    queue,
    files,
    docker,
    egress: { proxy, port: config.egressPort },
    workRoot: config.workRoot,
    runtime: config.runtime,
    client: (run) => gatewayClient({ url: config.supabaseUrl, apiKey: config.apiKey, tokens: tokensFor(run.id) }),
    models: async (run) => gatewayModels({ url: config.supabaseUrl, apiKey: config.apiKey, token: await tokensFor(run.id).get() }),
    ...(previews ? { previews } : {}),
    ...(mirror && iptables ? { mirror: { mirror, port: config.mirrorPort }, firewall: iptables, diskQuota: true } : {}),
    ...(config.github ? { github: config.github } : {}),
    ceiling: ceilingFor({ cpus: os.cpus().length, memoryMb: os.totalmem() / 1_048_576 }),
    log,
  });

  let stopping = false;
  let idle: (() => void) | null = null;
  const loop = (async () => {
    while (!stopping) {
      try {
        const outcome = await worker.runOnce();
        if (outcome) {
          tokens.delete(outcome.runId);
          log(`run ${outcome.runId}: ${outcome.status}${outcome.status === "done" ? "" : ` (${outcome.summary.replace(/\s+/g, " ").slice(0, 300)})`}`);
          continue;
        }
      } catch (e) {
        log(`worker error: ${e instanceof Error ? e.message.slice(0, 300) : "unknown"}`);
      }
      await new Promise<void>((r) => {
        const t = setTimeout(r, config.pollMs);
        idle = () => {
          clearTimeout(t);
          r();
        };
      });
      idle = null;
    }
  })();

  return {
    // Finishes the run in progress (its journal is saved after every step, so a killed worker's run is resumed by
    // another worker), then closes what the worker opened.
    stop: async () => {
      stopping = true;
      (idle as (() => void) | null)?.();
      await loop;
      await Promise.allSettled([proxy.close(), mirror?.close(), previews?.close()]);
    },
  };
}

if (require.main === module) {
  const read = readConfig(process.env);
  if ("problems" in read) {
    console.error(`The worker's settings are missing or wrong: ${read.problems.join(", ")}`);
    process.exit(2);
  }
  void startWorker(read.config).then((w) => {
    let once = false;
    const stop = () => {
      if (once) return;
      once = true;
      console.log("stopping after the current run");
      void w.stop().then(() => process.exit(0));
    };
    process.on("SIGTERM", stop);
    process.on("SIGINT", stop);
  });
}
