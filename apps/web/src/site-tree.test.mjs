// The tree on the website (How it works in apps/web/site): an example of a team at work, drawn with HTML and CSS only.
// The production site serves only the files that deploy/domain.sh lists without a password, the animation runs only
// where the person has not asked for less motion, and without it the finished state shows.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const site = path.join(__dirname, "..", "site");
const html = fs.readFileSync(path.join(site, "index.html"), "utf8");
const css = fs.readFileSync(path.join(site, "site.css"), "utf8");
const domain = fs.readFileSync(path.join(__dirname, "..", "deploy", "domain.sh"), "utf8");

// The CSS at-rule that starts at `start`: its contents, and where the whole rule ends (after its closing brace).
function block(text, start) {
  const open = text.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return { inside: text.slice(open + 1, i), end: i + 1 };
  }
  throw new Error("unclosed block");
}

describe("the tree on the website", () => {
  it("sits in How it works, says it is an example and describes itself to screen readers", () => {
    const how = html.slice(html.indexOf('<section id="how"'), html.indexOf("</section>", html.indexOf('<section id="how"')));
    expect(how).toContain('<figure class="team-demo">');
    expect(how).toMatch(/role="img" aria-label="An example: you ask for a landing page for a bakery\./);
    expect(how).toContain("<figcaption>An example.");
    for (const role of ["Planner", "Builder", "Reviewer"]) expect(how).toContain(`<b>${role}</b>`);
    expect(how).not.toMatch(/Claude|GPT|Gemini|OpenAI|Anthropic/);
  });

  it("uses only files that the production site serves without a password", () => {
    const open = domain.split("\n").find((l) => l.includes("@guarded not path")).trim().split(/\s+/).slice(3);
    const assets = [...html.matchAll(/<(?:img|script|link)\b[^>]*\b(?:src|href)="([^"#]+)"/g)].map((m) => m[1]);
    expect(assets.length).toBeGreaterThan(4);
    for (const a of assets) {
      // Caddy matches the path without its query (favicon.png?v=mascot is /start/favicon.png).
      const path = a.split("?")[0];
      const served = path.startsWith("/") ? path : `/start/${path}`;
      expect(open, `${a} would ask for a password on the production site`).toContain(served);
    }
  });

  // Every "@media (prefers-reduced-motion:no-preference)" block: the tree's and the steps'.
  const movingBlocks = () => {
    const found = [];
    for (let at = css.indexOf("@media (prefers-reduced-motion:no-preference){"); at >= 0; at = css.indexOf("@media (prefers-reduced-motion:no-preference){", at + 1)) found.push({ at, ...block(css, at) });
    return found;
  };

  it("animates only where the person has not asked for less motion", () => {
    const moving = movingBlocks();
    expect(moving.length).toBeGreaterThanOrEqual(2);
    let outside = css;
    for (const m of [...moving].reverse()) outside = outside.slice(0, m.at) + outside.slice(m.end);
    const treeRules = outside.split("}").filter((r) => /\.td-|\.team-demo|\.steps/.test(r));
    expect(treeRules.length).toBeGreaterThan(30);
    for (const r of treeRules) expect(r, r).not.toMatch(/\banimation(-name)?\s*:/);
    expect(moving[0].inside).toMatch(/\.td-stage\{animation:td-stage 16s infinite\}/);
    expect(moving[0].inside).toMatch(/\.a4 \.f\{animation:td-a4f 16s infinite\}\s*$/);
  });

  it("names only keyframes that exist", () => {
    const inside = movingBlocks().map((m) => m.inside).join("\n");
    const used = new Set([...inside.matchAll(/(td-[a-z0-9-]+)(?: 16s|\s1\.2s|\})/g)].map((m) => m[1]));
    const defined = new Set([...css.matchAll(/@keyframes (td-[a-z0-9-]+)\{/g)].map((m) => m[1]));
    expect(used.size).toBeGreaterThan(28);
    for (const name of used) expect(defined, name).toContain(name);
  });

  it("explains the tree step by step: four steps that light up while the tree shows them", () => {
    const how = html.slice(html.indexOf('<section id="how"'), html.indexOf("</section>", html.indexOf('<section id="how"')));
    expect(how).toContain('<p class="how-lead">You describe what you want.');
    const steps = [...how.matchAll(/<li><span>(\d)<\/span><h3>([^<]+)<\/h3>/g)].map((m) => `${m[1]} ${m[2]}`);
    expect(steps).toEqual(["1 You describe it", "2 Orqestra plans", "3 The team builds", "4 Nothing passes unchecked"]);
    // The line under the tree says the same steps, and screen readers get the tree's own description instead.
    expect(how).toMatch(/<p class="td-phase" aria-hidden="true"><span class="p1"><b>1<\/b>You describe it<\/span><span class="p2"><b>2<\/b>Orqestra plans/);
    // The steps change where the tree does: Orqestra starts planning at 7 %, the builders at 40 % and the reviewer at 70 %.
    expect(css).toContain("@keyframes td-step-2{0%,6.4%{--td-step:0}7%,39.4%{--td-step:1}40%,100%{--td-step:0}}");
    expect(css).toContain("@keyframes td-p3{0%,39.4%{opacity:0}40%,69.4%{opacity:1}70%,100%{opacity:0}}");
    expect(css).toMatch(/@keyframes td-o2\{0%,7%\{opacity:0\}7\.6%/);
    expect(css).toMatch(/@keyframes td-a2a\{0%,40%\{opacity:0\}40\.6%/);
    expect(css).toMatch(/@keyframes td-a4a\{0%,70%\{opacity:0\}70\.6%/);
    // Without motion no step is lit, and the line shows the last step, like the finished tree.
    expect(css).toContain('@property --td-step{syntax:"<number>";inherits:true;initial-value:0}');
    expect(css).toContain(".td-phase>span{grid-area:1/1;display:inline-flex;align-items:center;gap:8px;opacity:0}");
    expect(css).toContain(".td-phase>.p4{opacity:1}");
  });

  it("is a click away from the start page: How it works in the side menu, as the app's menu shows its pages", () => {
    const menu = html.slice(html.indexOf('<nav class="side-nav"'), html.indexOf("</nav>", html.indexOf('<nav class="side-nav"')));
    expect(menu).toMatch(/<a class="nav-item" href="#how">.*<span>How it works<\/span><\/a>/);
  });

  it("shows the finished state without motion: every part done and the page complete", () => {
    expect(css).toContain(".td-swap>span{grid-area:1/1;opacity:0}");
    expect(css).toContain(".td-swap>.o4,.td-swap>.f{opacity:1}");
    expect(css).toContain('@property --td-pct{syntax:"<integer>";inherits:true;initial-value:100}');
    expect(css).toMatch(/\.td-product\{[^}]*--td-pct:100\}/);
    const finals = [...html.matchAll(/<span class="(?:o4|f)">([^<]+)<\/span>/g)].map((m) => m[1]);
    expect(finals).toEqual(["Done", "Done", "Done", "Done", "Passed"]);
  });
});
