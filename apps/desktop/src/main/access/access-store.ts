import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { AccessDenied, liveRoot, relativeParts, resolveForRead } from "./paths";

// Computer access, per project, kept on this computer only (userData/access/access.json; never sent
// to Teams or anywhere else). A project has folders the user granted, with whether agents may write
// there; each agent (by its permanent key) has its own permissions in that project; and the project
// has commands the user approved, each with its working folder. A folder the person adds is open to the whole
// team: every agent without ticks of its own, also one hired later, may read it and deliver changes to it (the
// folder's own "Allow changes" still decides). Secret files are left out. In the project's own 0rqestra workspace
// (this computer's copy of a cloud project) such an agent may also run approved checks. Ticks the person set for an
// agent, "Revoke all agents" and a folder closed to the team always win.
// The file is read again on every check, so a revoke takes effect at once, also during a run.

// readAll: true, every agent may read the folder whatever its ticks say; false, the person closed it to agents
// without ticks of their own; not set, the default above.
export interface FolderGrant { id: string; path: string; write: boolean; addedAt: string; readAll?: boolean }
export interface AgentAccess { read: boolean; write: boolean; commands: boolean }
export interface ApprovedCommand { id: string; label: string; command: string; folderId: string; cwd: string; approvedAt: string }
interface ProjectAccess { folders: FolderGrant[]; agents: Record<string, AgentAccess>; commands: ApprovedCommand[]; localChecks?: boolean; defaultsOff?: boolean; reviewFirst?: boolean }
interface AccessFile { version: 1; projects: Record<string, ProjectAccess> }

export const NO_ACCESS: AgentAccess = { read: false, write: false, commands: false };
const OWN_ACCESS: AgentAccess = { read: true, write: true, commands: true };
const FOLDER_ACCESS: AgentAccess = { read: true, write: true, commands: false };
const PROJECT_ID = /^[A-Za-z0-9_-]{1,80}$/;
const AGENT_KEY = /^[A-Za-z0-9_:.-]{1,160}$/;
const MAX_FOLDERS = 20;
const MAX_COMMANDS = 20;

export interface AccessView {
  folders: (FolderGrant & { available: boolean; problem: string | null; everyoneReads: boolean })[];
  agents: Record<string, AgentAccess>;
  // What an agent with no ticks of its own may do in the project's folders; null when that is nothing.
  defaultAccess: AgentAccess | null;
  // "Revoke all agents" was used: only agents with ticks have access, also in folders added later.
  revoked: boolean;
  // Whether one of the folders is the project's own 0rqestra workspace.
  ownWorkspace: boolean;
  commands: (ApprovedCommand & { folderPath: string; cwdPath: string })[];
  // Team agents may run the project's install, type check and tests on this computer when Docker is not available
  // (team/project-checks.ts). Off by default; not a sandbox.
  localChecks: boolean;
  // Keep a finished run's files waiting for review, also in the project's own 0rqestra workspace. Off by default.
  reviewFirst: boolean;
}

export class AccessStore {
  private readonly file: string;

  constructor(dataDir: string, private readonly ownWorkspace: (projectId: string) => string | null = () => null) {
    this.file = path.join(dataDir, "access", "access.json");
  }

  // Whether a granted folder is the project's own 0rqestra workspace (asked every time: links change).
  private isOwn(projectId: string, folderPath: string): boolean {
    try {
      const own = this.ownWorkspace(projectId);
      return Boolean(own) && fs.realpathSync.native(own!).toLowerCase() === folderPath.toLowerCase();
    } catch {
      return false;
    }
  }

  private read(): AccessFile {
    try {
      const v = JSON.parse(fs.readFileSync(this.file, "utf8")) as AccessFile;
      if (v && v.version === 1 && v.projects && typeof v.projects === "object") return v;
    } catch {
      // No access granted yet (or an unreadable file: then nothing is allowed).
    }
    return { version: 1, projects: {} };
  }

