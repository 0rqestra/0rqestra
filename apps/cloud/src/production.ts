import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { openAIClient } from "../../desktop/src/main/tool-engine/clients";
import type { ModelClient } from "../../desktop/src/main/tool-engine/standard";
import { copyNames, hiddenFiles, manifestDigest, NOT_KEPT, NOT_PUBLISHED, notPublished, plainFiles, removedByRun, runFile, UNREADABLE, type Manifest, type ProjectFiles, type Published } from "./project-files";
import { supabaseHeaders, type SupabaseAuth } from "./queue";

// What the worker uses in production, against Orqestra's Supabase project:
// - the AI gateway with the run's own short-lived token (never the person's sign-in, never a provider key);
// - project files and checkpoints in the private bucket cloud-projects (20261215100000_cloud_c1.sql):
//     <user>/<project>/<path>          the person's cloud project (the person reads it; only workers write)
//     _runs/<run>/base.json            what the project held when the run started
//     _runs/<run>/blobs/<sha256>       checkpoint contents, once each
//     _runs/<run>/manifests/<digest>   one per checkpoint (its digest is kept with the journal in the database)

// ---------------------------------------------------------------------------------------------------------------
// The AI gateway

export interface RunTokenSource {
  runToken(run: string, worker: string, seconds?: number): Promise<string>;
}

// A token for the run, renewed before it runs out (tokens live an hour; renewed after 45 minutes).
export class RunTokens {
  private token: string | null = null;
  private got = 0;

  constructor(private readonly source: RunTokenSource, private readonly run: string, private readonly worker: string, private readonly now: () => number = Date.now) {}

  async get(): Promise<string> {
    if (!this.token || this.now() - this.got > 45 * 60_000) {
      this.token = await this.source.runToken(this.run, this.worker, 3600);
      this.got = this.now();
    }
    return this.token;
  }
}

