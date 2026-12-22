// The apply step as the window uses it: preview first (nothing is written), then apply by id with the person's choices. The window can only apply a preview
// this service made, once, within ten minutes; only paths in that preview and the three known choices count. Nothing here is reachable by an agent.

import crypto from "node:crypto";
import { applyIncoming, previewIncoming, type AppliedState, type ApplyResult, type Choice, type PreviewFile } from "./apply-incoming";
import type { IncomingSet } from "./transport";

const EXPIRES_MS = 10 * 60_000;
const KEEP = 10;
const CHOICES = new Set<Choice>(["theirs", "mine", "both"]);

interface Entry { folder: string; set: IncomingSet; files: PreviewFile[]; applied: AppliedState; backupDir: string; at: number }

export class ApplyService {
  private readonly previews = new Map<string, Entry>();

  constructor(private readonly now: () => number = Date.now) {}

  async prepare(o: { folder: string; set: IncomingSet; applied: AppliedState; backupDir: string }): Promise<{ id: string; files: PreviewFile[] }> {
    const files = await previewIncoming(o.folder, o.set, o.applied);
    const id = crypto.randomUUID();
    this.previews.set(id, { ...o, files, at: this.now() });
    for (const [key, p] of [...this.previews]) if (this.now() - p.at > EXPIRES_MS || this.previews.size > KEEP) this.previews.delete(key);
    return { id, files };
  }

  async apply(id: unknown, rawChoices: unknown): Promise<ApplyResult> {
    const entry = typeof id === "string" ? this.previews.get(id) : undefined;
    if (!entry || this.now() - entry.at > EXPIRES_MS) throw new Error("Look at the changes again before bringing them into your folder.");
    this.previews.delete(id as string);
    const known = new Set(entry.files.map((f) => f.path));
    const choices: Record<string, Choice> = {};
    for (const [path, choice] of Object.entries((rawChoices ?? {}) as Record<string, unknown>)) if (known.has(path) && CHOICES.has(choice as Choice)) choices[path] = choice as Choice;
    return applyIncoming({ folder: entry.folder, set: entry.set, preview: entry.files, choices, applied: entry.applied, backupDir: entry.backupDir, now: this.now });
  }
}
