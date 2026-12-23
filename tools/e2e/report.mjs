// Collects the CHECK lines of a run into one table and fails when a check failed or never ran.
//   node report.mjs <E2E_DIR> [phase...]
// Writes Markdown to $GITHUB_STEP_SUMMARY when set, otherwise to stdout.
import fs from "node:fs";
import path from "node:path";

const [dir, ...phasesArg] = process.argv.slice(2);
const phases = phasesArg.length ? phasesArg : ["separation", "seed", "pair", "scenario", "areas", "share"];

// Every check a complete run reports; one that is missing counts as failed ("did not run").
const EXPECTED = {
  separation: [
    "separation: the own Live Sync server accepts the session",
    "separation: the other backend refuses the session",
    "separation: the other Live Sync server refuses the session",
  ],
  live: [
    "live: the traffic guard test ran",
    "live: all 5 ran and passed, none skipped",
  ],
  audit: [
    "audit: the log could be read", "audit: no entry is stored twice", "audit: the log is in order without repeats",
    "audit: at most one workspace version per member and 15 seconds", "audit: every finished task is stored once",
    "audit: the idle period stays quiet (log entries and broadcasts)",
  ],
  soak: ["a: Live Sync connected", "b: Live Sync connected", "a: still connected after the idle period", "b: still connected after the idle period"],
  launch: ["a: the window opens", "a: the system keyring is available", "b: the window opens", "b: the system keyring is available"],
  seed: ["a: signed in (session stored with the system keyring)", "a: has a username", "b: signed in (session stored with the system keyring)", "b: has a username"],
  pair: ["A and B are friends", "A creates a shared project with a Cloud workspace", "B accepts the invitation and gets the project with its files", "B is a member of the project, seen by A"],
  scenario: [
    "A: Live Sync connected", "B: Live Sync connected",
    "A: the project's files are linked after a restart", "B: the project's files are linked after a restart",
    "A sees B's team chat message", "B sees A's team chat message",
    "B sees the checklist item A added", "A sees that B started the checklist item",
    "B gets A's file", "A gets B's file",
    "A gets B's file written at the same time", "B gets A's file written at the same time",
    "Same file at the same time: A's version is kept", "Same file at the same time: B's version is kept",
    "B shows that Live Sync is reconnecting during the cut", "A sees B offline during the network cut",
    "B is connected again after the cut", "A sees B online again after the cut",
    "B gets the team chat message it missed, once", "B gets the file A wrote during the cut",
  ],
  areas: [
    "A: the owner is offered Suggest areas", "A: areas are suggested from the folders, by rules and without a model", "A: the approved areas are listed",
    "A: Focus here marks the area as focused on this computer", "A: Needs help with a reason shows on the area",
    "B sees the areas A approved", "B: the area is Free and not focused (Focus here is only on A's computer)", "B: only the owner can change the split",
    "B sees A's Needs help mark on the area without doing anything",
  ],
  share: [
    "A: the areas from the areas phase are there", "A: the Share button is on for the area",
    "A: the plan names the file with a space and holds back the secret-looking file", "A: the files are shared", "A: a second Share goes out while B has paused",
    "B sees what changed, with A's note, without doing anything", "B: the list does not name the held-back secret-looking file",
    "B: a file B changed too is shown as a conflict", "B: the conflict keeps B's version by default",
    "B: the file with a space came into B's folder", "B: B's own version of the conflicting file is kept", "B: the held-back secret-looking file never arrived",
    "B: the paused window counts the Share that is waiting", "B: the waiting Share is not in What changed while paused", "B: Catch up shows the Share that was held back",
  ],
};

const rows = [];
let failed = 0;
for (const phase of phases) {
  const logs = fs.readdirSync(path.join(dir, "out")).filter((f) => f.startsWith(`${phase}-`) && f.endsWith(".log"));
  const seen = new Map();
  const errors = [];
  for (const f of logs) {
    for (const line of fs.readFileSync(path.join(dir, "out", f), "utf8").split("\n")) {
      const m = line.match(/^\[[a-z]+\] CHECK (PASS|FAIL) (.+?) :: (.*)$/);
      if (m) seen.set(m[2], { ok: m[1] === "PASS", value: m[3] });
      else if (/^\[[a-z]+\] (STEP ERROR|HARD TIMEOUT)/.test(line)) errors.push(line.slice(0, 300));
    }
  }
  const names = [...new Set([...(EXPECTED[phase] ?? []), ...seen.keys()])];
  for (const name of names) {
    const r = seen.get(name);
    const ok = Boolean(r?.ok);
    if (!ok) failed++;
    rows.push(`| ${phase} | ${name} | ${r ? (ok ? "Pass" : "Fail") : "Fail (did not run)"} | ${r && !ok ? "`" + r.value.replace(/[|`]/g, " ").slice(0, 160) + "`" : ""} |`);
  }
  for (const e of errors) rows.push(`| ${phase} | step stopped | Fail | \`${e.replace(/[|`]/g, " ")}\` |`);
  failed += errors.length;
}

const md = [`## Two-user test: ${failed ? `${failed} failed` : "all passed"}`, "", "| Phase | Check | Result | Detail |", "|---|---|---|---|", ...rows, ""].join("\n");
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
console.log(md);
process.exit(failed ? 1 : 0);
