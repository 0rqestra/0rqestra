import { memoryRef } from "../team/orchestration-context";
import { readableFile } from "../pdf/pdf-text";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { unifiedDiff } from "../team/diff";
import { fileVersion, inside, readFiles } from "../team/workspace";
import { AccessStore, NO_ACCESS, type AgentAccess, type FolderGrant } from "./access-store";
import { AccessDenied, liveRoot, relativeParts, resolveForRead, writeInside } from "./paths";
import { NO_REVIEW_NEEDED } from "../team/review";
import { refusedPath, secretsInContent } from "../github/broker";
import { RunBackups, type UndoneFiles } from "./run-backups";
import { deliverable, missingFiles, namesIn, notAccepted, type MissingFile, type Origin } from "./completeness";
import { ChangeLedger, type ChangeEntry, type TaskOutcome, type RunRecord } from "./change-ledger";
import { gitRunner } from "../teams/git-checkout";
import { isBinary, libraryHas, libraryHidden, listLibrary, pictureAttachment, pictureNote, readLibraryFile } from "../workspace/library-files";
import type { Attachment } from "../attachments";
import { isSecretFile } from "../workspace/secret-files";
import { skipDir } from "../workspace/sync-policy";
import { folderOutline, SKIP } from "./folder-info";
import { gitCommit, gitPush, gitState, gitUpdate, insideGitFolder, type GitRunner, type GitState, type PullResult } from "./git";
import type { Sandbox, SandboxPolicy } from "../tool-engine/isolation";
import { sandboxedRunner } from "../tool-engine/permissions";

// The boundary where agents touch this computer. Agents never get the folders themselves: they ask
// (a need in their answer), and this service checks the agent's permission in the project and the
// real path on disk at that moment, then reads, lists or runs an approved command. Files an agent
// delivers land in the app's project workspace as before; they reach a granted folder only through
// apply, with the author's write permission checked again then: after the user saw the diff, or, in the
// project's main folder, by itself when a finished run's files passed every check in deliverToFolder.

// A refused request. person: only the person can change it (the agent may not read a folder they granted to the project),
// so asking again or planning again cannot help. Never set for a wrong path or a secret file.
export interface Refused { ok: false; message: string; person?: true }

export interface ComputerGate {
  // What the agent may use, for its prompt; null when it has no access in this project.
  describe(agentKey: string | undefined): string | null;
  // A ref may end in #L<from>-<to> for numbered lines only (a bounded excerpt).
  read(agentKey: string | undefined, agentName: string, ref: string): { ok: true; label: string; content: string; picture?: Attachment } | Refused;
  // Searches file names and lines in the folders the agent may read (read-only, same limits and exclusions).
  search(agentKey: string | undefined, agentName: string, query: string): { ok: true; label: string; content: string } | Refused;
  // The folders the agent may read, for the code graph and for refs ("<id>/<path>").
  folders(agentKey: string | undefined): { id: string; path: string }[];
  checks?(agentKey: string | undefined): { id: string; label: string }[];
  check(agentKey: string | undefined, agentName: string, commandId: string): Promise<{ ok: true; label: string; content: string } | { ok: false; message: string }>;
  // Files a task delivered to the workspace, which the user may later apply to a granted folder.
  delivered(taskId: string, agentKey: string | undefined, agentName: string, paths: string[]): void;
}

export interface WorkspaceGrant { folderId: string; agentKey: string | undefined }

export function matchingLines(text: string, needle: string, limit = 3): { line: number; text: string }[] {
  const matches: { line: number; text: string }[] = [];
  if (text.includes("\0")) return matches;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length && matches.length < limit; i++) {
    if (lines[i]!.toLowerCase().includes(needle)) matches.push({ line: i + 1, text: lines[i]!.trim().slice(0, 160) });
  }
  return matches;
}

export interface AccessEvent { projectId: string; at: string; agent: string; action: "read" | "list" | "check" | "apply" | "commit" | "push"; target: string; allowed: boolean; detail: string }

interface PendingFile { path: string; agentKey: string | undefined; agentName: string; taskId: string; runId: string }
interface PreviewItem { hash: string | null; content: string; pending: PendingFile; delivered: string | null }
// runId is set for one run's review; null for the project-wide list in Computer access.
interface Preview { id: string; projectId: string; runId: string | null; folderId: string | null; branch: string | null; at: number; items: Map<string, PreviewItem> }

export interface AccessOptions {
  // Where each project's change ledger is kept; memory only when absent (tests).
  ledgerDir?: string;
  // Teams: this computer's linked checkout of a project, if any.
  checkoutFor?: (projectId: string) => string | null;
  // The project's primary folder (workspace/resolver.ts), when it is one on this computer: where changes land first.
  primaryFor?: (projectId: string) => string | null;
  // Where files the app replaces are kept (run-backups.ts). Without it nothing is added to the person's own folder unasked.
  backupDir?: string;
  // The current Git branch of a folder (null when it is not a checkout or HEAD is detached).
  branchOf?: (folder: string) => Promise<string | null>;
  // A run's waiting changes changed (delivered, applied, undone), so the window can refresh.
  onChanges?: (projectId: string) => void;
  // Runs git for the user's Commit and Push buttons (null: not available here).
  git?: GitRunner | null;
  // The computer's command sandbox, and whether one is required (the customer app). Approved checks run in it: the
  // folder holds files agents wrote, and a check such as `npm test` runs them.
  sandbox?: () => { sandbox: Sandbox | null; policy: SandboxPolicy };
}

const READ_CHARS = 40_000;
const LIST_MAX = 200;
// A line-range read (#L10-60) and a search: bounded, so a discovery agent reads only what it needs.
const RANGE_LINES = 200;
const RANGE_CHARS = 12_000;
const SEARCH_HITS = 40;
const SEARCH_FILES = 5_000;
const OUTPUT_CHARS = 20_000;
const CHECK_TIMEOUT_MS = 10 * 60_000;
// Credentials stay out of commands agents start: variables that look like keys or tokens are dropped.
const SECRET_ENV = /(key|token|secret|password|passwd|credential|auth|cookie|session)/i;

const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
// The sha256 of a file in a folder, or null when there is none there (or it cannot be read from inside it).
const READ_ONLY = "Your folder is read only. Turn on Change in Computer access.";
const NOT_SAVED = "It has not been saved to your folder yet.";
// A file of a finished run that is not in the user's folder.
export interface HeldFile { path: string; why: string; needsTeam: boolean }
// files and folder: what the run saved, and where (for committing exactly that).
export interface RunChanges { pending: number; current: number; applied?: number; files?: string[]; folder?: string; saved?: string; held?: HeldFile[]; project?: true }
const fileHash = (root: string, rel: string): string | null => {
  try {
    return sha(fs.readFileSync(resolveForRead(root, rel), "utf8"));
  } catch {
    return null;
  }
};

function workspaceFileStamp(st: fs.BigIntStats): string {
  if (!st.isFile() || st.ino === 0n || st.nlink !== 1n) throw new AccessDenied("Unavailable workspace file.");
  return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(":");
}

export interface LibraryView {
  folderId: string;
  path: string;
  // Whether every agent at work may read the folder now.
  open(): boolean;
  // The names of the files every agent at work may read.
  sharedFiles(max: number): string[];
  // A file that is there but no agent is given, because the folder is not shared with every agent.
  unshared(rel: string): boolean;
  // A plain path as a computer reference, when the agent may read that file there.
  ref(agentKey: string | undefined, rel: string): string | null;
  // A file's text (or its picture) for a handoff or an edit base: only what every agent may read, recorded like a read.
  file(agentName: string, rel: string, maxChars: number): { content: string; picture?: Attachment } | null;
}

export class AccessService {
  private readonly previews = new Map<string, Preview>();
  private delivering: Promise<unknown> = Promise.resolve();
  private readonly saving = new Set<string>(); // runs whose files are being saved now
  private readonly working = new Set<string>(); // runs at work, also one that had finished and was taken up again
  private readonly log = new Map<string, AccessEvent[]>();
  private readonly ledger: ChangeLedger;
  private readonly git: GitRunner | null;
  private readonly backups: RunBackups | null;

  constructor(
    readonly store: AccessStore,
    private readonly workspaceFor: (projectId: string) => string,
    private readonly onEvent: (event: AccessEvent) => void = () => {},
    // Teams: a teammate's active reservation covering one of these paths, as a message; else null.
    private readonly reservedByOthers: (projectId: string, paths: string[]) => string | null = () => null,
    private readonly options: AccessOptions = {},
  ) {
    this.ledger = new ChangeLedger(options.ledgerDir ?? null);
    this.backups = options.backupDir ? new RunBackups(options.backupDir) : null;
    this.git = options.git ?? null;
  }

  private onChanges(projectId: string): void {
    try {
      this.options.onChanges?.(projectId);
    } catch {
      /* a listener never affects applying */
    }
  }

  // For the Manager and the Planner: the folders this project works on, with their files' names, so a
  // plan names real paths. Agents read the contents themselves, through their own access.
  overview(projectId: string): string | null {
    const folders = this.store.project(projectId).folders;
    const lines: string[] = [];
    const auto = this.autoFolder(projectId)?.id;
    for (const f of folders) {
      let root: string;
      try {
        root = liveRoot(f.path);
      } catch {
        continue;
      }
      lines.push(`Folder ${f.id}: ${f.path}${!f.write ? " (read only)" : f.id === auto ? " (files that pass review are put there automatically)" : " (the team's files are not put there)"}`, ...folderOutline(root).map((l) => `  ${l}`));
    }
    if (!lines.length) return null;
    return [
      "## The code this project works on (folders the user granted on this computer)",
      "This project improves existing code. Plan tasks against these real files and folders, by their paths inside the folder. The agents read the files themselves through their computer access; deliver changed or new files with the same paths" + (auto ? ". Files that pass review are put into the folder by themselves, so never tell the user they will see a change before it is there." : ". Nothing is saved into these folders by itself, so say so if the user expects changes there.") + " Keep each task small and focused on a few files.",
      ...lines,
    ].join("\n");
  }

  private record(e: Omit<AccessEvent, "at">): void {
    const event = { ...e, at: new Date().toISOString() };
    const list = this.log.get(e.projectId) ?? [];
    list.push(event);
    this.log.set(e.projectId, list.slice(-100));
    this.onEvent(event);
  }

