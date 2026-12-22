import { createHash, randomBytes } from "node:crypto";

// Hosted projects, as the window sees them (docs/hosting-plan.md). The window asks; the main process calls Supabase with the
// person's own session, under the tables' row-level security. Nothing here reaches the hosting worker directly: a request is a
// row the worker takes, and what the project is now is a row the worker writes.

export type HostingRpc = "hosting_request" | "hosting_set_access" | "hosting_create_link" | "hosting_revoke_all";
export type HostingTable = "hosting_status" | "hosted_projects" | "hosting_requests";

export interface HostingBackend {
  rpc(fn: HostingRpc, args: Record<string, unknown>): Promise<unknown>;
  select(table: HostingTable, query: string): Promise<unknown[]>;
  userId(): string | null;
}

export const HOSTING_ACTIONS = ["deploy", "stop", "start", "restart", "rollback"] as const;
export type HostingAction = (typeof HOSTING_ACTIONS)[number];
export type HostingAccess = "private" | "shared" | "public";
const STATES = ["not_deployed", "queued", "building", "starting", "running", "updating", "stopped", "failed"];
const PROJECT = /^[A-Za-z0-9_-]{1,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// The same shape the database accepts for a project's address.
const ADDRESS = /^https:\/\/[a-z0-9.-]{3,200}\/$/;

export interface HostingView {
  project: string;
  state: string;
  version: number | null;
  versions: number[];
  lastError: string | null;
  log: string[];
  url: string | null;
  access: HostingAccess | null;
  // True for the person who made the project's hosting; others in a shared project only look.
  owned: boolean;
  // The latest request, so the window can say "Deploy waiting" before the worker has taken it.
  pending: { action: string; status: string; message: string | null } | null;
  updatedAt: string | null;
}

const text = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

// What the database said to a sentence for the window. Never the raw error, which can name tables and functions.
function friendly(error: unknown): Error {
  const m = error instanceof Error ? error.message : String(error);
  const pairs: [RegExp, string][] = [
    [/hosting_off/, "Hosting is not switched on yet."],
    [/hosting_busy/, "Wait until your earlier hosting requests have finished."],
    [/unknown_hosted_project/, "Deploy the project first."],
    [/hosting_not_a_member/, "Only a member of that shared project can do that."],
    [/hosting_too_many_links/, "This project already has 20 open links. Revoke some first."],
    [/hosting_bad_ttl/, "A link can last from 5 minutes to 30 days."],
    [/not_signed_in|JWT|401/, "Sign in to use hosting."],
  ];
  return new Error(pairs.find(([re]) => re.test(m))?.[1] ?? "Hosting could not do that. Try again in a moment.");
}

export class Hosting {
  constructor(private readonly backend: HostingBackend, private readonly o: { openExternal: (url: string) => Promise<void> | void; random?: (n: number) => Buffer } ) {}

  available(): boolean {
    return this.backend.userId() !== null;
  }

  private project(projectId: unknown): string {
    if (typeof projectId !== "string" || !PROJECT.test(projectId)) throw new Error("This project cannot be hosted.");
    return projectId;
  }

  private me(): string {
    const me = this.backend.userId();
    if (!me) throw new Error("Sign in to use hosting.");
    return me;
  }

  // The project's state as the worker last reported it, with the owner's access setting and the latest request.
  async view(projectId: unknown): Promise<HostingView> {
    const project = this.project(projectId);
    const me = this.me();
    let status: unknown[];
    let requests: unknown[];
    let access: unknown[];
    try {
      [status, requests, access] = await Promise.all([
        this.backend.select("hosting_status", `select=owner_id,status,url,updated_at&project_id=eq.${project}&order=updated_at.desc&limit=5`),
        this.backend.select("hosting_requests", `select=action,status,message&owner_id=eq.${me}&project_id=eq.${project}&order=created_at.desc&limit=1`),
        this.backend.select("hosted_projects", `select=owner_id,access&project_id=eq.${project}&limit=5`),
      ]);
    } catch (e) {
      throw friendly(e);
    }
    const rows = status.map(obj);
    const row = rows.find((r) => r.owner_id === me) ?? rows[0] ?? null;
    const owner = typeof row?.owner_id === "string" ? row.owner_id : me;
    const s = obj(row?.status);
    const a = access.map(obj).find((r) => r.owner_id === owner)?.access;
    const req = obj(requests[0]);
    const state = STATES.includes(s.state as string) ? (s.state as string) : "not_deployed";
    return {
      project,
      state,
      version: Number.isInteger(s.version) ? (s.version as number) : null,
      versions: (Array.isArray(s.versions) ? s.versions : []).filter((v): v is number => Number.isInteger(v)).slice(0, 20),
      lastError: text(s.lastError, 300) || null,
      // eslint-disable-next-line no-control-regex
      log: (Array.isArray(s.log) ? s.log : []).slice(-100).map((l) => text(l, 400).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")),
      url: typeof row?.url === "string" && ADDRESS.test(row.url) ? row.url : null,
      access: a === "private" || a === "shared" || a === "public" ? a : null,
      owned: owner === me,
      pending: requests.length ? { action: text(req.action, 20), status: text(req.status, 20), message: text(req.message, 500) || null } : null,
      updatedAt: typeof row?.updated_at === "string" ? row.updated_at.slice(0, 40) : null,
    };
  }

  // Asks the worker to deploy, stop, start, restart or roll back. What to start is set by hand only for a deploy.
  async request(projectId: unknown, action: unknown, manual?: unknown): Promise<string> {
    const project = this.project(projectId);
    if (!HOSTING_ACTIONS.includes(action as HostingAction)) throw new Error("That is not something hosting can do.");
    let m: Record<string, unknown> | null = null;
    if (manual !== undefined && manual !== null) {
      const o = obj(manual);
      const bad = Object.keys(o).some((k) => !["install", "build", "start", "port", "dir"].includes(k)) || Object.entries(o).some(([k, v]) => (k === "port" ? !Number.isInteger(v) : v !== null && (typeof v !== "string" || v.length > 200)));
      if (action !== "deploy" || bad || Object.keys(o).length === 0) throw new Error("Those settings are not valid.");
      m = o;
    }
    let id: unknown;
    try {
      id = await this.backend.rpc("hosting_request", { p_project: project, p_action: action, p_manual: m, p_limits: {} });
    } catch (e) {
      throw friendly(e);
    }
    if (typeof id !== "string" || !UUID.test(id)) throw new Error("Hosting could not do that. Try again in a moment.");
    return id;
  }

  async setAccess(projectId: unknown, access: unknown, sharedProject?: unknown): Promise<number> {
    const project = this.project(projectId);
    if (access !== "private" && access !== "shared" && access !== "public") throw new Error("That is not a way to share a project.");
    if (access === "shared" ? typeof sharedProject !== "string" || !UUID.test(sharedProject) : sharedProject != null) throw new Error("Choose the shared project to open it for.");
    try {
      const epoch = await this.backend.rpc("hosting_set_access", { p_project: project, p_access: access, p_shared: access === "shared" ? sharedProject : null });
      return typeof epoch === "number" ? epoch : 0;
    } catch (e) {
      throw friendly(e);
    }
  }

  // A link anyone can open until it runs out or is revoked. The secret is made here and shown once; the database keeps only its hash.
  async link(projectId: unknown, minutes: unknown): Promise<{ url: string; minutes: number }> {
    const project = this.project(projectId);
    if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 5 || minutes > 43_200) throw friendly(new Error("hosting_bad_ttl"));
    const view = await this.view(project);
    if (!view.owned) throw new Error("Only the owner of the project can make a link.");
    if (!view.url || (view.state !== "running" && view.state !== "updating")) throw new Error("The project has no address yet. Deploy it first.");
    const secret = (this.o.random ?? randomBytes)(24).toString("base64url");
    const hash = createHash("sha256").update(secret).digest("hex");
    try {
      await this.backend.rpc("hosting_create_link", { p_project: project, p_ttl_minutes: minutes, p_token_hash: `\\x${hash}` });
    } catch (e) {
      throw friendly(e);
    }
    return { url: `${view.url}__orq/link?k=${secret}`, minutes };
  }

  // Opens the project in the person's browser through a link that lasts five minutes.
  async open(projectId: unknown): Promise<void> {
    const { url } = await this.link(projectId, 5);
    if (!/^https:\/\/[a-z0-9.-]{3,200}\/__orq\/link\?k=[A-Za-z0-9_-]{20,128}$/.test(url)) throw new Error("The project's address looks wrong.");
    await this.o.openExternal(url);
  }

  async revoke(projectId: unknown): Promise<number> {
    const project = this.project(projectId);
    try {
      const n = await this.backend.rpc("hosting_revoke_all", { p_project: project });
      return typeof n === "number" ? n : 0;
    } catch (e) {
      throw friendly(e);
    }
  }
}
