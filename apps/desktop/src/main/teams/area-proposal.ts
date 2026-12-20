// Areas, PR 4 (docs/superpowers/specs/2026-12-20-areas-design.md, 5.2): how a project's areas are first suggested.
//
// Rules over the folder structure come first and cost nothing: when the top-level folders look like a clear split (2 to 12
// folders with files in them) each becomes an area, named after its folder. The Manager's model refines only when the rules find
// no clear structure, or when the owner presses "Suggest better". Its answer is cached per project until the one-sentence goal
// changes. The owner always approves: nothing here is sent to Supabase (the approved areas are saved by the service).
// Everything runs on this computer: the folder listing is names and counts only, never file contents. No assumption about
// what the project is: the rules see folders, not file types.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { areaText, type AreaInput } from "./areas";
import { normalizeRepoPath } from "./reservations";
import { builtinExclusion } from "../workspace/sync-policy";
import type { ChatEvent, ProviderAdapter, ToolId } from "../providers/types";

export const MIN_FOLDERS = 2;
export const MAX_FOLDERS = 12;
const MAX_FILES = 5000;
const MAX_DEPTH = 6;

// Top-level folder -> number of files in it (names only). Hidden folders and what the sync rules never share (dependencies,
// caches, secrets) are left out. Files at the top level belong to no area, so they are not counted.
export function topFolders(root: string): Record<string, number> {
  const counts: Record<string, number> = {};
  let seen = 0;
  const walk = (dir: string, rel: string, depth: number): void => {
    if (depth > MAX_DEPTH || seen >= MAX_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".") || e.isSymbolicLink()) continue;
      const next = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), next, depth + 1);
      else if (rel && !builtinExclusion(next) && seen++ < MAX_FILES) counts[rel.split("/")[0]!] = (counts[rel.split("/")[0]!] ?? 0) + 1;
    }
  };
  walk(root, "", 0);
  return counts;
}

export const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
const humanize = (folder: string): string => {
  const words = folder.replace(/[-_.]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim();
  return (words.charAt(0).toUpperCase() + words.slice(1)).slice(0, 60);
};

export interface RuleResult { clear: boolean; areas: AreaInput[] }

export function proposeByRules(counts: Record<string, number>): RuleResult {
  const folders = Object.keys(counts).filter((f) => counts[f]! > 0 && normalizeRepoPath(f) !== null).sort();
  if (folders.length < MIN_FOLDERS || folders.length > MAX_FOLDERS) return { clear: false, areas: [] };
  const used = new Set<string>();
  const areas = folders.map((f, position) => {
    let key = slug(f) || `area-${position + 1}`;
    for (let n = 2; used.has(key); n++) key = `${key.slice(0, 36)}-${n}`;
    used.add(key);
    return { key, name: humanize(f), folders: [`${f}/`], position };
  });
  return { clear: true, areas };
}

// The model's job: name, merge and describe, never to invent folders. Neutral on purpose: it does not say what kind of project.
export function refinePrompt(o: { name: string; goal: string; counts: Record<string, number> }): string {
  const folders = Object.entries(o.counts).sort(([a], [b]) => a.localeCompare(b)).slice(0, 60).map(([f, n]) => `${f}/ (${n} files)`);
  return [
    "Split this shared project into 3 to 8 named areas that teammates can work on side by side without getting in each other's way.",
    `Project: ${o.name}`,
    `Goal, written by the owner: ${o.goal}`,
    `Top-level folders (names and file counts only): ${folders.length ? folders.join(", ") : "none yet"}`,
    "Rules: do not assume what kind of project this is. Name each area for the work it covers, in the owner's own words where you can.",
    "An area's folders must come from the list above (several areas may share none yet). A new project may have no folders: then give none.",
    'Answer with JSON only: {"areas":[{"name":"…","purpose":"one sentence","folders":["folder/"]}]}',
  ].join("\n");
}

// The model's answer as areas: only folders that exist, text cleaned, bad entries dropped, at most 8.
export function parseRefinement(answer: string, counts: Record<string, number>): AreaInput[] {
  const match = /\{[\s\S]*\}/.exec(answer);
  if (!match) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(match[0]);
  } catch {
    return [];
  }
  const list = (raw as { areas?: unknown }).areas;
  const used = new Set<string>();
  const out: AreaInput[] = [];
  for (const item of (Array.isArray(list) ? list : []).slice(0, 20)) {
    if (out.length >= 8) break;
    try {
      const a = item as { name?: unknown; purpose?: unknown; folders?: unknown };
      const name = areaText(a.name, 60);
      let key = slug(name);
      if (!name || !key) continue;
      for (let n = 2; used.has(key); n++) key = `${key.slice(0, 36)}-${n}`;
      used.add(key);
      const folders = (Array.isArray(a.folders) ? a.folders : []).map((f) => String(f).replace(/\/+$/, "")).filter((f) => counts[f] !== undefined).map((f) => `${f}/`);
      out.push({ key, name, purpose: areaText(a.purpose, 300), folders: [...new Set(folders)], position: out.length });
    } catch {
      /* an entry with a key-like or too long text is left out */
    }
  }
  return out;
}

