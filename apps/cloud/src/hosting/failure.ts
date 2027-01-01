// Why a hosted project did not start, read from what its container printed and how it ended: the root cause first, so that a port
// that never opened is not all anyone sees. Plain code, no AI. The log is the project's own text: it is only matched and quoted,
// never run or followed, and keys, tokens and passwords are taken out of it first.

import path from "node:path";
import { APP_DIR } from "./host-box";

export type FailureKind = "missing_file" | "missing_dependency" | "syntax_error" | "read_only" | "port_in_use" | "wrong_port" | "out_of_memory" | "crashed" | "no_answer" | "build" | "start" | "checks";

export interface ContainerEnd {
  // From docker inspect; null when the container could not be looked at.
  running: boolean | null;
  exitCode: number | null;
  oomKilled: boolean;
  // What it printed (stdout, then stderr), newest last.
  log: string[];
}

export interface Failure {
  kind: FailureKind;
  // The root cause in one sentence.
  summary: string;
  // What to do about it.
  action: string;
  // The project file it is about, relative to the project, when there is one.
  file: string | null;
}

const SECRETS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----.*/g, "***"],
  [/\b(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}|sb_secret_[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[abprs]-[A-Za-z0-9-]{10,}|(?:sk|rk)_live_[A-Za-z0-9]{16,})/g, "***"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "***"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/g, "$1 ***"],
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi, "$1***@"],
  [/((?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)["']?\s*[=:]\s*["']?)[^\s"',;&]{6,}/gi, "$1***"],
];

export const scrubSecrets = (line: string): string => SECRETS.reduce((out, [pattern, as]) => out.replace(pattern, as), line);

// The text of an error from this machine (docker's own words), kept for the person: the cause stays, secrets and every path on
// the worker go. Only the app's own folder inside its container is left as it is.
export const scrubHost = (text: string): string =>
  scrubSecrets(text).replace(/(?<![\w./<-])\/(?!\/)[^\s'"`:,;()<>]+/g, (p) => (p === APP_DIR || p.startsWith(`${APP_DIR}/`) ? p : "<path>"));

// What may be said about an error the worker itself hit: only causes known here. An error's own text can hold a path on this
// machine or a secret, so anything else stays in the worker's log. null: no known cause.
export function safeCause(e: unknown): string | null {
  const { message, code } = (e ?? {}) as { message?: unknown; code?: unknown };
  if (code === "ENOSPC" || code === "EDQUOT") return "the hosting server's disk is full.";
  if (typeof code === "string" && /^E[A-Z]+$/.test(code)) return `the hosting server could not write or read its files (${code}).`;
  if (typeof message !== "string") return null;
  if (message === "fetch failed") return "the file storage could not be reached.";
  return /^Storage (?:read|list) failed \(\d{3}\)\.$/.test(message) ? message : null;
}

const relative = (file: string): string => file.replace(/^file:\/\//, "").replace(new RegExp(`^${APP_DIR}/`), "");
const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);
const cut = (text: string): string => (text.length > 220 ? `${text.slice(0, 219)}…` : text);

const missing = (spec: string, importer: string | null): Failure => {
  const by = importer ? `, imported by ${relative(importer)}` : "";
  const file = spec.startsWith(".") && importer ? path.posix.join(path.posix.dirname(relative(importer)), spec) : relative(spec);
  return { kind: "missing_file", file, summary: `Missing required module: ${spec.startsWith(".") ? spec : relative(spec)}${by}.`, action: "Add the file or fix the import, then deploy again." };
};

const notInstalled = (spec: string, importer: string | null): Failure => {
  const parts = (spec.split("node_modules/").pop() ?? spec).split("/");
  const name = parts[0]!.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
  return { kind: "missing_dependency", file: null, summary: `Missing package: ${name}${importer ? `, imported by ${relative(importer)}` : ""}. It is not installed.`, action: "Add it to dependencies in package.json, then deploy again." };
};

// The cause, when the log names one this worker knows.
function fromLog(lines: string[]): Failure | null {
  const text = lines.join("\n");
  const pkg = /Cannot find package '([^']+)' imported from (\S+)/.exec(text);
  if (pkg) return notInstalled(pkg[1]!, pkg[2]!);
  const esm = /Cannot find module '([^']+)' imported from (\S+)/.exec(text);
  if (esm) return esm[1]!.includes("/node_modules/") ? notInstalled(esm[1]!, esm[2]!) : missing(esm[1]!, esm[2]!);
  const cjs = /Cannot find module '([^']+)'/.exec(text);
  if (cjs) {
    const importer = /Require stack:\n\s*- (\S+)/.exec(text)?.[1] ?? null;
    return /^[./]/.test(cjs[1]!) ? missing(cjs[1]!, importer) : notInstalled(cjs[1]!, importer);
  }
  const at = lines.findIndex((l) => /^SyntaxError: /.test(l));
  if (at >= 0) {
    const what = sentence(cut(lines[at]!.slice("SyntaxError: ".length)));
    const where = lines.slice(0, at).reverse().map((l) => new RegExp(`(${APP_DIR}/[^\\s:]+):(\\d+)`).exec(l)).find(Boolean);
    const file = where ? relative(where[1]!) : null;
    return { kind: "syntax_error", file, summary: `Syntax error${file ? ` in ${file} line ${where![2]}` : ""}: ${what}`, action: "Fix the syntax error, then deploy again." };
  }
  const bundler = /(?:Could not resolve|failed to resolve import) "([^"]+)" from "([^"]+)"/.exec(text);
  if (bundler) return /^[./]/.test(bundler[1]!) ? missing(bundler[1]!, bundler[2]!) : notInstalled(bundler[1]!, bundler[2]!);
  const readOnly = /EROFS: read-only file system, \w+ '([^']+)'/.exec(text);
  if (readOnly) return { kind: "read_only", file: relative(readOnly[1]!), summary: `The app tried to write to ${relative(readOnly[1]!)}, but a hosted project's files are read-only.`, action: "Write to /tmp (cleared at each restart) or keep the data in a database." };
  if (/EADDRINUSE/.test(text)) return { kind: "port_in_use", file: null, summary: "The server could not open its port: something in the project already uses it.", action: "Start one server only, on the PORT it is given." };
  return null;
}

