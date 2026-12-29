import fs from "node:fs";
import path from "node:path";
import { isSecretPath, SKIP_DIRS } from "./guard";

// Secrets and the commands agents run: which variables never reach a command, and what is hidden in what a command
// prints. The project's own .env files stay readable for the project's code (its tests and scripts load them), but
// their secret values do not come back to the agent, and so to the model, in the command's output.

// A name is read in its parts: API_KEY, apiKey and api-key are "api" and "key". A part counts as a whole word, so
// AUTHOR, TOKENIZER_MODEL and KEYCLOAK_REALM are ordinary, or as a word written together with one before it (PGPASSWORD).
const PART = /^(keys?|tokens?|auth|cookies?|sessions?|private|creds?|pat|secrets?)$/;
const JOINED = /(password|passwd|passphrase|passcode|secret|token|credential|apikey|accesskey|secretkey|privatekey|authkey|signingkey|encryptionkey|connectionstring|connstr|connstring)s?$|^(password|passw|secret)/;
// As the last of several parts: DB_PASS, MYSQL_PWD (PWD itself is a folder).
const LAST = /^(pass|pwd|jwt)$/;
// Names that say outright that the value is a secret.
const OUTRIGHT = /(passw|passphrase|passcode|secret|token|_pass$|_pwd$)/i;
// What the last part can say the value is instead: something about the key, not the key.
const ABOUT = /^(prefix|suffix|host|hostname|port|name|provider|providers|header|realm|issuer|audience|domain|region|algorithm|alg|ttl|type|timeout|model|method|enabled|expiry|expires)$/;
// Any of the words anywhere in the name: then a value that looks generated is taken for a secret.
const HINT = /(key|token|secret|passw|passphrase|credential|auth|cookie|session|private)/i;

const parts = (name: string) => name.replace(/([a-z\d])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+/).map((p) => p.replace(/^(\D+)\d+$/, "$1")).filter((p) => p && !/^\d+$/.test(p));

function secretName(name: string): boolean {
  const all = parts(name);
  const last = all[all.length - 1] ?? "";
  if (ABOUT.test(last)) return false;
  return all.some((p) => PART.test(p) || JOINED.test(p)) || (all.length > 1 && LAST.test(last)) || last === "sshpass" || /connection_?str(ing)?(_|$)/i.test(all.join("_"));
}

