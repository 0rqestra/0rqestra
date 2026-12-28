// The app's window when its page goes away while the app keeps running.
//
// Crash: Electron leaves a blank window with no way back but quitting the app (the page ran out of memory, its
// process crashed or was killed). The page is reloaded instead. A third crash within a minute asks first, so a page
// that crashes as soon as it starts does not reload for ever.
//
// Reload or crash: the new page starts from what it saved and shows the runs and replies that were going as stopped
// (ui/live-chat.mjs settleInterrupted). The services stop them for real (team-ipc.ts, chat-ipc.ts): nothing keeps
// working, and spending, where the person can neither see nor stop it.

const stops = new Set<() => void>();

// Called once for each page of the window that goes away; returns a function that stops listening.
export function onPageGone(stop: () => void): () => void {
  stops.add(stop);
  return () => {
    stops.delete(stop);
  };
}

function pageGone(): void {
  for (const stop of stops) {
    try {
      stop();
    } catch (error) {
      console.error("Stopping work after the window's page went away failed:", error);
    }
  }
}

export const CRASH_WINDOW_MS = 60_000;
export const RELOADS_BEFORE_ASKING = 2;

// The crash times within the last minute, this one included, and whether to reload at once or ask first.
export function afterCrash(crashes: readonly number[], now: number): { action: "reload" | "ask"; crashes: number[] } {
  const recent = [...crashes.filter((at) => now - at < CRASH_WINDOW_MS), now];
  return { action: recent.length > RELOADS_BEFORE_ASKING ? "ask" : "reload", crashes: recent };
}

interface PageLike {
  on(event: "did-navigate", listener: () => void): unknown;
  on(event: "render-process-gone", listener: (event: unknown, details: { reason: string }) => void): unknown;
  reload(): void;
}

export interface WindowLike {
  webContents: PageLike;
  isDestroyed(): boolean;
}

export interface RecoveryOptions {
  // After repeated crashes: resolves true to reload, false to quit.
  askToReload: () => Promise<boolean>;
  quit: () => void;
  quitting: () => boolean;
  now?: () => number;
  gone?: () => void;
}

export function watchWindowPage(window: WindowLike, { askToReload, quit, quitting, now = Date.now, gone = pageGone }: RecoveryOptions): void {
  const page = window.webContents;
  // Pages that have opened in the window, and the last one whose work was stopped. A blocked navigation never
  // reaches did-navigate, and a page that loads in place (#) does not either, so neither stops anything.
  let pages = 0;
  let stoppedFor = 0;
  const leave = () => {
    if (pages === 0 || stoppedFor === pages) return;
    stoppedFor = pages;
    gone();
  };
  page.on("did-navigate", () => {
    leave();
    pages += 1;
  });
  let crashes: number[] = [];
  page.on("render-process-gone", (_event, details) => {
    if (details?.reason === "clean-exit" || quitting() || window.isDestroyed()) return;
    leave();
    const next = afterCrash(crashes, now());
    crashes = next.crashes;
    if (next.action === "reload") {
      page.reload();
      return;
    }
    void askToReload().then(
      (reload) => {
        if (window.isDestroyed() || quitting()) return;
        if (reload) page.reload();
        else quit();
      },
      () => quit(),
    );
  });
}