// The port a running server says it listens on.
function saidPort(lines: string[]): number | null {
  for (const line of [...lines].reverse()) {
    if (!/listen|running|started|ready|serving|lyssnar/i.test(line)) continue;
    const port = /(?:https?:\/\/[^\s/:]+:|\bport\s*[:=]?\s*|\bon\s+:?)(\d{4,5})\b/i.exec(line)?.[1];
    if (port) return Number(port);
  }
  return null;
}

// The line that says what went wrong, when one does.
const errorLine = (lines: string[]): string | null =>
  lines.find((l) => /^(?:\w+)?Error(?: \[\w+\])?: /.test(l)) ?? lines.find((l) => /^npm (?:error|ERR!) (?!code )/.test(l)) ?? null;

// What a build fails on when the server, not the project, is at fault: the package registry out of reach, a full disk, no
// build box. npm's own lines only, for the network: a build may fail to reach something of its own, and that is the project's.
const SERVER_FAULT = [/^npm (?:error|ERR!).*\b(?:EAI_AGAIN|ENOTFOUND|ECONNRESET|ETIMEDOUT|ECONNREFUSED|socket hang up|network request)\b/, /\bENOSPC\b|no space left on device/i, /\btoomanyrequests\b/i];

export const buildBoxFault = (log: string[], error: string): boolean => error.startsWith("The build box could not start") || log.some((l) => SERVER_FAULT.some((p) => p.test(l)));

export function diagnoseBuild(log: string[], error: string): Failure {
  const lines = log.map(scrubSecrets);
  if (buildBoxFault(lines, error)) {
    const why = lines.find((l) => SERVER_FAULT.some((p) => p.test(l))) ?? scrubSecrets(error);
    return { kind: "start", file: null, summary: `The server could not build the project: ${cut(why.trim())}`, action: "Try again. If it repeats, the hosting server needs a look; a change to the project would not help." };
  }
  const known = fromLog(lines);
  if (known) return known;
  const why = errorLine(lines);
  return { kind: "build", file: null, summary: `${error}${why ? ` ${cut(why.trim())}` : ""}`, action: "Fix the build error, then deploy again." };
}

export function diagnoseStart(end: ContainerEnd, o: { port: number; memoryMb: number }): Failure {
  const lines = end.log.map(scrubSecrets);
  if (end.oomKilled || lines.some((l) => l.includes("heap out of memory"))) return { kind: "out_of_memory", file: null, summary: `The server ran out of memory (its limit is ${o.memoryMb} MB).`, action: "Use less memory, or ask for a higher limit for this project." };
  const known = fromLog(lines);
  if (known) return known;
  if (end.running) {
    const said = saidPort(lines);
    if (said !== null && said !== o.port) return { kind: "wrong_port", file: null, summary: `The server listens on port ${said}, but it was given port ${o.port}.`, action: "Listen on process.env.PORT, on 0.0.0.0." };
  }
  if (end.running === false) {
    if (end.exitCode === 0) return { kind: "crashed", file: null, summary: "The start command ended without keeping a server running.", action: "Make the start command run the server until it is stopped." };
    const why = errorLine(lines) ?? [...lines].reverse().find((l) => l.trim() && !/^\s*at /.test(l));
    return { kind: "crashed", file: null, summary: `The server stopped with exit code ${end.exitCode ?? "unknown"}${why ? `: ${cut(why.trim())}` : "."}`, action: "Fix the error in the server's log, then deploy again." };
  }
  return { kind: "no_answer", file: null, summary: `The project did not answer on port ${o.port}${end.running ? ", although its server is running" : ""}.`, action: "Check that it listens on process.env.PORT on 0.0.0.0 and answers GET /." };
}

// The one line shown everywhere: the cause, then the symptom, then what to do.
export function failureLine(f: Failure, port: number): string {
  const symptom = f.kind === "no_answer" || f.kind === "start" ? "" : `The project did not answer on port ${port}.`;
  return [f.summary, symptom, f.action].filter(Boolean).join(" ").slice(0, 480);
}