// An address with a password in it, or a connection string that has one.
const URL_PASSWORD = /^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]*:([^@\s/]+)@/i;
const PASSWORD_FIELD = /(?:^|[;?&\s])(?:password|pwd|accountkey|sharedaccesskey)=[^;&\s]/i;
// Values that are a key or a sign-in whatever they are called: the forms well-known services give theirs, a signed
// token, a private key.
const KNOWN_VALUE = /^(sk-[\w-]{16,}|[srp]k_(live|test)_\w{10,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|xox[a-z]-[\w-]{10,}|npm_[A-Za-z0-9]{30,}|(AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{30,}|eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*|-----BEGIN [A-Z ]*PRIVATE KEY)/;
// A whole Authorization header.
const HEADER_VALUE = /^(bearer|basic|token)\s+\S{8,}$/i;
// A long run of upper case, lower case and digits together, or a long hexadecimal number.
const generated = (v: string) => v.split(/[^A-Za-z0-9+=]+/).some((s) => (s.length >= 16 && /[a-z]/.test(s) && /[A-Z]/.test(s) && /\d/.test(s)) || /^[0-9a-f]{32,}$/i.test(s));
// A proxy's address may hold a sign-in, and a command the person approved for the network does not work without it.
const PROXY = /^(https?|all|ftp|npm_config(_https)?)_proxy$/i;

export function isSecretVariable(name: string, value: string | undefined): boolean {
  if (secretName(name)) return true;
  const v = value?.trim();
  if (!v || PROXY.test(name)) return false;
  return URL_PASSWORD.test(v) || PASSWORD_FIELD.test(v) || KNOWN_VALUE.test(v) || (HINT.test(name) && (HEADER_VALUE.test(v) || generated(v)));
}

const loopback = (host: string) => /^(localhost|127(\.\d{1,3}){3}|\[?::1\]?)$/i.test(host);
// An address or connection string with a password that leads only to this computer (a development database).
function onlyThisComputer(value: string): boolean {
  const v = value.trim();
  if (URL_PASSWORD.test(v)) {
    try {
      const url = new URL(v);
      return loopback(url.hostname) && ![...url.searchParams.keys()].some((k) => /host|server|addr|proxy/i.test(k));
    } catch {
      return false;
    }
  }
  if (!v.includes(";") || v.includes("://")) return false;
  const hosts = v.split(";").flatMap((f) => /^\s*(?:server|host|hostaddr|data source|address|addr|network address|failover partner)\s*=\s*(.*?)\s*$/i.exec(f)?.[1] ?? []);
  return hosts.length > 0 && hosts.every((h) => loopback(h.replace(/^tcp:/i, "").replace(/,\d+$|(?<=^[^:]*):\d+$/, "")));
}

// Whether a variable is kept from the commands agents run and the project's checks. A development database on this
// computer is not: the project's tests need its address.
export function isWithheld(name: string, value: string | undefined): boolean {
  if (!isSecretVariable(name, value)) return false;
  return secretName(name) || !value || !onlyThisComputer(value);
}

// The names of the variables that were withheld, for the result of a check ("" when there are none). Never a value.
const NAMES_SHOWN = 20;
export function withheldLine(env: NodeJS.ProcessEnv): string {
  // Those known by their value first: their names do not say why the check did not get them.
  const names = Object.keys(env).filter((k) => isWithheld(k, env[k])).sort((a, b) => Number(secretName(a)) - Number(secretName(b)) || (a < b ? -1 : 1));
  if (!names.length) return "";
  return `[Not passed on to the check, because they hold a key, a password or a sign-in: ${names.slice(0, NAMES_SHOWN).join(", ")}${names.length > NAMES_SHOWN ? ` and ${names.length - NAMES_SHOWN} more` : ""}.]`;
}

// Too ordinary to be a secret: hiding it would only garble the output.
const HOST_PORT = /^(localhost|\d{1,3}(\.\d{1,3}){3}|[a-z][a-z-]*|[a-z0-9-]+(\.[a-z0-9-]+)+):\d{1,5}$/;
const isPath = (v: string) => /^[^\s:]+$/.test(v) && v.includes("/") && (/^(\.{1,2}|~)\//.test(v) || /\.[a-z0-9]{2,5}$/i.test(v) || /^[a-z_/-]+$/.test(v) || (v.length >= 16 && !/[A-Z]/.test(v)));
function ordinary(name: string, v: string): boolean {
  // A short word or a number.
  if (v.length < 8 || /^[\d.,:_-]+$/.test(v) || (v.length < 16 && /^[a-z_-]+$/i.test(v))) return true;
  if (KNOWN_VALUE.test(v)) return false;
  // A plain address, a host with its port or a path; not under a name that says it is a password, where it may be one.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) return !URL_PASSWORD.test(v) && !/[?&][^=&]*(token|key|secret|sig|signature|password|auth|code)=/i.test(v);
  return !OUTRIGHT.test(name) && !generated(v) && (HOST_PORT.test(v) || isPath(v));
}

const LINE = /^[ \t]*(?:export[ \t]+)?([\w.-]+)[ \t]*=[ \t]*("(?:\\[\s\S]|[^"\\])*"|'[^']*'|`[^`]*`|[^\r\n]*)/gm;

export function secretsInEnvFile(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(LINE)) {
    const raw = m[2]!.trim();
    const value = /^(["'`])[\s\S]*\1$/.test(raw) && raw.length > 1 ? raw.slice(1, -1) : raw.replace(/\s+#.*$/, "").trim();
    if (!isSecretVariable(m[1]!, value)) continue;
    out.push(...[...value.split(/\r?\n|\\n/), URL_PASSWORD.exec(value)?.[1] ?? ""].map((v) => v.trim()).filter((v) => !ordinary(m[1]!, v)));
  }
  return [...new Set(out)];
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
