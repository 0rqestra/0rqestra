import { NOT_ON_SERVER, SupabaseError, missingOnServer } from "./supabase-api";

// Deleting a project for good, and handing it to someone else. The database decides everything (20261223110000_project_deletion.sql and
// 20261223100000_project_leave_and_transfer.sql): who may, the three confirmations, and when a deletion is finished. This carries the owner's steps
// there, and does the one part only the owner's app can do: deleting the project's stored files through the Storage API, which no worker may.

export type DeletionState = "deleting" | "cleanup_pending" | "cleanup_failed" | "deleted";
export interface DeletionView {
  id: string;
  kind: "shared" | "solo";
  project: string;
  // Null once it is finished: nothing remembers what the project was called.
  name: string | null;
  state: DeletionState;
  // What is being cleaned now.
  stage: "hosting" | "files" | "data" | "done";
  hostingLeft: number;
  filesLeft: number;
}
export interface DeletionStart {
  session: string;
  // The exact name to type in the last step.
  name: string;
  expiresAt: string;
  has: { members: number; files: number; bytes: number; hosted: number; secrets: number };
}
export interface OwnershipOffer {
  teamId: string;
  teamName: string;
  direction: "incoming" | "outgoing";
  userId: string;
  username: string;
  expiresAt: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LOCAL_ID = /^[A-Za-z0-9_-]{1,64}$/;
// The buckets a project's files can be in. A name from anywhere else is never deleted, whatever the server answers.
const BUCKETS = ["workspaces", "cloud-projects"];
// A server without the database update for deleting and handing over projects (docs/projektradering.md).
const NOT_YET = `${NOT_ON_SERVER} Nothing was changed.`;
// A solo project can still leave the app without the server (the project menu's Remove from Orqestra).
const SOLO_NOT_YET = "Orqestra's server cannot delete projects yet, so nothing was deleted. Remove from Orqestra in the project's menu takes it out of the app and keeps its folder on this computer.";

// What the database says when it refuses, in words for the person.
export const LIFECYCLE_MESSAGES: Record<string, string> = {
  not_project_owner: "Only the project's owner can delete it.",
  unknown_project: "That project is not there any more.",
  confirmation_expired: "This confirmation has run out. Nothing was deleted. Start again.",
  confirmation_out_of_order: "This confirmation is not valid here. Nothing was deleted. Start again.",
  wrong_project_name: "That is not the project's exact name. Nothing was deleted.",
  unknown_deletion: "That deletion is not there any more.",
  project_deleted: "This project was deleted.",
  team_has_projects: "This team still has a project. Delete the project first.",
  not_an_editor: "Only an editor of the project can become its owner. Give them editor access first.",
  invalid_new_owner: "Choose another member.",
  offer_not_found: "That offer is no longer there.",
  offer_expired: "That offer has run out. Ask the owner to make it again.",
};

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

export function deletionView(raw: unknown): DeletionView | null {
  const d = obj(raw);
  const state = ["deleting", "cleanup_pending", "cleanup_failed", "deleted"].find((s) => s === d.state) as DeletionState | undefined;
  if (typeof d.id !== "string" || !UUID.test(d.id) || typeof d.project !== "string" || !state) return null;
  const stage = (["hosting", "files", "data", "done"] as const).find((s) => s === d.stage) ?? "data";
  return { id: d.id, kind: d.kind === "solo" ? "solo" : "shared", project: d.project, name: typeof d.name === "string" ? d.name.slice(0, 200) : null, state, stage, hostingLeft: count(d.hosting_left), filesLeft: count(d.files_left) };
}

export interface LifecycleDeps {
  // A database function with the signed-in person's own session.
  rpc<T>(fn: string, args: Record<string, unknown>): Promise<T>;
  removeObjects(bucket: string, names: string[]): Promise<string[]>;
  friendly(error: unknown): string;
  // Something the window shows changed.
  changed(): void;
  onError?(error: unknown): void;
}

export class ProjectLifecycle {
  deletions: DeletionView[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private wait = 0;
  // Counts sign-outs, so an answer that arrives after one is dropped.
  private round = 0;

  constructor(private readonly o: LifecycleDeps) {}

  private async rpc<T>(fn: string, args: Record<string, unknown>, notYet = NOT_YET): Promise<T> {
    try {
      return await this.o.rpc<T>(fn, args);
    } catch (error) {
      const known = error instanceof SupabaseError ? LIFECYCLE_MESSAGES[error.message] : undefined;
      throw new Error(missingOnServer(error) ? notYet : known ?? this.o.friendly(error), { cause: error });
    }
  }

  private static session(raw: unknown): string {
    if (typeof raw !== "string" || !UUID.test(raw)) throw new Error(LIFECYCLE_MESSAGES.confirmation_expired!);
    return raw;
  }

  // Step 1: opens a confirmation. `project` is the shared project's id, or a solo project's own id here (then with its name, which only this computer knows).
  async begin(kind: unknown, project: unknown, name: unknown): Promise<DeletionStart> {
    if (kind !== "shared" && kind !== "solo") throw new Error(LIFECYCLE_MESSAGES.unknown_project!);
    if (typeof project !== "string" || !(kind === "shared" ? UUID : LOCAL_ID).test(project)) throw new Error(LIFECYCLE_MESSAGES.unknown_project!);
    if (kind === "solo" && (typeof name !== "string" || !name.trim() || name.length > 200)) throw new Error(LIFECYCLE_MESSAGES.unknown_project!);
    const r = obj(await this.rpc("project_deletion_begin", { p_kind: kind, p_project: project, p_name: kind === "solo" ? name : null }, kind === "solo" ? SOLO_NOT_YET : NOT_YET));
    if (typeof r.session !== "string" || !UUID.test(r.session) || typeof r.name !== "string") throw new Error("The server did not answer as expected. Nothing was deleted.");
    const h = obj(r.has);
    return { session: r.session, name: r.name, expiresAt: String(r.expires_at ?? ""), has: { members: count(h.members), files: count(h.files), bytes: count(h.bytes), hosted: count(h.hosted), secrets: count(h.secrets) } };
  }

  // Step 2: the consequences were read and the box ticked.
  async acknowledge(session: unknown): Promise<void> {
    await this.rpc("project_deletion_acknowledge", { p_session: ProjectLifecycle.session(session) });
  }

  async cancel(session: unknown): Promise<void> {
    await this.rpc("project_deletion_cancel", { p_session: ProjectLifecycle.session(session) });
  }

  // Step 3: the name as it was typed. This deletes the project.
  async confirm(session: unknown, typed: unknown): Promise<DeletionView> {
    if (typeof typed !== "string") throw new Error(LIFECYCLE_MESSAGES.wrong_project_name!);
    const d = deletionView(await this.rpc("project_deletion_confirm", { p_session: ProjectLifecycle.session(session), p_name: typed }));
    if (!d) throw new Error("The server did not answer as expected. Look at your projects again.");
    this.put(d);
    this.wait = 0;
    this.schedule(0);
    return d;
  }

  async retry(id: unknown): Promise<void> {
    if (typeof id !== "string" || !UUID.test(id)) throw new Error(LIFECYCLE_MESSAGES.unknown_deletion!);
    const d = deletionView(await this.rpc("project_deletion_retry", { p_deletion: id }));
    if (d) this.put(d);
    this.o.changed();
    this.wait = 0;
    this.schedule(0);
  }

  // Which of these projects were deleted for good (a member who was away learns it here). An older server knows of none.
  async deletedOf(raw: unknown): Promise<string[]> {
    const ids = (Array.isArray(raw) ? raw : []).filter((x): x is string => typeof x === "string" && LOCAL_ID.test(x)).slice(0, 200);
    if (!ids.length) return [];
    try {
      const r = await this.o.rpc<unknown>("deleted_projects", { p_projects: ids });
      return Array.isArray(r) ? r.filter((x): x is string => typeof x === "string" && ids.includes(x)) : [];
    } catch {
      return [];
    }
  }

  private put(d: DeletionView): void {
    this.deletions = [d, ...this.deletions.filter((x) => x.id !== d.id)];
  }

  // Follows the deletions until they are finished: at once, then more and more seldom (a worker that is off may stay off for days).
  schedule(ms: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.clean().catch((e: unknown) => this.o.onError?.(e)).finally(() => {
        if (!this.timer && this.deletions.some((d) => d.state !== "deleted")) this.schedule((this.wait = Math.min(this.wait ? this.wait * 2 : 5_000, 5 * 60_000)));
      });
    }, ms);
    this.timer.unref?.();
  }

