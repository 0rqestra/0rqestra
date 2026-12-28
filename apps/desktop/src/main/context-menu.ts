import type { ContextMenuParams, MenuItemConstructorOptions } from "electron";

// Right-click in the app's window: the usual edit commands, spelling suggestions in a text field, and copying a link or
// an image. Electron shows no menu of its own, so a right-click did nothing before (only a project row has its own
// menu, ProjectMenu.jsx, which prevents this one).

export interface ContextActions {
  replaceMisspelling(word: string): void;
  addToDictionary(word: string): void;
  copyText(text: string): void;
  copyImageAt(x: number, y: number): void;
}

export type ContextParams = Pick<
  ContextMenuParams,
  "isEditable" | "selectionText" | "editFlags" | "misspelledWord" | "dictionarySuggestions" | "linkURL" | "mediaType" | "hasImageContents" | "x" | "y"
>;

const SUGGESTIONS = 5;

// Only links a person can use elsewhere: a web address or an email address.
function usableLink(url: string): boolean {
  try {
    return ["http:", "https:", "mailto:"].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

export function contextMenuTemplate(p: ContextParams, act: ContextActions): MenuItemConstructorOptions[] {
  const groups: MenuItemConstructorOptions[][] = [];
  if (p.isEditable && p.misspelledWord) {
    const words = p.dictionarySuggestions.slice(0, SUGGESTIONS);
    groups.push([
      ...(words.length
        ? words.map((word): MenuItemConstructorOptions => ({ label: word, click: () => act.replaceMisspelling(word) }))
        : [{ label: "No spelling suggestions", enabled: false }]),
      { label: "Add to dictionary", click: () => act.addToDictionary(p.misspelledWord) },
    ]);
  }
  if (p.linkURL && usableLink(p.linkURL)) {
    groups.push([{ label: p.linkURL.startsWith("mailto:") ? "Copy email address" : "Copy link", click: () => act.copyText(p.linkURL.replace(/^mailto:/, "")) }]);
  }
  if (p.mediaType === "image" && p.hasImageContents) {
    groups.push([{ label: "Copy image", click: () => act.copyImageAt(p.x, p.y) }]);
  }
  if (p.isEditable) {
    const f = p.editFlags;
    groups.push([{ role: "undo", enabled: f.canUndo }, { role: "redo", enabled: f.canRedo }]);
    groups.push([{ role: "cut", enabled: f.canCut }, { role: "copy", enabled: f.canCopy }, { role: "paste", enabled: f.canPaste }]);
    groups.push([{ role: "selectAll", enabled: f.canSelectAll }]);
  } else if (p.selectionText.trim()) {
    groups.push([{ role: "copy" }]);
  }
  return groups.flatMap((group, i) => (i === 0 ? group : [{ type: "separator" } as MenuItemConstructorOptions, ...group]));
}
