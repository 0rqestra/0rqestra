import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The two-user test ("Two-user test (Orqestra Commercial)") only meets the real app when someone starts it, so a button,
// class or text that changed in the app goes unnoticed until then: from 23 to 27 Dec it waited for a "Next" that never
// came, because "Advanced options" had become a row with a second line. These checks read the steps and the app's UI.
const here = path.dirname(fileURLToPath(import.meta.url));
const ui = path.join(here, "..", "..", "apps", "desktop", "src", "ui");
const read = (file) => fs.readFileSync(file, "utf8");
const cjs = (dir) => fs.readdirSync(dir).filter((f) => f.endsWith(".cjs")).map((f) => read(path.join(dir, f)));
const steps = [...cjs(here), ...cjs(path.join(here, "steps"))].join("\n");
const app = fs.readdirSync(ui).filter((f) => /\.(jsx|mjs)$/.test(f) && !f.includes(".test.")).map((f) => read(path.join(ui, f))).join("\n");

describe("the two-user test still matches the app", () => {
  it("finds the Advanced options row by how its name begins, because the row also says what the project gets", () => {
    expect(read(path.join(ui, "NewProject.jsx"))).toContain("<strong>Advanced options</strong><small>");
    const pairA = read(path.join(here, "steps", "pair-a.cjs"));
    expect(pairA).toContain("name: /^Advanced options/");
    expect(pairA).not.toContain('name: "Advanced options", exact: true');
  });

  it("every class, text and button name the steps look for is still in the app", () => {
    const classes = [...new Set([...steps.matchAll(/locator\("\.([a-z0-9-]+)/g)].map((m) => m[1]))];
    // "Message the team..." with three dots is only a fallback next to the app's "…".
    const texts = [...new Set([...steps.matchAll(/get(?:ByText|ByLabel|ByPlaceholder)\("([^"]+)"/g)].map((m) => m[1]))].filter((t) => !t.endsWith("..."));
    const buttons = [...new Set([...steps.matchAll(/getByRole\("button", \{ name: "([^"]+)", exact: true \}\)/g)].map((m) => m[1]))];
    expect(classes.length + texts.length + buttons.length).toBeGreaterThan(10);
    const missing = [
      ...classes.filter((c) => !new RegExp(`\\b${c}\\b`).test(app)).map((c) => `class .${c}`),
      ...texts.filter((t) => !app.includes(t)).map((t) => `text "${t}"`),
      ...buttons.filter((b) => !app.includes(`>${b}<`) && !app.includes(`'${b}'`)).map((b) => `button "${b}"`),
    ];
    expect(missing).toEqual([]);
  });
});
