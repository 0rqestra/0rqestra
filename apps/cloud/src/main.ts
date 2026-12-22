import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { abilitiesOf } from "../../desktop/src/main/orqestra-ai/orqestra-ai";
import type { OfferedModel } from "../../desktop/src/main/tool-engine/router";
import { execFile, isMountPoint } from "./disk-quota";
import { dockerCli } from "./docker";
import { EgressProxy } from "./egress-proxy";
import type { GitHubApp } from "./github-app";
import { readHostingConfig, startHosting, type HostingConfig } from "./hosting/start";
import { PreviewServer } from "./preview";
import { ceilingFor } from "./limits";
import { gatewayClient, RunTokens, StorageClient, SupabaseProjectFiles } from "./production";
import { SupabaseQueue, type SupabaseAuth } from "./queue";
import { RegistryMirror } from "./registry-mirror";
import { sweepLeftovers } from "./run-box";
import { CloudWorker } from "./worker";
import { WorkerSession } from "./worker-session";

// The cloud worker as a service (deploy/README.md): reads its settings from the environment, starts the egress proxy,
// the package mirror and the preview server, and takes runs from the queue one at a time until it is told to stop.
// It is meant for its own machine, never the web app's: a run's commands are only as far from Orqestra's other
// services as the machine they run on.

export interface WorkerConfig {
  id: string;
  supabaseUrl: string;
  // The project's public key, and the worker's own Supabase Auth account (made for it alone; the access token hook
  // gives it the role cloud_worker). Never the service role or a secret key.
  apiKey: string;
  email: string;
  password: string;
  workRoot: string;
  runtime: string;
  // Where the proxy and the mirror listen: an address the run containers reach (the Docker bridge's side).
  listenHost: string;
  egressPort: number;
  mirrorPort: number;
  preview: { port: number; domain: string; secret: string } | null;
  github: GitHubApp | null;
  // Hosting of projects (hosting/start.ts); null unless ORQ_HOSTING=1.
  hosting: HostingConfig | null;
  // "cloud" (the default): cloud runs, and hosting when it is on. "hosting": hosting only, with the role hosting_worker (the Dev worker).
  mode: "cloud" | "hosting";
  isolation: boolean;
  pollMs: number;
}

const ID = /^[A-Za-z0-9_.-]{1,64}$/;

// The settings, or the names of the ones that are missing or wrong (never their values).
/** The app's own domain. Previews may never be served on it or under it. */
export const APP_DOMAIN = "orqestra.se";

export function isAppDomain(domain: string): boolean {
  const d = domain.toLowerCase().replace(/\.+$/, "");
  return d === APP_DOMAIN || d.endsWith(`.${APP_DOMAIN}`);
}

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
  const email = need("ORQ_WORKER_EMAIL", (v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v));
  const password = need("ORQ_WORKER_PASSWORD", (v) => v.length >= 24);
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
    // Previews run model-written code: they must live on their own registrable domain, never on the app's
    // (orqestra.se) or under it, where they could set cookies for the app.
    const domain = need("ORQ_PREVIEW_DOMAIN", (v) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(v) && !isAppDomain(v));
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
  const hosting = readHostingConfig(env);
  if ("problems" in hosting) problems.push(...hosting.problems);
  const mode = (env.ORQ_MODE ?? "cloud").trim();
  if (mode !== "cloud" && mode !== "hosting") problems.push("ORQ_MODE (cloud or hosting)");
  if (mode === "hosting" && "config" in hosting && hosting.config === null) problems.push("ORQ_HOSTING (the hosting mode needs hosting switched on)");
  if (problems.length) return { problems };
  return { config: { id, supabaseUrl: supabaseUrl.replace(/\/+$/, ""), apiKey, email, password, workRoot, runtime, listenHost, egressPort, mirrorPort, preview, github, hosting: "config" in hosting ? hosting.config : null, mode: mode === "hosting" ? "hosting" : "cloud", isolation, pollMs } };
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

export async function startWorker(config: WorkerConfig, log: (line: string) => void = (l) => console.log(l)): Promise<{ stop: () => Promise<void> }> {
  // Signed in first: a worker that is not registered, revoked, or whose token is not cloud_worker does not start.
  const session = new WorkerSession({ url: config.supabaseUrl, apiKey: config.apiKey, email: config.email, password: config.password, workerId: config.id, role: config.mode === "hosting" ? "hosting_worker" : "cloud_worker", log });
  await session.start();
  const auth: SupabaseAuth = { url: config.supabaseUrl, apiKey: config.apiKey, workerToken: session };
  const queue = new SupabaseQueue(auth);
  const storage = new StorageClient(auth);
  const files = new SupabaseProjectFiles(storage);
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
  const left = session.daysLeft();
  if (left !== null && left < 7) log(`the worker's registration ends in ${Math.max(0, Math.floor(left))} days: renew it (admin_cloud_worker_register)`);
  log(`worker ${config.id} ready`);
  // Hosting of projects, only when it is switched on in the settings.
  const hosting = config.hosting
    ? await startHosting({ config: config.hosting, auth, store: storage, docker, workRoot: config.workRoot, worker: config.id, ...(config.runtime ? { runtime: config.runtime } : {}),
        // With the worker's isolation on, an install builds in a box that reads packages from the mirror and goes nowhere else.
        ...(mirror && iptables ? { build: { egress: { proxy, port: config.egressPort }, mirror: { mirror, port: config.mirrorPort }, firewall: iptables } } : {}), log })
    : null;

  // The Dev worker does hosting and nothing else: no run is ever claimed, no preview or GitHub is served, and nothing below is built.
  if (config.mode === "hosting") {
    log(`worker ${config.id}: hosting only`);
    return {
      stop: async () => {
        session.stop();
        await Promise.allSettled([proxy.close(), mirror?.close(), hosting?.stop()]);
      },
    };
  }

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
      session.stop();
      await Promise.allSettled([proxy.close(), mirror?.close(), previews?.close(), hosting?.stop()]);
    },
  };
}

