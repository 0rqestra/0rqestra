// The web app runs the desktop preload, so `window.orqestra` gets every namespace, also the ones nothing in the
// browser answers. `docker` is one: its status call is refused as "desktop only", the interface waited for it,
// and the first-time "Run and preview apps" step stayed on "Checking Docker…" (#201, CODE-WEB-DOCKER-01).
import { afterEach, describe, expect, it, vi } from "vitest";
import { showDockerStep } from "../../desktop/src/ui/app-run-ui.mjs";
import { DESKTOP_ONLY_API, withoutDesktopOnly } from "./desktop-only-api";

vi.mock("electron", async () => await import("./shims/electron"));

const g = globalThis as { orqestra?: Record<string, unknown> };
afterEach(() => { delete g.orqestra; });

const storage = { getItem: () => null };

describe("the web app's window.orqestra", () => {
  it("the desktop preload's docker namespace is not answered in the browser", async () => {
    await import("../../desktop/src/preload/preload");
    const docker = g.orqestra?.docker as { status: () => Promise<unknown> } | undefined;
    expect(docker).toBeTruthy();
    await expect(docker!.status()).rejects.toThrow(/desktop app/);
    // With it in place the interface would show the Docker step and wait.
    expect(showDockerStep(storage, Boolean(g.orqestra?.docker))).toBe(true);
  });

  it("without the desktop-only parts: no Docker step, everything else stays", async () => {
    vi.resetModules();
    await import("../../desktop/src/preload/preload");
    const before = Object.keys(g.orqestra ?? {});
    withoutDesktopOnly(g.orqestra);
    expect(g.orqestra?.docker).toBeUndefined();
    expect(g.orqestra?.library).toBeUndefined();
    expect(showDockerStep(storage, Boolean(g.orqestra?.docker))).toBe(false);
    expect(Object.keys(g.orqestra ?? {})).toEqual(before.filter((k) => !(DESKTOP_ONLY_API as readonly string[]).includes(k)));
    expect(g.orqestra?.teams).toBeTruthy();
    expect(g.orqestra?.chat).toBeTruthy();
  });

  it("bridge.ts removes them right after the preload", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync(new URL("./bridge.ts", import.meta.url), "utf8");
    expect(src.indexOf('import "../../desktop/src/preload/preload"')).toBeGreaterThan(-1);
    expect(src).toMatch(/withoutDesktopOnly\(\(globalThis as [^)]*\)\.orqestra\)/);
  });
});