  // What the Manager's chat (or a saved agent answering there) read from the Library: logged like other reads of a
  // folder the person granted. The app's own project files are not logged.
  libraryRead(projectId: string, agentName: string, dir: string, paths: string[]): void {
    const folder = this.store.project(projectId).folders.find((f) => f.path.toLowerCase() === dir.toLowerCase());
    if (!folder) return;
    for (const rel of paths) this.record({ projectId, agent: agentName, action: "read", target: path.join(folder.path, rel), allowed: true, detail: "from the Workspace Library" });
  }

  // The folders granted to a project (Teams reads the git repository from them).
  // Work directly: the project's first folder that allows changes and still exists, or null.
  directFolder(projectId: string): string | null {
    const f = this.store.project(projectId).folders.find((x) => x.write && fs.existsSync(x.path) && fs.statSync(x.path).isDirectory());
    return f ? f.path : null;
  }

  folderPaths(projectId: string): string[] {
    return this.store.project(projectId).folders.map((f) => f.path);
  }

  // A folder the person added, or a shared project's checkout that 0rqestra cloned or linked: granted with changes
  // allowed the first time. A folder the project already has stays as the person set it.
  grantFolder(projectId: string, chosen: string): FolderGrant {
    const real = fs.realpathSync.native(chosen).toLowerCase();
    const find = (folders: FolderGrant[]) => folders.find((f) => f.path.toLowerCase() === real);
    const had = find(this.store.project(projectId).folders);
    if (had) return had;
    const added = find(this.store.addFolder(projectId, chosen).folders);
    if (!added) throw new Error("The folder could not be added.");
    this.store.setFolderWrite(projectId, added.id, true);
    return { ...added, write: true };
  }

  recent(projectId: string): AccessEvent[] {
    return [...(this.log.get(projectId) ?? [])].reverse();
  }

  // App-owned project files are authorized by the run's approved task scope. Computer grants
  // authorize separate folders and are never consulted as a fallback for these references.
  private grantedWorkspace(projectId: string, workspace: string, grant: WorkspaceGrant): boolean {
    return this.store.agent(projectId, grant.agentKey, workspace).read &&
      this.store.project(projectId).folders.some((f) => f.id === grant.folderId && f.path === workspace);
  }

  // Secret files are left out for every agent; a folder read only because it is shared leaves out more (libraryHidden).
  private leftOut(projectId: string, workspace: string, grant: WorkspaceGrant | undefined, relative: string): boolean {
    if (isSecretFile(relative)) return true;
    return Boolean(grant) && this.store.sharedOnly(projectId, grant!.agentKey, workspace) && libraryHidden(relative);
  }

  grantedWorkspaceFiles(projectId: string, workspace: string, grant: WorkspaceGrant, max: number): string[] {
    if (!this.grantedWorkspace(projectId, workspace, grant)) return [];
    try {
      return Array.from(this.searchableFiles(liveRoot(workspace), max), (item) => item.relative)
        .filter((relative) => !this.leftOut(projectId, workspace, grant, relative));
    } catch {
      return [];
    }
  }

  inspectWorkspaceFile(projectId: string, workspace: string, relative: string, grant?: WorkspaceGrant): { file: string; stamp: string; size: number } {
    if (!(grant ? this.grantedWorkspace(projectId, workspace, grant) : this.workspaceFor(projectId) === workspace) || !relativeParts(relative)?.length) throw new AccessDenied("Unavailable workspace file.");
    const root = liveRoot(workspace);
    const file = inside(root, relative);
    const real = resolveForRead(root, relative);
    if (real !== file || this.leftOut(projectId, workspace, grant, relative)) throw new AccessDenied("Unavailable workspace file.");
    const st = fs.lstatSync(file, { bigint: true });
    return { file, stamp: workspaceFileStamp(st), size: Number(st.size) };
  }

  // inspectWorkspaceFile for many files at once (the resource index lists a whole project on every search). Access and
  // the live folder are checked once for the batch; each file still gets the same path, link and plain-file checks.
  // A file that is missing or refused is left out, as inspectWorkspaceFile would refuse it.
  inspectWorkspaceFiles(projectId: string, workspace: string, relatives: Iterable<string>, grant?: WorkspaceGrant): Map<string, string> {
    const stamps = new Map<string, string>();
    if (!(grant ? this.grantedWorkspace(projectId, workspace, grant) : this.workspaceFor(projectId) === workspace)) return stamps;
    let root: string;
    try { root = liveRoot(workspace); } catch { return stamps; }
    for (const relative of relatives) {
      try {
        if (!relativeParts(relative)?.length || this.leftOut(projectId, workspace, grant, relative)) continue;
        const file = inside(root, relative);
        if (fs.realpathSync.native(file) !== file) continue;
        stamps.set(relative, workspaceFileStamp(fs.lstatSync(file, { bigint: true })));
      } catch {
        // Missing and denied files look the same.
      }
    }
    return stamps;
  }

