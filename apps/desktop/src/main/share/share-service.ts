// The Share action: a plan is made first and shown, then sent by id. The window never sends a plan of its own: only one this service made,
// so what is sent is exactly what the person saw. Plans are kept in memory and expire.
// After the files are confirmed, the team is told (the announcement). It goes only for what really arrived, never before, and a problem with it never
// undoes or hides the share: the person is told the files were shared and the announcement was not.

import crypto from "node:crypto";
import { areaText } from "../teams/areas";
import { normalizeRepoPath } from "../teams/reservations";
import { SHARE_LIMITS, type ShareOutcome, type SharePlan, type ShareTransport } from "./transport";

const KEEP = 20;
const EXPIRES_MS = 10 * 60_000;

export interface Announcement {
  areaKey: string;
  note: string;
  files: string[];
  removed: number;
  held: number;
  // Files that arrived but are not named in the list: a path longer than 300 characters or with characters a repository path does not allow (a space, for example).
  unnamed: number;
  transport: ShareTransport["kind"];
  ref?: string;
  commit?: string;
  // Filled by the safety nets later; until then false and none.
  verified: boolean;
  taskKeys: string[];
}
export type Announce = (a: Announcement) => Promise<void>;

interface Entry { plan: SharePlan; transport: ShareTransport; areaKey: string; announce: Announce; at: number }

export class ShareService {
  private readonly plans = new Map<string, Entry>();

  constructor(private readonly now: () => number = Date.now) {}

  // The transport says whether Share is available; the plan lists what would be shared, copies nothing.
  prepare(transport: ShareTransport, paths: string[], to: { areaKey: string; announce: Announce }): { id: string; plan: SharePlan; receives: ShareTransport["receives"] } {
    const available = transport.available();
    if (!available.ok) throw new Error(available.reason);
    const plan = transport.plan(paths);
    const id = crypto.randomUUID();
    this.plans.set(id, { plan, transport, areaKey: to.areaKey, announce: to.announce, at: this.now() });
    for (const [key, p] of [...this.plans]) if (this.now() - p.at > EXPIRES_MS || this.plans.size > KEEP) this.plans.delete(key);
    return { id, plan, receives: transport.receives };
  }

  // note: optional, at most 200 characters, cleaned and checked before anything is copied (a note that looks like a key stops the Share).
  async send(id: unknown, rawNote: unknown = ""): Promise<ShareOutcome> {
    const entry = typeof id === "string" ? this.plans.get(id) : undefined;
    if (!entry || this.now() - entry.at > EXPIRES_MS) throw new Error("Review what will be shared again before sharing.");
    const note = areaText(typeof rawNote === "string" ? rawNote : "", 200);
    this.plans.delete(id as string);
    const outcome = await entry.transport.send(entry.plan);
    if (outcome.failed || (!outcome.sent.length && !outcome.removed.length)) return outcome;
    // Only relative repository paths are ever named: a path that is absolute, local, too long or not a plain repository path is left out of the list and counted as "unnamed".
    const named = outcome.sent.filter((p) => p.length <= SHARE_LIMITS.maxPath && normalizeRepoPath(p) === p).slice(0, SHARE_LIMITS.maxFiles);
    try {
      await entry.announce({
        areaKey: entry.areaKey, note, files: named, removed: outcome.removed.length, held: outcome.withheld.length + outcome.tooLarge.length, unnamed: outcome.sent.length - named.length,
        transport: entry.transport.kind, ...(outcome.ref ? { ref: outcome.ref } : {}), ...(outcome.commit ? { commit: outcome.commit } : {}), verified: false, taskKeys: [],
      });
      return { ...outcome, announced: true };
    } catch (error) {
      const m = String((error as Error).message ?? error);
      const missing = /could not find the function|record_area_share|404|PGRST202/i.test(m);
      return { ...outcome, announced: false, announceProblem: missing ? "Shared, but the announcement is unavailable: your team's database does not have it yet." : `Shared, but the team could not be told (${m.slice(0, 120)}).` };
    }
  }
}
