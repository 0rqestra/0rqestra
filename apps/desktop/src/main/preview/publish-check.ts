import fs from "node:fs";
import path from "node:path";
import { secretsInContent } from "../github/broker";

// Before a product is published (ui/PublishMenu.jsx): keys and passwords in the files it is made of, which anyone who
// opens it could read. Secret files (.env, private keys) never leave the workspace, because the hosting worker skips them.
// A key typed into the code would go out with it. Only the file's name and the kind of key are reported, never the value.

const MAX_FILES = 200;
const MAX_BYTES = 2 * 1024 * 1024;
const SUPABASE = "a Supabase service key or JWT";
const JWT = /\beyJ[A-Za-z0-9_-]{10,}\.(eyJ[A-Za-z0-9_-]{20,})\.[A-Za-z0-9_-]{20,}\b/g;

export interface PublishCheck {
  // How many of the files could be read here; 0 when none of them is on this computer.
  checked: number;
  findings: { file: string; kind: string }[];
}

// A Supabase key made for browsers (role "anon") is meant to be in a page. Any other token is not.
function onlyBrowserKeys(text: string): boolean {
  let seen = false;
  for (const m of text.matchAll(JWT)) {
    seen = true;
    try {
      if (JSON.parse(Buffer.from(m[1]!, "base64url").toString("utf8"))?.role !== "anon") return false;
    } catch {
      return false;
    }
  }
  return seen;
}

// `files` are paths under `root`, as the product lists them. A path that leaves the folder, a link and a big file are skipped.
export function publishFindings(root: string, files: readonly unknown[]): PublishCheck {
  let base: string;
  try {
    base = fs.realpathSync(root);
  } catch {
    return { checked: 0, findings: [] };
  }
  const findings: PublishCheck["findings"] = [];
  let checked = 0;
  for (const rel of files.slice(0, MAX_FILES)) {
    if (typeof rel !== "string" || !rel || path.isAbsolute(rel) || rel.split(/[\\/]/).some((p) => p === "" || p === "." || p === "..")) continue;
    const full = path.join(base, ...rel.split("/"));
    let real: string;
    try {
      real = fs.realpathSync(full);
      const stat = fs.lstatSync(real);
      if (!stat.isFile() || stat.size > MAX_BYTES || !real.startsWith(base + path.sep)) continue;
    } catch {
      continue;
    }
    let data: Buffer;
    try {
      data = fs.readFileSync(real);
    } catch {
      continue;
    }
    checked++;
    for (const hit of secretsInContent(rel, data)) {
      if (hit.kind === SUPABASE && onlyBrowserKeys(data.toString("latin1"))) continue;
      findings.push(hit);
    }
  }
  return { checked, findings: findings.slice(0, 20) };
}
