import fs from "node:fs";
import { fileVersion, inside } from "./workspace";

// What each task's answers are based on, so a file that changed while an agent worked is merged or asked about, never
// written over (runner.ts). Per task and file: what its agent was last shown, and what its current proposal was built on.
// The content is kept for the merge (up to a limit per task); the version always.

export interface Base { version: string | null; content?: string | undefined } // version null: there was no file

const MAX_KEPT_CHARS = 4_000_000;

export function baseOf(workspace: string, path: string): Base {
  try {
    const bytes = fs.readFileSync(inside(workspace, path));
    return { version: fileVersion(bytes), content: bytes.toString("utf8") };
  } catch {
    return { version: null };
  }
}

export const textBase = (content: string): Base => ({ version: fileVersion(Buffer.from(content, "utf8")), content });

export class FileBases {
  private readonly seen = new Map<string, Map<string, Base>>();
  private readonly proposed = new Map<string, Map<string, Base>>();

  constructor(private readonly workspace: string) {}

  private of(map: Map<string, Map<string, Base>>, task: string): Map<string, Base> {
    let own = map.get(task);
    if (!own) map.set(task, (own = new Map()));
    return own;
  }

  // The agent is shown these files as they are now. `versions` gives the exact version of files read at one
  // (by lower-case path).
  show(task: string, paths: string[], versions = new Map<string, string>()): void {
    const own = this.of(this.seen, task);
    let kept = 0;
    for (const path of paths) {
      const now = baseOf(this.workspace, path);
      const version = versions.get(path.toLowerCase()) ?? now.version;
      kept += now.content?.length ?? 0;
      own.set(path.toLowerCase(), { version, content: version === now.version && kept <= MAX_KEPT_CHARS ? now.content : undefined });
    }
  }

  shown(task: string, path: string): Base | undefined {
    return this.seen.get(task)?.get(path.toLowerCase());
  }

  built(task: string, path: string): Base | undefined {
    return this.proposed.get(task)?.get(path.toLowerCase());
  }

  setBuilt(task: string, path: string, base: Base | undefined): void {
    if (base) this.of(this.proposed, task).set(path.toLowerCase(), base);
    else this.proposed.get(task)?.delete(path.toLowerCase());
  }

  // The task wrote these files: what it saw and built on is what it wrote.
  wrote(task: string, files: { path: string; content: string }[]): void {
    for (const f of files) {
      const base = textBase(f.content);
      this.of(this.seen, task).set(f.path.toLowerCase(), base);
      this.of(this.proposed, task).set(f.path.toLowerCase(), base);
    }
  }

  forget(task: string): void {
    this.seen.delete(task);
    this.proposed.delete(task);
  }
}
