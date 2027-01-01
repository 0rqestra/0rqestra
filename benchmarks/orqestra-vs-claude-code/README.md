# Benchmark: 0rqestra vs Claude Code

The same build task for three arms, with the same spec text, stack, machine and caps:

| Arm | What runs |
|---|---|
| A | One Claude Code agent, headless (`claude -p`), Claude Opus 5.5. |
| B | 0rqestra's engine with every connected tool (Claude + Codex): Planner, parallel builders, review by another tool, test check, re-plan. |
| C | The same as B with only Claude connected: separates "the engine helps" from "several LLMs help". |

Each run starts in a fresh temp folder that holds only `SPEC.md`. After it ends, the hidden grader (`grader/`) is copied
in and run, then the project's own typecheck, lint and tests, and a line count. Every transcript, event log and built app
is kept in `results/<date>/<arm>-<n>/`.

## Run it

```
node benchmarks/orqestra-vs-claude-code/run-all.mjs --spec padel --runs 3
```

This uses your real subscriptions. Options: `--arms A,B,C`, `--runs N`, `--time-cap-min 45`, `--token-cap 10000000`
(uncached input + output per run), `--cost-cap-usd 40` (arm A, Claude Code's own `--max-budget-usd`),
`--b-tools claude,codex`, `--skip-build`, `--out results/<name>`, `--no-local-checks`. `--spec library` runs the second
task, `--spec both` (or `padel,library`) runs both, each into its own folder, with a side-by-side `REPORT.md` on top.
0rqestra's local checks (its agents run the project's install with scripts off, type check and tests on this computer
when Docker is not available; the app's per-project switch) are on unless `--no-local-checks`; the report says which.
Test the harness with the tiny spec first:

```
node benchmarks/orqestra-vs-claude-code/run-all.mjs --spec hello --runs 1
```

Subscriptions only: the runner refuses to start unless Claude Code is signed in with claude.ai and Codex with
ChatGPT, and no API key reaches a tool. When a usage limit is reached, the run in progress is set aside (not counted,
kept in `_limited/`) and the benchmark stops; continue after the reset with
`node benchmarks/orqestra-vs-claude-code/run-all.mjs --resume results/<date>` (same settings, finished runs skipped).

### Head orchestrator arms (benchmark part 2)

`docs/plan-tre-lager-orkestrering.md` compares head orchestrators. `--planner` takes one or more `tool:model:level`
values and adds these arms:

| Arm | What runs |
|---|---|
| D | 0rqestra choosing models as the app does: the router, the models each connected tool offers and the routing mode (`--app-routing`, default `balanced`, the Dev app's default). An Auto Planner first rates the work in one short request and picks its orchestrator; each request then gets its model. |
| P1, P2… | Arm D with the Planner (the head orchestrator) locked to one `--planner` value each. The builders are chosen as in D. |

```
node benchmarks/orqestra-vs-claude-code/run-all.mjs --spec padel --runs 1 --planner codex:gpt-6.3-astra:medium,codex:gpt-6.3-astra:high,claude:claude-opus-5-5:medium,claude:claude-opus-5-5:high,claude:claude-fable-5-2:high,claude:claude-fable-5-2:xhigh
```

With `--planner` the arms are D and P1… unless `--arms` says otherwise. Arms B and C still give every Claude agent
the one `--model` and do not use the app's router, as in the first benchmark. Their earlier results stay comparable,
but they are not what the app's Auto does. Cost is estimated call by call at each call's own model (`PRICES` in
`lib/common.mjs`). A model without a list price there, such as a tool's own default model, is counted as not priced, and
the report says the estimate is partial. The first orchestrator's one-line rating is counted with the plan.

Before a P arm sends anything, it checks that the lock can be kept. Codex must offer the model and the level. A Claude
level needs a 0rqestra build that passes it to Claude Code with `--effort`, and an installed Claude Code that takes the
flag. If not, the run ends at once with the reason: without the level, two levels would run the same.

Rebuild a report from a results folder: `node benchmarks/orqestra-vs-claude-code/report.mjs results/<date>`.

Needs: Node 24, Claude Code and Codex signed in with subscriptions, Chrome or Edge (the grader's browser test; set
`BENCH_BROWSER` to its path if it is elsewhere). The desktop app is built before the first timed run (`npm run build -w
@0rqestra/desktop`); that is setup and not counted.

## The product suite (Fas 2, step 11)

`run-suite.mjs` compares Orqestra from the Manager (`orq-team`, `orq-lead`) with Claude Code alone and Codex alone on
frozen product prompts (`suite/tasks/*.json`: a 3D racing game, a platformer, a SaaS dashboard, a marketing site, the
library API, a data-viz tool, the medium change task and a long document). Arms, caps, judges and the baseline ref
(`669733b4`, the old architecture, run with `--app-ref`) are data in `suite/config.json`. After each run: generic
graders by product kind (`grader/product/`: start command, a Playwright probe with errors, blank page, input, frame rate,
screenshots and frames), a rubric from the prompt's own clauses and a scope-creep list (`lib/judging.mjs`), and a blinded
pairwise comparison in both orders by a Claude and a GPT judge (`judges/`). `suite-report.mjs` writes win rates with
Wilson intervals, a bootstrap over tasks, medians with IQR, a Pareto chart and the Fas 2 success criterion. Real arms need
`--real` and real judges `--real-judges`; the tests use fake CLIs (`test/fakes/`) and a fake judge. How Philip runs the
small baseline: [KORNING.md](KORNING.md).

## Files

- `task/SPEC.md` — the padel booking app (a small, connected job). `task-library/SPEC.md` — a library with four parts that
  share only a written API contract (API, admin page, overdue reminder job, CSV import): a job where parallel work should
  pay off. `task-hello/SPEC.md` — a tiny spec for testing the harness only.
- `starter/` and `task-trivial/SPEC.md` — benchmark part 2's first change task: a small shopping-list app (Express 5,
  TypeScript run by Node, the list in a JSON file) whose counter says "1 items left". Every run starts from a copy of
  `starter/` with its packages installed (setup, not timed) and SPEC.md. Time to first file is then the time to the
  first change to the project's code, and the report adds the lines changed in the starter. The hidden tests
  (`grader/tests/trivial.mjs`) check the change and, with `grader/tests/starter-checks.mjs`, that the rest of the app
  still works. Checked locally on 24 Dec: the unmodified starter passes 5 of 7 (the change's two fail), a fix that
  always says "item" 6 of 7, and a correct fix 7 of 7, three runs in a row.
- `task-medium/SPEC.md` — the medium change task in the same starter: filters (All, Active, Done) in the API and on
  the page, kept after a reload, and a button that clears the ticked-off items. Hidden tests: `grader/tests/medium.mjs`
  and the same regression tests. Checked locally on 24 Dec: the unmodified starter passes 5 of 12, a solution with only
  the API 8 of 12, and a full solution 12 of 12, three runs in a row. A counter that counts only the shown items, and a
  filter that is forgotten on reload, each fail exactly the one test about it.
- `reference/library/` — a reference implementation of the library spec, used only to check the grader (16 of 16, three
  runs in a row; a deliberately broken copy fails the two tests it should). Never given to an arm.
- `grader/` — hidden acceptance tests: API behaviour, persistence, validation, ten bookings of one slot at once, and a
  headless-browser booking and cancel (Chrome/Edge over the DevTools protocol, no npm packages). Prints JSON per test.
- `run-claude-code.mjs` — arm A. `run-orqestra.mjs` + `orqestra-bench.mjs` — arms B and C, driving
  `apps/desktop/src/main/team/bench.ts` (the app's own TeamService, team builder, run card and automatic recovery).
- `run-all.mjs` — the runner. `report.mjs` — `REPORT.md`, `results.json` and `chart.html`.

## Fairness rules

- Same spec text and the same task prompt (`taskPrompt` in `lib/common.mjs`) for every arm; no arm gets hints.
- The grader is never in an arm's folder while it runs. Never tune the spec, the grader or 0rqestra's prompts on results
  of real runs; use the hello spec to test the harness.
- Setup (building the desktop app, the grader's `npm install` for an app that did not install its packages) is not
  timed. An arm's own `npm install` is.
- No person answers during a run. Arm A runs with `--permission-prompts none` (anything that would ask is denied and
  logged); 0rqestra's questions and decision points are counted, and a run that needs a person ends as "stuck".
- Known differences are listed at the end of every report.
