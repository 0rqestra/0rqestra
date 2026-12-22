import { touches, type AreaRecord } from "../teams/areas";
import { normalizeRepoPath } from "../teams/reservations";
import type { SharedTask } from "../teams/shared-tasks";

// Before a Share: which of the person's own tasks touch the area and are not verified yet. A task touches an area by its paths overlapping the area's
// folders (touches() in areas.ts), never by the task's `areas` field, which holds capability and playbook labels. This only informs: the person can always
// share anyway, and nothing here blocks or writes. It sees tasks claimed through the team's shared task list; a run that started without coordination
// (offline) is not in that list and does not show.
//
// "Verified" means the task reached "done" in the run, which happens when a reviewer approved its work, or when it needed no review and the app's delivery
// check passed (files delivered, none empty, JSON and JavaScript files parse), or when it answered without changing files. The shared list reports that as
// verification "passed". It is weaker than "a person looked at it", and the words in the window say so.

export type GateState = "working" | "failed" | "blocked" | "not_checked";
export interface GateTask { key: string; title: string; state: GateState }
export interface ShareGate {
  // The person's tasks in this area that are not verified, newest first.
  unverified: GateTask[];
  // What the announcement carries: the keys of the tasks in this area (at most 5, the unverified first) and whether every one of them is verified.
  keys: string[];
  verified: boolean;
}

const MAX_KEYS = 5;
const TITLE_MAX = 80;

export const emptyGate: ShareGate = { unverified: [], keys: [], verified: false };

function stateOf(t: SharedTask): GateState | null {
  if (t.status === "done" && t.verification === "passed") return null;
  if (t.verification === "failed") return "failed";
  if (t.verification === "blocked") return "blocked";
  if (t.status === "claimed") return "working";
  return "not_checked";
}

export function shareGate(area: Pick<AreaRecord, "key" | "folders">, tasks: SharedTask[] | undefined): ShareGate {
  const mine = (tasks ?? [])
    .filter((t) => t.mine && (t.status === "claimed" || t.status === "done" || t.status === "expired") && t.paths.some((p) => touches(area as AreaRecord, { paths: [normalizeRepoPath(p) ?? p.replace(/\\/g, "/")], labels: [] })))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (!mine.length) return emptyGate;
  const unverified: GateTask[] = [];
  const verifiedKeys: string[] = [];
  for (const t of mine) {
    const state = stateOf(t);
    if (state) unverified.push({ key: t.key, title: t.title.slice(0, TITLE_MAX), state });
    else verifiedKeys.push(t.key);
  }
  return { unverified, keys: [...unverified.map((t) => t.key), ...verifiedKeys].slice(0, MAX_KEYS), verified: unverified.length === 0 };
}
