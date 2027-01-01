// How a product is installed, built and started: one definition, read from the product's own files (no code runs, no AI),
// so the preview, the visual check and the cloud host agree. The order is fixed:
//
//   1. orqestra.json in the product's folder: the same format the cloud host reads (apps/cloud/src/hosting/detect.ts
//      parseManual): {"install": "npm ci", "build": "npm run build", "start": "npm run start", "port": 3000, "dir": "dist"},
//      every key optional, commands as plain words, unknown keys refused.
//   2. The plan's declaration (PlanProduct.run), when the product has no orqestra.json yet.
//   3. package.json scripts: "start", then "dev", then a "build" whose output folder (dist, build or out) has an index.html.
//   4. An index.html in the folder: a page of files.
//
// Otherwise the product is "unknown", with a reason that says what is missing. The app's sandbox (main/sandbox) runs only
// npm scripts of the product's package.json in a locked container, so a spec also says which script that is, or where the
// files are that can be shown without running anything.

export const MANUAL_FILE = "orqestra.json";
export const DEFAULT_PORT = 3000;
export const STATIC_PORT = 8080;
export const BUILD_DIRS = ["dist", "build", "out"];

// What a plan may declare for a product (PlanProduct.run): the same fields as orqestra.json, with "staticDir" for "dir".
export interface RunDeclaration { install?: string; build?: string; start?: string; staticDir?: string; port?: number }

export type RunSource = "orqestra.json" | "plan" | "package.json" | "files";

export interface RunSpec {
  // "server": a command starts a server; "static": a folder of files is served; "unknown": nothing says how.
  how: "server" | "static" | "unknown";
  install: string | null;
  build: string | null;
  start: string | null;
  // The folder to serve, relative to the product's folder ("." for the folder itself); null for a server.
  staticDir: string | null;
  port: number;
  source: RunSource | null;
  // For the app's sandbox: the package.json script that starts the product (null when none can), or the folder of built
  // files the app can show without running anything (null when it is not there yet).
  script: string | null;
  builtDir: string | null;
  // One short line: why this spec was chosen, or for "unknown" what is missing.
  reason: string;
}

const COMMAND = /^[A-Za-z0-9_@./:=+-]+(?: [A-Za-z0-9_@./:=+-]+)*$/;
const DIR = /^(?:\.|[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*)$/;
const KEYS = ["install", "build", "start", "port", "dir"];

export const validCommand = (text: unknown): text is string => typeof text === "string" && text.length <= 200 && COMMAND.test(text);
export const validDir = (text: unknown): text is string => typeof text === "string" && text.length <= 200 && DIR.test(text) && !text.split("/").includes("..");
export const validPort = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1024 && n <= 65535;

// orqestra.json, read as the cloud host reads it (strict: an unknown key or a command that is not plain words is an error).
export function parseManualRun(text: string): { ok: true; run: RunDeclaration & { nullStart?: boolean } } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: `${MANUAL_FILE} is not valid JSON.` };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: `${MANUAL_FILE} must be an object.` };
  const c = raw as Record<string, unknown>;
  const unknown = Object.keys(c).find((k) => !KEYS.includes(k));
  if (unknown) return { ok: false, error: `${MANUAL_FILE} has an unknown setting "${unknown}" (allowed: ${KEYS.join(", ")}).` };
  const run: RunDeclaration & { nullStart?: boolean } = {};
  for (const key of ["install", "build", "start"] as const) {
    if (!(key in c) || c[key] === null) { if (key === "start" && c[key] === null) run.nullStart = true; continue; }
    if (!validCommand(c[key])) return { ok: false, error: `"${key}" in ${MANUAL_FILE} must be plain words, like "npm run ${key === "install" ? "ci" : key}".` };
    run[key] = c[key] as string;
  }
  if ("port" in c) {
    if (!validPort(c.port)) return { ok: false, error: `"port" in ${MANUAL_FILE} must be a whole number from 1024 to 65535.` };
    run.port = c.port;
  }
  if ("dir" in c) {
    if (!validDir(c.dir)) return { ok: false, error: `"dir" in ${MANUAL_FILE} must be a folder inside the product.` };
    run.staticDir = c.dir as string;
  }
  return { ok: true, run };
}

// The plan's declaration, kept only when every field has the right shape (the plan is model output).
export function parseRunDeclaration(value: unknown): RunDeclaration | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const out: RunDeclaration = {};
  for (const key of ["install", "build", "start"] as const) if (validCommand(v[key])) out[key] = v[key] as string;
  if (validDir(v.staticDir)) out.staticDir = v.staticDir as string;
  if (validPort(v.port)) out.port = v.port;
  return Object.keys(out).length ? out : null;
}

const scriptsOf = (pkg: unknown): Record<string, string> => {
  const out: Record<string, string> = {};
  const s = pkg && typeof pkg === "object" ? (pkg as { scripts?: unknown }).scripts : null;
  if (s && typeof s === "object") for (const [k, v] of Object.entries(s)) if (typeof v === "string" && v.trim()) out[k] = v;
  return out;
};

// "npm start", "npm run start", "npm run-script dev" → the script's name; a command a script holds word for word → that
// script. The sandbox runs only scripts, so any other command has none.
export function scriptFor(command: string, scripts: Record<string, string>): string | null {
  const words = command.trim().split(/\s+/);
  if (words[0] === "npm" && (words[1] === "start" || words[1] === "test") && words.length === 2) return scripts[words[1]] ? words[1] : null;
  if (words[0] === "npm" && (words[1] === "run" || words[1] === "run-script") && words.length === 3) return scripts[words[2]!] ? words[2]! : null;
  const same = Object.entries(scripts).find(([, v]) => v.trim() === command.trim());
  return same ? same[0] : null;
}