  private write(data: AccessFile): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(data, null, 2), "utf8");
    fs.renameSync(temp, this.file);
  }

  private change(projectId: string, fn: (p: ProjectAccess) => void): AccessView {
    checkProject(projectId);
    const data = this.read();
    const p = data.projects[projectId] ?? { folders: [], agents: {}, commands: [] };
    fn(p);
    data.projects[projectId] = p;
    this.write(data);
    return this.view(projectId);
  }

  // Every folder granted to any project, for the in-app folder menus.
  allFolderPaths(): string[] {
    return Object.values(this.read().projects).flatMap((p) => (p.folders || []).map((f) => f.path));
  }

  project(projectId: string): ProjectAccess {
    checkProject(projectId);
    return this.read().projects[projectId] ?? { folders: [], agents: {}, commands: [] };
  }

  view(projectId: string): AccessView {
    const p = this.project(projectId);
    const folderPath = (id: string) => p.folders.find((f) => f.id === id)?.path ?? "";
    const initial = this.defaults(projectId, p);
    return {
      folders: p.folders.map((f) => {
        const everyoneReads = f.readAll === true || (this.defaultFor(projectId, p, f).read && Object.values(p.agents).every((a) => a.read));
        try {
          liveRoot(f.path);
          return { ...f, everyoneReads, available: true, problem: null };
        } catch (error) {
          return { ...f, everyoneReads, available: false, problem: (error as Error).message };
        }
      }),
      agents: { ...p.agents },
      defaultAccess: initial.read ? initial : null,
      revoked: p.defaultsOff === true,
      ownWorkspace: p.folders.some((f) => this.isOwn(projectId, f.path)),
      commands: p.commands.map((c) => ({ ...c, folderPath: folderPath(c.folderId), cwdPath: c.cwd ? path.join(folderPath(c.folderId), ...c.cwd.split("/")) : folderPath(c.folderId) })),
      localChecks: p.localChecks === true,
      reviewFirst: p.reviewFirst === true,
    };
  }

  // Read again on every check, so switching it off stops new checks at once, also during a run.
  localChecks(projectId: string): boolean {
    try { return this.project(projectId).localChecks === true; } catch { return false; }
  }

  setLocalChecks(projectId: string, on: unknown): AccessView {
    return this.change(projectId, (p) => {
      if (on === true) p.localChecks = true;
      else delete p.localChecks;
    });
  }

  // The project's own 0rqestra workspace, when agents may change it: where a finished run's files go by themselves.
  // null when there is none, or the person asked to review first.
  ownFolderFor(projectId: string): FolderGrant | null {
    const p = this.project(projectId);
    if (p.reviewFirst) return null;
    return p.folders.find((f) => f.write && this.isOwn(projectId, f.path)) ?? null;
  }

  setReviewFirst(projectId: string, on: unknown): AccessView {
    return this.change(projectId, (p) => {
      if (on === true) p.reviewFirst = true;
      else delete p.reviewFirst;
    });
  }

  // A folder the user chose in the system's folder picker. Granted read-only.
  addFolder(projectId: string, chosen: string): AccessView {
    if (typeof chosen !== "string" || !path.isAbsolute(chosen)) throw new Error("Choose a folder.");
    let real: string;
    try {
      real = fs.realpathSync.native(chosen);
    } catch {
      throw new Error("That folder does not exist.");
    }
    if (!fs.statSync(real).isDirectory()) throw new Error("Choose a folder, not a file.");
    if (path.parse(real).root.toLowerCase() === real.toLowerCase() || path.parse(real).root.toLowerCase() === `${real.toLowerCase()}\\`) throw new Error("A whole drive cannot be granted. Choose the project's folder.");
    return this.change(projectId, (p) => {
      if (p.folders.some((f) => f.path.toLowerCase() === real.toLowerCase())) return;
      if (p.folders.length >= MAX_FOLDERS) throw new Error(`At most ${MAX_FOLDERS} folders per project.`);
      p.folders.push({ id: newId("f"), path: real, write: false, addedAt: new Date().toISOString() });
    });
  }

  // On: every agent of the project, ticked or not, may read this folder. Off: only agents with ticks of their own.
  setFolderShared(projectId: string, folderId: unknown, on: unknown): AccessView {
    return this.change(projectId, (p) => {
      const f = p.folders.find((x) => x.id === folderId);
      if (!f) throw new Error("Unknown folder.");
      f.readAll = on === true;
    });
  }

  setFolderWrite(projectId: string, folderId: unknown, write: unknown): AccessView {
    return this.change(projectId, (p) => {
      const f = p.folders.find((x) => x.id === folderId);
      if (!f) throw new Error("Unknown folder.");
      f.write = write === true;
    });
  }

  revokeFolder(projectId: string, folderId: unknown): AccessView {
    return this.change(projectId, (p) => {
      p.folders = p.folders.filter((f) => f.id !== folderId);
      p.commands = p.commands.filter((c) => c.folderId !== folderId);
    });
  }

  setAgent(projectId: string, agentKey: unknown, raw: unknown): AccessView {
    if (typeof agentKey !== "string" || !AGENT_KEY.test(agentKey)) throw new Error("Unknown agent.");
    const v = (raw ?? {}) as Record<string, unknown>;
    return this.change(projectId, (p) => {
      const next = { read: v.read === true, write: v.write === true, commands: v.commands === true };
      // Writing and running checks need reading.
      if (next.write || next.commands) next.read = true;
      // Kept also when nothing is ticked: the agent then has no access, not the default.
      p.agents[agentKey] = next;
    });
  }

  // "Revoke all": every agent loses access in this project, also agents hired later; the folders stay listed.
  revokeAgents(projectId: string): AccessView {
    return this.change(projectId, (p) => {
      p.agents = {};
      p.defaultsOff = true;
      for (const f of p.folders) delete f.readAll;
    });
  }

  // A command the user approves, after seeing the command and the folder it runs in.
  addCommand(projectId: string, raw: unknown): AccessView {
    const v = (raw ?? {}) as Record<string, unknown>;
    const label = typeof v.label === "string" ? v.label.trim().slice(0, 40) : "";
    const command = typeof v.command === "string" ? v.command.trim() : "";
    const cwd = typeof v.cwd === "string" ? v.cwd.trim() : "";
    if (!label) throw new Error("Give the command a name, such as Tests.");
    if (!command || command.length > 300 || [...command].some((c) => c.charCodeAt(0) < 32)) throw new Error("Enter the command on one line (at most 300 characters).");
    const parts = relativeParts(cwd);
    if (!parts) throw new Error("The working folder must be inside the granted folder.");
    return this.change(projectId, (p) => {
      const folder = p.folders.find((f) => f.id === v.folderId);
      if (!folder) throw new Error("Choose a granted folder for the command.");
      const real = resolveForRead(folder.path, parts.join("/"));
      if (!fs.statSync(real).isDirectory()) throw new Error("The working folder must be a folder.");
      if (p.commands.length >= MAX_COMMANDS) throw new Error(`At most ${MAX_COMMANDS} commands per project.`);
      p.commands.push({ id: newId("c"), label, command, folderId: folder.id, cwd: parts.join("/"), approvedAt: new Date().toISOString() });
    });
  }

  removeCommand(projectId: string, commandId: unknown): AccessView {
    return this.change(projectId, (p) => {
      p.commands = p.commands.filter((c) => c.id !== commandId);
    });
  }

  // The project was removed from 0rqestra: its computer access goes with it.
  forgetProject(projectId: string): void {
    checkProject(projectId);
    const data = this.read();
    if (!data.projects[projectId]) return;
    delete data.projects[projectId];
    this.write(data);
  }

  // What an agent may do in a project, now: in one folder, or (without a folder) anywhere in it. An agent
  // with ticks of its own has those in every folder; one without has the default. A folder every agent may
  // read can also be read whatever the ticks say.
  agent(projectId: string, agentKey: string | undefined, folderPath?: string): AgentAccess {
    if (!agentKey) return NO_ACCESS;
    const p = this.project(projectId);
    const own = p.agents[agentKey] ?? this.defaults(projectId, p, folderPath);
    return !own.read && this.shared(projectId, folderPath) ? { ...own, read: true } : own;
  }

  // Whether an agent reads a folder the person added without a tick of its own: then what may hold secrets, git
  // data, dependencies and caches are left out.
  sharedOnly(projectId: string, agentKey: string | undefined, folderPath: string): boolean {
    if (!agentKey || !this.agent(projectId, agentKey, folderPath).read) return false;
    const p = this.project(projectId);
    const ticked = p.agents[agentKey];
    return ticked ? !ticked.read : !(this.isOwn(projectId, folderPath) && this.defaults(projectId, p, folderPath).read);
  }

  // Whether an agent without ticks of its own may read this folder.
  openToAll(projectId: string, folderPath: string): boolean {
    return this.shared(projectId, folderPath) || this.defaults(projectId, this.project(projectId), folderPath).read;
  }

  private shared(projectId: string, folderPath?: string): boolean {
    return this.project(projectId).folders.some((f) => f.readAll === true && (folderPath === undefined || f.path === folderPath));
  }

  private defaultFor(projectId: string, p: ProjectAccess, folder: FolderGrant): AgentAccess {
    if (p.defaultsOff || folder.readAll === false) return NO_ACCESS;
    return this.isOwn(projectId, folder.path) ? OWN_ACCESS : FOLDER_ACCESS;
  }

  // The default in one folder, or what it adds up to in all of them.
  private defaults(projectId: string, p: ProjectAccess, folderPath?: string): AgentAccess {
    const all = p.folders.filter((f) => folderPath === undefined || f.path === folderPath).map((f) => this.defaultFor(projectId, p, f));
    return { read: all.some((a) => a.read), write: all.some((a) => a.write), commands: all.some((a) => a.commands) };
  }
}

function checkProject(projectId: string): void {
  if (typeof projectId !== "string" || !PROJECT_ID.test(projectId)) throw new AccessDenied("Unknown project.");
}

function newId(prefix: string): string {
  return `${prefix}${crypto.randomBytes(5).toString("hex")}`;
}
