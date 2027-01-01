// --app-ref <sha>: an Orqestra arm runs the app of another commit (the baseline of the old architecture, suite
// config baselineRef), built in its own detached worktree outside this checkout. The benchmark's headless driver
// (team/bench.ts and bench-*.ts) is benchmark code, not product code: the current one is copied over the old one before
// the build, so every commit is driven the same way (from the Manager). If the old app lacks an API the driver uses,
// the build fails and says so; the run is then not made.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { REPO_DIR, redact } from "./common.mjs";

export const DRIVER_FILES = ["bench.ts", "bench-manager.ts"];
const SHA = /^[0-9a-f]{7,40}$/;

const defaultExec = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", shell: process.platform === "win32" && cmd === "npm", maxBuffer: 64 * 2 ** 20, ...opts });
  return { ok: r.status === 0, stdout: (r.stdout ?? "").trim(), tail: redact(String((r.stdout ?? "") + (r.stderr ?? "")).slice(-1500)) };
};

// The commit and whether apps/desktop/src has changes that are not committed, for the run's record.
export function appCommit(dir, exec = defaultExec) {
  const sha = exec("git", ["rev-parse", "HEAD"], { cwd: dir });
  const dirty = exec("git", ["status", "--porcelain", "--", "apps/desktop/src"], { cwd: dir });
  return { sha: sha.ok ? sha.stdout : null, dirty: Boolean(dirty.ok && dirty.stdout) };
}

// Builds (once; a later run reuses it) the app of `ref` and returns { dir, sha, reused }. cacheDir: where the
// worktrees go (outside the repository). exec is replaceable for the tests.
export function prepareAppRef(ref, { repoDir = REPO_DIR, cacheDir = path.join(os.tmpdir(), "orq-bench-apps"), exec = defaultExec, log = () => {} } = {}) {
  if (!SHA.test(String(ref))) throw new Error(`--app-ref takes a commit SHA (got ${ref}).`);
  const full = exec("git", ["rev-parse", "--verify", `${ref}^{commit}`], { cwd: repoDir });
  if (!full.ok) throw new Error(`Commit ${ref} is not in this repository (git fetch first).\n${full.tail}`);
  const sha = full.stdout;
  const dir = path.join(cacheDir, sha.slice(0, 12));
  const done = path.join(dir, ".orq-bench-built");
  if (fs.existsSync(done)) return { dir, sha, reused: true };
  fs.mkdirSync(cacheDir, { recursive: true });
  if (!fs.existsSync(path.join(dir, ".git"))) {
    log(`Making a worktree of ${sha.slice(0, 12)} in ${dir}`);
    const w = exec("git", ["worktree", "add", "--detach", dir, sha], { cwd: repoDir });
    if (!w.ok) throw new Error(`git worktree add failed:\n${w.tail}`);
  }
  for (const f of DRIVER_FILES) {
    const from = path.join(repoDir, "apps", "desktop", "src", "main", "team", f);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(dir, "apps", "desktop", "src", "main", "team", f));
  }
  log("Installing and building the old app (setup, not timed)");
  const env = { ...process.env, ELECTRON_SKIP_BINARY_DOWNLOAD: "1" };
  const install = exec("npm", ["ci", "--no-audit", "--no-fund"], { cwd: dir, env, timeout: 20 * 60_000 });
  if (!install.ok) throw new Error(`npm ci failed in ${dir}:\n${install.tail}`);
  const build = exec("npm", ["run", "build", "-w", "@0rqestra/desktop"], { cwd: dir, env, timeout: 20 * 60_000 });
  if (!build.ok) throw new Error(`Building ${sha.slice(0, 12)} with the current bench driver failed (the old app may lack an API the driver uses):\n${build.tail}`);
  fs.writeFileSync(done, JSON.stringify({ sha, builtAt: new Date().toISOString(), driver: DRIVER_FILES }));
  return { dir, sha, reused: false };
}