export interface RunInput {
  // A file's text relative to the product's folder ("package.json", "dist/index.html"), or null when it is missing.
  read: (rel: string) => string | null;
  // The plan's declaration for this product, if any.
  declared?: RunDeclaration | null;
}

const join = (dir: string, name: string) => (dir === "." || dir === "" ? name : `${dir}/${name}`);

export function resolveRunSpec({ read, declared }: RunInput): RunSpec {
  const pkgText = read("package.json");
  let pkg: unknown = null;
  let pkgError: string | null = null;
  if (pkgText !== null) {
    try { pkg = JSON.parse(pkgText); } catch { pkgError = "package.json is not valid JSON"; }
  }
  const scripts = scriptsOf(pkg);
  const hasPkg = pkgText !== null && !pkgError;
  const install = hasPkg ? (read("package-lock.json") !== null ? "npm ci" : "npm install") : null;
  const built = (dir: string | null) => (dir && read(join(dir, "index.html")) !== null ? dir : null);
  const devScript = scripts.dev ? "dev" : scripts.start ? "start" : null;
  const notes: string[] = [];

  // A declaration (orqestra.json or the plan) → a spec, checked against the files it names.
  const fromDeclaration = (d: RunDeclaration & { nullStart?: boolean }, source: RunSource): RunSpec => {
    const base = { install: d.install ?? install, build: d.build ?? (scripts.build ? "npm run build" : null), port: d.port ?? (d.start ? DEFAULT_PORT : STATIC_PORT), source };
    if (d.start && !d.nullStart) {
      const script = scriptFor(d.start, scripts);
      return { ...base, how: "server", start: d.start, staticDir: null, script, builtDir: null, reason: script ? `${source} starts it with ${d.start}.` : `${source} starts it with ${d.start}, but the app's sandbox runs only package.json scripts: add a script that runs it and start it with "npm run <script>".` };
    }
    const dir = d.staticDir ?? (base.build ? BUILD_DIRS.find((x) => built(x)) ?? "dist" : ".");
    const ready = built(dir);
    const script = !ready && devScript ? devScript : null;
    return { ...base, how: "static", start: null, staticDir: dir, script, builtDir: ready, reason: ready ? `${source} serves the files in ${dir}.` : base.build ? `${source} builds it (${base.build}) into ${dir}, which has no index.html yet${script ? `; the app shows it with npm run ${script} meanwhile` : ""}.` : `${source} serves ${dir}, which has no index.html.` };
  };

  const manualText = read(MANUAL_FILE);
  if (manualText !== null) {
    const manual = parseManualRun(manualText);
    if (manual.ok) return fromDeclaration(manual.run, MANUAL_FILE);
    notes.push(`${manual.error} It was ignored.`);
  }
  if (declared) return withNotes(fromDeclaration(declared, "plan"), notes);
  if (pkgError) notes.push(`${pkgError}.`);
  if (hasPkg && scripts.start) return withNotes({ how: "server", install, build: scripts.build ? "npm run build" : null, start: "npm run start", staticDir: null, port: DEFAULT_PORT, source: "package.json", script: "start", builtDir: null, reason: "package.json has a start script." }, notes);
  if (hasPkg && scripts.dev) return withNotes({ how: "server", install, build: scripts.build ? "npm run build" : null, start: "npm run dev", staticDir: null, port: DEFAULT_PORT, source: "package.json", script: "dev", builtDir: null, reason: "package.json has a dev script (no start script)." }, notes);
  if (hasPkg && scripts.build) {
    const dir = BUILD_DIRS.find((x) => built(x)) ?? null;
    if (dir) return withNotes({ how: "static", install, build: "npm run build", start: null, staticDir: dir, port: STATIC_PORT, source: "package.json", script: null, builtDir: dir, reason: `package.json builds it into ${dir}.` }, notes);
    return withNotes(unknown(`package.json has a build script but no start or dev script, and none of ${BUILD_DIRS.join(", ")} has an index.html: add ${MANUAL_FILE} with "build" and "dir", and a "start" script that serves it`, install), notes);
  }
  if (read("index.html") !== null) return withNotes({ how: "static", install: null, build: null, start: null, staticDir: ".", port: STATIC_PORT, source: "files", script: null, builtDir: ".", reason: "A page of files (index.html), no server needed." }, notes);
  return withNotes(unknown(hasPkg ? `package.json has no start, dev or build script and there is no index.html: add ${MANUAL_FILE} and a "start" script` : `there is no ${MANUAL_FILE}, no package.json and no index.html`, install), notes);
}

function unknown(what: string, install: string | null): RunSpec {
  return { how: "unknown", install, build: null, start: null, staticDir: null, port: DEFAULT_PORT, source: null, script: null, builtDir: null, reason: `unknown: ${what}.` };
}

function withNotes(spec: RunSpec, notes: string[]): RunSpec {
  return notes.length ? { ...spec, reason: `${notes.join(" ")} ${spec.reason}` } : spec;
}

// What a builder writes into orqestra.json for a spec (the cloud host's format), so the one definition can be shown or kept.
export function manualConfig(spec: RunSpec): Record<string, string | number> | null {
  if (spec.how === "unknown") return null;
  return {
    ...(spec.install ? { install: spec.install } : {}),
    ...(spec.build ? { build: spec.build } : {}),
    ...(spec.start ? { start: spec.start, port: spec.port } : { dir: spec.staticDir ?? "." }),
  };
}
