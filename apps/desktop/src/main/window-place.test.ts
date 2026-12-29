import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseWindowPlace, placeOnScreens, rememberPlace, type WindowPlace } from "./window-place";

const laptop = { x: 0, y: 0, width: 1440, height: 860 };
const monitor = { x: 1440, y: -200, width: 2560, height: 1400 };
const place = (x: number, y: number, width = 1200, height = 760, maximized = false): WindowPlace => ({ bounds: { x, y, width, height }, maximized });

describe("the saved place", () => {
  it("is read only when it is a sensible window", () => {
    expect(parseWindowPlace({ bounds: { x: 10.4, y: 20, width: 1200, height: 760 }, maximized: true })).toEqual(place(10, 20, 1200, 760, true));
    expect(parseWindowPlace({ bounds: { x: 10, y: 20, width: 1200, height: 760 }, maximized: "yes" })?.maximized).toBe(false);
    for (const raw of [null, "x", {}, { bounds: null }, { bounds: { x: 0, y: 0, width: 200, height: 760 } }, { bounds: { x: 0, y: 0, width: 1200, height: Number.NaN } }, { bounds: { x: "0", y: 0, width: 1200, height: 760 } }, { bounds: { x: 0, y: 0, width: 90_000, height: 760 } }]) {
      expect(parseWindowPlace(raw)).toBeNull();
    }
  });
});

describe("placing the window on the screens there are now", () => {
  it("opens where it was, on the laptop or on the second screen", () => {
    expect(placeOnScreens(place(100, 50), [laptop])).toEqual(place(100, 50));
    expect(placeOnScreens(place(1600, 0, 1800, 1000, true), [laptop, monitor])).toEqual(place(1600, 0, 1800, 1000, true));
  });

  it("does not use a place on a screen that is gone, nor one whose top cannot be grabbed", () => {
    expect(placeOnScreens(place(1600, 0, 1800, 1000), [laptop])).toBeNull();
    expect(placeOnScreens(place(100, -400), [laptop])).toBeNull();
    expect(placeOnScreens(place(100, 50), [])).toBeNull();
    expect(placeOnScreens(null, [laptop])).toBeNull();
  });

  it("shrinks a window larger than its screen and moves it fully onto it", () => {
    expect(placeOnScreens(place(-20, 0, 1920, 1080), [laptop])).toEqual(place(0, 0, 1440, 860));
    expect(placeOnScreens(place(900, 300, 1200, 760), [laptop])).toEqual(place(240, 100, 1200, 760));
  });

  it("picks the screen holding most of a window that spans two", () => {
    expect(placeOnScreens(place(1000, 0, 1600, 900), [laptop, monitor])).toEqual(place(1440, 0, 1600, 900));
  });
});

describe("saving the place when the window closes", () => {
  it("keeps the size from before it was maximized, and full screen comes back as maximized", () => {
    const saved: WindowPlace[] = [];
    let onClose = () => {};
    const window = {
      maximized: false,
      fullScreen: true,
      getNormalBounds: () => ({ x: 30, y: 40, width: 1100, height: 700 }),
      isMaximized: () => window.maximized,
      isFullScreen: () => window.fullScreen,
      on: (_event: "close", listener: () => void) => {
        onClose = listener;
      },
    };
    rememberPlace(window, (p) => saved.push(p));
    onClose();
    window.fullScreen = false;
    onClose();
    expect(saved).toEqual([place(30, 40, 1100, 700, true), place(30, 40, 1100, 700, false)]);
  });

  it("is used for the app's window but never in smoke mode", () => {
    const main = readFileSync(path.join(__dirname, "main.ts"), "utf8");
    expect(main).toContain("const place = smoke ? null : savedPlace();");
    expect(main).toContain("if (!smoke) rememberPlace(window, savePlace);");
    expect(main).toContain("if (place?.maximized) window.maximize();");
  });

  it("is written whole or not at all, like the zoom", () => {
    const main = readFileSync(path.join(__dirname, "main.ts"), "utf8");
    expect(main).toContain("writeStored(placeFile(), JSON.stringify(place));");
    expect(main).not.toContain("writeFileSync(");
  });
});
