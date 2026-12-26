import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readStill, saveStill, stillBox, stillFile, STILL_WIDTH } from "./product-stills";

type FakeImage = { isEmpty(): boolean; getSize(): { width: number; height: number }; resize(o: { width: number }): FakeImage; toJPEG(q: number): Buffer };
function image(width: number, height: number, log: string[] = []): FakeImage {
  return {
    isEmpty: () => width === 0,
    getSize: () => ({ width, height }),
    resize: ({ width: w }) => { log.push(`resize ${w}`); return image(w, Math.round((height * w) / width), log); },
    toJPEG: (q) => { log.push(`jpeg ${width}x${height} q${q}`); return Buffer.from(`jpeg-${width}`); },
  };
}

let base = "";
beforeEach(() => { base = fs.mkdtempSync(path.join(os.tmpdir(), "orq-stills-")); });
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

describe("a still of a running app", () => {
  it("is kept per project and product, in the app's own data folder", () => {
    const file = stillFile(base, "p1", "games/plane race");
    expect(file && path.dirname(file)).toBe(path.join(base, "product-stills", "p1"));
    expect(path.basename(file!)).toMatch(/^[0-9a-f]{32}\.jpg$/);
    expect(stillFile(base, "p1", "games/plane race")).toBe(file);
    expect(stillFile(base, "p1", "other")).not.toBe(file);
    expect(stillFile(base, "../p1", "x")).toBeNull();
    expect(stillFile(base, "p1", "")).toBeNull();
    expect(stillFile(base, "p1", 5)).toBeNull();
  });

  it("takes only a box that fits a window", () => {
    expect(stillBox({ x: 10.4, y: 20.6, width: 180, height: 54 })).toEqual({ x: 10, y: 21, width: 180, height: 54 });
    expect(stillBox({ x: -1, y: 0, width: 180, height: 54 })).toBeNull();
    expect(stillBox({ x: 0, y: 0, width: 10, height: 54 })).toBeNull();
    expect(stillBox({ x: 0, y: 0, width: 9000, height: 54 })).toBeNull();
    expect(stillBox({ x: "0", y: 0, width: 180, height: 54 })).toBeNull();
    expect(stillBox(null)).toBeNull();
  });

  it("takes the window's own pixels at its zoom, keeps a small JPEG and reads it back", async () => {
    const log: string[] = [];
    const asked: unknown[] = [];
    const sender = { capturePage: async (r: unknown) => { asked.push(r); return image(1200, 600, log); }, getZoomFactor: () => 1.25 };
    const file = stillFile(base, "p1", "game");
    expect(await saveStill(sender, file, { x: 100, y: 40, width: 400, height: 200 })).toBe(true);
    expect(asked).toEqual([{ x: 125, y: 50, width: 500, height: 250 }]);
    expect(log).toEqual([`resize ${STILL_WIDTH}`, `jpeg ${STILL_WIDTH}x240 q82`]);
    expect(readStill(file)).toBe(`data:image/jpeg;base64,${Buffer.from(`jpeg-${STILL_WIDTH}`).toString("base64")}`);
  });

  it("says no without a window that can take pictures (the web app), with an empty picture or a bad box", async () => {
    const file = stillFile(base, "p1", "game");
    const box = { x: 0, y: 0, width: 200, height: 100 };
    expect(await saveStill({}, file, box)).toBe(false);
    expect(await saveStill({ capturePage: async () => image(0, 0) }, file, box)).toBe(false);
    expect(await saveStill({ capturePage: async () => image(200, 100) }, file, { ...box, width: 2 })).toBe(false);
    expect(await saveStill({ capturePage: async () => image(200, 100) }, null, box)).toBe(false);
    expect(readStill(file)).toBeNull();
    expect(readStill(null)).toBeNull();
  });
});
