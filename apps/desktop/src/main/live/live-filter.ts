import { builtinExclusion } from "../workspace/sync-policy";

// What the live view and the bridge to it never carry: a second, stricter layer on top of the built-in sync
// rules (workspace/sync-policy.ts, which still decides what Cloud synchronizes at all). Plain rules on names
// and on the first bytes of a text file; deterministic, no model calls. A false positive hides a file; it
// never leaks one.

export type LiveWithheld = "secret" | "dependency" | "cache" | "app" | "junk" | "private" | "output" | "looks-secret" | "has-key";

const PRIVATE_DIRS = ["notes", ".orqestra", ".orqestra-sync", "tmp", "temp"];
const OUTPUT_DIRS = ["logs", "build", "dist", "out", "coverage"];
const SECRET_WORDS = /(secret|credential|token|password|passwd|apikey|api-key|api_key|service-account|private[-_]?key)/i;
const SECRET_SUFFIX = /(\.env|\.envrc|\.keystore|\.sqlite3?|\.db|\.log)$/i;

const KEY_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bsk-ant-[A-Za-z0-9_-]{10,}/,
  /\bsk-[A-Za-z0-9]{32,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  /^\s*(export\s+)?[A-Z0-9_]*(SECRET|PASSWORD|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|AUTH_?TOKEN|SERVICE_ROLE)[A-Z0-9_]*\s*[=:]\s*['"]?[^\s'"#]{8,}/im,
];

// Why a path is withheld by its NAME, or null. rel: a relative POSIX path.
export function liveExclusion(rel: string): LiveWithheld | null {
  const built = builtinExclusion(rel);
  if (built) return built;
  const parts = rel.toLowerCase().split("/");
  const name = parts[parts.length - 1] ?? "";
  for (const d of parts.slice(0, -1)) {
    if (PRIVATE_DIRS.includes(d)) return "private";
    if (OUTPUT_DIRS.includes(d)) return "output";
  }
  if (SECRET_SUFFIX.test(name)) return "looks-secret";
  // A document about tokens is not a token; examples and templates are not secrets either.
  if (SECRET_WORDS.test(name) && !/\.(md|txt|mdx)$/.test(name) && !/\.(example|sample|template|dist)(\.[a-z]+)?$/.test(name)) return "looks-secret";
  return null;
}

// Whether the first bytes of a file look like they hold a key. Binary files are not read.
export function looksLikeKey(head: Buffer): boolean {
  if (head.subarray(0, 8000).includes(0)) return false;
  const text = head.subarray(0, 8192).toString("utf8");
  return KEY_PATTERNS.some((r) => r.test(text));
}

// The full decision for a file whose first bytes are known (null: it may be shown).
export function liveWithheld(rel: string, head: Buffer | null): LiveWithheld | null {
  const byName = liveExclusion(rel);
  if (byName) return byName;
  if (head && looksLikeKey(head)) return "has-key";
  return null;
}

export const WITHHELD_TEXT: Record<LiveWithheld, string> = {
  secret: "A key or credential file.",
  dependency: "Installed dependencies.",
  cache: "A tool's cache.",
  app: "A version-control or app folder.",
  junk: "A temporary file.",
  private: "Notes or app folders are not shared in the live view.",
  output: "Build output or logs.",
  "looks-secret": "The name looks like a secret.",
  "has-key": "Held back: it looks like it contains a key.",
};
