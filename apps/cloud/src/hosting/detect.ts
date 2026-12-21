// What a project needs to be hosted, read from its own files (no code runs, no AI): the framework, how to install,
// build and start it, which port it listens on, and the folder to serve when it is only files. Plain program code, so
// the same project always gives the same plan. A person can override any guess with a manual config (parseManual).
//
// Commands are argument lists, never shell text: nothing here is ever passed to a shell, so a name in package.json or in a
// manual config cannot add a second command.

export type Framework = "static" | "vite" | "next" | "node" | "unknown";

export interface HostingPlan {
  framework: Framework;
  // `null` where the step does not exist (a page of files needs no install, build or server).
  install: string[] | null;
  build: string[] | null;
  start: string[] | null;
  // The port the project listens on inside its container (the host passes it as PORT too).
  port: number;
  // A folder of files to serve when there is no server to start ("." or "dist"); null when `start` runs a server.
  staticDir: string | null;
  source: "auto" | "manual";
  // One short line for the UI: why this plan was chosen.
  reason: string;
}

export interface DetectInput {
  packageJson: unknown;
  // The project's files, relative, with "/".
  files: string[];
  // An optional manual config (the parsed `orqestra.json`); it wins over the guess when it is valid.
  manual?: unknown;
}

export const DEFAULT_PORT = 3000;
export const STATIC_PORT = 8080;

export interface ManualConfig {
  install?: string[] | null;
  build?: string[] | null;
  start?: string[] | null;
  port?: number;
  dir?: string;
}

const COMMAND = /^[A-Za-z0-9_@./:=+-]+(?: [A-Za-z0-9_@./:=+-]+)*$/;
const DIR = /^(?:\.|[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*)$/;

// Text from a person ("npm run build") into an argument list, or null when it is not plain words.
export function parseCommand(text: unknown): string[] | null {
  if (typeof text !== "string" || text.length > 200 || !COMMAND.test(text)) return null;
  return text.split(" ");
}

const validPort = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1024 && n <= 65535;

// The manual config, or an explanation of what is wrong with it. Unknown keys are refused rather than ignored, so a
// misspelled `strat` does not silently fall back to the guess.
export function parseManual(raw: unknown): { ok: true; config: ManualConfig } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "The config must be an object." };
  const c = raw as Record<string, unknown>;
  const out: ManualConfig = {};
  for (const key of Object.keys(c)) {
    if (!["install", "build", "start", "port", "dir"].includes(key)) return { ok: false, error: `Unknown setting "${key}".` };
  }
  for (const key of ["install", "build", "start"] as const) {
    if (!(key in c)) continue;
    if (c[key] === null) {
      out[key] = null;
      continue;
    }
    const cmd = parseCommand(c[key]);
    if (!cmd) return { ok: false, error: `"${key}" must be plain words, like "npm run build".` };
    out[key] = cmd;
  }
  if ("port" in c) {
    if (!validPort(c.port)) return { ok: false, error: "\"port\" must be a whole number from 1024 to 65535." };
    out.port = c.port;
  }
  if ("dir" in c) {
    if (typeof c.dir !== "string" || !DIR.test(c.dir) || c.dir.split("/").includes("..")) return { ok: false, error: "\"dir\" must be a folder inside the project." };
    out.dir = c.dir;
  }
  return { ok: true, config: out };
}

const depsOf = (pkg: unknown): Record<string, unknown> => {
  const all: Record<string, unknown> = {};
  if (!pkg || typeof pkg !== "object") return all;
  for (const key of ["dependencies", "devDependencies"]) {
    const v = (pkg as Record<string, unknown>)[key];
    if (v && typeof v === "object") Object.assign(all, v);
  }
  return all;
};

const scriptsOf = (pkg: unknown): Record<string, string> => {
  const out: Record<string, string> = {};
  const s = pkg && typeof pkg === "object" ? (pkg as { scripts?: unknown }).scripts : null;
  if (s && typeof s === "object") for (const [k, v] of Object.entries(s)) if (typeof v === "string" && v.trim()) out[k] = v;
  return out;
};

const SERVER_FILES = ["server.js", "index.js", "app.js", "server.mjs", "index.mjs", "src/server.js", "src/index.js"];