// Orqestra AI for one run: the gateway's chat completions with the run's token. The project's public key goes in
// Authorization only so the function's JWT check passes; who pays is decided by the token alone (the gateway).
export function gatewayClient(o: { url: string; apiKey: string; tokens: RunTokens; fetch?: typeof fetch }): ModelClient {
  return openAIClient({
    name: "Orqestra AI",
    url: `${o.url.replace(/\/+$/, "")}/functions/v1/ai-gateway/chat/completions`,
    metadata: true,
    ...(o.fetch ? { fetch: o.fetch as never } : {}),
    headers: async () => ({ apikey: o.apiKey, authorization: `Bearer ${o.apiKey}`, "x-orqestra-run-token": await o.tokens.get() }),
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Storage

export interface StoredObject {
  name: string;
}

export class StorageClient {
  private readonly base: string;

  // `fresh`: every read asks for a URL of its own, so that Supabase's edge cache (it keeps an answer for the same URL and token) cannot answer for the database: a worker whose deploy ended or
  // whose account was revoked then cannot read a file again with a token it already used. Only the hosting worker's reads of a Cloud workspace ask for it.
  constructor(private readonly o: SupabaseAuth & { bucket?: string; fresh?: boolean }) {
    this.base = `${o.url.replace(/\/+$/, "")}/storage/v1`;
  }

  private get bucket(): string {
    return this.o.bucket ?? "cloud-projects";
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return { ...supabaseHeaders(this.o), ...extra };
  }

  private objectUrl(key: string): string {
    return `${this.base}/object/${this.bucket}/${key.split("/").map(encodeURIComponent).join("/")}`;
  }

  async get(key: string): Promise<Buffer | null> {
    const url = this.objectUrl(key) + (this.o.fresh ? `?fresh=${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}` : "");
    const res = await (this.o.fetch ?? fetch)(url, { headers: this.headers() });
    if (res.status === 404 || res.status === 400) return null;
    if (!res.ok) throw new Error(`Storage read failed (${res.status}).`);
    return Buffer.from(await res.arrayBuffer());
  }

  async put(key: string, body: Buffer): Promise<void> {
    const res = await (this.o.fetch ?? fetch)(this.objectUrl(key), {
      method: "POST",
      headers: this.headers({ "content-type": "application/octet-stream", "x-upsert": "true" }),
      body: new Uint8Array(body),
    });
    if (!res.ok) throw new Error(`Storage write failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  }

  async remove(keys: string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += 500) {
      const res = await (this.o.fetch ?? fetch)(`${this.base}/object/${this.bucket}`, {
        method: "DELETE",
        headers: this.headers({ "content-type": "application/json" }),
        body: JSON.stringify({ prefixes: keys.slice(i, i + 500) }),
      });
      if (!res.ok) throw new Error(`Storage delete failed (${res.status}).`);
    }
  }

  // Every object under a prefix (a folder), however deep.
  async list(prefix: string): Promise<string[]> {
    const out: string[] = [];
    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > 32) return;
      for (let offset = 0; ; offset += 1000) {
        const res = await (this.o.fetch ?? fetch)(`${this.base}/object/list/${this.bucket}`, {
          method: "POST",
          headers: this.headers({ "content-type": "application/json" }),
          body: JSON.stringify({ prefix: dir, limit: 1000, offset, sortBy: { column: "name", order: "asc" } }),
        });
        if (!res.ok) throw new Error(`Storage list failed (${res.status}).`);
        const items = (await res.json()) as { name: string; id: string | null }[];
        for (const it of items) {
          const key = dir ? `${dir}/${it.name}` : it.name;
          // A folder has no id.
          if (it.id === null) await walk(key, depth + 1);
          else out.push(key);
        }
        if (items.length < 1000) break;
      }
    };
    await walk(prefix.replace(/\/+$/, ""), 0);
    return out;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Project files and checkpoints in the bucket

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
export const safeRel = (rel: string) => rel.length > 0 && rel.length < 1000 && !rel.split("/").some((x) => x === "" || x === "." || x === "..") && !rel.includes("\\");

export function writeInside(root: string, rel: string, body: Buffer): void {
  const target = path.join(root, rel);
  if (path.relative(root, target).startsWith("..")) throw new Error("Outside the folder.");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) fs.unlinkSync(target);
  fs.writeFileSync(target, body);
}

export class SupabaseProjectFiles implements ProjectFiles {
  private readonly seen = new Map<string, Map<string, { size: number; mtimeMs: number; hash: string }>>();

  // Per run: the files it was given (read once; they never change), and, for a run that goes on from a checkpoint, the
  // files the manifest named without a hash (hiddenFiles).
  private readonly given = new Map<string, string[]>();
  private readonly hidden = new Map<string, Set<string>>();

  constructor(private readonly store: StorageClient, private readonly maxBytes = 2_000_000_000) {}

  private project(userId: string, projectId: string): string {
    if (!UUID.test(userId) || !SAFE_ID.test(projectId)) throw new Error("Invalid project.");
    return `${userId}/${projectId}`;
  }

  private runKey(runId: string): string {
    if (!SAFE_ID.test(runId)) throw new Error("Invalid run.");
    return `_runs/${runId}`;
  }

  // null: there is no base.
  private async base(runId: string): Promise<Record<string, string> | null> {
    const raw = await this.store.get(`${this.runKey(runId)}/base.json`);
    return raw ? (JSON.parse(raw.toString("utf8")) as Record<string, string>) : null;
  }

  async pull(userId: string, projectId: string, into: string, runId: string): Promise<void> {
    this.given.delete(runId);
    this.hidden.delete(runId);
    const prefix = this.project(userId, projectId);
    // A listed file that cannot be read is never left out: the run would work without it, and could save a file of its
    // own over it. It may have been removed while the files were copied, so the copy starts over from a new list (three tries).
    let missing = "";
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const base: Record<string, string> = {};
      let bytes = 0;
      missing = "";
      for (const key of await this.store.list(prefix)) {
        const rel = key.slice(prefix.length + 1);
        if (!safeRel(rel)) continue;
        const body = await this.store.get(key);
        if (!body) { missing = rel; break; }
        bytes += body.length;
        if (bytes > this.maxBytes) throw new Error("The project is larger than a cloud run may take.");
        writeInside(into, rel, body);
        base[rel] = sha(body);
      }
      if (!missing) {
        await this.store.put(`${this.runKey(runId)}/base.json`, Buffer.from(JSON.stringify(base)));
        return;
      }
      // Only what this copy wrote: the folder can be a disk of its own, with a lost+found that is not ours.
      for (const top of new Set(Object.keys(base).map((rel) => rel.split("/")[0]!))) fs.rmSync(path.join(into, top), { recursive: true, force: true });
    }
    throw new Error(`${missing} is in the project's file list but could not be read, so the run was not started. Try again in a moment.`);
  }

  async checkpoint(runId: string, attempt: number, from: string): Promise<string> {
    if (!Number.isInteger(attempt) || attempt < 1 || attempt > 100) throw new Error("Invalid attempt.");
    const run = this.runKey(runId);
    const key = `${runId}/${attempt}`;
    const before = this.seen.get(key) ?? new Map();
    const now = new Map<string, { size: number; mtimeMs: number; hash: string }>();
    let bytes = 0;
    for (const [rel, f] of plainFiles(from, NOT_KEPT)) {
      bytes += f.size;
      if (bytes > this.maxBytes) throw new Error("The run's files are larger than a checkpoint may be.");
      const old = before.get(rel);
      if (old && old.size === f.size && old.mtimeMs === f.mtimeMs) {
        now.set(rel, old);
        continue;
      }
      const body = runFile(from, rel);
      // Removed or replaced since the folder was read: not part of this checkpoint.
      if (!body) { bytes -= f.size; continue; }
      const hash = sha(body);
      if (![...before.values()].some((b) => b.hash === hash)) await this.store.put(`${run}/blobs/${hash}`, body);
      now.set(rel, { size: f.size, mtimeMs: f.mtimeMs, hash });
    }
    this.seen.set(key, now);
    let given = this.given.get(runId);
    if (!given) {
      const base = await this.base(runId);
      given = Object.keys(base ?? {});
      if (base) this.given.set(runId, given);
    }
    const hidden = hiddenFiles(from, given, now, this.hidden.get(runId) ?? new Set());
    const manifest: Manifest = [...[...now].map(([rel, f]): Manifest[number] => [rel, f.hash]), ...hidden.map((rel): Manifest[number] => [rel, null])].sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const digest = manifestDigest(manifest);
    await this.store.put(`${run}/manifests/${digest}.json`, Buffer.from(JSON.stringify(manifest)));
    return digest;
  }

  async restore(runId: string, attempt: number, into: string, digest?: string): Promise<boolean> {
    // In shared storage a checkpoint is only ever found by the digest the journal names.
    if (!digest || !/^[0-9a-f]{64}$/.test(digest) || !Number.isInteger(attempt)) return false;
    const run = this.runKey(runId);
    const raw = await this.store.get(`${run}/manifests/${digest}.json`);
    if (!raw) return false;
    let manifest: Manifest;
    try {
      manifest = JSON.parse(raw.toString("utf8")) as Manifest;
    } catch {
      return false;
    }
    if (!Array.isArray(manifest) || manifestDigest(manifest) !== digest || !manifest.every((e) => Array.isArray(e) && safeRel(String(e[0])) && (e[1] === null || /^[0-9a-f]{64}$/.test(String(e[1]))))) return false;
    const undo = () => { for (const e of fs.readdirSync(into)) fs.rmSync(path.join(into, e), { recursive: true, force: true }); };
    fs.mkdirSync(into, { recursive: true });
    for (const [rel, hash] of manifest) {
      if (hash === null) continue;
      const body = await this.store.get(`${run}/blobs/${hash}`);
      if (!body || sha(body) !== hash) { undo(); return false; }
      writeInside(into, rel, body);
    }
    this.hidden.set(runId, new Set(manifest.filter((e) => e[1] === null).map((e) => e[0])));
    return true;
  }

  async dropCheckpoint(runId: string): Promise<void> {
    const run = this.runKey(runId);
    await this.store.remove(await this.store.list(run));
    this.given.delete(runId);
    this.hidden.delete(runId);
    for (const k of this.seen.keys()) if (k.startsWith(`${runId}/`)) this.seen.delete(k);
  }

  async publish(userId: string, projectId: string, from: string, runId: string): Promise<Published> {
    const prefix = this.project(userId, projectId);
    const base = (await this.base(runId)) ?? {};
    const hidden = this.hidden.get(runId);
    const now = plainFiles(from, NOT_PUBLISHED);
    const current = new Set((await this.store.list(prefix)).map((k) => k.slice(prefix.length + 1)));
    const theirsOf = async (rel: string) => (current.has(rel) ? ((b) => (b ? sha(b) : UNREADABLE))(await this.store.get(`${prefix}/${rel}`)) : null);
    const out: Published = { written: [], deleted: [], conflicts: [] };
    for (const rel of now.keys()) {
      if (!safeRel(rel)) continue;
      const body = runFile(from, rel);
      if (!body) continue;
      const mine = sha(body);
      const was = base[rel] ?? null;
      if (mine === was) continue;
      const theirs = await theirsOf(rel);
      if (theirs === mine) continue;
      if (theirs !== was) {
        // An earlier conflict's copy is kept, unless it is this very version (a publish that is tried again).
        for (const name of copyNames(rel, (x) => now.has(x) || x in base)) {
          if (current.has(name) && (await theirsOf(name)) !== mine) continue;
          if (!current.has(name)) await this.store.put(`${prefix}/${name}`, body);
          break;
        }
        out.conflicts.push(rel);
        continue;
      }
      await this.store.put(`${prefix}/${rel}`, body);
      out.written.push(rel);
    }
    const gone: string[] = [];
    for (const [rel, was] of Object.entries(base)) {
      if (now.has(rel) || !current.has(rel) || notPublished(rel)) continue;
      const theirs = await theirsOf(rel);
      if (theirs !== was || hidden?.has(rel) || !removedByRun(from, rel)) { out.conflicts.push(rel); continue; }
      gone.push(`${prefix}/${rel}`);
      out.deleted.push(rel);
    }
    if (gone.length) await this.store.remove(gone);
    out.written.sort();
    out.deleted.sort();
    out.conflicts.sort();
    return out;
  }
}
