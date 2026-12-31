// The icon a phone shows when someone adds Orqestra to the home screen (apps/web/site/apple-touch-icon.png).
// Without it, iOS shows a small picture of the page instead.
import fs from "node:fs";
import path from "node:path";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";

const web = path.resolve(import.meta.dirname, "..");
const text = (file) => fs.readFileSync(path.join(web, file), "utf8").replace(/\r\n/g, "\n");

// Width, height, colour type and the first pixel of a PNG, read from its own chunks.
function png(file) {
  const b = fs.readFileSync(path.join(web, file));
  expect(b.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  let at = 8, header = null;
  const data = [];
  while (at < b.length) {
    const len = b.readUInt32BE(at), type = b.toString("latin1", at + 4, at + 8), body = b.subarray(at + 8, at + 8 + len);
    if (type === "IHDR") header = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8], colour: body[9] };
    if (type === "IDAT") data.push(body);
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(data));
  const channels = { 2: 3, 6: 4 }[header.colour];
  // The first row starts with a filter byte; with filter 0 or 1 (none, sub) the first pixel is stored as is.
  const first = [...raw.subarray(1, 1 + channels)];
  return { ...header, bytes: b.length, first, filter: raw[0] };
}

describe("the home screen icon", () => {
  it("is 180 by 180 pixels, with no transparent corners for iOS to fill with black", () => {
    const icon = png("site/apple-touch-icon.png");
    expect([icon.width, icon.height, icon.depth]).toEqual([180, 180, 8]);
    expect(icon.colour).toBe(2); // RGB, no alpha channel
    expect(icon.bytes).toBeLessThan(40_000);
    // The top left corner is the logo's own dark tile (render-icons.mjs draws it to the edges), not the black iOS puts there.
    if (icon.filter <= 1) expect(icon.first.every((c) => c > 16 && c < 64)).toBe(true);
  });

  it("is copied into the web app and named by its page", () => {
    const build = text("scripts/build.mjs");
    expect(build).toContain('fs.copyFileSync(path.join(web, "site", "apple-touch-icon.png"), path.join(out, "apple-touch-icon.png"));');
    expect(build).toContain('<link rel="apple-touch-icon" href="apple-touch-icon.png?v=mascot" />');
    expect(build).toContain('throw new Error("index.html changed: could not add the home screen icon.")');
  });
});