// The checks verify-server.sh runs on the real server, before the worker is turned on: the worker signs in, its token
// is a cloud_worker token for this worker, a worker function answers, and a person's function and the admin
// functions are refused. Prints one line per check; true when all pass. Never prints a token.
export async function checkAuth(config: WorkerConfig, out: (line: string) => void = (l) => console.log(l), fetchFn: typeof fetch = fetch): Promise<boolean> {
  const session = new WorkerSession({ url: config.supabaseUrl, apiKey: config.apiKey, email: config.email, password: config.password, workerId: config.id, role: config.mode === "hosting" ? "hosting_worker" : "cloud_worker", fetch: fetchFn });
  let ok = true;
  const say = (pass: boolean, what: string) => {
    ok &&= pass;
    out(`${pass ? "PASS" : "FAIL"} ${what}`);
  };
  try {
    await session.start();
    say(true, `signed in; the token's role is ${config.mode === "hosting" ? "hosting_worker" : "cloud_worker"} for ${config.id}`);
  } catch (e) {
    say(false, e instanceof Error ? e.message : "sign-in failed");
    return false;
  }
  session.stop();
  const call = async (fn: string, args: Record<string, unknown>) => {
    const res = await fetchFn(`${config.supabaseUrl}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers: { apikey: config.apiKey, authorization: `Bearer ${session.current()}`, "content-type": "application/json" },
      body: JSON.stringify(args),
    });
    return { status: res.status, text: (await res.text()).slice(0, 200) };
  };
  const nobody = "00000000-0000-4000-8000-000000000000";
  if (config.mode === "hosting") {
    // Nothing here claims a request or makes a ticket: the checks that must be refused are the only calls, and every one is refused before it does anything.
    const other = await call("hosting_claim", { p_worker: `${config.id}-other`, p_lease_seconds: 60 });
    say(other.status >= 400 && /worker_not_allowed/.test(other.text), `acting as another worker is refused (${other.status})`);
    const someoneElse = await call("hosting_workspace_ticket", { p_request: nobody, p_worker: `${config.id}-other` });
    say(someoneElse.status >= 400 && /worker_not_allowed/.test(someoneElse.text), `a workspace ticket as another worker is refused (${someoneElse.status})`);
    for (const [fn, args] of [["hosting_request", { p_project: "x", p_action: "deploy" }], ["hosting_set_access", { p_project: "x", p_access: "public" }], ["issue_workspace_ticket", { p_project_id: nobody }], ["admin_hosting_worker_revoke", { p_worker: config.id }], ["admin_hosting_worker_register", { p_worker: "x", p_auth_user: nobody }]] as const) {
      const r = await call(fn, args);
      say(r.status >= 400, `${fn} is refused (${r.status})`);
    }
    return ok;
  }
  const own = await call("cloud_run_heartbeat", { p_run: nobody, p_worker: config.id, p_lease_seconds: 60 });
  say(own.status === 200, `a worker function answers (cloud_run_heartbeat: ${own.status})`);
  const other = await call("cloud_run_heartbeat", { p_run: nobody, p_worker: `${config.id}-other`, p_lease_seconds: 60 });
  say(other.status >= 400 && /worker_not_allowed/.test(other.text), `acting as another worker is refused (${other.status})`);
  for (const [fn, args] of [["my_ai_billing", {}], ["admin_cloud_status", {}], ["admin_cloud_kill", { p_reason: "check" }], ["gateway_run_token", { p_token: "orqrun_x" }]] as const) {
    const r = await call(fn, args);
    say(r.status >= 400, `${fn} is refused (${r.status})`);
  }
  return ok;
}

if (require.main === module) {
  const read = readConfig(process.env);
  if ("problems" in read) {
    console.error(`The worker's settings are missing or wrong: ${read.problems.join(", ")}`);
    process.exit(2);
  }
  if (process.argv.includes("--check-auth")) {
    void checkAuth(read.config).then((ok) => process.exit(ok ? 0 : 1), () => process.exit(1));
  } else void startWorker(read.config).then((w) => {
    let once = false;
    const stop = () => {
      if (once) return;
      once = true;
      console.log("stopping after the current run");
      void w.stop().then(() => process.exit(0));
    };
    process.on("SIGTERM", stop);
    process.on("SIGINT", stop);
  }, (e: unknown) => {
    console.error(`worker error: ${e instanceof Error ? e.message.slice(0, 300) : "could not start"}`);
    process.exit(1);
  });
}
