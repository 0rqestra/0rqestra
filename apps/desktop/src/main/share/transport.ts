// Share per area (docs/superpowers/specs/2026-12-20-share-cloud-design.md, section 6, with the changes from the GitHub design):
// the one small interface the Share button talks to. A transport moves an area's changed files; the button and the announcement
// do not know which one it is. Cloud is the only transport so far; a GitHub transport plugs in later without changing them.
// Nothing here runs a command, calls a model or touches git.

import type { LiveWithheld } from "../live/live-filter";

// maxPath: the longest file path an announcement names (the same 300 as repository paths everywhere: reservations.ts, private.is_repo_path), so one long path cannot make an entry large. A file whose path is longer, or is not a plain relative project path, is still shared; the announcement only counts it.
export const SHARE_LIMITS = { maxFiles: 50, maxBytes: 100 * 1024 * 1024, maxFile: 25 * 1024 * 1024, maxPath: 300 } as const;

export interface SharePlan {
  // The area's folders this plan looked at.
  paths: string[];
  toSend: { path: string; size: number }[];
  toRemove: string[];
  unchanged: number;
  // Held back for good: keys, .env files, secret-looking names or contents. Never shared.
  withheld: { path: string; why: LiveWithheld }[];
  // Over the size limit: never shared (see "known problem: big assets").
  tooLarge: { path: string; size: number }[];
  // Changed by someone else in the live copy: left alone, never overwritten.
  clashes: string[];
  bytes: number;
  // Set when the whole Share is refused before anything is copied (too many files, too big, storage full).
  blocked: string | null;
  // Said before the click, nothing is refused (GitHub: a file over 5 MB stays in the repository's history).
  warnings?: string[];
}

export interface ShareOutcome {
  sent: string[];
  removed: string[];
  // Removed in this folder, but not for the others: many at once wait for the person's confirmation in the workspace panel.
  waitingRemovals?: number;
  unchanged: number;
  withheld: { path: string; why: LiveWithheld }[];
  tooLarge: { path: string; size: number }[];
  // Cloud words: a file someone else changed in the live copy, or a conflict the sync engine found.
  clashes: string[];
  // Copied to the live copy but not confirmed as uploaded yet (it uploads by itself when the connection is back).
  pending: boolean;
  failed?: { kind: "rejected" | "auth" | "offline" | "no_repo" | "blocked"; message: string };
  // Used by transports that publish somewhere a teammate fetches from.
  ref?: string;
  commit?: string;
  // The announcement to the team (area_shares): true when it was recorded; otherwise why not (the files were shared all the same).
  announced?: boolean;
  announceProblem?: string;
}

// What a share contains, for the shared apply step ("Bring into my folder"): built later; only the shape is fixed here.
export interface IncomingSet {
  source: "live-copy" | "share-branch" | "agent-run";
  files: { path: string; theirs: () => Promise<Buffer>; base: string | null }[];
  // Files the source had but did not list (a cap on how many are listed at once): the apply step says so instead of dropping them silently.
  omitted?: number;
}

export interface ShareTransport {
  readonly kind: "cloud" | "github";
  // Cloud: files arrive by themselves. GitHub: only when someone presses Share ("arrives when shared").
  readonly receives: "auto" | "manual";
  available(): { ok: true } | { ok: false; reason: string };
  // Cloud plans from the folder alone; GitHub also asks git what the share branch already holds, so a plan may be async.
  plan(paths: string[]): SharePlan | Promise<SharePlan>;
  send(plan: SharePlan): Promise<ShareOutcome>;
  // The files a person can bring into their own folder: Cloud reads the live copy for the area's paths; GitHub fetches the share's ref.
  incoming?(share: { paths?: string[]; ref?: string; commit?: string }): Promise<IncomingSet>;
}
