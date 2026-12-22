// Parts of `window.orqestra` (the desktop preload) that only the installed app can answer. The web app runs the
// same preload, but nothing in the browser handles these channels (shims/electron.ts answers "desktop only").
// The interface checks for each of them before it offers it, so the web app removes them instead of letting a
// screen wait for an answer that never comes: without `docker` the first-time "Run and preview apps" step is not
// shown, and Settings and the preview say that Docker setup is in the installed app. Work runs in the cloud here.
// `library` (Workspace Library) reads and writes the project folder on this computer: the browser has none, so its
// panel says to add files to a chat message instead.
export const DESKTOP_ONLY_API = ["docker", "library"] as const;

export function withoutDesktopOnly(api: Record<string, unknown> | undefined): void {
  if (!api) return;
  for (const name of DESKTOP_ONLY_API) delete api[name];
}
