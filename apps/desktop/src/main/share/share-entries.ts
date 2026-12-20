// The "what changed" list: one entry per Share, as the database holds it (public.area_shares). Metadata only: who, when, which area, the note, the names of the
// files that arrived, and how many were removed or held back. Never file contents, never a local path.

import { normalizeRepoPath } from "../teams/reservations";

export interface ShareEntry {
  id: string;
  areaKey: string;
  userId: string | null;
  name: string;
  note: string;
  files: string[];
  removed: number;
  held: number;
  unnamed: number;
  transport: "cloud" | "github";
  ref: string | null;
  commit: string | null;
  verified: boolean;
  taskKeys: string[];
  at: string;
}

const strings = (v: unknown, max: number): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, max) : []);

export function parseShare(raw: unknown): ShareEntry | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (typeof r.id !== "string" || typeof r.area_key !== "string") return null;
  return {
    id: r.id, areaKey: r.area_key, userId: typeof r.user_id === "string" ? r.user_id : null, name: String(r.user_name ?? "").slice(0, 80) || "A teammate",
    note: String(r.note ?? "").slice(0, 200), files: strings(r.files, 50).filter((f) => f.length <= 300 && normalizeRepoPath(f) === f), removed: Number(r.removed_count ?? 0) || 0, held: Number(r.held_count ?? 0) || 0, unnamed: Number(r.unnamed_count ?? 0) || 0,
    transport: r.transport === "github" ? "github" : "cloud", ref: typeof r.ref === "string" ? r.ref : null, commit: typeof r.commit === "string" ? r.commit : null,
    verified: r.verified === true, taskKeys: strings(r.task_keys, 5), at: String(r.created_at ?? ""),
  };
}

// The newest first, for one area (or for the whole project when no key is given).
export const entriesFor = (shares: ShareEntry[] | undefined, areaKey?: string): ShareEntry[] =>
  [...(shares ?? [])].filter((s) => !areaKey || s.areaKey === areaKey).sort((a, b) => b.at.localeCompare(a.at));
