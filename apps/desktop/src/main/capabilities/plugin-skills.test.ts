import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SkillStore } from "./skill-store.js";

// Importing skills from a Claude Code plugin folder: only the skills are staged and copied; the
// plugin's hooks, commands, agents and MCP servers stay behind and are named.

let dir: string;
let plugin: string;
const write = (rel: string, text: string) => {
  const file = path.join(plugin, ...rel.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const skill = (name: string, description: string) => `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\nBody of ${name}.\n`;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-plugin-"));
  plugin = path.join(dir, "superpowers");
  write(".claude-plugin/plugin.json", JSON.stringify({ name: "superpowers", version: "7.1.0", description: "Core skills  library" }));
  write("skills/brainstorming/SKILL.md", skill("brainstorming", "Turns an idea into a design."));
  write("skills/brainstorming/notes/example.md", "An example.");
  write("skills/test-driven-development/SKILL.md", skill("test-driven-development", "Writes the test first."));
  write("skills/no-skill-here/README.md", "Not a skill.");
  write("hooks/hooks.json", JSON.stringify({ hooks: { SessionStart: [] } }));
  write("hooks/session-start", "#!/bin/sh\necho hi\n");
  write("commands/go.md", "A command.");
  write(".mcp.json", JSON.stringify({ mcpServers: { x: { command: "x" } } }));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("skills from a plugin", () => {
  it("stages each skill of the plugin and names what is left out", () => {
    const store = new SkillStore(path.join(dir, "appdata"));
    const p = store.stagePlugin(plugin);
    expect(p).toMatchObject({ name: "superpowers", version: "7.1.0", description: "Core skills library", problems: [] });
    expect(p.skills.map((s) => [s.name, s.source, s.files])).toEqual([
      ["brainstorming", "superpowers / brainstorming", ["notes/example.md", "SKILL.md"]],
      ["test-driven-development", "superpowers / test-driven-development", ["SKILL.md"]],
    ]);
    expect(p.left).toEqual(["commands", "hooks", "MCP servers"]);
  });

  it("copies only the chosen skills, never the plugin's hooks or scripts", () => {
    const store = new SkillStore(path.join(dir, "appdata"));
    const p = store.stagePlugin(plugin);
    const record = store.install(p.skills[0]!.selectionId);
    expect(store.list().map((s) => s.name)).toEqual(["brainstorming"]);
    const copied = path.join(dir, "appdata", "skills", record.id);
    expect(fs.readdirSync(copied).sort()).toEqual(["SKILL.md", "notes"]);
    expect(store.get(record.id)?.instructions).toContain("Body of brainstorming.");
    expect(fs.existsSync(path.join(dir, "appdata", "skills", record.id, "hooks"))).toBe(false);
  });

  it("tells a marketplace apart from a plugin", () => {
    const market = path.join(dir, "market");
    fs.mkdirSync(path.join(market, ".claude-plugin"), { recursive: true });
    fs.writeFileSync(path.join(market, ".claude-plugin", "marketplace.json"), "{}");
    expect(() => new SkillStore(path.join(dir, "appdata")).stagePlugin(market)).toThrow(/marketplace with several plugins/);
  });

  it("does not follow a manifest path out of the plugin or a linked skill folder", () => {
    const outside = path.join(dir, "outside");
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, "SKILL.md"), skill("outside", "Must not be read."));
    write(".claude-plugin/plugin.json", JSON.stringify({ name: "p", skills: ["../outside", "./extra"] }));
    write("extra/SKILL.md", skill("extra", "A skill at a manifest path."));
    fs.symlinkSync(outside, path.join(plugin, "skills", "linked"), "dir");
    const names = new SkillStore(path.join(dir, "appdata")).stagePlugin(plugin).skills.map((s) => s.name);
    expect(names).toEqual(["brainstorming", "test-driven-development", "extra"]);
  });

  it("reads skills from a hidden folder the manifest names", () => {
    write(".claude-plugin/plugin.json", JSON.stringify({ name: "ui", skills: "./.claude/skills/" }));
    write(".claude/skills/design/SKILL.md", skill("design", "Designs pages."));
    const names = new SkillStore(path.join(dir, "appdata")).stagePlugin(plugin).skills.map((s) => s.name);
    expect(names).toEqual(["brainstorming", "test-driven-development", "design"]);
  });

  it("says when a plugin has only MCP servers", () => {
    const mcp = path.join(dir, "context7");
    fs.mkdirSync(mcp);
    fs.writeFileSync(path.join(mcp, ".mcp.json"), "{}");
    expect(() => new SkillStore(path.join(dir, "appdata")).stagePlugin(mcp)).toThrow(/only MCP servers/);
  });

  it("refuses a folder without skills", () => {
    const empty = path.join(dir, "empty");
    fs.mkdirSync(empty);
    expect(() => new SkillStore(path.join(dir, "appdata")).stagePlugin(empty)).toThrow(/no skills/);
  });
});
