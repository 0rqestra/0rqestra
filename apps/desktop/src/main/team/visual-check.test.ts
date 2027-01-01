import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseReview } from "./prompts.js";
import type { PlanTask } from "./plan.js";
import { probeFacts, productSignature, SKIP_BINARY_DOCUMENT, SKIP_NO_PAGE, shotsFor, visualOwners, visualReviewer, visualReviewParts, visualSummary, visualTargets, withProbeFacts, type VisualTarget } from "./visual-check.js";

describe("which products are looked at", () => {
  const files: Record<string, string> = {
    "shop/index.html": "<html><body><h1>Shop</h1></body></html>",
    "game/index.html": "<canvas id=c></canvas>",
    "app/package.json": JSON.stringify({ scripts: { dev: "vite" } }),
    "app/index.html": "<div id=root></div>",
    "report/report.md": "# Report",
    "notes/intro.md": "# Intro",
  };
  const read = (rel: string) => files[rel] ?? null;

  it("takes web pages, apps and Markdown documents the run wrote, and says why it skips the rest", () => {
    const { targets, skipped } = visualTargets([
      { id: "shop", name: "Shop", folder: "shop" },
      { id: "game", name: "Game", folder: "game" },
      { id: "app", name: "App", folder: "app" },
      { id: "report", name: "Report", folder: "report", kind: "document" },
      { id: "pdf", name: "Paper", folder: "paper", kind: "document" },
      { id: "empty", name: "Empty", folder: "empty" },
      { id: "untouched", name: "Untouched", folder: "untouched" },
    ], ["shop/index.html", "shop/style.css", "game/index.html", "app/src/main.js", "report/report.md", "paper/paper.pdf", "empty/style.css"], read);
    expect(targets).toEqual([
      { id: "shop", name: "Shop", folder: "shop", entry: "shop/index.html", kind: "web", interactive: false },
      { id: "game", name: "Game", folder: "game", entry: "game/index.html", kind: "web", interactive: true },
      // An app with a dev script is started in the sandbox now, no longer skipped.
      { id: "app", name: "App", folder: "app", entry: "app/package.json", kind: "app", interactive: true, script: "dev", how: "package.json has a dev script (no start script)." },
      { id: "report", name: "Report", folder: "report", entry: "report/report.md", kind: "document", interactive: false },
    ]);
    expect(skipped).toEqual([
      { id: "pdf", name: "Paper", reason: SKIP_BINARY_DOCUMENT },
      { id: "empty", name: "Empty", reason: SKIP_NO_PAGE },
    ]);
  });

  it("follows how the product says it runs: orqestra.json, the plan's run, a built folder, or what is missing", () => {
    const tree: Record<string, string> = {
      "racer/orqestra.json": JSON.stringify({ install: "npm install", build: "npm run build", start: "npm run start", port: 3000 }),
      "racer/package.json": JSON.stringify({ scripts: { build: "vite build", start: "vite build && vite preview --host 0.0.0.0 --port 3000", dev: "vite" } }),
      "racer/index.html": "<canvas></canvas>",
      "site/package.json": JSON.stringify({ scripts: { build: "vite build" } }),
      "site/dist/index.html": "<h1>Built</h1>",
      "lib/package.json": JSON.stringify({ scripts: { test: "vitest" } }),
      "api/package.json": JSON.stringify({ scripts: { serve: "node server.js" } }),
    };
    const { targets, skipped } = visualTargets([
      { id: "racer", name: "Racer", folder: "racer" },
      { id: "site", name: "Site", folder: "site" },
      { id: "lib", name: "Lib", folder: "lib" },
      { id: "api", name: "Api", folder: "api", run: { start: "npm run serve" } },
    ], ["racer/src/main.js", "site/src/main.js", "lib/index.js", "api/server.js"], (rel) => tree[rel] ?? null);
    expect(targets).toEqual([
      expect.objectContaining({ id: "racer", kind: "app", script: "start", how: "orqestra.json starts it with npm run start." }),
      expect.objectContaining({ id: "site", kind: "web", entry: "site/dist/index.html", root: "site/dist" }),
      expect.objectContaining({ id: "api", kind: "app", script: "serve", how: expect.stringContaining("plan starts it") }),
    ]);
    expect(skipped).toEqual([{ id: "lib", name: "Lib", reason: expect.stringContaining("package.json has no start, dev or build script") }]);
  });

  it("takes a page at the project's root", () => {
    const { targets } = visualTargets([{ id: "root", name: "Page", folder: "" }], ["index.html", "app.js"], (rel) => (rel === "index.html" ? "<p>hi</p>" : null));
    expect(targets[0]).toMatchObject({ entry: "index.html", interactive: true });
  });

  it("shoots desktop and phone, and a page that moves once more later", () => {
    const still = { interactive: false } as VisualTarget;
    expect(shotsFor(still).map((s) => [s.name, s.width, s.height])).toEqual([["desktop", 1280, 800], ["phone", 390, 844]]);
    expect(shotsFor({ interactive: true } as VisualTarget).map((s) => s.name)).toEqual(["desktop", "phone", "desktop-later"]);
    expect(shotsFor({ interactive: true } as VisualTarget)[2]!.afterMs).toBeGreaterThan(shotsFor(still)[0]!.afterMs);
  });
});

