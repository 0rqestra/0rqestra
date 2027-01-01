#!/usr/bin/env node
// The product suite's report: REPORT.md, results.json and chart.html (a Pareto chart of quality against cost, in the
// style of the first benchmark's chart.html) for one round folder. Only what the round's files hold is shown: a run
// with fake CLIs or judges makes the whole report MOCK, and a number that was not measured is "not measured".
//
//   node benchmarks/orqestra-vs-claude-code/suite-report.mjs results/<round>
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./lib/suite.mjs";
import { bootstrapMean, bradleyTerry, medianIqr, pairwiseTable, paretoFront, successCriterion, winRate } from "./lib/stats.mjs";

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const pct = (x) => (typeof x === "number" ? `${(x * 100).toFixed(0)} %` : "not measured");
const usd = (x) => (typeof x === "number" ? `$${x.toFixed(2)}` : "not measured");
const mins = (x) => (typeof x === "number" ? `${(x / 60_000).toFixed(1)} min` : "not measured");
const iqr = (s, f) => (s.median === null ? "not measured" : `${f(s.median)} (${f(s.q1)}–${f(s.q3)})`);
const ci = (w) => (w.n ? `${pct(w.p)} [${pct(w.low)}–${pct(w.high)}], n ${w.n}` : "no comparisons");
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// Everything in a round folder: setup, and per task the runs (run, grade, usage, judge) and the pairwise verdicts.
export function readRound(roundDir) {
  const setup = readJson(path.join(roundDir, "setup.json")) ?? {};
  const tasks = {};
  for (const t of fs.existsSync(roundDir) ? fs.readdirSync(roundDir, { withFileTypes: true }) : []) {
    if (!t.isDirectory() || t.name.startsWith("_")) continue;
    const dir = path.join(roundDir, t.name);
    const runs = [];
    for (const r of fs.readdirSync(dir, { withFileTypes: true })) {
      const m = /^(.+)-(\d+)$/.exec(r.name);
      if (!r.isDirectory() || !m) continue;
      const d = path.join(dir, r.name);
      const run = readJson(path.join(d, "run.json"));
      if (!run) continue;
      runs.push({ arm: m[1], n: Number(m[2]), run, grade: readJson(path.join(d, "grade.json")), usage: readJson(path.join(d, "usage.json")), judge: readJson(path.join(d, "judge.json")) });
    }
    tasks[t.name] = { runs, pairwise: readJson(path.join(dir, "pairwise.json")) };
  }
  return { setup, tasks };
}

