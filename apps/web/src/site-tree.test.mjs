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
      const served = a.startsWith("/") ? a : `/start/${a}`;
      expect(open, `${a} would ask for a password on the production site`).toContain(served);
    }
  });

  it("animates only where the person has not asked for less motion", () => {
    const at = css.indexOf("@media (prefers-reduced-motion:no-preference){");
    expect(at).toBeGreaterThan(0);
    const moving = block(css, at);
    const outside = css.slice(0, at) + css.slice(moving.end);
    const treeRules = outside.split("}").filter((r) => /\.td-|\.team-demo/.test(r));
    expect(treeRules.length).toBeGreaterThan(30);
    for (const r of treeRules) expect(r, r).not.toMatch(/\banimation\s*:/);
    expect(moving.inside).toMatch(/\.td-stage\{animation:td-stage 16s infinite\}/);
    expect(moving.inside).toMatch(/\.a4 \.f\{animation:td-a4f 16s infinite\}\s*$/);
  });

  it("names only keyframes that exist", () => {
    const at = css.indexOf("@media (prefers-reduced-motion:no-preference){");
    const used = new Set([...block(css, at).inside.matchAll(/(td-[a-z0-9-]+) (?:16s|1\.2s)/g)].map((m) => m[1]));
    const defined = new Set([...css.matchAll(/@keyframes (td-[a-z0-9-]+)\{/g)].map((m) => m[1]));
    expect(used.size).toBeGreaterThan(20);
    for (const name of used) expect(defined, name).toContain(name);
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
