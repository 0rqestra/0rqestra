import { describe, expect, it } from "vitest";
import type { MenuItemConstructorOptions } from "electron";
import { macAppMenuTemplate } from "./app-menu";

const appItems = (t: MenuItemConstructorOptions[]) => t[0]!.submenu as MenuItemConstructorOptions[];

describe("macAppMenuTemplate", () => {
  it("names the app menu and its items after the flavor, not Electron", () => {
    const t = macAppMenuTemplate("Orqestra Dev");
    expect(t[0]!.label).toBe("Orqestra Dev");
    const labels = appItems(t).filter((i) => i.label).map((i) => i.label);
    expect(labels).toEqual(["About Orqestra Dev", "Hide Orqestra Dev", "Quit Orqestra Dev"]);
    expect(JSON.stringify(t)).not.toMatch(/Electron/);
  });

  it("adds Check for Updates only when the installed app passes it", () => {
    expect(appItems(macAppMenuTemplate("Orqestra")).some((i) => i.label === "Check for Updates…")).toBe(false);
    let checked = 0;
    const item = appItems(macAppMenuTemplate("Orqestra", () => checked++)).find((i) => i.label === "Check for Updates…");
    (item!.click as () => void)();
    expect(checked).toBe(1);
  });

  it("keeps the standard Edit, View and Window menus", () => {
    expect(macAppMenuTemplate("Orqestra").slice(1).map((m) => m.role)).toEqual(["editMenu", "viewMenu", "windowMenu"]);
  });
});
