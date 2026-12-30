# AGENTS.md: working in the 0rqestra repository

Read this first. It is for every coding agent (Claude Code, Codex and others). Keep it short: add a line
when an agent repeats a mistake, and remove lines that stop being true.

0rqestra is a desktop app (Electron + TypeScript + React) that coordinates a tree of AI coding agents
through the person's own Claude Code and Codex. It also has a web version, a Live server, a cloud worker
and two Supabase projects. Windows is the main development target; macOS must still pass CI.

## Commands

Node 24 (`.nvmrc`, `engines`). Another major version is not supported: switch with `fnm use` or `nvm use`.

| Command | What it does |
|---|---|
| `npm ci` | Install (npm workspaces: `packages/*`, `apps/*`) |
| `npm run check` | Lint, typecheck and every unit test. **Run it before you say you are done.** |
| `npx vitest run <path>` | One test file or folder |
| `npm run smoke` | Builds the desktop app and starts it once in smoke mode |
| `npm run build:web -w @0rqestra/web` | Builds the web version |

**Session shells run as root.** `deploy-tools.test.mjs` runs a server as `nobody`, which cannot execute a node under `/root` (where `npx -p node@24` puts it). Put Node 24 where everyone can read it:

```bash
mkdir -p /opt/node24/bin && cp -L "$(npx -y -p node@24 which node)" /opt/node24/bin/node && chmod -R a+rX /opt/node24
PATH=/opt/node24/bin:$PATH npm run check
```

CI (`.github/workflows/ci.yml`) also runs `smoke`, `build:web` and `smoke:failures` on Windows and macOS.
Those four jobs are required for a merge to `main`.

## Layout

| Path | What it is |
|---|---|
| `apps/desktop/src/main/` | Electron main process: `team/` (runs), `teams/` (shared projects), `providers/`, `tool-engine/`, `github/` (the publish broker), `sandbox/`, `access/`, `live/`, `update/` |
| `apps/desktop/src/ui/` | React UI (`.jsx`). UI text is English. |
| `apps/web/` | The same UI in a browser, with shims for Electron and Node |
| `apps/live-server/` | Live Event Server (real-time project channels) and its deploy files |
| `apps/cloud/` | Cloud worker prototype: runs the Tool Engine in a container per run |
| `packages/` | `contracts`, `engine`, `provider-fake` (the fake provider the tests use) |
| `supabase/` | Migrations, edge functions, SQL tests, rollback scripts. Read `supabase/README.md` first. |
| `tools/` | Deploy, release, billing, e2e (not a workspace) and probe scripts |
| `docs/` | Plans, decisions and logs. Start with `README.md`'s table. |
| `SEASTICK/0rqestra-ops` | Private repository: deploy runbooks and deploy logs (`docs/driftsattning*.md`, `demo-installation.md`, `live-server-handover.md`). Write new runbooks there, not here: this repository is public. No workflows there (private Actions minutes cost money). |
| `0rqestra stages.txt` | The product brief and stage checklist (the source of truth for stage status) |

Do not edit `apps/desktop/vendor/` (vendored libraries) or `benchmarks/*/results/` (generated benchmark
output). Do not search them for code either.

## Rules

- **Database:** a new migration goes in `supabase/migrations/` and must be declared in
  `supabase/migration-environments.json` (`npm test` fails otherwise). Never apply a migration or change
  either Supabase project (dev `wlwspolislzdkdqukdfd`, commercial `pcvfhmoedimxzpvsybkh`) without Philip's
  approval. Apply it only to the projects it is declared for.
- **Secrets:** keys, passwords and tokens never go into chat, git, a file in the repo or a screenshot.
  On servers they live in `/etc/orqestra/*.env`. Do not read `.env` files.
- **Money:** stop before any purchase or paid plan change. Show the price and what recurs; Philip buys.
- **Deploys** run from `main` only, through the workflows. Commercial deploys wait for the owner's
  approval in GitHub. Do not deploy by hand unless the task says so.
- **Agent safety is a product feature.** In the app, agents never push, open pull requests or touch
  credentials themselves (`docs/github-autonomy.md`, `apps/desktop/src/main/github/agent-guard.ts`). Do
  not weaken those guards to make something work; say what is blocked instead.
