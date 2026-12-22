import { createHash } from "node:crypto";
import type { Product } from "../preview/products";
import type { AppKind } from "../sandbox/app-kind";

// The app nodes of a shared project, as ONE list for every member (docs/hosting-plan.md, supabase/migrations/20261221130000_shared_artifacts.sql).
// A node is found by what it IS, not by who made it or where: its key comes from the app's own folder and entry inside the project, never
// from a path on someone's computer, so every member's scan of the same files gives the same key and the same node.
//
//   local scan (findProducts)  ──┐
//                                ├─ merged here ──> the nodes the tree shows: one per key, with the hosting it opens
//   shared nodes (the database) ──┘
//
// A member's scan only ADDS what is missing; it never renames a node that exists, so two members never fight over a name, and a node
// someone removed stays removed until someone asks for it again.

export type ArtifactKind = "web" | "app" | "document";
const KINDS: ArtifactKind[] = ["web", "app", "document"];
const APP_KINDS = ["web", "api", "mobile-web", "mobile-native", "desktop", "unknown"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KEY = /^[0-9a-f]{16}$/;
// Relative to the project's folder (the same rule the database has): no leading slash, no drive, no backslash, no "." or ".." part.
const ENTRY = /^[A-Za-z0-9._~ -]+(?:\/[A-Za-z0-9._~ -]+)*$/;

export interface SharedArtifact {
  id: string;
  key: string;
  kind: ArtifactKind;
  name: string;
  icon: string | null;
  entry: string;
  appKind: string | null;
  hosting: { project: string; owner: string } | null;
  version: number;
  deleted: boolean;
}

// A node as the tree shows it: a product of this computer's own folder, a shared node that has no files here, or both.
export type SharedProduct = Product & {
  shared?: { sharedProjectId: string; key: string; artifactId: string | null; hosting: { project: string; owner: string } | null; remoteOnly: boolean };
};

export interface ArtifactBackend {
  rpc(fn: "artifact_upsert" | "artifact_remove" | "artifact_set_hosting", args: Record<string, unknown>): Promise<unknown>;
  select(table: "project_artifacts", query: string): Promise<unknown[]>;
}

export const entryIsRelative = (entry: unknown): entry is string => typeof entry === "string" && entry.length > 0 && entry.length <= 300 && ENTRY.test(entry) && !entry.split("/").some((p) => p === "." || p === "..");

// The same app has the same key on every computer: its folder and entry, relative to the project.
export function artifactKey(folder: string, entry: string): string {
  return createHash("sha256").update(`${folder}\0${entry}`).digest("hex").slice(0, 16);
}

// The name of a shared app's hosting: the project's id and the node's key, the same for everyone.
export const hostingProjectFor = (sharedProjectId: string, key: string): string => `${sharedProjectId}-${key}`;

const iconFor = (kind: ArtifactKind, appKind: string | undefined): string => (kind === "document" ? "folder" : appKind?.startsWith("mobile") ? "phone" : appKind === "desktop" ? "desktop" : "globe");

export function artifactOf(p: Product): { key: string; kind: ArtifactKind; name: string; icon: string; entry: string; appKind: string | null } | null {
  if (!KINDS.includes(p.kind) || !entryIsRelative(p.entry) || (p.folder !== "" && !entryIsRelative(p.folder))) return null;
  const name = p.name.trim().slice(0, 80);
  if (!name) return null;
  return { key: artifactKey(p.folder, p.entry), kind: p.kind, name, icon: iconFor(p.kind, p.appKind), entry: p.entry, appKind: p.kind === "app" && p.appKind && APP_KINDS.includes(p.appKind) ? p.appKind : null };
}

// A row from the database, checked before anything is shown.
export function parseArtifact(raw: unknown): SharedArtifact | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r.id !== "string" || !UUID.test(r.id) || typeof r.artifact_key !== "string" || !KEY.test(r.artifact_key)) return null;
  if (!KINDS.includes(r.kind as ArtifactKind) || typeof r.name !== "string" || !r.name.trim() || !entryIsRelative(r.entry)) return null;
  const hosting = typeof r.hosting_project === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(r.hosting_project) && typeof r.hosting_owner === "string" && UUID.test(r.hosting_owner) ? { project: r.hosting_project, owner: r.hosting_owner } : null;
  return {
    id: r.id,
    key: r.artifact_key,
    kind: r.kind as ArtifactKind,
    name: r.name.trim().slice(0, 80),
    icon: typeof r.icon === "string" && /^[a-z0-9-]{1,40}$/.test(r.icon) ? r.icon : null,
    entry: r.entry,
    appKind: typeof r.app_kind === "string" && APP_KINDS.includes(r.app_kind) ? r.app_kind : null,
    hosting,
    version: Number.isInteger(r.version) ? (r.version as number) : 1,
    deleted: typeof r.deleted_at === "string",
  };
}

