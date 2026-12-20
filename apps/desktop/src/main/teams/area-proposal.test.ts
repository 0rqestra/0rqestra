import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AreaProposer, FileProposalCache, askOnce, parseRefinement, proposeByRules, refinePrompt, topFolders, type ProposalCache } from "./area-proposal";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderStatus } from "../providers/types";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "areas-")); dirs.push(d); return d; };
const touch = (root: string, rel: string) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), "x"); };
const memory = (): ProposalCache & { entries: Record<string, unknown> } => { const entries: Record<string, { goalHash: string; areas: never[] }> = {}; return { entries, get: (id) => entries[id] ?? null, set: (id, e) => { entries[id] = e as never; } }; };

class Scripted implements ProviderAdapter {
  readonly id = "claude" as const;
  prompts: string[] = [];
  constructor(private readonly answer: string | Error) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    this.prompts.push(request.text);
    expect(request.raw).toBe(true);
    const queue = new EventQueue<ChatEvent>();
    queue.push(this.answer instanceof Error ? { type: "failed", reason: "provider_error", message: this.answer.message, text: "" } : { type: "completed", text: this.answer, usage: null, limits: [] });
    queue.end();
    return { events: queue, stop: () => {} };
  }
}

describe("rules over the folder structure", () => {
  it("lists top-level folders with file counts, and leaves out hidden folders, dependencies, loose files and links", () => {
    const root = tmp();
    for (const f of ["chapters/01/a.docx", "chapters/02/b.docx", "research/notes.md", "figures/x.png", "node_modules/y/z.js", ".git/config", "README.md", "build-notes/.hidden/q"]) touch(root, f);
    expect(topFolders(root)).toEqual({ chapters: 2, research: 1, figures: 1 });
  });

  it("makes one area per folder when there are 2 to 12, named after the folder, whatever the project is", () => {
    const r = proposeByRules({ "world-maps": 4, characters: 3, "game_engine": 9 });
    expect(r.clear).toBe(true);
    expect(r.areas).toEqual([
      { key: "characters", name: "Characters", folders: ["characters/"], position: 0 },
      { key: "game-engine", name: "Game engine", folders: ["game_engine/"], position: 1 },
      { key: "world-maps", name: "World maps", folders: ["world-maps/"], position: 2 },
    ]);
  });

  it("finds no clear structure with one folder, none, or more than 12, keeps keys unique, and skips folder names that cannot be project paths", () => {
    expect(proposeByRules({ everything: 50 })).toEqual({ clear: false, areas: [] });
    expect(proposeByRules({})).toEqual({ clear: false, areas: [] });
    expect(proposeByRules(Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`f${i}`, 1]))).clear).toBe(false);
    expect(proposeByRules({ "a b": 1, chapters: 1 })).toEqual({ clear: false, areas: [] });
    expect(proposeByRules({ a_b: 1, "a-b": 1 }).areas.map((a) => a.key)).toEqual(["a-b", "a-b-2"]);
  });
});

describe("the model's refinement", () => {
  const counts = { chapters: 4, research: 2 };
  it("is told only names, counts and the goal, and nothing about what kind of project it is", () => {
    const p = refinePrompt({ name: "Bakery film", goal: "A short documentary", counts });
    expect(p).toContain("chapters/ (4 files)");
    expect(p).toContain("A short documentary");
    expect(p).toMatch(/do not assume what kind of project/);
  });

  it("keeps only folders that exist, cleans text, drops entries with a key and limits to 8", () => {
    const answer = `Here you go: ${JSON.stringify({ areas: [
      { name: "Interviews", purpose: "Talk to bakers. See C:\\Users\\me\\x", folders: ["chapters/", "invented/"] },
      { name: "Edit", purpose: "key sk-ant-abc", folders: [] },
      { name: "Interviews", folders: ["research"] },
      ...Array.from({ length: 10 }, (_, i) => ({ name: `Extra ${i}` })),
    ] })}`;
    const areas = parseRefinement(answer, counts);
    expect(areas).toHaveLength(8);
    expect(areas[0]).toEqual({ key: "interviews", name: "Interviews", purpose: "Talk to bakers. See [local path]", folders: ["chapters/"], position: 0 });
    expect(areas[1]).toMatchObject({ key: "interviews-2", folders: ["research/"] });
    expect(areas.some((a) => a.name === "Edit")).toBe(false);
    expect(parseRefinement("no json", counts)).toEqual([]);
  });

  it("askOnce returns the final text, or says why there is none", async () => {
    expect(await askOnce(new Scripted("hello"), { provider: "claude", model: null, text: "hi", cwd: "" })).toBe("hello");
    await expect(askOnce(new Scripted(new Error("out of usage")), { provider: "claude", model: null, text: "hi", cwd: "" })).rejects.toThrow("out of usage");
  });
});

