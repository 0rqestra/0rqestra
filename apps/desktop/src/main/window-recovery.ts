// The app's window when its page goes away while the app keeps running.
//
// Crash: Electron leaves a blank window with no way back but quitting the app (the page ran out of memory, its
// process crashed or was killed). The page is reloaded instead. A third crash within a minute asks first, so a page
// that crashes as soon as it starts does not reload for ever.
//
// Hang: a page that stops responding (busy with something huge, or stuck in a loop) leaves a frozen window, and one
// that is closed then does not close: Electron waits for the page to agree. The person is asked whether to wait or
// to reload the window (to close it, when they were closing it); the question goes away by itself if the page
// responds again. Reloading ends the stuck page the way a crash does, so the crash path brings it back.
//
// Each crash and hang is noted (problem-log.ts), so the report a person copies after the reload still names it.
//
// Reload or crash: the new page starts from what it saved and shows the runs and replies that were going as stopped
// (ui/live-chat.mjs settleInterrupted). The services stop them for real (team-ipc.ts, chat-ipc.ts): nothing keeps
// working, and spending, where the person can neither see nor stop it.

import { noteProblem } from "./problem-log";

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
// Electron reports a page that has not agreed to close after 5 seconds as not responding.
export const CLOSING_MS = 15_000;

// The crash times within the last minute, this one included, and whether to reload at once or ask first.
export function afterCrash(crashes: readonly number[], now: number): { action: "reload" | "ask"; crashes: number[] } {
  const recent = [...crashes.filter((at) => now - at < CRASH_WINDOW_MS), now];
  return { action: recent.length > RELOADS_BEFORE_ASKING ? "ask" : "reload", crashes: recent };
}

interface PageLike {
  on(event: "did-navigate", listener: () => void): unknown;
  on(event: "render-process-gone", listener: (event: unknown, details: { reason: string; exitCode?: number }) => void): unknown;
  reload(): void;
  forcefullyCrashRenderer(): void;
}

export interface WindowLike {
  webContents: PageLike;
  isDestroyed(): boolean;
  destroy(): void;
  on(event: "unresponsive" | "responsive" | "close" | "closed", listener: () => void): unknown;
}

export interface RecoveryOptions {
  // After repeated crashes: resolves true to reload, false to quit.
  askToReload: () => Promise<boolean>;
  // While the page does not respond: resolves true to reload the window (to close it, when it was being closed),
  // false to wait. The signal aborts when the page responds again, crashes or closes, and should close the question.
  askWhenHung: (signal: AbortSignal, closing: boolean) => Promise<boolean>;
  quit: () => void;
  quitting: () => boolean;
  now?: () => number;
  gone?: () => void;
  note?: (what: string) => void;
}

export function watchWindowPage(
  window: WindowLike,
  { askToReload, askWhenHung, quit, quitting, now = Date.now, gone = pageGone, note = (what) => noteProblem(what) }: RecoveryOptions,
): void {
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
  // The open question about a page that does not respond, if any.
  let hung: AbortController | null = null;
  const settle = () => {
    hung?.abort();
    hung = null;
  };
  window.on("responsive", () => {
    if (hung) note("The window responded again");
    settle();
  });
  window.on("closed", settle);
  let crashes: number[] = [];
  page.on("render-process-gone", (_event, details) => {
    settle();
    if (details?.reason === "clean-exit" || quitting() || window.isDestroyed()) return;
    leave();
    const next = afterCrash(crashes, now());
    crashes = next.crashes;
    const stopped = `The window stopped (${details?.reason ?? "unknown"}${details?.exitCode ? `, exit code ${details.exitCode}` : ""})`;
    if (next.action === "reload") {
      note(`${stopped} and was reloaded`);
      page.reload();
      return;
    }
    note(`${stopped}, for the third time in a minute: Orqestra asked whether to reload it`);
    void askToReload().then(
      (reload) => {
        if (window.isDestroyed() || quitting()) return;
        if (reload) page.reload();
        else quit();
      },
      () => quit(),
    );
  });
  let closedAt = -Infinity;
  window.on("close", () => {
    closedAt = now();
  });
  window.on("unresponsive", () => {
    if (hung || window.isDestroyed()) return;
    const question = new AbortController();
    hung = question;
    // Quitting closes the window too, and waits for the page the same way.
    const closing = quitting() || now() - closedAt < CLOSING_MS;
    note(closing ? "The window stopped responding while it was closing" : "The window stopped responding");
    void askWhenHung(question.signal, closing)
      .catch(() => false)
      .then((act) => {
        if (hung === question) hung = null;
        if (!act || question.signal.aborted || window.isDestroyed()) return;
        if (closing) window.destroy();
        else if (!quitting()) page.forcefullyCrashRenderer();
      });
  });
}
