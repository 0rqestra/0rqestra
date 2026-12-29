import { relativeParts, resolveForRead } from "../access/paths";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// Skills on this computer: imported copies in 0rqestra's app data, and which agent has which skill.
// A skill is a SKILL.md (instructions with a short name and description) and, from a folder, the
// files next to it. The copy is the app's own, so it keeps working when the original is moved or
// deleted. Assignments are kept per agent under the agent's permanent key (not its name and not a
// project), so an agent keeps its skills when renamed, after a restart, and in every project it is
// added to. No credentials are stored here.

export interface SkillRecord {
  id: string;
  name: string;
  description: string;
  // Where it was imported from (a file or folder name), for the user.
  source: string;
  files: number;
  importedAt: string;
  version?: string;
}

export interface SkillPreview {
  selectionId: string;
  name: string;
  description: string;
  excerpt: string;
  source: string;
  files: string[];
  // Set when a skill with this name is already on this computer (installing reuses or updates it).
  existingId: string | null;
}

export interface PluginPreview {
  name: string;
  description: string;
  version?: string;
  skills: SkillPreview[];
  // Parts of the plugin that are not imported: "commands", "agents", "hooks", "MCP servers".
  left: string[];
  // Skills that could not be read, with why.
  problems: string[];
}

const MAX_PLUGIN_SKILLS = 40;

function isPlainFile(file: string): boolean {
  try { return fs.lstatSync(file).isFile(); } catch { return false; }
}
function isPlainDir(dir: string): boolean {
  try { return fs.lstatSync(dir).isDirectory(); } catch { return false; }
}

// .claude-plugin/plugin.json, or nothing (a plugin may have no manifest).
function readPluginManifest(root: string): Record<string, unknown> {
  const file = path.join(root, ".claude-plugin", "plugin.json");
  if (!isPlainFile(file) || fs.statSync(file).size > 200_000) return {};
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch { return {}; }
}