  readWorkspaceFile(projectId: string, workspace: string, relative: string, stamp: string, maxChars: number, version?: string, lines?: readonly [number, number], grant?: WorkspaceGrant): { content: string; version: string } {
    const current = this.inspectWorkspaceFile(projectId, workspace, relative, grant);
    if (current.stamp !== stamp) throw new AccessDenied("Workspace file changed.");
    const limit = /\.pdf$/i.test(relative) ? 80_000_000 : 2_000_000;
    if (current.size > limit) throw new AccessDenied("Workspace file is too large.");
    const fd = fs.openSync(current.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    try {
      const verify = () => {
        if (workspaceFileStamp(fs.fstatSync(fd, { bigint: true })) !== stamp ||
            this.inspectWorkspaceFile(projectId, workspace, relative, grant).stamp !== stamp) {
          throw new AccessDenied("Workspace file changed.");
        }
      };
      verify();
      const bytes = Buffer.alloc(current.size);
      let offset = 0;
      while (offset < bytes.length) {
        const length = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
        if (!length) throw new AccessDenied("Workspace file changed.");
        offset += length;
      }
      verify();
      const digest = fileVersion(bytes);
      if (version !== undefined && version !== digest) throw new AccessDenied("Workspace file changed.");
      let content = readableFile(bytes, relative);
      if (lines) {
        const [from, to] = lines;
        const source = content.split(/\r?\n/);
        if (from > source.length) throw new AccessDenied("Unavailable workspace line range.");
        content = source.slice(from - 1, Math.min(to, from + RANGE_LINES - 1))
          .map((line, index) => `${from + index}: ${line}`).join("\n");
        maxChars = Math.min(maxChars, RANGE_CHARS);
      }
      return { content: content.length > maxChars ? `${content.slice(0, maxChars)}\n[... cut to fit ...]` : content, version: digest };
    } finally {
      fs.closeSync(fd);
    }
  }

  // Whether the Manager's chat may read the Library in this folder: the app's own project folder, or a granted folder
  // shared with every agent (with a chosen agent: one that agent may read).
  managerMayRead(projectId: string, dir: string, agentKey?: string): boolean {
    const folder = this.store.project(projectId).folders.find((f) => f.path.toLowerCase() === dir.toLowerCase());
    if (!folder) return path.resolve(dir) === path.resolve(this.workspaceFor(projectId));
    return agentKey ? this.store.agent(projectId, agentKey, folder.path).read : this.store.openToAll(projectId, folder.path);
  }

  // The project's Workspace Library when it is a folder granted on this computer (team runs work in the app's own
  // folder, so they reach it through this): the files every agent may read, and a plain path as a reference.
  // `team`: the agents at work now. What one of them may not read is given to none of them this way.
  library(projectId: string, dir: string, team: () => (string | undefined)[] = () => []): LibraryView | null {
    const folder = this.store.project(projectId).folders.find((f) => f.path.toLowerCase() === dir.toLowerCase());
    if (!folder) return null;
    // Asked at every use: a tick taken away, or an agent that joins without one, counts at once.
    const open = () => {
      const byDefault = this.store.openToAll(projectId, folder.path);
      const keys = team();
      return keys.length ? keys.every((key) => (key ? this.store.agent(projectId, key, folder.path).read : byDefault)) : byDefault;
    };
    return {
      folderId: folder.id,
      path: folder.path,
      open,
      sharedFiles: (max) => open() ? listLibrary(folder.path, max).files.map((f) => f.path) : [],
      unshared: (rel) => !open() && libraryHas(folder.path, rel),
      ref: (agentKey, rel) => {
        const clean = relativeParts(rel)?.join("/");
        if (!clean || libraryHidden(clean) || !this.store.agent(projectId, agentKey, folder.path).read) return null;
        try {
          return fs.statSync(resolveForRead(folder.path, clean)).isFile() ? `${folder.id}/${clean}` : null;
        } catch {
          return null;
        }
      },
      file: (agentName, rel, maxChars) => {
        const clean = relativeParts(rel)?.join("/");
        if (!clean || !open()) return null;
        const read = readLibraryFile(folder.path, clean, maxChars);
        if (read.kind === "refused") return null;
        this.record({ projectId, agent: agentName, action: "read", target: path.join(folder.path, clean), allowed: true, detail: read.kind === "image" ? `picture, ${read.size} bytes` : `${read.content.length} characters` });
        if (read.kind === "text") return { content: read.content };
        const picture = pictureAttachment(read.file, path.basename(read.file));
        return picture ? { content: pictureNote(picture), picture } : null;
      },
    };
  }

  gateFor(projectId: string, runId = ""): ComputerGate {
    return {
      delivered: (taskId, agentKey, agentName, paths) => this.recordFiles(projectId, runId, taskId, agentKey, agentName, paths),
      describe: (agentKey) => this.describe(projectId, agentKey),
      read: (agentKey, agentName, ref) => this.read(projectId, agentKey, agentName, ref),
      search: (agentKey, agentName, query) => this.search(projectId, agentKey, agentName, query),
      folders: (agentKey) => this.readableFolders(projectId, agentKey).map((f) => ({ id: f.id, path: f.path })),
      checks: (agentKey) => this.store.project(projectId).commands
        .filter((c) => this.inFolder(projectId, agentKey, c.folderId).commands)
        .map(({ id, label }) => ({ id, label })),
      check: (agentKey, agentName, commandId) => this.check(projectId, agentKey, agentName, commandId, runId),
    };
  }

  // Without a folder in the project there is nothing the person could let the agent read.
  private noReadAccess(projectId: string, refused: Refused): Refused {
    return this.store.project(projectId).folders.length ? { ...refused, person: true } : refused;
  }

  private readableFolders(projectId: string, agentKey: string | undefined) {
    return this.store.project(projectId).folders.filter((f) => this.store.agent(projectId, agentKey, f.path).read);
  }

  private inFolder(projectId: string, agentKey: string | undefined, folderId: string): AgentAccess {
    const folder = this.store.project(projectId).folders.find((f) => f.id === folderId);
    return folder ? this.store.agent(projectId, agentKey, folder.path) : NO_ACCESS;
  }

  describe(projectId: string, agentKey: string | undefined): string | null {
    const folders = this.readableFolders(projectId, agentKey);
    if (!folders.length) return null;
    const p = this.store.project(projectId);
    const lines = [
      "## Computer access (granted by the user on this computer)",
      "You may read these folders. To read a file or list a folder, ask with a need of kind \"computer\" whose ref is the folder id, a slash and the path inside it, for example:",
      `<orqestra-need>{"kind":"computer","ref":"${folders[0]!.id}/README.md","why":"to see how the project is set up"}</orqestra-need>`,
      "Use the folder id alone to list the folder. Only paths inside these folders are given; anything else is refused.",
      `Read only the lines you need by ending the ref with #L<from>-<to> (at most ${RANGE_LINES} lines, numbered), for example "${folders[0]!.id}/README.md#L1-40".`,
      "To find code, search file names and lines with a need of kind \"search\" whose ref is a word, a symbol or part of a file name; you get matching paths with line numbers. Several needs can go in one answer.",
      ...folders.map((f) => `- ${f.id}: ${f.path}${f.readAll ? " (the project's Workspace Library, shared with every agent: documents, designs and other files the person added)" : ""}`),
    ];
    if (folders.some((f) => this.store.agent(projectId, agentKey, f.path).write)) {
      const writable = folders.filter((f) => f.write && this.store.agent(projectId, agentKey, f.path).write);
      lines.push(writable.length
        ? `Your delivered files may be applied to ${writable.map((f) => f.id).join(", ")} after the user reviews a diff. Deliver them as usual; you never write those folders directly.`
        : "No folder accepts changes yet, so your files stay in the project workspace.");
    }
    if (p.commands.some((c) => this.inFolder(projectId, agentKey, c.folderId).commands)) {
      lines.push("You may run these checks the user approved. Ask with a need of kind \"check\" whose ref is the check id; you get its output and exit code:");
      lines.push("Request /tools with a file need to discover permitted checks.");
    }
    return lines.join("\n");
  }

  read(projectId: string, agentKey: string | undefined, agentName: string, ref: string): { ok: true; label: string; content: string; picture?: Attachment } | Refused {
    const deny = (message: string, action: "read" | "list" = "read") => {
      this.record({ projectId, agent: agentName, action, target: ref, allowed: false, detail: message });
      return { ok: false as const, message };
    };
    if (!this.store.agent(projectId, agentKey).read) return this.noReadAccess(projectId, deny(`${agentName} has no read access to folders on this computer in this project.`));
    // "<folder>/<path>#L<from>-<to>": only those lines, numbered, so findings can cite them.
    const range = /#L(\d{1,6})(?:-L?(\d{1,6}))?$/.exec(ref);
    const plain = range ? ref.slice(0, range.index) : ref;
    const slash = plain.replace(/\\/g, "/").indexOf("/");
    const folderId = slash < 0 ? plain : plain.slice(0, slash);
    const rel = slash < 0 ? "" : plain.slice(slash + 1);
    const folder = this.store.project(projectId).folders.find((f) => f.id === folderId);
    if (!folder) return deny(`"${folderId}" is not a granted folder.`);
    if (!this.store.agent(projectId, agentKey, folder.path).read) return { ...deny(`${agentName} has no read access to "${folderId}" in this project.`), person: true };
    try {
      const real = resolveForRead(folder.path, rel);
      const shared = this.store.sharedOnly(projectId, agentKey, folder.path);
      if (shared && [rel, path.relative(folder.path, real)].some((p) => p && libraryHidden(p))) {
        return deny(`Not given: the shared Library never includes ${rel} (secrets, git data, dependencies and caches are left out).`);
      }
      if ([rel, path.relative(folder.path, real)].some((p) => p && isSecretFile(p))) {
        return deny(`Not given: ${rel} may hold secrets, and no agent is given those. Do the work without it, and never ask the person for what is in it.`);
      }
      const st = fs.statSync(real);
      if (st.isDirectory()) {
        const visible = fs.readdirSync(real, { withFileTypes: true })
          .filter((e) => !isSecretFile(rel ? `${rel}/${e.name}` : e.name))
          .filter((e) => !shared || !(e.isDirectory() ? skipDir(e.name) : libraryHidden(rel ? `${rel}/${e.name}` : e.name)));
        const entries = visible.slice(0, LIST_MAX).map((e) => (e.isDirectory() ? `${e.name}/` : e.isSymbolicLink() ? `${e.name} (link, not followed)` : e.name));
        this.record({ projectId, agent: agentName, action: "list", target: path.join(folder.path, rel), allowed: true, detail: `${entries.length} entries` });
        return { ok: true, label: `the folder ${ref}`, content: `--- ${ref}/ ---\n${entries.join("\n")}` };
      }
      const picture = pictureAttachment(real, path.basename(real));
      if (picture) {
        this.record({ projectId, agent: agentName, action: "read", target: path.join(folder.path, rel), allowed: true, detail: `picture, ${st.size} bytes` });
        return { ok: true, label: `the picture ${ref}`, content: `--- ${ref} ---\n${pictureNote(picture)}`, picture };
      }
      const pdf = /\.pdf$/i.test(real);
      const office = /\.(docx|pptx|xlsx)$/i.test(real);
      if (st.size > (pdf ? 80_000_000 : office ? 20_000_000 : 2_000_000)) return deny(`${rel} is too large to read (${st.size} bytes).`);
      const bytes = fs.readFileSync(real);
      if (!pdf && !office && isBinary(bytes)) return deny(`${rel} is not a text file, so it cannot be read here.`);
      // A PDF or Office file is given as its text (main/pdf), so every agent can read course material and documents.
      const text = readableFile(bytes, path.basename(real));
      if (range) {
        const lines = text.split(/\r?\n/);
        const from = Math.max(1, Number(range[1]));
        const to = Math.min(lines.length, Math.max(from, Number(range[2] ?? range[1])), from + RANGE_LINES - 1);
        if (from > lines.length) return deny(`${rel} has only ${lines.length} lines.`);
        let body = lines.slice(from - 1, to).map((l, i) => `${from + i}: ${l}`).join("\n");
        if (body.length > RANGE_CHARS) body = `${body.slice(0, RANGE_CHARS)}\n[... cut to fit ...]`;
        this.record({ projectId, agent: agentName, action: "read", target: `${path.join(folder.path, rel)}#L${from}-${to}`, allowed: true, detail: `${to - from + 1} lines` });
        return { ok: true, label: `${plain} lines ${from}-${to} of ${lines.length}`, content: `--- ${plain}#L${from}-${to} ---\n${body}` };
      }
      this.record({ projectId, agent: agentName, action: "read", target: path.join(folder.path, rel), allowed: true, detail: `${st.size} bytes` });
      return { ok: true, label: `the file ${ref}`, content: `--- ${ref} ---\n${text.length > READ_CHARS ? `${text.slice(0, READ_CHARS)}\n[... cut to fit ...]` : text}` };
    } catch (error) {
      return deny(error instanceof AccessDenied ? error.message : `Could not read ${ref}: ${(error as Error).message}`);
    }
  }

  // Read-only search of the folders the agent may read: file paths and lines that contain the words, case
  // insensitive. Skips what folder outlines skip (.git, dependencies, build output), links, large or
  // binary files, the code graph's own folder and .env files. Bounded, and recorded like a read.
  search(projectId: string, agentKey: string | undefined, agentName: string, query: string): { ok: true; label: string; content: string } | Refused {
    const q = String(query ?? "").trim();
    const deny = (message: string) => {
      this.record({ projectId, agent: agentName, action: "read", target: `search: ${q.slice(0, 80)}`, allowed: false, detail: message });
      return { ok: false as const, message };
    };
    if (!this.store.agent(projectId, agentKey).read) return this.noReadAccess(projectId, deny(`${agentName} has no read access to folders on this computer in this project.`));
    if (q.length < 2 || q.length > 80) return deny("Search for 2 to 80 characters: a word, a symbol or part of a file name.");
    const needle = q.toLowerCase();
    const hits: string[] = [];
    const files: string[] = [];
    let scanned = 0;
    for (const folder of this.readableFolders(projectId, agentKey)) {
      let root: string;
      try { root = liveRoot(folder.path); } catch { continue; }
      const shared = this.store.sharedOnly(projectId, agentKey, folder.path);
      for (const { relative, file } of this.searchableFiles(root, SEARCH_FILES - scanned)) {
        if (hits.length >= SEARCH_HITS) break;
        scanned++;
        if (isSecretFile(relative) || (shared && libraryHidden(relative))) continue;
        const ref = `${folder.id}/${relative}`;
        if (relative.toLowerCase().includes(needle)) files.push(ref);
        let text: string;
        try {
          if (fs.statSync(file).size > 1_000_000) continue;
          text = fs.readFileSync(file, "utf8");
        } catch { continue; }
        for (const hit of matchingLines(text, needle, Math.min(3, SEARCH_HITS - hits.length))) {
          hits.push(`${ref}#L${hit.line}: ${hit.text}`);
        }
      }
    }
    this.record({ projectId, agent: agentName, action: "read", target: `search: ${q}`, allowed: true, detail: `${files.length} files, ${hits.length} lines` });
    const parts = [
      files.length ? `Files whose path matches:\n${files.slice(0, 20).join("\n")}` : "",
      hits.length ? `Lines that match (at most 3 per file):\n${hits.join("\n")}` : "",
    ].filter(Boolean);
    return { ok: true, label: `the search for "${q}"`, content: parts.length ? `${parts.join("\n\n")}${hits.length >= SEARCH_HITS ? "\n[... more matches: search for something more specific ...]" : ""}` : `Nothing in the readable folders contains "${q}".` };
  }

  private *searchableFiles(root: string, max: number): Generator<{ relative: string; file: string }> {
    let count = 0;
    function* walk(dir: string, prefix: string, depth: number): Generator<{ relative: string; file: string }> {
      if (count >= max || depth > 12) return;
      let entries: fs.Dirent[];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (count >= max) return;
        if (entry.isSymbolicLink() || SKIP.has(entry.name) || entry.name === "graphify-out" || isSecretFile(entry.name)) continue;
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) yield* walk(file, relative, depth + 1);
        else if (entry.isFile()) { count++; yield { relative, file }; }
      }
    }
    yield* walk(root, "", 0);
  }

  // Runs an approved command in its folder. Stops at once when access is revoked while it runs.
  async check(projectId: string, agentKey: string | undefined, agentName: string, commandId: string, runId = ""): Promise<{ ok: true; label: string; content: string } | { ok: false; message: string }> {
    const deny = (message: string) => {
      this.record({ projectId, agent: agentName, action: "check", target: commandId, allowed: false, detail: message });
      return { ok: false as const, message };
    };
    if (!this.store.agent(projectId, agentKey).commands) return deny(`${agentName} may not run checks on this computer in this project.`);
    const p = this.store.project(projectId);
    const command = p.commands.find((c) => c.id === commandId);
    if (!command) return deny(`"${commandId}" is not an approved check.`);
    const folder = p.folders.find((f) => f.id === command.folderId);
    if (!folder) return deny(`The folder for ${command.label} is no longer granted.`);
    if (!this.store.agent(projectId, agentKey, folder.path).commands) return deny(`${agentName} may not run ${command.label} in this project.`);
    let cwd: string;
    try {
      cwd = resolveForRead(folder.path, command.cwd);
    } catch (error) {
      return deny((error as Error).message);
    }
    const env: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(process.env)) if (!SECRET_ENV.test(k)) env[k] = v;
    const box = this.options.sandbox?.() ?? { sandbox: null, policy: "preferred" as const };
    if (!box.sandbox && box.policy === "required") return deny("Checks need a sandbox on this computer, and none works here.");
    this.record({ projectId, agent: agentName, action: "check", target: `${command.command} (in ${cwd})`, allowed: true, detail: box.sandbox ? `started in ${box.sandbox.label}` : "started" });
    const result = box.sandbox ? await this.checkInSandbox(box.sandbox, projectId, agentKey, commandId, folder.id, command.command, cwd) : await new Promise<{ code: number | null; out: string; ended: string | null }>((resolve) => {
      let out = "";
      let ended: string | null = null;
      // On Linux and macOS the check runs in its own process group, so stopping it also stops what the shell started (some shells fork instead of replacing themselves).
      const own = process.platform !== "win32";
      const child = spawn(command.command, { cwd, env, shell: true, windowsHide: true, detached: own });
      const add = (b: Buffer) => { if (out.length < OUTPUT_CHARS * 2) out += b.toString("utf8"); };
      child.stdout?.on("data", add);
      child.stderr?.on("data", add);
      const kill = (why: string) => {
        ended = why;
        if (process.platform === "win32" && child.pid) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
        else {
          try { if (own && child.pid) process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL"); } catch { child.kill("SIGKILL"); }
        }
      };
      const timer = setTimeout(() => kill(`Stopped after ${CHECK_TIMEOUT_MS / 60_000} minutes.`), CHECK_TIMEOUT_MS);
      // Revoking access, or removing the check, stops it.
      const watch = setInterval(() => {
        const now = this.store.project(projectId);
        if (!now.commands.some((c) => c.id === commandId) || !this.inFolder(projectId, agentKey, folder.id).commands) kill("Stopped: access was revoked.");
      }, 500);
      child.on("error", (error) => { out += `\n${error.message}`; });
      child.on("close", (code) => { clearTimeout(timer); clearInterval(watch); resolve({ code, out, ended }); });
    });
    const tail = result.out.length > OUTPUT_CHARS ? `[... earlier output cut ...]\n${result.out.slice(-OUTPUT_CHARS)}` : result.out;
    this.record({ projectId, agent: agentName, action: "check", target: command.command, allowed: !result.ended?.includes("revoked"), detail: result.ended ?? `exit code ${result.code}` });
    if (result.ended?.includes("revoked")) return { ok: false, message: `${command.label} was stopped: access was revoked.` };
    // Evidence for the run's review: this check really ran, with this result.
    if (runId) this.ledger.check(projectId, runId, { commandId, label: command.label, command: command.command, cwd, agent: agentName, exitCode: result.code, ended: result.ended, at: new Date().toISOString() });
    return { ok: true, label: `the check ${command.label}`, content: `--- ${command.label}: ${command.command} (in ${cwd}) ---\n${result.ended ?? `Exit code ${result.code}`}\n${tail}` };
  }

  // An approved check in the sandbox: no home folder, no network, writes only in its folder. Revoking access stops it.
  private async checkInSandbox(sandbox: Sandbox, projectId: string, agentKey: string | undefined, commandId: string, folderId: string, commandLine: string, cwd: string): Promise<{ code: number | null; out: string; ended: string | null }> {
    const stop = new AbortController();
    const watch = setInterval(() => {
      const now = this.store.project(projectId);
      if (!now.commands.some((c) => c.id === commandId) || !this.inFolder(projectId, agentKey, folderId).commands) stop.abort();
    }, 500);
    try {
      const r = await sandboxedRunner(sandbox)(commandLine, { cwd, timeoutMs: CHECK_TIMEOUT_MS, signal: stop.signal });
      return { code: r.code, out: r.output, ended: stop.signal.aborted ? "Stopped: access was revoked." : r.ended };
    } finally {
      clearInterval(watch);
    }
  }

  // What became of the latest delivery of a file, for bringing a cloud project's shared files into the run folder
  // (workspace/run-folder.ts): "pending" waits for review; "applied" means the run folder still holds exactly what
  // was applied to the shared copy, so what others did to it since may replace it.
  deliveryState(projectId: string, rel: string, shared: string): "pending" | "applied" | null {
    const key = rel.toLowerCase();
    let latest: ChangeEntry | undefined;
    for (const e of this.ledger.entries(projectId)) {
      if (e.state !== "dismissed" && e.path.toLowerCase() === key && (!latest || e.seq > latest.seq)) latest = e;
    }
    if (!latest) return null;
    if (latest.state === "pending") return "pending";
    if (!latest.appliedTo || path.resolve(latest.appliedTo) !== path.resolve(shared)) return null;
    const [now] = readFiles(this.workspaceFor(projectId), [rel], Number.MAX_SAFE_INTEGER);
    return now && sha(now.content) === latest.hash ? "applied" : null;
  }

  // ---- Applying delivered files to a granted folder -----------------------------------------

  // A run delivered files (the runner already kept them to the task's approved scope). The hash of
  // each workspace file right now is what this run wrote; a later change to it is noticed at review.
  recordFiles(projectId: string, runId: string, taskId: string, agentKey: string | undefined, agentName: string, paths: string[]): void {
    const workspace = this.workspaceFor(projectId);
    const own = this.store.ownFolderFor(projectId);
    for (const p of paths) {
      const [now] = readFiles(workspace, [p], Number.MAX_SAFE_INTEGER);
      this.ledger.deliver(projectId, { path: p, runId, taskId, agentKey, agentName, hash: now ? sha(now.content) : null, ...(own ? { base: fileHash(own.path, p) } : {}) });
    }
    this.onChanges(projectId);
  }

  // Before a run's agents read anything: what they start from (run-backups.ts), so work of the person is never overwritten.
  runStarting(projectId: string, runId: string): void {
    this.backups?.start(projectId, runId, this.workspaceFor(projectId));
  }

  // What the window learns from a run as it goes: each task's outcome and the end of the run.
  runEvent(projectId: string, runId: string, event: { type: string; [key: string]: unknown }): void {
    if (!runId) return;
    if (event.type === "task" && typeof event.taskId === "string" && typeof event.status === "string") {
      // A retry goes on in the same run without starting it again.
      if (["waiting", "working", "reviewing"].includes(event.status)) this.working.add(`${projectId}/${runId}`);
      this.ledger.task(projectId, runId, event.taskId, { status: event.status, ...(typeof event.note === "string" ? { note: event.note } : {}) });
    } else if (event.type === "review" && typeof event.taskId === "string") {
      this.ledger.task(projectId, runId, event.taskId, { approved: event.approved === true, problems: Array.isArray(event.problems) ? event.problems.filter((p): p is string => typeof p === "string").slice(0, 5) : [] });
    } else if (event.type === "output" && event.done === true && typeof event.taskId === "string") {
      // Phase 6: the detailed log, kept with the run and its mission (the answer cut to a few thousand characters).
      this.ledger.detail(projectId, runId, { at: new Date().toISOString(), taskId: event.taskId, missionId: `${runId}:${event.taskId}`, kind: String(event.kind ?? "work"), agent: typeof event.agentId === "string" ? event.agentId : undefined, attempt: Number(event.attempt) || undefined, outcome: typeof event.failed === "string" ? `failed: ${event.failed}` : "answered", text: typeof event.text === "string" ? event.text : "" } as never);
    } else if (event.type === "usage" && event.entry && typeof (event.entry as { taskId?: unknown }).taskId === "string") {
      const e = event.entry as { taskId: string; kind?: string; agentName?: string; attempt?: number; outcome?: string; inputTokens?: number | null; outputTokens?: number | null; cachedInputTokens?: number | null; tool?: string; model?: string | null; timing?: { queueMs: number; firstOutputMs: number | null; durationMs: number } };
      // Phase 7.1: which provider and model answered, and how long it took (queue, first output, total).
      this.ledger.detail(projectId, runId, { at: new Date().toISOString(), taskId: e.taskId, missionId: `${runId}:${e.taskId}`, kind: `usage:${e.kind ?? "call"}`, agent: e.agentName, attempt: e.attempt, outcome: e.outcome, tokens: { input: e.inputTokens ?? null, output: e.outputTokens ?? null, cached: e.cachedInputTokens ?? null }, ...(e.tool ? { tool: e.tool } : {}), ...(e.model ? { model: e.model } : {}), ...(e.timing ? { timing: e.timing } : {}) } as never);
    } else if (event.type === "integration" && event.result && typeof event.result === "object") {
      // Phase 7: the run's changes checked together, kept with the run's results (shown in its detailed log).
      this.ledger.result(projectId, runId, "integration", event.result);
    } else if (event.type === "result" && event.result && typeof (event.result as { taskId?: unknown }).taskId === "string") {
      this.ledger.result(projectId, runId, (event.result as { taskId: string }).taskId, event.result);
    } else if (event.type === "run-finished" && typeof event.status === "string") {
      this.working.delete(`${projectId}/${runId}`);
      this.ledger.finished(projectId, runId, event.status);
      this.onChanges(projectId);
      // What the team built is what gets published: in 0rqestra's own copy nobody has to press Apply. After Stop, nothing moves.
      const status = event.status;
      if (status === "done" || status === "failed") {
        void this.deliver(projectId, runId, async () => {
          if (this.store.ownFolderFor(projectId)) return this.deliverOwn(projectId, runId);
          if (status !== "done") return;
          await this.deliverToFolder(projectId, runId);
          await this.deliverFollowUps(projectId, runId);
        });
      }
    }
  }

  // Deliveries go one at a time. One that fails says why on the run's files.
  private deliver(projectId: string, runId: string, work: () => Promise<void>): Promise<unknown> {
    const key = `${projectId}/${runId}`;
    this.saving.add(key);
    this.delivering = this.delivering.then(work).catch((error: unknown) => {
      const why = `The files could not be added: ${error instanceof Error ? error.message : String(error)}`;
      this.record({ projectId, agent: "0rqestra", action: "apply", target: runId, allowed: false, detail: why });
      const left = this.ledger.entries(projectId).filter((e) => e.runId === runId && e.state === "pending");
      this.ledger.held(projectId, runId, Object.fromEntries(left.map((e) => [e.path.toLowerCase(), why])));
    }).finally(() => {
      this.saving.delete(key);
      this.onChanges(projectId);
    });
    return this.delivering;
  }

  // What earlier runs left out may be complete now that the team finished: it is tried again, and then this run once
  // more, in case its files needed one of them.
  private async deliverFollowUps(projectId: string, runId: string): Promise<void> {
    const earlier = this.ledger.followUps(projectId).filter((id) => id !== runId);
    if (!earlier.length) return;
    for (const id of earlier) {
      await this.deliverToFolder(projectId, id);
      this.ledger.followUp(projectId, id, false);
    }
    await this.deliverToFolder(projectId, runId);
  }

  // The user asked the team to finish a run's files: what can be saved now is saved, and where the user's own version
  // is newer the team gets that one, so it can redo its change. Returns what is still not in the folder.
  async finishRun(projectId: string, runId: unknown): Promise<HeldFile[]> {
    if (typeof runId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(runId)) throw new Error("Unknown run.");
    // In 0rqestra's own copy there is no version of the person's to hand back to the team: only try again.
    if (this.store.ownFolderFor(projectId)) {
      const finished = this.ledger.runRecord(projectId, runId).finished;
      if (finished === "done" || finished === "failed") await this.deliver(projectId, runId, () => this.deliverOwn(projectId, runId, true));
      return this.pendingByRun(projectId)[runId]?.held ?? [];
    }
    if (this.ledger.runRecord(projectId, runId).finished === "done") await this.deliver(projectId, runId, () => this.deliverToFolder(projectId, runId));
    const left = this.pendingByRun(projectId)[runId]?.held ?? [];
    const folder = this.autoFolder(projectId);
    if (!folder || !left.length) return left;
    const workspace = this.workspaceFor(projectId);
    for (const { path: rel } of left) {
      // A secret file is never saved, so it is not asked for again.
      if (refusedPath(rel)) { this.ledger.settle(projectId, runId, rel, "dismissed"); continue; }
      const current = fileHash(folder.path, rel);
      if (!this.changedByPerson(projectId, runId, folder.path, rel, current)) continue;
      if (current === null) fs.rmSync(inside(workspace, rel), { force: true });
      else writeInside(workspace, rel, fs.readFileSync(resolveForRead(folder.path, rel)));
      this.ledger.settle(projectId, runId, rel, "dismissed");
    }
    this.ledger.followUp(projectId, runId, true);
    this.onChanges(projectId);
    return left;
  }

  // A finished run's approved files into the person's own project folder, without asking. Stricter than Apply: only a run
  // that is done, only files that passed its review (a reviewer approved them, or the app judged that they need none), only over a file that is what the run started from, nothing that holds
  // a secret, and never half of a set. What is held back waits in Review changes with the reason. Nothing is committed.
  private async deliverToFolder(projectId: string, runId: string): Promise<void> {
    const folder = this.autoFolder(projectId);
    if (!folder) return;
    const review = await this.reviewRun(projectId, runId, folder.id);
    const preview = this.previews.get(review.previewId);
    if (!preview || review.destination?.id !== folder.id) return;
    const tasks = this.ledger.runRecord(projectId, runId).tasks;
    const held: Record<string, string> = {};
    const ready: string[] = [];
    for (const file of review.files) {
      if (file.status === "same") { this.ledger.settle(projectId, runId, file.path, "applied", folder.path); continue; }
      const item = preview.items.get(file.path.toLowerCase());
      const why = file.status !== "ready" || !item ? file.reason ?? "It cannot be saved."
        : file.verification.state !== "reviewed" && !needsNoReview(tasks[file.taskId]) ? (tasks[file.taskId]?.note ? `No reviewer approved it: ${tasks[file.taskId]!.note}` : "No reviewer approved it.")
        : refusedPath(file.path) ?? this.secretIn(file.path, item.content) ?? this.changedByPerson(projectId, runId, folder.path, file.path, item.hash);
      if (why) held[file.path.toLowerCase()] = why;
      else ready.push(file.path);
    }
    const whole = deliverable(ready, (paths) => this.missingFor(projectId, preview, folder.path, paths), true);
    for (const [file, needs] of whole.held) held[file.toLowerCase()] = `It needs ${needs}, which is not in your folder.`;
    this.ledger.held(projectId, runId, held);
    if (!whole.ready.length) return this.onChanges(projectId);
    const result = await this.applyRun(projectId, runId, review.previewId, whole.ready, [], true);
    for (const b of [...result.blocked, ...result.conflicts]) held[b.path.toLowerCase()] = b.reason;
    this.ledger.held(projectId, runId, held);
    this.onChanges(projectId);
  }

  private secretIn(rel: string, content: string): string | null {
    const [hit] = secretsInContent(rel, Buffer.from(content, "utf8"));
    return hit ? `It holds what looks like ${hit.kind}.` : null;
  }

  // Why a file of the folder may be the person's own work since the run started, or null when it is what the team started
  // from. current: the folder's file now (null: none).
  private changedByPerson(projectId: string, runId: string, folder: string, rel: string, current: string | null): string | null {
    const key = rel.toLowerCase();
    const wrote = this.backups!.wrote(projectId, runId, folder, rel);
    const others = this.ledger.entries(projectId).filter((e) => e.runId !== runId && e.path.toLowerCase() === key);
    const start = this.backups!.startOf(projectId, runId);
    if (!start) return "What the run started from is not known.";
    if (current === null) {
      const added = wrote !== null || others.some((e) => e.state === "applied" && e.appliedTo && path.resolve(e.appliedTo) === path.resolve(folder));
      const waited = others.some((e) => e.state === "pending" && e.hash === start.files[key]);
      return added || (start.files[key] && !waited) ? "The team had it, but it is not in your folder: you may have removed it." : null;
    }
    if (current === wrote) return null;
    // An earlier run may have worked on it without its version reaching the folder: then that run's start counts.
    const from = (id: string, seen: Set<string>): boolean => {
      const s = this.backups!.startOf(projectId, id);
      if (!s || seen.has(id)) return false;
      seen.add(id);
      const had = s.files[key];
      if (had === current) return true;
      if (had) return others.some((e) => e.state === "pending" && e.hash === had && e.runId !== id && from(e.runId, seen));
      // The agents read it in the folder itself: it may not have changed since the start.
      if (!s.complete || rel.split("/").some((part) => SKIP.has(part))) return false;
      try { return fs.statSync(resolveForRead(folder, rel)).ctimeMs < s.at; } catch { return false; }
    };
    return from(runId, new Set()) ? null : "It changed in your folder after the team started from it. Your version was kept.";
  }

  // Undo of a run: takes what was added without asking out of the folder again. What the person changed since stays.
  undoDelivered(projectId: string, runId: string): UndoneFiles {
    const none = { restored: [], removed: [], kept: [] };
    if (!this.backups) return none;
    const folders = this.store.project(projectId).folders;
    const undone = this.backups.undo(projectId, runId, (p) => folders.some((f) => f.path === p && f.write));
    // Undo gives up the run's changes: what was still held back is not saved later either.
    this.ledger.dismissRun(projectId, runId);
    this.ledger.followUp(projectId, runId, false);
    const back = [...undone.restored, ...undone.removed];
    if (back.length) {
      this.ledger.takenBack(projectId, runId, back);
      this.record({ projectId, agent: "0rqestra", action: "apply", target: runId, allowed: true, detail: `undone: ${back.length} file${back.length === 1 ? "" : "s"}` });
      this.onChanges(projectId);
    }
    return undone;
  }

  // Resolves when every finished run seen so far has been delivered.
  async deliveries(): Promise<void> {
    await this.delivering;
  }

  // Into 0rqestra's own copy: this run's files, then what was held back, until nothing more goes in. A file that waited
  // for one it imports follows once that one has arrived, from this run or a later one.
  private async deliverOwn(projectId: string, runId: string, retry = false): Promise<void> {
    await this.deliverRun(projectId, runId, retry);
    for (let more = true; more;) {
      more = false;
      for (const id of new Set(this.ledger.entries(projectId).filter((e) => e.state === "pending").map((e) => e.runId))) {
        const { finished } = this.ledger.runRecord(projectId, id);
        // After Stop, nothing moves.
        if (finished !== "done" && finished !== "failed") continue;
        if (await this.deliverRun(projectId, id, true)) more = true;
      }
    }
  }

  // A finished run's files into 0rqestra's own copy of the project. The same checks as Apply (the task passed, the agent may
  // write, nobody else holds the file), and only over a file that is still as it was when the run wrote its own. retry:
  // a file held back earlier, and all of a retry, goes in only if approved. Why a file stays out is kept. True when something went in.
  private async deliverRun(projectId: string, runId: string, retry = false): Promise<boolean> {
    const folder = this.store.ownFolderFor(projectId);
    if (!folder || this.working.has(`${projectId}/${runId}`)) return false;
    const review = await this.reviewRun(projectId, runId, folder.id);
    const preview = this.previews.get(review.previewId);
    if (!preview || review.destination?.id !== folder.id) return false;
    const entries = this.ledger.entries(projectId).filter((e) => e.runId === runId && e.state === "pending");
    const { tasks, held: before } = this.ledger.runRecord(projectId, runId);
    const held: Record<string, string> = {};
    const ready: string[] = [];
    for (const file of review.files) {
      const entry = entries.find((e) => e.path === file.path);
      if (!entry) continue;
      if (file.status === "same") { this.ledger.settle(projectId, runId, file.path, "applied", folder.path); continue; }
      const why = file.status !== "ready" ? file.reason ?? "It cannot be added."
        : entry.base === undefined || fileHash(folder.path, file.path) !== entry.base ? "The project's version changed since the team wrote this file, so it was kept."
        : (retry || before?.[file.path.toLowerCase()]) && file.verification.state !== "reviewed" && !needsNoReview(tasks[file.taskId]) ? "No reviewer approved it."
        : null;
      if (why) held[file.path.toLowerCase()] = why;
      else ready.push(file.path);
    }
    // A file that needs one still waiting stays in the review with it: half of a change is never published by itself.
    const missing = (paths: string[]) => this.missingFor(projectId, preview, folder.path, paths);
    const whole = deliverable(ready, missing);
    for (const [file, needs] of whole.held) {
      held[file.toLowerCase()] = `It needs ${needs}, which is not in the project.`;
      if (!retry) this.record({ projectId, agent: "0rqestra", action: "apply", target: path.join(folder.path, ...file.split("/")), allowed: false, detail: held[file.toLowerCase()]! });
    }
    this.ledger.held(projectId, runId, held);
    let applied = 0;
    if (whole.ready.length) {
      const result = await this.applyRun(projectId, runId, review.previewId, whole.ready, missing(whole.ready).map((m) => m.path));
      for (const b of [...result.blocked, ...result.conflicts]) held[b.path.toLowerCase()] = b.reason;
      this.ledger.held(projectId, runId, held);
      applied = result.applied.length;
    }
    this.previews.delete(preview.id);
    this.onChanges(projectId);
    return applied > 0;
  }

  // What the chosen files of a preview need that the folder would still lack (completeness.ts).
  private missingFor(projectId: string, preview: Preview, folder: string, chosen: string[]): MissingFile[] {
    const workspace = this.workspaceFor(projectId);
    const latest = new Map<string, ChangeEntry>();
    for (const e of this.ledger.entries(projectId)) {
      const key = e.path.toLowerCase();
      if (e.state !== "dismissed" && e.seq > (latest.get(key)?.seq ?? -1)) latest.set(key, e);
    }
    const inFolder = (rel: string): string | null => {
      try { return fs.readFileSync(resolveForRead(folder, rel), "utf8"); } catch { return null; }
    };
    const origin = (key: string): Origin | null => {
      const e = latest.get(key);
      if (e?.state !== "pending") return null;
      const here = preview.items.has(key);
      const verification = verificationOf(this.ledger.runRecord(projectId, e.runId).tasks[e.taskId]);
      const reason = here ? null : verification.state === "blocked" ? `Its task did not pass: ${verification.note}` : this.replacedBy(projectId, workspace, e);
      return { path: e.path, state: reason ? "blocked" : "waiting", here, runId: e.runId, agent: e.agentName, reason };
    };
    return missingFiles({
      selected: chosen.flatMap((p) => { const item = preview.items.get(p.toLowerCase()); return item ? [{ path: item.pending.path, content: item.content }] : []; }),
      folder: namesIn(folder), team: namesIn(workspace), before: inFolder, origin,
      differs: (key) => { const e = latest.get(key)!; const now = inFolder(e.path); return now !== null && sha(now) !== e.hash; },
    });
  }

  // Phase 6: a run's detailed log and compact results, for the person following up a result (this project's window
  // only, through access:run-details). taskId narrows it to one task.
  runDetails(projectId: string, runId: unknown, taskId?: unknown) {
    if (typeof runId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(runId)) throw new Error("Unknown run.");
    const record = this.ledger.runRecord(projectId, runId);
    const only = typeof taskId === "string" ? taskId : null;
    return { runId, results: Object.fromEntries(Object.entries(record.results ?? {}).filter(([id]) => !only || id === only)), details: (record.details ?? []).filter((d) => !only || d.taskId === only), checks: record.checks, finished: record.finished ?? null };
  }

  missionMemory(projectId: string) {
    return this.ledger.missionMemory(projectId);
  }

  memoryOverview(projectId: string, decisionCurrent: (key: string, version: number) => boolean) {
    const workspace = this.workspaceFor(projectId);
    return this.missionMemory(projectId).slice(0, 40).map((result) => {
      const memory = result.memory!;
      const current = !memory.revoked && Object.entries(memory.decisionVersions ?? {}).every(([key, version]) => decisionCurrent(key, version)) &&
        memory.sources.every(({ path, stamp }) => {
        if (!workspace) return false;
        try { return this.inspectWorkspaceFile(projectId, workspace, path).stamp === stamp; } catch { return false; }
      });
      return { ref: memoryRef(result), summary: memory.title, category: memory.category, at: memory.at,
        status: memory.revoked ? "revoked" : current ? "verified" : "outdated" };
    });
  }

  revokeMemory(projectId: string, ref: string): boolean {
    return this.ledger.revokeMemory(projectId, ref);
  }

  // Undo put the run's files back in the workspace, so none of them is waiting any more.
  dismissRun(projectId: string, runId: string): void {
    this.ledger.dismissRun(projectId, runId);
    this.onChanges(projectId);
  }

  // The latest pending delivery of each path (the project-wide list in Computer access).
  pendingFiles(projectId: string): PendingFile[] {
    const latest = new Map<string, ChangeEntry>();
    for (const e of this.ledger.entries(projectId)) {
      if (e.state === "dismissed") continue;
      const key = e.path.toLowerCase();
      const seen = latest.get(key);
      if (!seen || e.seq > seen.seq) latest.set(key, e);
    }
    return [...latest.values()].filter((e) => e.state === "pending").sort((a, b) => a.seq - b.seq).map((e) => ({ path: e.path, agentKey: e.agentKey, agentName: e.agentName, taskId: e.taskId, runId: e.runId }));
  }

  // Per run: files still waiting, and how many of them this run's review could still apply (the
  // others were changed again by a later run or in the workspace). applied: files that are in the folder.
  // saved: where the versions they replaced are kept.
  pendingByRun(projectId: string): Record<string, RunChanges> {
    const workspace = this.workspaceFor(projectId);
    // In 0rqestra's own copy nothing is for the user to save, but what did not get there is still said.
    const ownPath = this.store.ownFolderFor(projectId)?.path;
    const own = Boolean(ownPath);
    const folder = own ? null : this.folderFor(projectId);
    const records = new Map<string, RunRecord>();
    const out: Record<string, RunChanges> = {};
    for (const e of this.ledger.entries(projectId)) {
      if (e.state === "dismissed") continue;
      const row = out[e.runId] ?? { pending: 0, current: 0 };
      if (e.state === "applied") {
        const saved = row.applied ? row.saved : this.backups?.savedIn(projectId, e.runId);
        out[e.runId] = { ...row, applied: (row.applied ?? 0) + 1, files: [...(row.files ?? []), e.path], ...(e.appliedTo ? { folder: e.appliedTo } : {}), ...(saved ? { saved } : {}) };
        continue;
      }
      row.pending += 1;
      out[e.runId] = row;
      if (this.replacedBy(projectId, workspace, e)) continue;
      const record = records.get(e.runId) ?? this.ledger.runRecord(projectId, e.runId);
      records.set(e.runId, record);
      // Already in the project as the team wrote it (copied there when a local project moved to 0rqestra's copy):
      // noted once, so a later change there is not taken for a file that never arrived. Nothing is written.
      if (ownPath && record.finished && !this.working.has(`${projectId}/${e.runId}`) && e.hash !== null && fileHash(ownPath, e.path) === e.hash) {
        this.ledger.settle(projectId, e.runId, e.path, "applied", ownPath);
        row.pending -= 1;
        row.applied = (row.applied ?? 0) + 1;
        row.files = [...(row.files ?? []), e.path];
        row.folder = ownPath;
        continue;
      }
      row.current += 1;
      const saving = this.saving.has(`${projectId}/${e.runId}`);
      const why = !record.finished ? null : own ? record.held?.[e.path.toLowerCase()] ?? (saving ? null : record.finished === "stopped" ? "The run did not finish." : "It has not been added to the project.")
        : folder ? this.whyHeld(folder, record, e.path, saving) : null;
      if (why && own) row.project = true;
      if (why) row.held = [...(row.held ?? []), { path: e.path, why, needsTeam: why !== READ_ONLY && why !== NOT_SAVED }];
    }
    return out;
  }

  // Why a finished run's file is not in the folder, or null while it is being saved. A done run whose file has no
  // reason was never saved: the folder was read only then, or the run is from before files were saved by themselves.
  private whyHeld(folder: FolderGrant, record: RunRecord, file: string, saving: boolean): string | null {
    if (!folder.write) return READ_ONLY;
    const held = record.held?.[file.toLowerCase()];
    if (held) return held;
    if (record.finished !== "done") return "The run did not finish.";
    return saving ? null : NOT_SAVED;
  }

  // Why this run's version of a file is no longer the one in the workspace, or null when it still is.
  private replacedBy(projectId: string, workspace: string, entry: ChangeEntry): string | null {
    const newer = this.ledger.newer(projectId, entry);
    if (newer) return `A later run changed this file after this run (${newer.agentName}, ${newer.state === "applied" ? "already applied" : "still waiting"}). Review that run's changes instead; this card never applies the newer version.`;
    const [now] = readFiles(workspace, [entry.path], Number.MAX_SAFE_INTEGER);
    if (!now) return "The file is no longer in the project workspace.";
    if (entry.hash === null || sha(now.content) !== entry.hash) return "The file in the project workspace changed after this run (for example by Undo), so this run's version is gone.";
    return null;
  }

  private authorIssue(projectId: string, file: { path: string; agentName: string }, access: AgentAccess): string | null {
    void projectId;
    // Files in a .git folder could change the repository's settings or hooks; they are never applied.
    if (insideGitFolder(file.path)) return "Files inside a .git folder are never applied.";
    if (isSecretFile(file.path)) return "This file may hold secrets, so agents never change it. Edit it yourself.";
    if (!access.write) return `${file.agentName} has no write access in this project, so this file stays in the workspace.`;
    return null;
  }

  // The diff for each delivered file against the granted folder, and what may be applied.
  previewApply(projectId: string, folderId: unknown) {
    const folder = this.store.project(projectId).folders.find((f) => f.id === folderId);
    if (!folder) throw new Error("Choose a granted folder.");
    liveRoot(folder.path);
    const files = this.pendingFiles(projectId);
    const workspace = this.workspaceFor(projectId);
    const reserved = folder.write ? this.reservedByOthers(projectId, files.map((f) => f.path)) : null;
    const preview: Preview = { id: crypto.randomUUID(), projectId, runId: null, folderId: folder.id, branch: null, at: Date.now(), items: new Map() };
    const items = files.map((file) => {
      const [delivered] = readFiles(workspace, [file.path], Number.MAX_SAFE_INTEGER);
      const target = path.join(folder.path, ...file.path.split("/"));
      let current: string | null = null;
      let problem: string | null = null;
      try {
        current = fs.existsSync(target) ? fs.readFileSync(resolveForRead(folder.path, file.path), "utf8") : null;
      } catch (error) {
        problem = (error as Error).message;
      }
      if (!delivered) problem = problem ?? "The delivered file is no longer in the workspace.";
      if (!folder.write) problem = problem ?? `${folder.path} is read-only for agents. Allow changes there first.`;
      problem = problem ?? this.authorIssue(projectId, file, this.store.agent(projectId, file.agentKey, folder.path)) ?? reserved;
      const same = delivered && current === delivered.content;
      if (delivered && !problem && !same) preview.items.set(file.path.toLowerCase(), { hash: current === null ? null : sha(current), content: delivered.content, pending: file, delivered: null });
      return {
        path: file.path, agent: file.agentName, taskId: file.taskId, target,
        status: problem ? "blocked" : same ? "same" : "ready",
        reason: problem,
        isNew: current === null,
        diff: delivered && !same && !isSecretFile(file.path) ? unifiedDiff(file.path, current ?? "", delivered.content) ?? "" : "",
      };
    });
    this.keepPreview(preview);
    return { previewId: preview.id, folderId: folder.id, folder: folder.path, items };
  }

  private keepPreview(preview: Preview): void {
    this.previews.set(preview.id, preview);
    for (const [id, p] of this.previews) if (Date.now() - p.at > 30 * 60_000) this.previews.delete(id);
  }

  // The folder a run's changes would land in: the one asked for; else the project's primary folder, where Work
  // directly also works, when it accepts changes; else this computer's linked
  // checkout when agents may change it; else another folder that accepts changes; else a read-only
  // folder (so the diff still shows, with every file blocked until changes are allowed there).
  // The folder a run's files belong in: the project's main folder when the user granted it, else the one a review
  // would pick. A read-only main folder is not swapped for another one.
  private folderFor(projectId: string): FolderGrant | null {
    const primary = this.options.primaryFor?.(projectId)?.toLowerCase();
    return this.store.project(projectId).folders.find((f) => f.path.toLowerCase() === primary) ?? this.destination(projectId, undefined).folder;
  }

  // The folder approved files are saved into, or null when the team may not change it.
  private autoFolder(projectId: string): FolderGrant | null {
    const folder = this.folderFor(projectId);
    return this.backups && folder?.write ? folder : null;
  }

  private destination(projectId: string, folderId: unknown) {
    const folders = this.store.project(projectId).folders.map((f) => {
      let available = true;
      try { liveRoot(f.path); } catch { available = false; }
      return { ...f, available };
    });
    const checkoutPath = this.options.checkoutFor?.(projectId) ?? null;
    const isCheckout = (p: string) => Boolean(checkoutPath) && p.toLowerCase() === checkoutPath!.toLowerCase();
    const usable = folders.filter((f) => f.available);
    const primary = this.options.primaryFor?.(projectId)?.toLowerCase();
    const chosen = (typeof folderId === "string" && usable.find((f) => f.id === folderId))
      || usable.find((f) => f.write && f.path.toLowerCase() === primary)
      || usable.find((f) => f.write && isCheckout(f.path))
      || usable.find((f) => f.write)
      || usable.find((f) => isCheckout(f.path))
      || usable[0]
      || null;
    const checkoutGrant = checkoutPath ? folders.find((f) => isCheckout(f.path)) ?? null : null;
    return {
      folder: chosen,
      folders: usable.map((f) => ({ id: f.id, path: f.path, write: f.write, isCheckout: isCheckout(f.path) })),
      checkout: checkoutPath ? { path: checkoutPath, granted: Boolean(checkoutGrant), write: Boolean(checkoutGrant?.write) } : null,
    };
  }

  private async branchOf(folderPath: string): Promise<string | null> {
    try {
      return (await (this.options.branchOf ?? defaultBranchOf)(folderPath)) || null;
    } catch {
      return null;
    }
  }

  // One run's changes, and only that run's: each file it delivered that is still waiting, with the
  // diff against the destination folder, whether a reviewer approved it, why it cannot be applied
  // (if so), and the approved checks the app saw run during this run.
  async reviewRun(projectId: string, runId: unknown, folderId?: unknown) {
    if (typeof runId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(runId)) throw new Error("Unknown run.");
    const { folder, folders, checkout } = this.destination(projectId, folderId);
    const branch = folder ? await this.branchOf(folder.path) : null;
    const workspace = this.workspaceFor(projectId);
    const record = this.ledger.runRecord(projectId, runId);
    const entries = this.ledger.entries(projectId).filter((e) => e.runId === runId && e.state === "pending").sort((a, b) => a.path.localeCompare(b.path));
    const reserved = folder?.write ? this.reservedByOthers(projectId, entries.map((e) => e.path)) : null;
    const preview: Preview = { id: crypto.randomUUID(), projectId, runId, folderId: folder?.id ?? null, branch, at: Date.now(), items: new Map() };
    const files = entries.map((entry) => {
      const verification = verificationOf(record.tasks[entry.taskId]);
      const replaced = this.replacedBy(projectId, workspace, entry);
      const [delivered] = readFiles(workspace, [entry.path], Number.MAX_SAFE_INTEGER);
      const target = folder ? path.join(folder.path, ...entry.path.split("/")) : null;
      let current: string | null = null;
      let problem: string | null = replaced;
      let status: "ready" | "same" | "blocked" | "replaced" = replaced ? "replaced" : "ready";
      if (folder && target) {
        try {
          current = fs.existsSync(target) ? fs.readFileSync(resolveForRead(folder.path, entry.path), "utf8") : null;
        } catch (error) {
          problem = problem ?? (error as Error).message;
        }
      }
      if (!problem && !folder) problem = "No folder on this computer accepts changes for this project yet.";
      if (!problem && folder && !folder.write) problem = `${folder.path} is read-only for agents. Allow changes there in Computer access first.`;
      if (!problem && verification.state === "blocked") problem = `Its task did not pass: ${verification.note}`;
      if (!problem) problem = this.authorIssue(projectId, entry, this.store.agent(projectId, entry.agentKey, folder?.path)) ?? reserved;
      const same = Boolean(delivered && folder && current === delivered.content);
      if (status !== "replaced") status = problem ? "blocked" : same ? "same" : "ready";
      if (status === "ready" && delivered) {
        preview.items.set(entry.path.toLowerCase(), {
          hash: current === null ? null : sha(current), content: delivered.content, delivered: entry.hash,
          pending: { path: entry.path, agentKey: entry.agentKey, agentName: entry.agentName, taskId: entry.taskId, runId: entry.runId },
        });
      }
      return {
        path: entry.path, agent: entry.agentName, taskId: entry.taskId, target,
        status, reason: problem, verification, held: record.held?.[entry.path.toLowerCase()] ?? null,
        isNew: current === null,
        // A replaced file shows no diff: the workspace holds another run's version, never this one's.
        diff: delivered && status !== "replaced" && !same && !isSecretFile(entry.path) ? unifiedDiff(entry.path, current ?? "", delivered.content) ?? "(too long to compare here)" : "",
      };
    });
    this.keepPreview(preview);
    return {
      previewId: preview.id, runId,
      destination: folder ? { id: folder.id, path: folder.path, write: folder.write, isCheckout: Boolean(checkout && folder.path.toLowerCase() === checkout.path.toLowerCase()) } : null,
      folders, checkout, branch,
      needsAccess: !folder || !folder.write,
      files,
      // Only checks the app itself ran during this run; results agents mention are not evidence.
      checks: record.checks.map((c) => ({ label: c.label, command: c.command, cwd: c.cwd, agent: c.agent, exitCode: c.exitCode, ended: c.ended, at: c.at, passed: c.ended === null && c.exitCode === 0 })),
      finished: record.finished ?? null,
    };
  }

  // Applies the chosen files of one run's review. Everything is checked again first: that the review
  // is this run's, the folder and its permission, the Git branch (switched since? then nothing is
  // written and the review is stale), each author's permission, teammates' reservations, that the
  // workspace still holds this run's version and no later run changed the file, and the file on
  // disk (a local edit since the diff is kept and reported as a conflict). When the chosen files need others the folder
  // would still lack, nothing is written and `missing` names them, until the person accepts exactly those (accept).
  async applyRun(projectId: string, runId: unknown, previewId: unknown, chosen: unknown, accept?: unknown, auto = false) {
    const preview = typeof previewId === "string" ? this.previews.get(previewId) : undefined;
    if (!preview || preview.projectId !== projectId || !preview.runId || preview.runId !== runId) throw new Error("Open this run's review again before applying its changes.");
    const wanted = [...new Set(Array.isArray(chosen) ? chosen.filter((p): p is string => typeof p === "string").map((p) => p.toLowerCase()) : [])];
    const applied: string[] = [];
    const conflicts: { path: string; reason: string }[] = [];
    const blocked: { path: string; reason: string }[] = [];
    const done = (stale: string | null) => {
      this.previews.delete(preview.id);
      this.onChanges(projectId);
      const left = this.pendingByRun(projectId)[preview.runId!] ?? { pending: 0, current: 0 };
      return { applied, conflicts, blocked, stale, remaining: left, missing: [] as MissingFile[] };
    };
    const folder = this.store.project(projectId).folders.find((f) => f.id === preview.folderId);
    const refuseAll = (reason: string) => { for (const key of wanted) blocked.push({ path: preview.items.get(key)?.pending.path ?? key, reason }); };
    if (!folder) { refuseAll("The folder is no longer granted."); return done(null); }
    try { liveRoot(folder.path); } catch (error) { refuseAll((error as Error).message); return done(null); }
    if (!folder.write) { refuseAll(`${folder.path} is read-only for agents now.`); return done(null); }
    const branchNow = await this.branchOf(folder.path);
    if (branchNow !== preview.branch) {
      const reason = `The branch in ${folder.path} changed from ${preview.branch ?? "none"} to ${branchNow ?? "none"} while the files were being saved. Nothing was written.`;
      refuseAll(reason);
      return done(reason);
    }
    const missing = notAccepted(this.missingFor(projectId, preview, folder.path, wanted), accept);
    if (missing.length) return { applied, conflicts, blocked, stale: null, remaining: this.pendingByRun(projectId)[preview.runId] ?? { pending: 0, current: 0 }, missing };
    const workspace = this.workspaceFor(projectId);
    const record = this.ledger.runRecord(projectId, preview.runId);
    const entries = this.ledger.entries(projectId).filter((e) => e.runId === preview.runId && e.state === "pending");
    const reserved = this.reservedByOthers(projectId, wanted.map((w) => preview.items.get(w)?.pending.path ?? w));
    let stale: string | null = null;
    for (const key of wanted) {
      const item = preview.items.get(key);
      if (!item) { blocked.push({ path: key, reason: "Not among this run's reviewed changes." }); continue; }
      const rel = item.pending.path;
      const target = path.join(folder.path, ...rel.split("/"));
      const fail = (reason: string) => {
        blocked.push({ path: rel, reason });
        this.record({ projectId, agent: item.pending.agentName, action: "apply", target, allowed: false, detail: reason });
      };
      const entry = entries.find((e) => e.path.toLowerCase() === key);
      if (!entry) { fail("It is no longer waiting (saved or undone since)."); continue; }
      const replaced = entry.hash !== item.delivered ? "This run delivered the file again after the diff was shown." : this.replacedBy(projectId, workspace, entry);
      if (replaced) { fail(replaced); stale = stale ?? "Some files changed in the project after the diff was shown. Refresh the review."; continue; }
      const [delivered] = readFiles(workspace, [rel], Number.MAX_SAFE_INTEGER);
      if (!delivered || delivered.content !== item.content) { fail("The workspace file changed after the diff was shown."); stale = stale ?? "Refresh the review."; continue; }
      const verification = verificationOf(record.tasks[entry.taskId]);
      if (verification.state === "blocked") { fail(`Its task did not pass: ${verification.note}`); continue; }
      const issue = this.authorIssue(projectId, item.pending, this.store.agent(projectId, item.pending.agentKey, folder.path));
      if (issue) { fail(issue); continue; }
      if (reserved) { fail(reserved); continue; }
      try {
        const now = fs.existsSync(target) ? sha(fs.readFileSync(resolveForRead(folder.path, rel), "utf8")) : null;
        if (now !== item.hash) {
          conflicts.push({ path: rel, reason: "The file changed on this computer while it was being saved. Your version was kept." });
          this.record({ projectId, agent: item.pending.agentName, action: "apply", target, allowed: false, detail: "conflict with a local edit" });
          stale = stale ?? "A file changed on this computer after the diff was shown. Refresh the review.";
          continue;
        }
        this.backups?.before(projectId, entry.runId, folder.path, rel, item.content, auto);
        writeInside(folder.path, rel, item.content);
        applied.push(rel);
        this.ledger.settle(projectId, entry.runId, rel, "applied", folder.path);
        this.record({ projectId, agent: item.pending.agentName, action: "apply", target, allowed: true, detail: item.hash === null ? "new file" : "updated" });
      } catch (error) {
        fail(error instanceof AccessDenied ? error.message : `Could not write ${rel}: ${(error as Error).message}`);
      }
    }
    return done(stale);
  }

  // Applies the chosen files of a preview. Everything is checked again: the author's permission and
  // the folder's (revoked since?), the real path, teammates' reservations, and the file on disk (if
  // it changed since the diff was shown, it is a conflict with a local edit and is not overwritten).
  apply(projectId: string, previewId: unknown, chosen: unknown, accept?: unknown) {
    const preview = typeof previewId === "string" ? this.previews.get(previewId) : undefined;
    if (!preview || preview.projectId !== projectId || preview.runId) throw new Error("Show the changes again before applying them.");
    const wanted = Array.isArray(chosen) ? chosen.filter((p): p is string => typeof p === "string").map((p) => p.toLowerCase()) : [];
    const applied: string[] = [];
    const conflicts: { path: string; reason: string }[] = [];
    const blocked: { path: string; reason: string }[] = [];
    const folder = this.store.project(projectId).folders.find((f) => f.id === preview.folderId);
    const missing = folder?.write ? notAccepted(this.missingFor(projectId, preview, folder.path, wanted), accept) : [];
    if (missing.length) return { applied, conflicts, blocked, missing };
    const reserved = folder ? this.reservedByOthers(projectId, wanted.map((w) => preview.items.get(w)?.pending.path ?? w)) : null;
    for (const key of wanted) {
      const item = preview.items.get(key);
      if (!item) { blocked.push({ path: key, reason: "Not in the reviewed changes." }); continue; }
      const rel = item.pending.path;
      const target = folder ? path.join(folder.path, ...rel.split("/")) : rel;
      const fail = (reason: string) => {
        blocked.push({ path: rel, reason });
        this.record({ projectId, agent: item.pending.agentName, action: "apply", target, allowed: false, detail: reason });
      };
      if (!folder) { fail("The folder is no longer granted."); continue; }
      if (!folder.write) { fail(`${folder.path} is read-only for agents now.`); continue; }
      const issue = this.authorIssue(projectId, item.pending, this.store.agent(projectId, item.pending.agentKey, folder.path));
      if (issue) { fail(issue); continue; }
      if (reserved) { fail(reserved); continue; }
      try {
        const now = fs.existsSync(target) ? sha(fs.readFileSync(resolveForRead(folder.path, rel), "utf8")) : null;
        if (now !== item.hash) {
          conflicts.push({ path: rel, reason: "The file changed on this computer after the diff was shown. Your local edit was kept; review the changes again." });
          this.record({ projectId, agent: item.pending.agentName, action: "apply", target, allowed: false, detail: "conflict with a local edit" });
          continue;
        }
        this.backups?.before(projectId, item.pending.runId, folder.path, rel, item.content, false);
        writeInside(folder.path, rel, item.content);
        applied.push(rel);
        this.ledger.settle(projectId, item.pending.runId, rel, "applied", folder.path);
        this.record({ projectId, agent: item.pending.agentName, action: "apply", target, allowed: true, detail: item.hash === null ? "new file" : "updated" });
      } catch (error) {
        fail(error instanceof AccessDenied ? error.message : `Could not write ${rel}: ${(error as Error).message}`);
      }
    }
    this.previews.delete(preview.id);
    if (applied.length) this.onChanges(projectId);
    return { applied, conflicts, blocked, missing };
  }

  // ---- Commit and push what was applied (the user's buttons, never an agent) --------------------

  private writableFolder(projectId: string, folderId: unknown) {
    const folder = this.store.project(projectId).folders.find((f) => f.id === folderId);
    if (!folder) throw new Error("Choose a granted folder.");
    if (!folder.write) throw new Error(`${folder.path} does not accept changes. Allow changes there first.`);
    if (!this.git) throw new Error("git is not available here.");
    return { folder, git: this.git };
  }

  // The Update button: brings the project's folder up to date with GitHub (fast-forward only).
  async updateFromGithub(projectId: string): Promise<PullResult> {
    const folder = this.directFolder(projectId) ?? this.folderPaths(projectId)[0] ?? null;
    if (!folder) throw new Error("This project has no folder on this computer to update. Add a repository first.");
    if (!this.git) throw new Error("git is not available here.");
    return gitUpdate(this.git, folder);
  }

  async gitState(projectId: string, folderId: unknown): Promise<GitState> {
    const folder = this.store.project(projectId).folders.find((f) => f.id === folderId);
    if (!folder || !this.git) return { repo: false, branch: null, upstream: null, ahead: 0, remote: false, problem: folder ? "git is not available here." : "Choose a granted folder." };
    return gitState(this.git, folder.path);
  }

  async commit(projectId: string, folderId: unknown, paths: unknown, message: unknown) {
    const { folder, git } = this.writableFolder(projectId, folderId);
    try {
      const r = await gitCommit(git, folder.path, paths, message);
      this.record({ projectId, agent: "You", action: "commit", target: folder.path, allowed: true, detail: `${r.commit} on ${r.branch ?? "a detached HEAD"}` });
      return r;
    } catch (error) {
      this.record({ projectId, agent: "You", action: "commit", target: folder.path, allowed: false, detail: (error as Error).message.split("\n")[0]! });
      throw error;
    }
  }

  async push(projectId: string, folderId: unknown) {
    const { folder, git } = this.writableFolder(projectId, folderId);
    try {
      const r = await gitPush(git, folder.path);
      this.record({ projectId, agent: "You", action: "push", target: folder.path, allowed: true, detail: `pushed ${r.branch}` });
      return r;
    } catch (error) {
      this.record({ projectId, agent: "You", action: "push", target: folder.path, allowed: false, detail: (error as Error).message.split("\n")[0]! });
      throw error;
    }
  }

  forgetProject(projectId: string): void {
    this.store.forgetProject(projectId);
    this.ledger.forget(projectId);
    this.log.delete(projectId);
    for (const [id, p] of this.previews) if (p.projectId === projectId) this.previews.delete(id);
  }
}

// What the app recorded about a file's task: approved by a reviewer, delivered without review, or
// not passed (failed, blocked, stopped, or not finished).
export function verificationOf(task: TaskOutcome | undefined): { state: "reviewed" | "unverified" | "blocked"; note: string } {
  if (!task) return { state: "unverified", note: "No review was recorded for this file." };
  if (task.status === "done") return task.approved ? { state: "reviewed", note: task.note ?? "Approved by a reviewer." } : { state: "unverified", note: task.note ?? "Done without a recorded review." };
  if (task.status === "unverified") return { state: "unverified", note: task.note ?? "No reviewer checked this." };
  if (["failed", "blocked", "stopped"].includes(task.status)) return { state: "blocked", note: task.note ?? `The task ${task.status === "failed" ? "failed review" : `was ${task.status}`}.` };
  return { state: "blocked", note: "Its task has not finished." };
}

const needsNoReview = (task: TaskOutcome | undefined) => task?.status === "done" && task.approved === undefined && Boolean(task.note?.startsWith(NO_REVIEW_NEEDED));

async function defaultBranchOf(folder: string): Promise<string | null> {
  const r = await gitRunner(() => process.env)(folder, ["branch", "--show-current"]);
  return r.ok ? r.stdout.trim() || null : null;
}
