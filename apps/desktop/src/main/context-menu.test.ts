import { readFileSync } from "node:fs";
import path from "node:path";
import type { MenuItemConstructorOptions } from "electron";
import { describe, expect, it, vi } from "vitest";
import { contextMenuTemplate, type ContextParams } from "./context-menu";

const flags = { canUndo: false, canRedo: false, canCut: false, canCopy: false, canPaste: true, canSelectAll: true, canEditRichly: false, canDelete: false };
const base: ContextParams = {
  isEditable: false, selectionText: "", editFlags: flags, misspelledWord: "", dictionarySuggestions: [],
  linkURL: "", mediaType: "none", hasImageContents: false, x: 10, y: 20,
};

function actions() {
  return { replaceMisspelling: vi.fn(), addToDictionary: vi.fn(), copyText: vi.fn(), copyImageAt: vi.fn() };
}

// What the menu shows: a role, a label, or "-" for a separator; a disabled item ends in "(off)".
const shown = (items: MenuItemConstructorOptions[]) =>
  items.map((i) => (i.type === "separator" ? "-" : `${i.role ?? i.label}${i.enabled === false ? " (off)" : ""}`));

const click = (items: MenuItemConstructorOptions[], label: string) =>
  (items.find((i) => i.label === label)?.click as (() => void) | undefined)?.();

describe("the right-click menu", () => {
  it("offers the edit commands in a text field, as far as they can be used", () => {
    const items = contextMenuTemplate({ ...base, isEditable: true, editFlags: { ...flags, canUndo: true, canCopy: false } }, actions());
    expect(shown(items)).toEqual(["undo", "redo (off)", "-", "cut (off)", "copy (off)", "paste", "-", "selectAll"]);
  });

  it("puts up to five spelling suggestions first, and they replace the word", () => {
    const act = actions();
    const items = contextMenuTemplate(
      { ...base, isEditable: true, misspelledWord: "orchestera", dictionarySuggestions: ["orchestra", "orchestrate", "orchestral", "orchestras", "orchestrated", "orchid"] },
      act,
    );
    expect(shown(items).slice(0, 7)).toEqual(["orchestra", "orchestrate", "orchestral", "orchestras", "orchestrated", "Add to dictionary", "-"]);
    click(items, "orchestrate");
    click(items, "Add to dictionary");
    expect(act.replaceMisspelling).toHaveBeenCalledWith("orchestrate");
    expect(act.addToDictionary).toHaveBeenCalledWith("orchestera");
  });

  it("says when there are no suggestions for a misspelled word", () => {
    const items = contextMenuTemplate({ ...base, isEditable: true, misspelledWord: "qzxv" }, actions());
    expect(shown(items).slice(0, 3)).toEqual(["No spelling suggestions (off)", "Add to dictionary", "-"]);
  });

  it("copies a web link or an email address, and leaves other links out", () => {
    const act = actions();
    const web = contextMenuTemplate({ ...base, linkURL: "https://orqestra.se/start/" }, act);
    expect(shown(web)).toEqual(["Copy link"]);
    click(web, "Copy link");
    const mail = contextMenuTemplate({ ...base, linkURL: "mailto:hello@example.com" }, act);
    click(mail, "Copy email address");
    expect(act.copyText.mock.calls).toEqual([["https://orqestra.se/start/"], ["hello@example.com"]]);
    for (const linkURL of ["javascript:alert(1)", "orqestra-preview://p1/index.html", "file:///etc/passwd", "not a url"]) {
      expect(contextMenuTemplate({ ...base, linkURL }, act)).toEqual([]);
    }
  });

  it("copies an image where it was clicked", () => {
    const act = actions();
    const items = contextMenuTemplate({ ...base, mediaType: "image", hasImageContents: true }, act);
    expect(shown(items)).toEqual(["Copy image"]);
    click(items, "Copy image");
    expect(act.copyImageAt).toHaveBeenCalledWith(10, 20);
    expect(contextMenuTemplate({ ...base, mediaType: "image", hasImageContents: false }, act)).toEqual([]);
  });

  it("offers Copy for selected text, and nothing where there is nothing to do", () => {
    expect(shown(contextMenuTemplate({ ...base, selectionText: "A whole team." }, actions()))).toEqual(["copy"]);
    expect(contextMenuTemplate({ ...base, selectionText: "  " }, actions())).toEqual([]);
    expect(contextMenuTemplate(base, actions())).toEqual([]);
  });

  it("combines a link inside selected text with Copy, separated", () => {
    expect(shown(contextMenuTemplate({ ...base, linkURL: "https://example.com", selectionText: "example" }, actions()))).toEqual(["Copy link", "-", "copy"]);
  });

  it("is wired to the app's window, and only shows a menu with something in it", () => {
    const main = readFileSync(path.join(__dirname, "main.ts"), "utf8");
    expect(main).toContain('window.webContents.on("context-menu", (_event, params) => {');
    expect(main).toContain("if (template.length > 0) Menu.buildFromTemplate(template).popup({ window });");
  });
});