// One list: a shared node and a local product with the same key are ONE node; a shared node with no files here is shown from the shared
// facts; a node somebody removed is hidden, also where this computer's own folder still has the files; and a product that is not shared
// yet (before the first sync, or for a viewer) is shown as it is.
export function mergeShared(sharedProjectId: string, local: Product[], remote: SharedArtifact[]): SharedProduct[] {
  const byKey = new Map(remote.map((a) => [a.key, a]));
  const out: SharedProduct[] = [];
  const seen = new Set<string>();
  for (const p of local) {
    const a = artifactOf(p);
    if (!a) {
      out.push(p);
      continue;
    }
    const known = byKey.get(a.key);
    if (known?.deleted) continue;
    if (seen.has(a.key)) continue;
    seen.add(a.key);
    out.push(known ? { ...p, shared: { sharedProjectId, key: a.key, artifactId: known.id, hosting: known.hosting, remoteOnly: false } } : p);
  }
  for (const a of remote) {
    if (a.deleted || seen.has(a.key)) continue;
    seen.add(a.key);
    const node: SharedProduct = {
      id: `artifact:${a.key}`, folder: a.entry.includes("/") ? a.entry.slice(0, a.entry.lastIndexOf("/")) : "", entry: a.entry, name: a.name, kind: a.kind, files: [], updatedAt: 0,
      shared: { sharedProjectId, key: a.key, artifactId: a.id, hosting: a.hosting, remoteOnly: true },
    };
    if (a.kind === "app" && a.appKind) node.appKind = a.appKind as AppKind;
    out.push(node);
  }
  return out;
}

export class SharedArtifacts {
  private readonly cache = new Map<string, { at: number; list: SharedArtifact[] }>();

  constructor(private readonly backend: ArtifactBackend, private readonly now: () => number = Date.now, private readonly ttlMs = 5_000) {}

  private id(sharedProjectId: unknown): string {
    if (typeof sharedProjectId !== "string" || !UUID.test(sharedProjectId)) throw new Error("This is not a shared project.");
    return sharedProjectId;
  }

  // Every member's list of the project's nodes, removed ones included (they say what not to bring back).
  async list(sharedProjectId: unknown, fresh = false): Promise<SharedArtifact[]> {
    const id = this.id(sharedProjectId);
    const hit = this.cache.get(id);
    if (!fresh && hit && this.now() - hit.at < this.ttlMs) return hit.list;
    const rows = await this.backend.select("project_artifacts", `select=id,artifact_key,kind,name,icon,entry,app_kind,hosting_project,hosting_owner,version,deleted_at&shared_project_id=eq.${id}&order=created_at.asc&limit=200`);
    const list = rows.map(parseArtifact).filter((a): a is SharedArtifact => a !== null);
    this.cache.set(id, { at: this.now(), list });
    return list;
  }

  // The tree's nodes for a project: this computer's products added to what is missing in the shared list, then merged. A viewer, or a
  // database that cannot be reached, still gets the local products and whatever was last known.
  async products(sharedProjectId: unknown, local: Product[]): Promise<SharedProduct[]> {
    const id = this.id(sharedProjectId);
    let remote: SharedArtifact[];
    try {
      remote = await this.list(id);
    } catch {
      return local;
    }
    const known = new Set(remote.map((a) => a.key));
    const missing = local.map(artifactOf).filter((a): a is NonNullable<ReturnType<typeof artifactOf>> => a !== null && !known.has(a.key));
    let added = false;
    for (const a of missing.slice(0, 12)) {
      try {
        await this.backend.rpc("artifact_upsert", { p_project: id, p_key: a.key, p_kind: a.kind, p_name: a.name, p_icon: a.icon, p_entry: a.entry, p_app_kind: a.appKind, p_mode: "create" });
        added = true;
      } catch {
        /* a viewer, or a node that someone made at the same moment: the next look tells */
      }
    }
    if (added) remote = await this.list(id, true).catch(() => remote);
    return mergeShared(id, local, remote);
  }

  // Removes a node for every member. Its hosting is not stopped by this.
  async remove(sharedProjectId: unknown, key: unknown): Promise<boolean> {
    const id = this.id(sharedProjectId);
    if (typeof key !== "string" || !KEY.test(key)) throw new Error("That is not a node of this project.");
    const done = (await this.backend.rpc("artifact_remove", { p_project: id, p_key: key })) === true;
    this.cache.delete(id);
    return done;
  }

  // Asks for a node on purpose (a removed one comes back), or changes its name and icon.
  async save(sharedProjectId: unknown, p: Product, mode: "revive" | "update"): Promise<void> {
    const id = this.id(sharedProjectId);
    const a = artifactOf(p);
    if (!a) throw new Error("That cannot be shared.");
    await this.backend.rpc("artifact_upsert", { p_project: id, p_key: a.key, p_kind: a.kind, p_name: a.name, p_icon: a.icon, p_entry: a.entry, p_app_kind: a.appKind, p_mode: mode });
    this.cache.delete(id);
  }

  // Links the node to the project's hosting, or unlinks it with null.
  async link(sharedProjectId: unknown, key: string, hosting: string | null): Promise<void> {
    const id = this.id(sharedProjectId);
    if (!KEY.test(key) || (hosting !== null && hosting !== hostingProjectFor(id, key))) throw new Error("That hosting does not belong to this node.");
    await this.backend.rpc("artifact_set_hosting", { p_project: id, p_key: key, p_hosting: hosting });
    this.cache.delete(id);
  }

  forget(sharedProjectId: string): void {
    this.cache.delete(sharedProjectId);
  }
}
