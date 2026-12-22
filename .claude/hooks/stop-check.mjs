#!/usr/bin/env node
// Claude Code Stop hook: when an agent stops with changed code, run `npm run check` and send the failures
// back once, so it fixes them instead of reporting broken work as done.
//
// - Does nothing when only docs changed (docs/, *.md, *.txt), or when nothing changed against origin/main.
// - Blocks at most once per stop (stop_hook_active), so an agent that cannot fix something is not stuck.
// - Remembers the last green state (in the git dir), so stopping again without new changes costs nothing.
// - ORQESTRA_STOP_CHECK=0 turns it off.
// Exit 2 with text on stderr is how a Stop hook tells Claude Code to keep going.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const isWindows = process.platform === "win32";

function readInput() {
  try {
    return JSON.parse(readFileSync(0, "utf8") || "{}");
  } catch {
    return {};
  }
}

function git(args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : "";
}

function block(message) {
  process.stderr.write(message.trimEnd() + "\n");
  process.exit(2);
}

export function changedFiles(porcelain, committed) {
  const files = new Set();
  for (const line of porcelain.split("\n")) {
    if (line.length < 4) continue;
    const name = line.slice(3);
    files.add((name.includes(" -> ") ? name.split(" -> ").pop() : name).replace(/^"|"$/g, ""));
  }
  for (const name of committed.split("\n")) if (name.trim()) files.add(name.trim());
  return [...files];
}

export function isCode(file) {
  return !(file.startsWith("docs/") || file.endsWith(".md") || file.endsWith(".txt"));
}

function main() {
  if (process.env.ORQESTRA_STOP_CHECK === "0") return;
  const input = readInput();
  if (input.stop_hook_active) return;

  const porcelain = git(["status", "--porcelain", "--untracked-files=all"]);
  const hasOriginMain = git(["rev-parse", "--verify", "--quiet", "origin/main"]).trim() !== "";
  const committed = hasOriginMain ? git(["diff", "--name-only", "origin/main...HEAD"]) : "";
  const code = changedFiles(porcelain, committed).filter(isCode);
  if (code.length === 0) return;

  // Skip if this exact state already passed.
  const state = createHash("sha256")
    .update(git(["rev-parse", "HEAD"]))
    .update(git(["diff", "HEAD"]))
    .update(porcelain)
    .digest("hex");
  const cacheFile = path.resolve(root, git(["rev-parse", "--git-path", "orqestra-stop-check"]).trim() || ".git/orqestra-stop-check");
  try {
    if (readFileSync(cacheFile, "utf8").trim() === state) return;
  } catch {
    // no earlier green run
  }

  const wanted = readFileSync(path.join(root, ".nvmrc"), "utf8").trim().replace(/^v/, "").split(".")[0];
  const running = process.versions.node.split(".")[0];
  if (wanted && running !== wanted) {
    block(
      `The Stop check did not run: this shell has Node ${process.versions.node}, the repository needs Node ${wanted} (.nvmrc). ` +
        `Tell the user that \`npm run check\` was not run locally and why, then stop.`,
    );
  }

  const r = spawnSync(isWindows ? "npm.cmd" : "npm", ["run", "check"], {
    cwd: root,
    encoding: "utf8",
    shell: isWindows,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status === 0) {
    try {
      writeFileSync(cacheFile, state + "\n");
    } catch {
      // the cache is only an optimisation
    }
    return;
  }

  const output = `${r.stdout || ""}${r.stderr || ""}${r.error ? String(r.error) : ""}`.trimEnd().split("\n");
  block(
    `\`npm run check\` failed (exit ${r.status}) with code changes in ${code.length} file(s). ` +
      `Fix it, or tell the user plainly what is still failing and why. Last lines:\n\n` +
      output.slice(-60).join("\n"),
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
