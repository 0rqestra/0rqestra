import fs from "node:fs";
import path from "node:path";
import { isSecretPath, SKIP_DIRS } from "./guard";

// Secrets and the commands agents run: which variables never reach a command, and what is hidden in what a command
// prints. The project's own .env files stay readable for the project's code (its tests and scripts load them), but
// their secret values do not come back to the agent, and so to the model, in the command's output.

const SECRET_NAME = /(key|token|secret|passw|passphrase|credential|auth|cookie|session|private|connection_?str|_pwd$|_pat$)/i;
// An address with a password in it, or a connection string that has one.
const URL_PASSWORD = /^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]*:([^@\s/]+)@/i;
const PASSWORD_FIELD = /(?:^|[;?&\s])(?:password|pwd|accountkey|sharedaccesskey)=[^;&\s]/i;
// A proxy's address may hold a sign-in, and a command the person approved for the network does not work without it.
const PROXY = /^(https?|all|ftp|npm_config(_https)?)_proxy$/i;

export function isSecretVariable(name: string, value: string | undefined): boolean {
  if (SECRET_NAME.test(name)) return true;
  if (!value || PROXY.test(name)) return false;
  return URL_PASSWORD.test(value.trim()) || PASSWORD_FIELD.test(value);
}

// Too ordinary to be a secret (a word, a number, a plain address or path): hiding it would only garble the output.
const ordinary = (v: string) => v.length < 8 || /^[\d.,:_-]+$/.test(v) || (v.length < 16 && /^[a-z_-]+$/i.test(v)) || (/^([a-z][a-z0-9+.-]*:\/\/|\.{0,2}\/)/i.test(v) && !URL_PASSWORD.test(v));

const LINE = /^[ \t]*(?:export[ \t]+)?([\w.-]+)[ \t]*=[ \t]*("(?:\\[\s\S]|[^"\\])*"|'[^']*'|`[^`]*`|[^\r\n]*)/gm;

export function secretsInEnvFile(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(LINE)) {
    const raw = m[2]!.trim();
    const value = /^(["'`])[\s\S]*\1$/.test(raw) && raw.length > 1 ? raw.slice(1, -1) : raw.replace(/\s+#.*$/, "").trim();
    if (!isSecretVariable(m[1]!, value)) continue;
    out.push(...value.split(/\r?\n|\\n/), URL_PASSWORD.exec(value)?.[1] ?? "");
  }
  return [...new Set(out.map((v) => v.trim()).filter((v) => !ordinary(v)))];
}

const FILES = 50;
const FILE_BYTES = 256 * 1024;
const DEPTH = 2;

// The secret values in the project's .env files (at the top and in packages up to two folders down).
export function projectSecrets(root: string): string[] {
  const out = new Set<string>();
  let files = 0;
  const walk = (dir: string, depth: number) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (/^\.env/i.test(e.name) && isSecretPath(e.name)) {
        if (++files > FILES) return;
        try {
          const st = fs.statSync(full);
          if (st.isFile() && st.size <= FILE_BYTES) for (const v of secretsInEnvFile(fs.readFileSync(full, "utf8"))) out.add(v);
        } catch { /* not readable: nothing to hide from it */ }
      } else if (e.isDirectory() && depth < DEPTH && !SKIP_DIRS.has(e.name)) walk(full, depth + 1);
    }
  };
  walk(root, 0);
  // The longest first, so a value inside another one does not leave the rest of it.
  return [...out].sort((a, b) => b.length - a.length);
}

export const HIDDEN_VALUE = "[a secret from .env, hidden]";

export function hideSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) if (out.includes(s)) out = out.split(s).join(HIDDEN_VALUE);
  return out;
}