export function summarize(round, config) {
  const arms = round.setup.arms ?? [...new Set(Object.values(round.tasks).flatMap((t) => t.runs.map((r) => r.arm)))];
  const kindOf = (a) => config.arms[a]?.kind ?? "?";
  const perTask = {};
  const all = [];
  for (const [task, t] of Object.entries(round.tasks)) {
    const verdicts = (t.pairwise?.pairs ?? []).filter((p) => typeof p.share === "number").map((p) => ({ a: p.a, b: p.b, share: p.share }));
    all.push(...verdicts);
    const table = pairwiseTable(verdicts);
    perTask[task] = {
      arms: Object.fromEntries(arms.map((a) => {
        const rs = t.runs.filter((r) => r.arm === a);
        return [a, {
          runs: rs.length, completed: rs.filter((r) => r.run.status === "completed").length, gradeOk: rs.filter((r) => r.grade?.ok).length,
          checks: Object.fromEntries((rs[0]?.grade?.checks ?? []).map((c) => [c.id, rs.filter((r) => r.grade?.checks?.find((x) => x.id === c.id)?.pass === true).length])),
          coverage: medianIqr(rs.map((r) => r.judge?.coverage)), cost: medianIqr(rs.map((r) => r.usage?.costUsd)), wall: medianIqr(rs.map((r) => r.usage?.wallMs)),
          firstStartable: medianIqr(rs.map((r) => r.usage?.firstStartableMs)), replans: medianIqr(rs.map((r) => r.usage?.replans)),
          extras: [...new Set(rs.flatMap((r) => r.judge?.extras ?? []))].slice(0, 12), winRate: winRate(table, a),
        }];
      })),
      strengths: verdicts.length ? bradleyTerry(verdicts) : null, table, comparisons: verdicts.length, flips: (t.pairwise?.pairs ?? []).reduce((n, p) => n + (p.flips ?? 0), 0),
    };
  }
  const runsOf = (a) => Object.values(round.tasks).flatMap((t) => t.runs.filter((r) => r.arm === a));
  const cost = Object.fromEntries(arms.map((a) => [a, medianIqr(runsOf(a).map((r) => r.usage?.costUsd))]));
  const wall = Object.fromEntries(arms.map((a) => [a, medianIqr(runsOf(a).map((r) => r.usage?.wallMs))]));
  const strengths = all.length ? bradleyTerry(all) : null;
  const coverage = Object.fromEntries(arms.map((a) => [a, medianIqr(runsOf(a).map((r) => r.judge?.coverage))]));
  const orqArms = arms.filter((a) => kindOf(a) === "orqestra"), singleArms = arms.filter((a) => kindOf(a) !== "orqestra");
  const criterion = successCriterion({ verdicts: all, costs: Object.fromEntries(arms.map((a) => [a, cost[a].median])), orqArms, singleArms, ...(config.success ?? {}) });
  // Bootstrap over tasks: each task's win rate of the Orqestra arm against the best single arm.
  const boot = Object.fromEntries(orqArms.map((a) => [a, criterion.best ? bootstrapMean(Object.values(perTask).map((t) => winRate(t.table, a, criterion.best).p)) : null]));
  const points = paretoFront(arms.map((a) => ({ arm: a, cost: cost[a].median, q1: cost[a].q1, q3: cost[a].q3, quality: strengths ? strengths[a] : coverage[a].median })));
  const mock = Object.values(round.tasks).some((t) => t.runs.some((r) => r.run.mock || r.judge?.mock) || t.pairwise?.mock);
  return { arms, perTask, cost, wall, coverage, strengths, criterion, boot, points, mock, qualityAxis: strengths ? "Bradley–Terry strength (pairwise, all tasks)" : "requirement coverage (median)", comparisons: all.length };
}