describe("the visual review", () => {
  const target: VisualTarget = { id: "shop", name: "Shop", folder: "shop", entry: "shop/index.html", kind: "web", interactive: true };

  it("gives the goal, the brief, what each picture shows and the page's errors, and asks for the ordinary review form", () => {
    const parts = visualReviewParts({
      plan: { goal: "A shop for plants", brief: { vision: "Calm and green.", quality: ["Readable on a phone"], notAsked: ["Accounts"] } },
      target, shots: [{ name: "desktop" }, { name: "phone" }, { name: "desktop-later" }],
      consoleErrors: ["Uncaught TypeError: x is undefined"], failedRequests: ["https://cdn.example.com/lib.js (blocked: outside the product)"], round: 1, earlier: ["The header overlaps the title"],
    });
    const all = `${parts.stable}\n${parts.text}`;
    for (const s of ["A shop for plants", "Calm and green.", "Readable on a phone", "Accounts", "390×844", "1280×800", "3 seconds after", "Uncaught TypeError", "cdn.example.com", "The header overlaps the title", "concrete problems"]) expect(all).toContain(s);
    expect(parts.stable).toContain("<orqestra-review>");
    expect(parts.stable).not.toContain("plants");
    expect(parseReview('Looks fine.\n<orqestra-review>{"approved": true, "problems": []}</orqestra-review>').approved).toBe(true);
  });

  it("says when there is no brief, no error and no failed request", () => {
    const parts = visualReviewParts({ plan: { goal: "A page" }, target, shots: [{ name: "desktop" }], consoleErrors: [], failedRequests: [], round: 0, earlier: [] });
    expect(parts.text).toContain("no product brief");
    expect(parts.text).toContain("no errors");
    expect(parts.text).toContain("Every file the page asked for loaded");
  });

  it("sends findings to the tasks that wrote the product, narrowed to the files they name", () => {
    const tasks = [{ id: "t1" }, { id: "t2" }, { id: "t3" }] as PlanTask[];
    const writerOf = new Map([["shop/index.html", "t1"], ["shop/style.css", "t2"], ["api/server.js", "t3"]]);
    const filesOf = (id: string) => ({ t1: ["shop/index.html"], t2: ["shop/style.css"], t3: ["api/server.js"] } as Record<string, string[]>)[id] ?? [];
    expect(visualOwners(target, tasks, writerOf, filesOf, ["The page is blank"])).toEqual(["t1", "t2"]);
    expect(visualOwners(target, tasks, writerOf, filesOf, ["style.css makes the text grey on grey"])).toEqual(["t2"]);
  });

  it("chooses a reviewer whose AI takes pictures, a Reviewer first", () => {
    const a = (id: string, role: string, tool: string, priority = 1) => ({ id, name: id, role, tool, priority });
    const team = [a("dev", "Developer", "claude"), a("cr", "Code Reviewer", "codex", 2), a("rv", "Reviewer", "gemini"), a("rv2", "Reviewer", "claude", 3)];
    expect(visualReviewer(team, (x) => x.tool !== "gemini")?.id).toBe("rv2");
    expect(visualReviewer(team, (x) => x.tool === "codex")?.id).toBe("cr");
    expect(visualReviewer(team, () => false)).toBeNull();
  });

  it("sums up each product in plain words", () => {
    expect(visualSummary([
      { id: "a", name: "Shop", state: "approved", rounds: 1, fixed: 2, problems: [] },
      { id: "b", name: "Blog", state: "approved", rounds: 0, fixed: 0, problems: [] },
      { id: "c", name: "Game", state: "reported", rounds: 2, fixed: 3, problems: ["The score is cut off"] },
      { id: "d", name: "App", state: "skipped", rounds: 0, fixed: 0, problems: [], note: "a reason" },
    ])).toEqual([
      "Looked at the finished product Shop: 2 problems fixed, then approved",
      "Checked Blog visually: approved",
      "Checked Game visually after 2 rounds of fixes; 1 problem remains: The score is cut off",
      "Not checked visually (App): a reason",
    ]);
  });

  it("notices whether a product's files changed (a fix that changed nothing is not looked at again)", () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "orq-visual-sig-"));
    fs.mkdirSync(path.join(workspace, "shop"), { recursive: true });
    fs.writeFileSync(path.join(workspace, "shop", "index.html"), "<p>a</p>");
    const first = productSignature(workspace, "shop");
    expect(productSignature(workspace, "shop")).toBe(first);
    fs.writeFileSync(path.join(workspace, "shop", "index.html"), "<p>b</p>");
    expect(productSignature(workspace, "shop")).not.toBe(first);
    fs.rmSync(workspace, { recursive: true, force: true });
  });
});

