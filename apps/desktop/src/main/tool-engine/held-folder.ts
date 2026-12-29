import fs from "node:fs";
import path from "node:path";
import { gitSnapshot, restoreGit, type GitSnapshot } from "./git-folder";
import { protectedSnapshot, restoreProtected, type ProtectedSnapshot } from "./guard";
import { Copies, type PutBack } from "./put-back";

// A project folder while commands run in it: the person's tool settings (guard.ts, TOOL_CONFIG) and the hooks and
// settings in .git (git-folder.ts) are put back after each command.
//
// Several commands may run in one folder at the same time (agents work side by side). They share what the folder held
// before the first of them: one that took its own snapshot later could hold what another command had just written, and
// put it back after it was removed. The shared snapshot goes when the last command ends.

interface Held { root: string; tools: ProtectedSnapshot | null; git: GitSnapshot | null; commands: number }
const held = new Map<string, Held>();

const attempt = <T>(get: () => T): T | null => { try { return get(); } catch { return null; } };

// `tools` and `git`: what was put back, in words for the agent. `putBack`: the same for the person, with the copies.
export interface Restored { tools: string[]; git: string[]; putBack: PutBack | null }

// Call before a command starts; the answer is called once, when it has ended.
export function holdFolder(folder: string): () => Restored {
  const root = attempt(() => fs.realpathSync.native(folder)) ?? path.resolve(folder);
  let h = held.get(root);
  if (!h) {
    h = { root, tools: attempt(() => protectedSnapshot(root)), git: attempt(() => gitSnapshot(root, [...held.values()].flatMap((o) => (o.git ? [{ root: o.root, git: o.git }] : [])))), commands: 0 };
    held.set(root, h);
  }
  const mine = h;
  mine.commands++;
  let ended = false;
  return () => {
    if (ended) return { tools: [], git: [], putBack: null };
    ended = true;
    const copies = new Copies(root);
    const lost = ["(some could not be put back)"];
    let tools: string[] = [];
    let git: string[] = [];
    try { if (mine.tools) tools = restoreProtected(root, mine.tools, (rel) => copies.keep(rel)); } catch { tools = lost; }
    try { if (mine.git) git = restoreGit(root, mine.git, (rel) => copies.keep(rel)); } catch { git = lost; }
    if (--mine.commands === 0) held.delete(root);
    const what = [...tools, ...git];
    return { tools, git, putBack: what.length ? { what, kept: copies.folder, missed: copies.missed } : null };
  };
}