export function paretoChart(s, config) {
  const pts = s.points.filter((p) => Number.isFinite(p.cost) && Number.isFinite(p.quality));
  const W = 640, H = 380, L = 70, R = 30, T = 50, B = 50;
  const maxC = Math.max(0.01, ...pts.map((p) => p.q3 ?? p.cost)) * 1.1, maxQ = Math.max(0.01, ...pts.map((p) => p.quality)) * 1.15;
  const x = (c) => L + (c / maxC) * (W - L - R), y = (q) => H - B - (q / maxQ) * (H - T - B);
  const front = pts.filter((p) => p.pareto).sort((a, b) => a.cost - b.cost);
  const body = [
    `<line x1="${L}" y1="${H - B}" x2="${W - R}" y2="${H - B}" stroke="#999"/><line x1="${L}" y1="${T}" x2="${L}" y2="${H - B}" stroke="#999"/>`,
    `<text x="${(W + L) / 2}" y="${H - 14}" text-anchor="middle" font-size="12">Median cost per run, USD (line: interquartile range)</text>`,
    `<text x="16" y="${(H + T) / 2}" font-size="12" transform="rotate(-90 16 ${(H + T) / 2})" text-anchor="middle">${esc(s.qualityAxis)}</text>`,
    front.length > 1 ? `<polyline fill="none" stroke="#3fae6b" stroke-dasharray="4 3" points="${front.map((p) => `${x(p.cost)},${y(p.quality)}`).join(" ")}"/>` : "",
    ...pts.map((p) => `${Number.isFinite(p.q1) && Number.isFinite(p.q3) ? `<line x1="${x(p.q1)}" x2="${x(p.q3)}" y1="${y(p.quality)}" y2="${y(p.quality)}" stroke="#333" stroke-width="1.5"/>` : ""}<circle cx="${x(p.cost)}" cy="${y(p.quality)}" r="6" fill="${config.arms[p.arm]?.kind === "orqestra" ? "#5b8def" : "#e08a3c"}"/><text x="${x(p.cost) + 9}" y="${y(p.quality) - 8}" font-size="12">${esc(config.arms[p.arm]?.label ?? p.arm)}${p.pareto ? " ★" : ""}</text>`),
  ].join("");
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Orqestra product suite</title></head><body style="font-family:system-ui,sans-serif;max-width:700px;margin:24px auto">
<h1 style="font-size:20px">Orqestra product suite${s.mock ? " — MOCK (fakes, not a result)" : ""}</h1><p>Quality against cost per arm. ★: on the Pareto front (no other arm is better and cheaper). Blue: Orqestra; orange: a single tool.</p>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="system-ui, sans-serif"><text x="10" y="22" font-size="15" font-weight="600">Quality vs cost (up and left is better)</text>${body}</svg>
${pts.length ? "" : "<p>No arm has both a cost and a quality yet.</p>"}
</body></html>`;
}

export function suiteMarkdown(round, s, config) {
  const label = (a) => config.arms[a]?.label ?? a;
  const L = [];
  L.push(`# Orqestra product suite — round ${round.setup.round ?? "?"}`, "");
  if (s.mock) L.push("> **MOCK.** This round ran with fake CLIs or a fake judge. It tests the harness; none of its numbers is a result.", "");
  L.push(`Programme ${round.setup.programme ?? "?"}: ${(round.setup.tasks ?? []).join(", ")} × ${s.arms.length} arms × ${round.setup.runs ?? "?"} runs. Time cap ${round.setup.caps?.timeMin ?? "?"} min per run, installs included.`);
  L.push(`App: ${round.setup.appRef ? `--app-ref ${round.setup.appRef} (baseline, old architecture, driven by the current bench driver)` : `this checkout`} at ${round.setup.app?.sha?.slice(0, 12) ?? "?"}. Benchmark code ${round.setup.benchCommit?.slice(0, 12) ?? "?"}. Baseline ref in the config: ${config.baselineRef}.`);
  L.push(`CLIs: Claude Code ${round.setup.cli?.claude ?? "?"}, Codex ${round.setup.cli?.codex ?? "?"}. Chart: [chart.html](chart.html). Numbers: [results.json](results.json).`, "");
  L.push("## Success criterion", "", `Goal (docs/ai-arkitektur-rotorsaker.md, Fas 2): an Orqestra arm wins against the best single arm with a lower 95 % Wilson bound above ${((config.success?.minLowerBound ?? 0.5) * 100).toFixed(0)} %, at most ${config.success?.maxCostRatio ?? 1.2}× its median cost.`, "");
  L.push(`**Verdict: ${s.criterion.verdict}.**${s.criterion.best ? ` Best single arm by pairwise strength: ${label(s.criterion.best)}.` : ""} ${s.criterion.why ?? ""}`.trim(), "");
  for (const r of s.criterion.results ?? []) L.push(`- ${label(r.arm)} vs ${label(r.against)}: ${ci(r.winRate)}; cost ${typeof r.costRatio === "number" ? `${r.costRatio.toFixed(2)}×` : "not measured"} → ${r.verdict}. ${r.why}`);
  for (const [a, b] of Object.entries(s.boot)) if (b?.tasks) L.push(`- Bootstrap over ${b.tasks} task(s), ${label(a)}'s win rate against the best single arm: ${pct(b.mean)} [${pct(b.low)}–${pct(b.high)}]${b.tasks < 2 ? " (one task: no spread between tasks yet)" : ""}.`);
  L.push("", "## Per arm, all tasks", "", `| | ${s.arms.map(label).join(" | ")} |`, `|---|${s.arms.map(() => "---").join("|")}|`);
  L.push(`| Median cost (IQR) | ${s.arms.map((a) => iqr(s.cost[a], usd)).join(" | ")} |`);
  L.push(`| Median wall time (IQR) | ${s.arms.map((a) => iqr(s.wall[a], mins)).join(" | ")} |`);
  L.push(`| Requirement coverage (median) | ${s.arms.map((a) => iqr(s.coverage[a], pct)).join(" | ")} |`);
  L.push(`| Pairwise strength | ${s.arms.map((a) => (s.strengths ? pct(s.strengths[a]) : "not judged")).join(" | ")} |`, "");
  for (const [task, t] of Object.entries(s.perTask)) {
    L.push(`## ${task}`, "", `${t.comparisons} pairwise comparison(s)${t.flips ? `, ${t.flips} judge verdict(s) changed with the order (position bias)` : ""}.`, "");
    L.push(`| | ${s.arms.map(label).join(" | ")} |`, `|---|${s.arms.map(() => "---").join("|")}|`);
    const row = (name, f) => L.push(`| ${name} | ${s.arms.map((a) => f(t.arms[a])).join(" | ")} |`);
    row("Runs (completed)", (x) => `${x.runs} (${x.completed})`);
    row("All checks pass", (x) => `${x.gradeOk}/${x.runs}`);
    for (const id of [...new Set(s.arms.flatMap((a) => Object.keys(t.arms[a].checks)))]) row(`Check: ${id}`, (x) => `${x.checks[id] ?? 0}/${x.runs}`);
    row("Requirement coverage", (x) => iqr(x.coverage, pct));
    row("Win rate vs the others", (x) => ci(x.winRate));
    row("Cost", (x) => iqr(x.cost, usd));
    row("Wall time", (x) => iqr(x.wall, mins));
    row("First start command or page", (x) => iqr(x.firstStartable, mins));
    row("Re-plans", (x) => iqr(x.replans, (v) => v.toFixed(0)));
    row("Scope creep (judges)", (x) => (x.extras.length ? x.extras.map(esc).join("; ") : "none listed"));
    L.push("");
  }
  L.push("## Known differences and limits", "");
  L.push("- Orqestra runs through the app's own code headless (bench.ts from the Manager), with its real adapters; the window's React state (plan scope check, cards) is not rendered. A Manager question ends the run as stuck: nobody answers.");
  L.push("- Cost: Claude Code's own reported cost, else an API-price estimate (PRICES in lib/common.mjs). An Orqestra run's estimate is a range; the middle is used. Subscriptions are not billed per token.");
  L.push("- \"First start command or page\" is polled every 15 s while an arm works; the product is not started during the run.");
  L.push("- Codex alone runs in its workspace-write sandbox with network on (for npm installs), as a person building a product would allow. The Orqestra arms' Codex agents use the app's own sandbox settings.");
  L.push("- Pairwise pairs: every run of one arm against every run of another, judged in both orders by every judge; one pair counts once (the share of its votes). Runs of the same arm share an arm, so the comparisons are not independent: read the intervals as optimistic.");
  L.push("- The functional probe presses the same keys and clicks for every product; a product controlled in another way can be scored lower on input.");
  return L.join("\n");
}

export function writeSuiteReport(roundDir, config = loadConfig()) {
  const round = readRound(roundDir);
  const s = summarize(round, config);
  fs.mkdirSync(roundDir, { recursive: true });
  fs.writeFileSync(path.join(roundDir, "results.json"), JSON.stringify({ setup: round.setup, summary: s }, null, 2));
  fs.writeFileSync(path.join(roundDir, "chart.html"), paretoChart(s, config));
  const file = path.join(roundDir, "REPORT.md");
  fs.writeFileSync(file, suiteMarkdown(round, s, config));
  return file;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(writeSuiteReport(path.resolve(process.argv[2] ?? ".")));
}