// The plugin's skill folders: skills/<name>/ and any extra skill paths in the manifest, kept inside
// the plugin folder and without links.
function pluginSkillDirs(root: string, manifest: Record<string, unknown>): string[] {
  const extra = typeof manifest.skills === "string" ? [manifest.skills] : Array.isArray(manifest.skills) ? manifest.skills.filter((x): x is string => typeof x === "string") : [];
  const bases = [...new Set(["skills", ...extra.map((x) => x.replace(/^\.\//, "").replace(/\/+$/, ""))])];
  const out: string[] = [];
  for (const base of bases) {
    const parts = base.split("/");
    // A manifest may point at a hidden folder such as ./.claude/skills, never at "." or "..".
    if (!base || parts.some((p) => !/^\.?[A-Za-z0-9_][A-Za-z0-9_. -]{0,99}$/.test(p) || p.includes(".."))) continue;
    let dir = root;
    let ok = true;
    for (const part of parts) { dir = path.join(dir, part); if (!isPlainDir(dir)) { ok = false; break; } }
    if (!ok) continue;
    if (isPlainFile(path.join(dir, "SKILL.md"))) { out.push(dir); continue; }
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const sub = path.join(dir, e.name);
      if (e.isDirectory() && !e.name.startsWith(".") && SEGMENT.test(e.name) && isPlainFile(path.join(sub, "SKILL.md"))) out.push(sub);
    }
  }
  return [...new Set(out)];
}

function pluginLeftovers(root: string, manifest: Record<string, unknown>): string[] {
  const has = (key: string, dir: string, file?: string) => key in manifest || isPlainDir(path.join(root, dir)) || (file ? isPlainFile(path.join(root, file)) : false);
  return [
    ...(has("commands", "commands") ? ["commands"] : []),
    ...(has("agents", "agents") ? ["agents"] : []),
    ...(has("hooks", "hooks", "hooks/hooks.json") ? ["hooks"] : []),
    ...(has("mcpServers", "mcp", ".mcp.json") ? ["MCP servers"] : []),
  ];
}

interface Staged { name: string; description: string; markdown: string; source: string; files: { rel: string; data: Buffer }[]; at: number }
// `off`: skills assigned to the agent but switched off (kept, not given to it until switched on).
interface AssignmentFile { agents: Record<string, { name: string; skills: string[]; off?: string[] }> }

export const AGENT_KEY = /^[A-Za-z0-9:_-]{1,100}$/;
export const SKILL_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_SKILL_MD = 100_000;
const MAX_FILES = 50;
const MAX_FOLDER_BYTES = 2_000_000;
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_. -]{0,99}$/;
const STAGE_TTL_MS = 30 * 60_000;

// Reads the front matter (name, description) of a SKILL.md, as Claude Code and Codex skills write it.
export function parseSkill(markdown: string, fallbackName: string): { name: string; description: string; body: string } {
  const text = markdown.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const front = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  const meta: Record<string, string> = {};
  if (front) {
    for (const line of front[1]!.split("\n")) {
      const m = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
      if (m) meta[m[1]!.toLowerCase()] = m[2]!.replace(/^["']|["']$/g, "").trim();
    }
  }
  const body = (front ? text.slice(front[0].length) : text).trim();
  const heading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim();
  const firstParagraph = body.split(/\n\s*\n/).map((p) => p.trim()).find((p) => p && !p.startsWith("#")) ?? "";
  const name = (meta.name || heading || fallbackName).slice(0, 80);
  const description = (meta.description || firstParagraph).replace(/\s+/g, " ").slice(0, 400);
  return { name, description, body };
}

export function skillIdFor(name: string): string {
  const slug = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
  return slug || "skill";
}

export class SkillStore {
  private staged = new Map<string, Staged>();
  private loaded = new Map<string, { stamp: string; instructions: string }>();

  constructor(private readonly dir: string, private readonly now: () => number = Date.now) {}

  private get skillsDir(): string { return path.join(this.dir, "skills"); }
  private readJson<T>(file: string, fallback: T): T {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir, file), "utf8")) as T;
    } catch {
      return fallback;
    }
  }
  private writeJson(file: string, value: unknown): void {
    fs.mkdirSync(this.dir, { recursive: true });
    const target = path.join(this.dir, file);
    const tmp = `${target}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value, null, 1));
    fs.renameSync(tmp, target);
  }

  list(): SkillRecord[] {
    return this.readJson<SkillRecord[]>("skills.json", []).filter((s) => SKILL_ID.test(s.id));
  }

  get(id: string): { record: SkillRecord; instructions: string } | null {
    if (!SKILL_ID.test(id)) return null;
    const record = this.list().find((s) => s.id === id);
    if (!record) return null;
    try {
      const file = this.resourcePath(id, "SKILL.md");
      if (!file) return null;
      const stat = fs.lstatSync(file, { bigint: true });
      if (stat.size > BigInt(MAX_SKILL_MD)) return null;
      const stamp = [record.version ?? record.importedAt, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
      const cached = this.loaded.get(id);
      if (cached?.stamp === stamp) return { record, instructions: cached.instructions };
      const instructions = parseSkill(fs.readFileSync(file, "utf8"), record.name).body;
      this.loaded.delete(id);
      this.loaded.set(id, { stamp, instructions });
      if (this.loaded.size > 24) this.loaded.delete(this.loaded.keys().next().value!);
      return { record, instructions };
    } catch {
      return null;
    }
  }

  hasInstructions(id: string): boolean {
    return SKILL_ID.test(id) && this.resourcePath(id, "SKILL.md") !== null;
  }

  resources(id: string): string[] {
    if (!SKILL_ID.test(id) || !this.list().some((skill) => skill.id === id)) return [];
    const root = path.join(this.skillsDir, id);
    const files: string[] = [];
    const walk = (directory: string, prefix: string, depth: number) => {
      if (depth > 4 || files.length >= MAX_FILES) return;
      for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (files.length >= MAX_FILES || entry.isSymbolicLink() || !SEGMENT.test(entry.name)) continue;
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(path.join(directory, entry.name), rel, depth + 1);
        else if (rel !== "SKILL.md" && /\.(?:md|txt|json|ya?ml|csv)$/i.test(rel)) files.push(rel);
      }
    };
    try {
      if (!this.resourcePath(id, "SKILL.md")) return [];
      walk(root, "", 0);
      return files;
    } catch { return []; }
  }

  resource(id: string, relative: string): string | null {
    if (relative === "SKILL.md" || !this.resources(id).includes(relative)) return null;
    const file = this.resourcePath(id, relative);
    try {
      return file && fs.statSync(file).size <= MAX_SKILL_MD ? fs.readFileSync(file, "utf8").slice(0, 12_000) : null;
    } catch { return null; }
  }

  private resourcePath(id: string, ref: string): string | null {
    const parts = relativeParts(ref);
    if (!parts?.length || parts.some((part) => !SEGMENT.test(part))) return null;
    try {
      const skills = path.join(fs.realpathSync.native(this.dir), "skills");
      const root = path.join(skills, id);
      if (fs.lstatSync(skills).isSymbolicLink() || fs.lstatSync(root).isSymbolicLink()) return null;
      let file = root;
      for (const part of parts) {
        file = path.join(file, part);
        if (fs.lstatSync(file).isSymbolicLink()) return null;
      }
      return fs.lstatSync(file).isFile() && resolveForRead(root, ref) === file ? file : null;
    } catch { return null; }
  }

  // ---- Importing: stage (preview), then install (copy) -------------------------------------

  private stage(s: Omit<Staged, "at">): SkillPreview {
    for (const [k, v] of this.staged) if (this.now() - v.at > STAGE_TTL_MS) this.staged.delete(k);
    const selectionId = crypto.randomUUID();
    this.staged.set(selectionId, { ...s, at: this.now() });
    const existing = this.list().find((r) => r.name.toLowerCase() === s.name.toLowerCase());
    return { selectionId, name: s.name, description: s.description, excerpt: parseSkill(s.markdown, s.name).body.slice(0, 1200), source: s.source, files: s.files.map((f) => f.rel), existingId: existing?.id ?? null };
  }

  // A SKILL.md given as text (dropped on the window).
  stageText(fileName: string, text: string): SkillPreview {
    if (typeof text !== "string" || !text.trim()) throw new Error("That file is empty.");
    if (text.length > MAX_SKILL_MD) throw new Error("A SKILL.md can be at most 100 KB.");
    const source = path.basename(String(fileName || "SKILL.md")).slice(0, 100);
    const parsed = parseSkill(text, source.replace(/\.md$/i, ""));
    return this.stage({ name: parsed.name, description: parsed.description, markdown: text, source, files: [{ rel: "SKILL.md", data: Buffer.from(text, "utf8") }] });
  }

  // A file or folder the user chose in the system dialog.
  stagePath(chosen: string): SkillPreview {
    const stat = fs.lstatSync(chosen);
    if (stat.isSymbolicLink()) throw new Error("Choose the skill itself, not a link to it.");
    if (stat.isFile()) {
      if (stat.size > MAX_SKILL_MD) throw new Error("A SKILL.md can be at most 100 KB.");
      return this.stageText(path.basename(chosen), fs.readFileSync(chosen, "utf8"));
    }
    if (!stat.isDirectory()) throw new Error("Choose a SKILL.md file or a skill folder.");
    return this.stageFolder(chosen, path.basename(chosen));
  }

  // The files of a skill folder (no hidden files, links or odd names), within the size limits.
  private readFolder(dir: string): { rel: string; data: Buffer }[] {
    const files: { rel: string; data: Buffer }[] = [];
    let bytes = 0;
    const walk = (folder: string, prefix: string, depth: number) => {
      if (depth > 4) return;
      for (const e of fs.readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (e.name.startsWith(".") || e.isSymbolicLink() || !SEGMENT.test(e.name)) continue;
        const rel = prefix ? `${prefix}/${e.name}` : e.name;
        if (e.isDirectory()) walk(path.join(folder, e.name), rel, depth + 1);
        else if (e.isFile()) {
          const data = fs.readFileSync(path.join(folder, e.name));
          bytes += data.length;
          if (files.length >= MAX_FILES || bytes > MAX_FOLDER_BYTES) throw new Error(`A skill folder can have at most ${MAX_FILES} files and 2 MB.`);
          files.push({ rel, data });
        }
      }
    };
    walk(dir, "", 0);
    return files;
  }

  private stageFolder(dir: string, source: string): SkillPreview {
    const files = this.readFolder(dir);
    const main = files.find((f) => f.rel.toLowerCase() === "skill.md");
    if (!main) throw new Error("That folder has no SKILL.md at its top level.");
    const markdown = main.data.toString("utf8");
    if (markdown.length > MAX_SKILL_MD) throw new Error("A SKILL.md can be at most 100 KB.");
    const parsed = parseSkill(markdown, path.basename(dir));
    return this.stage({ name: parsed.name, description: parsed.description, markdown, source, files: files.map((f) => (f === main ? { rel: "SKILL.md", data: f.data } : f)) });
  }

  // A Claude Code plugin folder the user chose: only its skills are staged, one preview each. The
  // plugin's hooks, commands, agents and MCP servers are not imported (`left` names them), so
  // nothing in the plugin runs and no agent gets new access: a skill is text.
  stagePlugin(chosen: string): PluginPreview {
    const stat = fs.lstatSync(chosen);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("Choose the plugin folder itself, not a file or a link.");
    const manifest = readPluginManifest(chosen);
    const skillDirs = pluginSkillDirs(chosen, manifest);
    if (!skillDirs.length) {
      if (isPlainFile(path.join(chosen, ".claude-plugin", "marketplace.json"))) throw new Error("That folder is a marketplace with several plugins. Choose one plugin folder inside it.");
      if (pluginLeftovers(chosen, manifest).includes("MCP servers")) throw new Error("That plugin has no skills, only MCP servers. Orqestra imports skills only.");
      throw new Error("That folder has no skills: a plugin keeps them in skills/<name>/SKILL.md.");
    }
    const name = String(manifest.name || path.basename(chosen)).slice(0, 80);
    const skills: SkillPreview[] = [];
    const problems: string[] = [];
    for (const dir of skillDirs.slice(0, MAX_PLUGIN_SKILLS)) {
      try { skills.push(this.stageFolder(dir, `${name} / ${path.basename(dir)}`)); }
      catch (e) { problems.push(`${path.basename(dir)}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    if (skillDirs.length > MAX_PLUGIN_SKILLS) problems.push(`Only the first ${MAX_PLUGIN_SKILLS} skills are shown.`);
    if (!skills.length) throw new Error(problems[0] ?? "No skill in that plugin could be read.");
    return { name, description: String(manifest.description || "").replace(/\s+/g, " ").slice(0, 400),
      ...(typeof manifest.version === "string" ? { version: manifest.version.slice(0, 40) } : {}),
      skills, left: pluginLeftovers(chosen, manifest), problems };
  }

  // Copies a staged skill into the app's own folder. Re-importing a skill with the same name
  // updates that copy (agents that have it keep it).
  install(selectionId: unknown): SkillRecord {
    const s = typeof selectionId === "string" ? this.staged.get(selectionId) : undefined;
    if (!s) throw new Error("Choose the skill again.");
    const all = this.list();
    const existing = all.find((r) => r.name.toLowerCase() === s.name.toLowerCase());
    let id = existing?.id ?? skillIdFor(s.name);
    if (!existing) for (let n = 2; all.some((r) => r.id === id); n += 1) id = `${skillIdFor(s.name).slice(0, 44)}-${n}`;
    const target = path.join(this.skillsDir, id);
    const tmp = `${target}.${crypto.randomUUID()}.tmp`;
    for (const f of s.files) {
      const out = path.join(tmp, ...f.rel.split("/"));
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, f.data);
    }
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(tmp, target);
    const hash = crypto.createHash("sha256");
    for (const file of s.files) hash.update(file.rel).update("\0").update(file.data).update("\0");
    this.loaded.delete(id);
    const record: SkillRecord = { id, name: s.name, description: s.description, source: s.source,
      files: s.files.length, importedAt: new Date(this.now()).toISOString(), version: hash.digest("hex") };
    this.writeJson("skills.json", [...all.filter((r) => r.id !== id), record]);
    this.staged.delete(selectionId as string);
    return record;
  }

  // ---- Assignments, per agent --------------------------------------------------------------

  private assignments(): AssignmentFile {
    const a = this.readJson<AssignmentFile>("assignments.json", { agents: {} });
    return a && typeof a.agents === "object" ? a : { agents: {} };
  }

  installedOn(agentKey: string): string[] {
    if (!AGENT_KEY.test(agentKey)) return [];
    const known = new Set(this.list().map((s) => s.id));
    const entry = this.assignments().agents[agentKey];
    const off = new Set(entry?.off ?? []);
    return (entry?.skills ?? []).filter((id) => known.has(id) && !off.has(id));
  }

  // Skills assigned to the agent but switched off.
  disabledOn(agentKey: string): string[] {
    if (!AGENT_KEY.test(agentKey)) return [];
    const known = new Set(this.list().map((s) => s.id));
    const entry = this.assignments().agents[agentKey];
    return (entry?.off ?? []).filter((id) => known.has(id) && entry!.skills.includes(id));
  }

  // Switches one assigned skill off or on again for this agent; it stays assigned either way.
  setEnabled(agentKey: unknown, skillId: unknown, on: boolean): string[] {
    if (typeof agentKey !== "string" || !AGENT_KEY.test(agentKey)) throw new Error("Unknown agent.");
    if (typeof skillId !== "string" || !SKILL_ID.test(skillId)) throw new Error("Unknown skill.");
    const a = this.assignments();
    const current = a.agents[agentKey];
    if (!current || !current.skills.includes(skillId)) throw new Error("That skill is not on this agent.");
    const off = new Set(current.off ?? []);
    if (on) off.delete(skillId);
    else off.add(skillId);
    a.agents[agentKey] = { ...current, off: [...off] };
    this.writeJson("assignments.json", a);
    return this.installedOn(agentKey);
  }

  assign(agentKey: unknown, skillId: unknown, agentName: unknown): string[] {
    if (typeof agentKey !== "string" || !AGENT_KEY.test(agentKey)) throw new Error("Unknown agent.");
    if (typeof skillId !== "string" || !this.list().some((s) => s.id === skillId)) throw new Error("Unknown skill.");
    const a = this.assignments();
    const current = a.agents[agentKey] ?? { name: "", skills: [] };
    a.agents[agentKey] = { name: typeof agentName === "string" ? agentName.slice(0, 48) : current.name, skills: [...new Set([...current.skills, skillId])], off: (current.off ?? []).filter((x) => x !== skillId) };
    this.writeJson("assignments.json", a);
    return this.installedOn(agentKey);
  }

  // Removes a skill from one agent only; other agents and the skill itself stay.
  unassign(agentKey: unknown, skillId: unknown): string[] {
    if (typeof agentKey !== "string" || !AGENT_KEY.test(agentKey)) throw new Error("Unknown agent.");
    const a = this.assignments();
    const current = a.agents[agentKey];
    if (current) {
      a.agents[agentKey] = { ...current, skills: current.skills.filter((s) => s !== skillId), off: (current.off ?? []).filter((s) => s !== skillId) };
      this.writeJson("assignments.json", a);
    }
    return this.installedOn(agentKey);
  }

  // Gives another agent the same installed skills (a duplicated saved agent). The two lists are
  // independent afterwards.
  copyAssignments(fromKey: string, toKey: string, toName: string): string[] {
    if (!AGENT_KEY.test(fromKey) || !AGENT_KEY.test(toKey)) throw new Error("Unknown agent.");
    const a = this.assignments();
    const skills = [...this.installedOn(fromKey), ...this.disabledOn(fromKey)];
    if (skills.length) {
      a.agents[toKey] = { name: String(toName).slice(0, 48), skills: [...new Set([...(a.agents[toKey]?.skills ?? []), ...skills])], off: this.disabledOn(fromKey) };
      this.writeJson("assignments.json", a);
    }
    return this.installedOn(toKey);
  }

  // What an agent may use in a project: its installed skills plus the project's skills that are on
  // for it. Unknown ids are dropped.
  allowedFor(agentKey: string | undefined, projectSkills: string[] = []): SkillRecord[] {
    const ids = new Set([...(agentKey ? this.installedOn(agentKey) : []), ...projectSkills]);
    if (agentKey) for (const id of this.disabledOn(agentKey)) ids.delete(id);
    return this.list().filter((s) => ids.has(s.id));
  }
}