  // Reads how far the deletions have come and deletes the stored files that are left. Safe to run again after any interruption: the server says what is left.
  clean(): Promise<void> {
    return (this.running ??= this.cleanNow().finally(() => { this.running = null; }));
  }

  private async cleanNow(): Promise<void> {
    const round = this.round;
    const before = JSON.stringify(this.deletions);
    const rows = await this.o.rpc<unknown>("project_deletions", {});
    const list = (Array.isArray(rows) ? rows : []).map(deletionView).filter((d): d is DeletionView => d !== null);
    if (round !== this.round) return;
    this.deletions = list;
    for (const d of list) {
      if (d.state === "deleted" || !d.filesLeft) continue;
      try {
        for (let i = 0; i < 1_000 && round === this.round; i++) {
          const r = obj(await this.o.rpc("project_deletion_files", { p_deletion: d.id }));
          const now = deletionView(r.deletion);
          if (now) this.put(now);
          const files = (Array.isArray(r.files) ? r.files : []).map(obj).filter((f): f is { bucket: string; name: string } => typeof f.bucket === "string" && BUCKETS.includes(f.bucket) && typeof f.name === "string" && f.name.split("/").includes(d.project));
          if (!files.length) break;
          let gone = 0;
          for (const bucket of BUCKETS) {
            const names = files.filter((f) => f.bucket === bucket).map((f) => f.name);
            if (names.length) gone += (await this.o.removeObjects(bucket, names)).length;
          }
          // Storage removed nothing: asking again now would only repeat itself.
          if (!gone) break;
        }
      } catch (e) {
        // One project's files that could not go do not hold up another's.
        this.o.onError?.(e);
      }
    }
    if (round === this.round && JSON.stringify(this.deletions) !== before) this.o.changed();
  }

  forget(): void {
    this.round++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.deletions = [];
    this.wait = 0;
  }

  // ---- Ownership ------------------------------------------------------------------------------

  async offer(teamId: string, userId: string): Promise<void> {
    await this.rpc("offer_team_ownership", { p_team_id: teamId, p_new_owner: userId });
  }
  async cancelOffer(teamId: string): Promise<void> {
    await this.rpc("cancel_team_ownership_offer", { p_team_id: teamId });
  }
  async answerOffer(teamId: string, accept: boolean): Promise<void> {
    await this.rpc("respond_team_ownership", { p_team_id: teamId, p_accept: accept });
  }
}

export function ownershipOffers(rows: unknown): OwnershipOffer[] {
  return (Array.isArray(rows) ? rows : []).map(obj).filter((r) => typeof r.team_id === "string" && (r.direction === "incoming" || r.direction === "outgoing"))
    .map((r) => ({ teamId: String(r.team_id), teamName: String(r.team_name ?? ""), direction: r.direction as OwnershipOffer["direction"], userId: String(r.user_id ?? ""), username: String(r.username ?? ""), expiresAt: String(r.expires_at ?? "") }));
}
