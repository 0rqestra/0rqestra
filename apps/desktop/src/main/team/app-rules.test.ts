import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { APP_RULES, WEB_RULES } from "../providers/history";
import { resolveHandoff } from "./handoff";
import type { Plan } from "./plan";
import { workerPromptParts } from "./prompts";

// One definition of how a product runs (G12): the builder of an app is told to write orqestra.json and package.json scripts,
// and libraries or a build step make a product an app rather than a plain page (G11).
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-app-rules-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
const worker = { id: "w", name: "Builder", role: "Developer" };
const prompt = (plan: Plan) => { const task = plan.tasks[0]!; const p = workerPromptParts(plan, task, worker, resolveHandoff(plan, task, tmp, new Map(), 10_000), []); return `${p.stable}\n${p.text}`; };

describe("the rules for a product that runs", () => {
  it("tell the builder to declare how it runs in orqestra.json, in the cloud host's format", () => {
    expect(APP_RULES).toContain("orqestra.json");
    expect(APP_RULES).toContain('{"install": "npm install", "build": "npm run build",');
    expect(APP_RULES).toContain('"dir": "dist"');
    expect(APP_RULES).toContain("three.js");
    expect(WEB_RULES).toContain("needs npm libraries or a build step is a Node.js app instead");
  });

  it("reach a task that writes orqestra.json or builds a product the plan says how to run", () => {
    const byFile: Plan = { goal: "A game", tasks: [{ id: "t1", title: "Config", role: "Developer", goal: "Config", dependsOn: [], deliverables: ["game/orqestra.json"] }] };
    expect(prompt(byFile)).toContain(APP_RULES);
    const byRun: Plan = { goal: "A game", products: [{ id: "game", name: "Racer", folder: "game", run: { start: "npm run start" } }], tasks: [{ id: "t1", title: "Game", role: "Developer", goal: "Game", dependsOn: [], deliverables: ["game/main.js"], product: "game" }] };
    expect(prompt(byRun)).toContain(APP_RULES);
    const page: Plan = { goal: "A page", products: [{ id: "site", name: "Site", folder: "site" }], tasks: [{ id: "t1", title: "Page", role: "Developer", goal: "Page", dependsOn: [], deliverables: ["site/main.js"], product: "site" }] };
    expect(prompt(page)).not.toContain(APP_RULES);
  });
});
