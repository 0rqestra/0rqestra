import { app } from "electron";

// Closing Orqestra while a team, a plan or a reply is working asks first: quitting stops that work where it is. The
// window's close button and the macOS menu's Quit (Command+Q) ask. A quit that has already started goes ahead
// without asking (an update's restart, the Dock's Quit, shutting down), because the services stop their work as soon
// as it starts (their before-quit listeners), and holding the window open then would only leave stopped work behind.

export interface Work {
  teams: number;
  plans: number;
  replies: number;
}

const sources = new Set<() => Partial<Work>>();

// A service reports the work that stops when the app quits. Returns a function that stops the reports.
export function reportWork(source: () => Partial<Work>): () => void {
  sources.add(source);
  return () => {
    sources.delete(source);
  };
}

const count = (n: unknown): number => (typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);

export function workGoingOn(): Work {
  const total: Work = { teams: 0, plans: 0, replies: 0 };
  for (const source of sources) {
    try {
      const work = source();
      total.teams += count(work.teams);
      total.plans += count(work.plans);
      total.replies += count(work.replies);
    } catch {
      // A service that cannot answer has nothing to report.
    }
  }
  return total;
}

// "A team is working and a reply is being written." Null when nothing is working.
export function workText(work: Work): string | null {
  const parts = [
    work.teams > 0 ? (work.teams === 1 ? "a team is working" : `${work.teams} teams are working`) : "",
    work.plans > 0 ? (work.plans === 1 ? "a plan is being made" : `${work.plans} plans are being made`) : "",
    work.replies > 0 ? (work.replies === 1 ? "a reply is being written" : `${work.replies} replies are being written`) : "",
  ].filter(Boolean);
  const last = parts.pop();
  if (!last) return null;
  const list = parts.length ? `${parts.join(", ")} and ${last}` : last;
  return `${list.charAt(0).toUpperCase()}${list.slice(1)}.`;
}

interface AppLike {
  quit(): void;
  on(event: "before-quit", listener: () => void): unknown;
}

interface WindowLike {
  on(event: "close", listener: (event: { preventDefault(): void }) => void): unknown;
}

let request: (() => void) | null = null;

// The app menu's Quit item (app-menu.ts): the same question as the close button.
export function requestQuit(): void {
  if (request) request();
  else app.quit();
}

// ask(text) shows the question and resolves true to quit. A question that cannot be shown lets the app quit: a window
// that cannot be closed is worse than stopped work.
export function guardQuit(app: AppLike, window: WindowLike, ask: (text: string) => Promise<boolean>, work: () => Work = workGoingOn): void {
  let started = false;
  let confirmed = false;
  let asking = false;
  app.on("before-quit", () => {
    started = true;
  });
  const held = (): string | null => (started || confirmed ? null : workText(work()));
  const confirm = async (text: string): Promise<void> => {
    if (asking) return;
    asking = true;
    let quit: boolean;
    try {
      quit = await ask(text);
    } catch {
      quit = true;
    } finally {
      asking = false;
    }
    if (!quit) return;
    confirmed = true;
    app.quit();
  };
  window.on("close", (event) => {
    const text = held();
    if (!text) return;
    event.preventDefault();
    void confirm(text);
  });
  request = () => {
    const text = held();
    if (text) void confirm(text);
    else app.quit();
  };
}
