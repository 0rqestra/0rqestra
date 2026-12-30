import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "vitest";
import { runFpsIncident } from "./fps-incident.scenario.js";

// The FPS incident measured, to compare versions of the engine (docs/adaptiv-orkestrering.md has the recipe). Skipped
// unless ORQ_BENCH names a configuration. The providers are fake: requests and prompt sizes are exact, times are not.
const budget = (planned: number) => ({ requestBudget: { mode: "adaptive", planned, hardLimit: null }, recovery: true });
const CONFIGS: Record<string, Record<string, unknown>> = {
  // The app's defaults. An engine that does not know an option ignores it.
  defaults: budget(100),
  // The same, with silence noticed after 0.2 s here instead of after six minutes.
  stall: { ...budget(100), stallMs: 200 },
  // A plan of 15 requests.
  tight: { ...budget(15), stallMs: 200 },
};

describe.skipIf(!process.env.ORQ_BENCH)("FPS incident benchmark", () => {
  it("measures one run", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-bench-"));
    const r = await runFpsIncident(dir, CONFIGS[process.env.ORQ_BENCH!] ?? {});
    fs.rmSync(dir, { recursive: true, force: true });
    const count = (status: string) => Object.values(r.tasks).filter((s) => s === status).length;
    const finished = r.events.filter((e) => e.type === "run-finished").at(-1) as { verification?: unknown };
    process.stdout.write(`BENCH ${JSON.stringify({
      status: r.status, done: count("done"), unverified: count("unverified"), failed: count("failed"), blocked: count("blocked"),
      requests: r.requests, work: r.work, reviews: r.reviews, promptChars: r.promptChars,
      replaced: r.switches.length, repeated: Object.values(r.workByTask).reduce((n, x) => n + Math.max(0, x - 1), 0),
      teammateEditKept: r.match.includes("ROUND_SECONDS = 600"), matchWritten: r.match.includes("// match rules"),
      verification: finished.verification ?? null,
    })}\n`);
  }, 60_000);
});
