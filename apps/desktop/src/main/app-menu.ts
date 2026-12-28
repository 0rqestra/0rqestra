import type { MenuItemConstructorOptions } from "electron";
import { requestQuit } from "./quit-guard";

// The macOS app menu, with the flavor's name (Orqestra Dev or Orqestra) where Electron would use app.name.
// app.name itself is not changed: it is package.json's name, and Electron derives the data folders and the
// Keychain key for safeStorage (saved API keys, the Canvas token) from it. Renaming the app would make
// every Mac user's saved keys unreadable. Windows and Linux have no menu bar (main.ts).
// checkNow: the "Check for Updates…" item, in an installed app only (update/index.ts). Quit asks first while work is
// going on, as the window's close button does (quit-guard.ts).
export function macAppMenuTemplate(name: string, checkNow?: () => void): MenuItemConstructorOptions[] {
  const updates: MenuItemConstructorOptions[] = checkNow ? [{ label: "Check for Updates…", click: checkNow }] : [];
  return [
    {
      label: name,
      submenu: [
        { role: "about", label: `About ${name}` },
        ...updates,
        { type: "separator" },
        { role: "hide", label: `Hide ${name}` },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { label: `Quit ${name}`, accelerator: "Command+Q", click: () => requestQuit() },
      ],
    },
    { role: "editMenu" },
    { role: "viewMenu" },
    { role: "windowMenu" },
  ];
}