export interface Proposal {
  areas: AreaInput[];
  source: "rules" | "model" | "cache" | "none";
  // The rules found no clear split and there is no goal yet: the window asks for one sentence.
  needsGoal: boolean;
  message: string | null;
}

export interface ProposalCache {
  get(projectId: string): { goalHash: string; areas: AreaInput[] } | null;
  set(projectId: string, entry: { goalHash: string; areas: AreaInput[] }): void;
}

export class FileProposalCache implements ProposalCache {
  constructor(private readonly file: string) {}
  private read(): Record<string, { goalHash: string; areas: AreaInput[] }> {
    try {
      return JSON.parse(fs.readFileSync(this.file, "utf8")) as Record<string, { goalHash: string; areas: AreaInput[] }>;
    } catch {
      return {};
    }
  }
  get(projectId: string) {
    return this.read()[projectId] ?? null;
  }
  set(projectId: string, entry: { goalHash: string; areas: AreaInput[] }): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify({ ...this.read(), [projectId]: entry }));
  }
}

export type Ask = (provider: ToolId, model: string | null, text: string) => Promise<string>;

// One model call without a conversation: the final text of the answer, or an error saying why there is none.
export async function askOnce(adapter: ProviderAdapter, o: { provider: ToolId; model: string | null; text: string; cwd: string }): Promise<string> {
  const handle = adapter.chat({ provider: o.provider, model: o.model, effort: null, history: [], text: o.text, cwd: o.cwd, raw: true });
  let last: ChatEvent | null = null;
  for await (const event of handle.events) last = event;
  if (last?.type === "completed") return last.text;
  throw new Error(last?.type === "failed" ? last.message : "The Manager gave no answer.");
}

const hash = (goal: string) => crypto.createHash("sha256").update(goal.toLowerCase().replace(/\s+/g, " ").trim()).digest("hex");

export class AreaProposer {
  constructor(private readonly deps: { counts: (projectId: string) => Record<string, number>; name: (projectId: string) => string; cache: ProposalCache; ask?: Ask }) {}

  async propose(o: { projectId: string; goal: string; better: boolean; provider?: ToolId | null; model?: string | null }): Promise<Proposal> {
    const counts = this.deps.counts(o.projectId);
    const rules = proposeByRules(counts);
    if (rules.clear && !o.better) return { areas: rules.areas, source: "rules", needsGoal: false, message: null };
    const goal = areaText(o.goal, 300);
    if (!goal) return { areas: rules.areas, source: rules.clear ? "rules" : "none", needsGoal: !rules.clear, message: rules.clear ? null : "The folders do not show a clear split yet. Write one sentence about the goal and the Manager will suggest areas from it." };
    const key = hash(goal);
    const cached = this.deps.cache.get(o.projectId);
    if (!o.better && cached?.goalHash === key && cached.areas.length) return { areas: cached.areas, source: "cache", needsGoal: false, message: null };
    const fallback = (message: string): Proposal => ({ areas: rules.areas, source: rules.clear ? "rules" : "none", needsGoal: false, message });
    if (!this.deps.ask || !o.provider) return fallback("Connect the Manager to an AI to get a suggestion from the goal.");
    try {
      const areas = parseRefinement(await this.deps.ask(o.provider, o.model ?? null, refinePrompt({ name: this.deps.name(o.projectId), goal, counts })), counts);
      if (!areas.length) return fallback("The Manager's answer had no usable areas. You can add them yourself.");
      this.deps.cache.set(o.projectId, { goalHash: key, areas });
      return { areas, source: "model", needsGoal: false, message: null };
    } catch (error) {
      return fallback(`The Manager could not suggest areas (${String(error instanceof Error ? error.message : error).slice(0, 120)}).`);
    }
  }
}
