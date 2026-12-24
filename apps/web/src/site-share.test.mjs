// What a link to the website shows in chats and social media: its own title and description, and a picture of the
// tree (apps/web/site/og.png, drawn by tools/ui/site-share-image.mjs from the site's own markup).
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const web = path.resolve(import.meta.dirname, "..");
const html = fs.readFileSync(path.join(web, "site", "index.html"), "utf8").replace(/\r\n/g, "\n");
const meta = (attr, name) => new RegExp(`<meta ${attr}="${name}" content="([^"]*)">`).exec(html)?.[1];

describe("a link to the website", () => {
  it("shows the page's own title and description", () => {
    expect(meta("property", "og:title")).toBe(/<title>([^<]*)<\/title>/.exec(html)[1]);
    expect(meta("property", "og:description")).toBe(meta("name", "description"));
    expect(meta("property", "og:site_name")).toBe("Orqestra");
    expect(meta("name", "twitter:card")).toBe("summary_large_image");
  });

  it("shows a 1200 by 630 picture from an address that crawlers can fetch", () => {
    // A crawler needs a full address; the website is served at app.orqestra.se/start/ (deploy/domain.sh).
    expect(meta("property", "og:image")).toBe("https://app.orqestra.se/start/og.png");
    expect([meta("property", "og:image:width"), meta("property", "og:image:height")]).toEqual(["1200", "630"]);
    expect(meta("property", "og:image:alt")).toMatch(/team of AI models/);
    const png = fs.readFileSync(path.join(web, "site", "og.png"));
    expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
    expect(png.length).toBeLessThan(200_000);
  });

  it("draws the picture from the website's own tree, so the two cannot drift apart", () => {
    const script = fs.readFileSync(path.resolve(web, "..", "..", "tools", "ui", "site-share-image.mjs"), "utf8");
    expect(script).toContain(`page.indexOf('<figure class="team-demo">')`);
    expect(script).toContain('path.join(site, "og.png")');
    expect(html).toContain('<figure class="team-demo">');
  });
});
