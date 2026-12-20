// Gives the app its own name (Orqestra Dev or Orqestra, from flavor.ts) in the macOS app menu ("Hide …",
// "Quit …"), the About window and system dialogs. Without it Electron uses package.json's name, and from source
// on macOS every menu item said "Electron".
//
// Electron derives the data folders from the name. The folders the app always had come from package.json's
// name (@0rqestra/desktop, or …-commercial for the customer app), and projects, settings and sign-ins live there.
// So both folders are read before the rename and pinned afterwards: renaming must never move anyone's data.

export type PinnedPath = "userData" | "sessionData";

export interface NamedApp {
  getName(): string;
  setName(name: string): void;
  getPath(name: PinnedPath): string;
  setPath(name: PinnedPath, path: string): void;
}

const PINNED: readonly PinnedPath[] = ["userData", "sessionData"];

// Call before the app is ready: sessionData can only be set before then.
export function applyAppName(app: NamedApp, name: string): void {
  if (!name || app.getName() === name) return;
  const kept = PINNED.map((key) => [key, app.getPath(key)] as const);
  app.setName(name);
  for (const [key, dir] of kept) app.setPath(key, dir);
}