describe("what the app measured, for the reviewer", () => {
  const app: VisualTarget = { id: "racer", name: "Racer", folder: "racer", entry: "racer/package.json", kind: "app", interactive: true, script: "start", how: "orqestra.json starts it with npm run start." };
  const probe = { blank: false, canvas: true, fps: 58.6, changedWithoutInput: 0.01, changedAfterInput: 0.2, respondsToInput: true, actions: ["pressed Enter and Space", 'clicked the button "Start"'], errorsAfterInput: ["Uncaught TypeError: car is undefined"], frames: ["after-click.jpg", "after-keys.jpg"] };

  it("says how the app was started and what the probe found, in plain words", () => {
    const facts = probeFacts(app, { probe })!;
    expect(facts).toContain("started this product in its locked sandbox with npm run start");
    expect(facts).toContain("about 59 frames per second");
    expect(facts).toContain('clicked the button "Start"');
    expect(facts).toContain("it reacts to keys or the click");
    expect(facts).toContain("after-click.jpg, after-keys.jpg");
    expect(facts).toContain("car is undefined");
    expect(probeFacts({ ...app, kind: "web", script: undefined, how: undefined } as unknown as VisualTarget, { probe: { ...probe, blank: true, respondsToInput: false } })).toContain("one flat colour");
    expect(probeFacts({ id: "p", name: "P", folder: "", entry: "index.html", kind: "web", interactive: false }, {})).toBeNull();
  });

  it("puts the facts before the request to answer", () => {
    const parts = withProbeFacts({ stable: "s", text: "Goal\n\nPictures\n\nGive your review now." }, "FACTS");
    expect(parts.text).toBe("Goal\n\nPictures\n\nFACTS\n\nGive your review now.");
    expect(withProbeFacts({ stable: "s", text: "x" }, null).text).toBe("x");
  });
});
