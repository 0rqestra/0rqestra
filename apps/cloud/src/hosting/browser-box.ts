// The container the browser checks run in (browser-runner.ts in it): one at a time, from Microsoft's Playwright image, which has
// Chromium and Node. It reaches the app on the app's own network and nothing else, and it gets no secrets and no Docker socket.

import fs from "node:fs";
import path from "node:path";
import type { Docker } from "../docker";
import type { AppBrowser } from "./app-checks";
import { BROWSER_RUNNER, parseBrowserOutput } from "./browser-runner";
import { checkArgs, checkName, type HostLimits } from "./host-box";

// Pinned: the Chromium that the checks were written and tested against.
export const BROWSER_IMAGE = "mcr.microsoft.com/playwright:v1.63.0-noble";
// Chromium needs more memory and threads than a hosted app; one runs at a time.
const LIMITS: HostLimits = { cpus: 1, memoryMb: 1024, pids: 1024, tmpMb: 384, diskMb: 0 };
const BUDGET_MS = 90_000;
// How long a check waits for the image to be there before it gives up for this time.
const WAIT_MS = 15_000;

export interface BrowserTarget {
  project: string;
  version: number;
  // The app's own network and address; both null for a page of files, whose folder is then root.
  network: string | null;
  origin: string | null;
  root: string | null;
}

export interface BrowserBoxOptions {
  docker: Docker;
  // A folder of the worker's own, where each check's files are written for the container.
  root: string;
  // The user the container runs as, the same as the apps' (never root).
  user: string;
  image?: string;
  runtime?: string;
  worker?: string;
  log?: (line: string) => void;
}

export interface BrowserBox {
  // Fetches the image ahead of the first check; false when it could not be.
  prepare: () => Promise<boolean>;
  forApp: (app: BrowserTarget) => AppBrowser;
}

// The container runs as another user than the worker, so what it reads must be readable to it.
function readable(dir: string): void {
  fs.chmodSync(dir, 0o755);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const at = path.join(dir, entry.name);
    if (entry.isDirectory()) readable(at);
    else if (entry.isFile()) fs.chmodSync(at, 0o644);
  }
}

export function browserBox(o: BrowserBoxOptions): BrowserBox {
  const image = o.image ?? BROWSER_IMAGE;
  let present = false;
  let fetching: Promise<boolean> | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const prepare = (): Promise<boolean> => {
    if (present) return Promise.resolve(true);
    fetching ??= (async () => {
      if ((await o.docker.run(["image", "inspect", image, "--format", "{{.Id}}"], { timeoutMs: 30_000 })).code !== 0) {
        o.log?.(`fetching the browser for checks (${image})`);
        const pulled = await o.docker.run(["pull", "--quiet", image], { timeoutMs: 20 * 60_000 });
        if (pulled.code !== 0) { o.log?.(`the browser for checks could not be fetched: ${pulled.stderr.slice(-200)}`); return false; }
      }
      present = true;
      return true;
    })().finally(() => { fetching = null; });
    return fetching;
  };

  const check = async (app: BrowserTarget, input: Parameters<AppBrowser>[0]) => {
    const dir = fs.mkdtempSync(path.join(o.root, "check-"));
    try {
      if (app.root) fs.cpSync(app.root, path.join(dir, "site"), { recursive: true });
      fs.writeFileSync(path.join(dir, "runner.js"), BROWSER_RUNNER);
      fs.writeFileSync(path.join(dir, "input.json"), JSON.stringify({ ...input, origin: app.root ? null : app.origin, root: app.root ? "/check/site" : null, budgetMs: BUDGET_MS }));
      readable(dir);
      const r = await o.docker.run(checkArgs({ ...app, folder: dir, limits: LIMITS, user: o.user, image, runtime: o.runtime, worker: o.worker }), { timeoutMs: BUDGET_MS + 60_000 });
      // A killed docker command leaves the container running: take it away.
      if (r.code === null) await o.docker.run(["rm", "-f", checkName(app.project, app.version)]);
      const found = parseBrowserOutput(r.stdout);
      if (!found) throw new Error(/ORQ_BROWSER \{"fatal":"([^"]*)"/.exec(r.stdout)?.[1] ?? (r.stderr.trim().split("\n").pop()?.slice(-200) || `the browser ended with exit ${r.code ?? "none"}`));
      return found;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  return {
    prepare,
    forApp: (app) => async (input) => {
      const there = await Promise.race([prepare(), new Promise<false>((r) => setTimeout(() => r(false), WAIT_MS).unref())]);
      if (!there) return null;
      const next = queue.then(() => check(app, input));
      queue = next.catch(() => undefined);
      return next;
    },
  };
}