describe("suggesting areas", () => {
  const answer = JSON.stringify({ areas: [{ name: "Interviews", purpose: "Talk to bakers", folders: [] }, { name: "Edit", folders: [] }] });
  const make = (counts: Record<string, number>, model?: Scripted, cache = memory()) => ({ cache, model, proposer: new AreaProposer({ counts: () => counts, name: () => "Bakery film", cache, ...(model ? { ask: (p, m, t) => askOnce(model, { provider: p, model: m, text: t, cwd: "" }) } : {}) }) });

  it("uses only the rules when the folders show a clear split: no model call", async () => {
    const model = new Scripted(answer);
    const { proposer } = make({ chapters: 3, research: 1 }, model);
    const r = await proposer.propose({ projectId: "p", goal: "", better: false, provider: "claude" });
    expect(r).toMatchObject({ source: "rules", needsGoal: false });
    expect(r.areas.map((a) => a.key)).toEqual(["chapters", "research"]);
    expect(model.prompts).toEqual([]);
  });

  it("asks for one sentence when there is no clear split and no goal", async () => {
    const r = await make({ everything: 9 }, new Scripted(answer)).proposer.propose({ projectId: "p", goal: " ", better: false, provider: "claude" });
    expect(r).toMatchObject({ source: "none", needsGoal: true, areas: [] });
  });

  it("refines with the model when there is no clear split, caches it by the goal, and asks again only when the goal changes", async () => {
    const model = new Scripted(answer);
    const { proposer, cache } = make({}, model);
    const first = await proposer.propose({ projectId: "p", goal: "A short documentary", better: false, provider: "claude", model: "opus" });
    expect(first).toMatchObject({ source: "model", areas: [{ key: "interviews" }, { key: "edit" }] });
    expect(Object.keys(cache.entries)).toEqual(["p"]);
    const again = await proposer.propose({ projectId: "p", goal: "  a SHORT documentary ", better: false, provider: "claude" });
    expect(again.source).toBe("cache");
    expect(model.prompts).toHaveLength(1);
    await proposer.propose({ projectId: "p", goal: "A cookbook", better: false, provider: "claude" });
    expect(model.prompts).toHaveLength(2);
  });

  it("Suggest better always asks the model, even with a clear split or a cached answer", async () => {
    const model = new Scripted(answer);
    const { proposer } = make({ chapters: 3, research: 1 }, model);
    const r = await proposer.propose({ projectId: "p", goal: "A short documentary", better: true, provider: "claude" });
    expect(r.source).toBe("model");
    await proposer.propose({ projectId: "p", goal: "A short documentary", better: true, provider: "claude" });
    expect(model.prompts).toHaveLength(2);
  });

  it("keeps the rules' answer and says why when the model is missing, fails or answers badly", async () => {
    const rules = { chapters: 3, research: 1 };
    expect((await make(rules).proposer.propose({ projectId: "p", goal: "g", better: true, provider: "claude" })).message).toMatch(/Connect the Manager/);
    const failed = await make(rules, new Scripted(new Error("out of usage"))).proposer.propose({ projectId: "p", goal: "g", better: true, provider: "claude" });
    expect(failed).toMatchObject({ source: "rules" });
    expect(failed.message).toMatch(/out of usage/);
    expect((await make({}, new Scripted("not json")).proposer.propose({ projectId: "p", goal: "g", better: false, provider: "claude" })).message).toMatch(/no usable areas/);
  });

  it("the file cache keeps one entry per project across instances", () => {
    const file = path.join(tmp(), "t", "cache.json");
    new FileProposalCache(file).set("a", { goalHash: "h", areas: [] });
    new FileProposalCache(file).set("b", { goalHash: "i", areas: [] });
    expect(new FileProposalCache(file).get("a")).toEqual({ goalHash: "h", areas: [] });
    expect(new FileProposalCache(file).get("c")).toBeNull();
  });
});
