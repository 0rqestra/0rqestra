// One app per data folder. Starting it again, by clicking its icon a second time, shows the window that is already
// open. Two would not share what is saved: the second opened without the person's projects (its local storage was
// empty), and what was done in it was gone at the next start.

interface AppLike {
  requestSingleInstanceLock(): boolean;
  quit(): void;
  on(event: "second-instance", listener: () => void): unknown;
}

interface WindowLike {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
}

// True when this is the app that keeps running; a second one quits and the first shows its window. `alone` skips the
// lock, for smoke mode, which runs on its own.
export function claimSingleInstance(app: AppLike, { alone, window }: { alone: boolean; window: () => WindowLike | null }): boolean {
  if (alone) return true;
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return false;
  }
  app.on("second-instance", () => bringToFront(window()));
  return true;
}

export function bringToFront(window: WindowLike | null): void {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}
