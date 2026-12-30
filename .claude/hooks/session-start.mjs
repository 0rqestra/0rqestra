#!/usr/bin/env node
// Claude Code SessionStart hook: puts the current branch and the workflow's start and end duties into the session,
// so they do not depend on the agent remembering them. Read-only, no network, and it never fails a session.

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export function message(branch, changed) {
  const state =
    changed === null
      ? "git state could not be read: check it yourself."
      : `branch ${branch || "(detached HEAD)"}, ${changed} uncommitted path(s). Keep every one of them.`;
  const lines = [
    `0rqestra session: ${state}`,
    'Follow AGENTS.md, "Branches and integration": do its Start of session steps before you change a file,',
    "and end the session with its report. Steps and commands: docs/development/integration-workflow.md.",
  ];
  if (branch === "main" || branch === "integration/dev") {
    lines.push(`Do no ordinary development on ${branch}: switch to the branch AGENTS.md gives you first.`);
  }
  return lines.join("\n");
}

function git(args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}

function main() {
  const branch = git(["branch", "--show-current"])?.trim();
  // --no-optional-locks: never take the index lock from a session working in parallel.
  const status = git(["--no-optional-locks", "status", "--porcelain"]);
  const changed = status === null ? null : status.split("\n").filter(Boolean).length;
  process.stdout.write(message(branch, changed) + "\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