export function detectHosting({ packageJson, files, manual }: DetectInput): HostingPlan {
  const hasPackage = Boolean(packageJson && typeof packageJson === "object") && files.includes("package.json");
  const deps = depsOf(packageJson);
  const scripts = scriptsOf(packageJson);
  const installCmd = hasPackage ? (files.includes("package-lock.json") ? ["npm", "ci"] : ["npm", "install"]) : null;
  const buildCmd = scripts.build ? ["npm", "run", "build"] : null;

  let plan: HostingPlan;
  if (!hasPackage && files.includes("index.html")) {
    plan = { framework: "static", install: null, build: null, start: null, port: STATIC_PORT, staticDir: ".", source: "auto", reason: "A page of files (index.html), no server needed." };
  } else if (hasPackage && "next" in deps) {
    plan = { framework: "next", install: installCmd, build: ["npm", "run", "build"], start: scripts.start ? ["npm", "run", "start"] : ["npx", "next", "start"], port: DEFAULT_PORT, staticDir: null, source: "auto", reason: "A Next.js project: build, then next start." };
  } else if (hasPackage && "vite" in deps && !scripts.start && !SERVER_FILES.some((f) => files.includes(f))) {
    plan = { framework: "vite", install: installCmd, build: buildCmd ?? ["npx", "vite", "build"], start: null, port: STATIC_PORT, staticDir: "dist", source: "auto", reason: "A Vite project with no server: build, then serve dist." };
  } else if (hasPackage && (scripts.start || SERVER_FILES.some((f) => files.includes(f)))) {
    const entry = SERVER_FILES.find((f) => files.includes(f));
    plan = { framework: "node", install: installCmd, build: buildCmd, start: scripts.start ? ["npm", "run", "start"] : ["node", entry!], port: DEFAULT_PORT, staticDir: null, source: "auto", reason: scripts.start ? "A Node project with a start script." : `A Node project: node ${entry}.` };
  } else if (!hasPackage && files.length > 0 && files.some((f) => f.endsWith(".html"))) {
    plan = { framework: "static", install: null, build: null, start: null, port: STATIC_PORT, staticDir: ".", source: "auto", reason: "HTML files with no package.json." };
  } else {
    plan = { framework: "unknown", install: null, build: null, start: null, port: DEFAULT_PORT, staticDir: null, source: "auto", reason: "Nothing here says how to run it. Set the start command by hand." };
  }

  if (manual === undefined) return plan;
  const parsed = parseManual(manual);
  if (!parsed.ok) return { ...plan, reason: `Manual config ignored: ${parsed.error} ${plan.reason}` };
  const m = parsed.config;
  const start = "start" in m ? m.start ?? null : plan.start;
  return {
    ...plan,
    install: "install" in m ? m.install ?? null : plan.install,
    build: "build" in m ? m.build ?? null : plan.build,
    start,
    port: m.port ?? plan.port,
    // A folder is served only when nothing is started.
    staticDir: start ? null : m.dir ?? plan.staticDir ?? ".",
    source: "manual",
    reason: "Set by hand in the project's config.",
  };
}

const WORD = /^[A-Za-z0-9_@./:=+-]{1,200}$/;
const command = (x: unknown): boolean => x === null || (Array.isArray(x) && x.length > 0 && x.length <= 20 && x.every((w) => typeof w === "string" && WORD.test(w)));

// Is this a plan that detectHosting or the manual config could have made? Used when a plan comes back from disk (a saved state):
// nothing read from a file is run unless it has exactly this shape.
export function isHostingPlan(x: unknown): x is HostingPlan {
  if (!x || typeof x !== "object") return false;
  const p = x as Record<string, unknown>;
  return (
    ["static", "vite", "next", "node", "unknown"].includes(p.framework as string) &&
    (p.source === "auto" || p.source === "manual") &&
    typeof p.reason === "string" && p.reason.length <= 400 &&
    command(p.install) && command(p.build) && command(p.start) &&
    typeof p.port === "number" && Number.isInteger(p.port) && p.port >= 1 && p.port <= 65535 &&
    (p.staticDir === null || (typeof p.staticDir === "string" && DIR.test(p.staticDir) && !p.staticDir.split("/").includes("..")))
  );
}