- Shell scripts, `Dockerfile`, `*.service` and `Caddyfile` keep LF line endings (`.gitattributes`):
  they run on Linux servers.
- When a check is renamed in `ci.yml`, update `.github/rulesets/main-protection.json` too.

## Branches and integration

Mandatory for every development session. Branch names are case-sensitive. Commands, the readiness file and
the integration steps are in [`docs/development/integration-workflow.md`](docs/development/integration-workflow.md):
read it before you record readiness, integrate or sync after a merge.

| Branch | Use |
|---|---|
| `Edwin` | Edwin's development (GitHub `edwinfighter42-star`). `Edwin's` is another, old branch: leave it. |
| `Philip` | Philip's development (GitHub `SEASTICK`). |
| `integration/dev` | Where the two are combined and verified. Only integration work happens here. |
| `main` | Verified and release-ready. Changes arrive by pull request, never by a direct or force push. |

- Work on your developer's branch, or a task worktree on `claude/<slug>` (Codex: `chatgpt/<slug>`) based on
  it and merged back into it. Unsure who you work for: ask. A person other than Edwin and Philip:
  `claude/<slug>` from `main`, one pull request to `main`.
- Never force-push any branch.
- Change the other developer's branch only with their permission. Combine the two only in `integration/dev`,
  never by merging one personal branch into the other.
- **Start of session**, before editing: identify developer and branch; check repository and directory;
  `git fetch origin`; look at uncommitted and existing work, at what `main` and the other developer changed,
  and at likely conflicts; read both readiness files for open checkpoints (only with `git show origin/<owner>:…`
  after the fetch: copies in a working tree or in `main` are old); say LOCAL, CLOUD or HYBRID and
  how many agents (one unless the parts touch separate files). Keep every local change.
- **While working:** agents own separate files; existing behaviour stays; test, review and try the change;
  commit what is verified and push it to the developer's branch when they allow it.
- **Readiness** is recorded per developer for one exact commit, in their own file on their own branch. Record
  `ready` only when the checks passed on that commit and the developer says it is ready. New commits or
  silence say nothing about the other developer.
- **Integration** needs both developers `ready`. Then, and only then, use the Integration & Release Agent
  (`.claude/agents/integration-release.md`). Its pull request to `main` is merged with a merge commit (no
  squash or rebase), with green checks and a developer's explicit approval. Releases and Commercial deploys
  need their own approval.
- **Critical hotfix**, the only way Edwin's or Philip's new work skips integration: a security hole, data
  loss, or something that stops users of a released or deployed app. Branch `hotfix/<slug>` from
  `origin/main`, the smallest fix with a test, a pull request titled `Hotfix: …`, an independent review,
  green checks, then Edwin's or Philip's explicit yes to that pull request as a hotfix, and a merge commit.
  Its limits are in the doc's "Critical hotfix".
- **End of session**, report: developer; branch; completed work; commit SHA; test results; blockers; your
  readiness; the other developer's known readiness; `integration/dev` status; `main` status; the exact next
  action. A `ready` record of the current round that is not yet in `main` is an open checkpoint: name it.

## How work is done here

- Keep changes small: about 400 changed lines per commit series or pull request. For anything bigger, write a
  short plan first and split it into parts that each pass CI on their own. The `integration/dev` pull request
  is exempt: it carries what both developers already built.
- Commit messages and pull request titles are in Swedish, as `Område: vad som ändrats` (for example
  `Webben: inget Docker-steg när molnet är avstängt`). The body says why. Code, comments and UI text are
  in English.
- Newer plans and logs in `docs/` are in Swedish. Keep a document in the language it is written in.
- In plans and logs, mark what is a decision and what is a proposal. Keep what was verified apart from
  what someone reported: "tested" means a run you can link to.
- A new behaviour gets a test next to the code (`*.test.ts` or `*.test.mjs`). Tests use
  `packages/provider-fake`, never a real Claude Code or Codex.
- If you could not run the checks (wrong Node version, no network, Windows-only path), say so plainly.
  Do not report work as done on CI alone without saying that.
