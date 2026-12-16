// Runs the traffic guard's live test (apps/desktop/src/main/teams/traffic-guard.live.test.ts) with the two test
// accounts against the backend the built app uses, in the shared project the pair phase made. Prints CHECK lines
// for report.mjs (phase "live"): every test must run and pass, a skipped test counts as failed.
//   node live-guard.mjs <E2E_DIR> <app folder> <repository root>
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const [dir, app, repo] = process.argv.slice(2);
const EXPECTED = 5;
const check = (name, ok, value) => console.log(`[live] CHECK ${ok ? "PASS" : "FAIL"} ${name} :: ${value}`);
const config = JSON.parse(fs.readFileSync(path.join(app, "teams-config.json"), "utf8"));
const { sharedProjectId } = JSON.parse(fs.readFileSync(path.join(dir, "state", "project.json"), "utf8"));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-live-"));
try {
  // The test reads {url, publishableKey, email, password}; the files live only as long as this run, readable by root.
  const files = {};
  for (const i of ["a", "b"]) {
    const c = JSON.parse(fs.readFileSync(path.join(dir, "creds", `${i}.json`), "utf8"));
    files[i] = path.join(tmp, `${i}.json`);
    fs.writeFileSync(files[i], JSON.stringify({ url: config.supabaseUrl.replace(/\/$/, ""), publishableKey: config.publishableKey, email: c.email, password: c.password }), { mode: 0o600 });
  }
  const out = path.join(tmp, "result.json");
  const r = spawnSync("npx", ["vitest", "run", "apps/desktop/src/main/teams/traffic-guard.live.test.ts", "--reporter=json", `--outputFile=${out}`], {
    cwd: repo,
    env: { ...process.env, ORQ_LIVE_A: files.a, ORQ_LIVE_B: files.b, ORQ_LIVE_PROJECT: sharedProjectId },
    encoding: "utf8",
    timeout: 10 * 60_000,
  });
  if (!fs.existsSync(out)) {
    check("live: the traffic guard test ran", false, `exit ${r.status}`);
    process.exit(1);
  }
  const v = JSON.parse(fs.readFileSync(out, "utf8"));
  check("live: the traffic guard test ran", true, `${v.numTotalTests} tests`);
  for (const t of v.testResults.flatMap((f) => f.assertionResults)) {
    const why = (t.failureMessages ?? []).join(" ").replace(/\s+/g, " ").slice(0, 200);
    check(`live: ${t.title}`, t.status === "passed", t.status === "passed" ? `${Math.round(t.duration ?? 0)} ms` : `${t.status} ${why}`);
  }
  check(`live: all ${EXPECTED} ran and passed, none skipped`, v.numPassedTests === EXPECTED && v.numTotalTests === EXPECTED && v.numPendingTests === 0 && v.numFailedTests === 0,
    `${v.numPassedTests} passed, ${v.numFailedTests} failed, ${v.numPendingTests} skipped of ${v.numTotalTests}`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
