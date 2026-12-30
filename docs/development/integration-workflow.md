# Development and integration workflow

Procedures for the rules in [`AGENTS.md`](../../AGENTS.md), "Branches and integration". Where the two differ,
`AGENTS.md` wins. Adopted 30 December 2026.

## Start of session

In the commands, replace `$ME` with your developer's branch and `$OTHER` with the other one (`Edwin` or
`Philip`); a variable does not survive between an agent's commands.

```bash
git fetch origin --prune
git status
git worktree list
git log --oneline "$ME..origin/$ME"                  # pushed by another session or machine
git log --oneline "$ME..origin/main"                 # new in main
git log --oneline "origin/main..origin/$OTHER"       # the other developer's work, not yet in main
git merge-tree --write-tree "$ME" "origin/$OTHER"    # dry run: exit 1 with a file list means conflicts
git show "origin/Edwin:docs/development/readiness/Edwin.json"     # missing file: nothing recorded yet
git show "origin/Philip:docs/development/readiness/Philip.json"
```

Then, with a clean working tree:

- Behind `origin/$ME`: `git merge --ff-only "origin/$ME"`.
- Behind `origin/main`: `git merge --ff-only origin/main`, or `git merge origin/main` if you have your own
  commits. On a conflict, `git merge --abort`, show the files and ask. Leave pushed commits un-rebased.

A branch can be checked out in one worktree only: if `$ME` is checked out elsewhere, work there, or in a task
worktree based on it. If `$ME` does not exist, create it from `origin/main`.

Never create a branch under `philip/` or `edwin/`: macOS and Windows ignore case in file names, so it collides
with `Philip` or `Edwin` and `git fetch` can fail. One such branch exists, `philip/uptime-schema`. If a fetch
says it cannot update `origin/Philip`, that is why, and `origin/Philip` may be old. Meanwhile run
`git fetch origin Philip` (it still exits 1) and read from `FETCH_HEAD` instead of `origin/Philip`.
It ends when the branch is deleted, which needs Philip's permission, followed by `git fetch origin --prune` in
each clone. Checked 30 December 2026: `philip-uptime-schema` points at the same commit (`abe5f74a`), and pull
request 340 merged that commit's content.

## Readiness

One JSON file per developer, **edited only by that developer's sessions, on that developer's branch**, so the
two never conflict: `docs/development/readiness/Edwin.json` and `.../Philip.json`.

```json
{
  "developer": "Edwin",
  "state": "ready",
  "sha": "0000000000000000000000000000000000000000",
  "round": "1111111111111111111111111111111111111111",
  "updated": "2026-12-30",
  "checks": "npm run check passed (Node 24, macOS)",
  "notes": "Known limitations, or what blocks"
}
```

Declared states, written in the file:

| `state` | Means | `sha` |
|---|---|---|
| `developing` | Nothing is approved for integration | `null` |
| `testing` | A commit is being verified | that commit |
| `blocked` | Cannot continue; `notes` says why | `null` or the last commit |
| `ready` | This exact commit is verified and the developer approves integrating it | full 40 characters |

Derived states, never written, read from git and GitHub:

| State | True when |
|---|---|
| Integrating | the `ready` sha is in `origin/integration/dev` and not in `origin/main` |
| Ready for main | Integrating, and the pull request has all required checks green and its approval |
| Integrated | `git merge-base --is-ancestor <sha> origin/main` succeeds |

`round` says which integration round the record belongs to: the newest integration merge in `main` when it was
written, or `null` if there is none yet.

```bash
git log origin/main --merges -1 --format=%H --grep='from [^ ]*/integration/dev$'
```

A record counts only while its `round` equals that command's output. After an integration every earlier record
is spent, and both developers record again.

To record `ready`: the work is committed; the checks passed on that commit with a clean tree (passed means no
failure that `main` does not also have, listed in `checks`, or green CI for that sha); the developer said it is
ready. Then commit the file alone (`Beredskap: Edwin redo för integration vid <short sha>`) and push.
The record commit comes after the approved one and is not itself integrated.

A `ready` record stays while the developer goes on with other work: integration takes the recorded sha, not the
branch tip. Change it only to withdraw the approval (`developing` or `blocked`) or to approve a newer commit.
A `ready` record of the current round whose sha is not in `origin/main` is the persistent checkpoint every new
session looks for.

A developer with nothing new to ship still says so, with a `ready` record of the current round whose sha is
already in `main`; integration waits for both. A session that can only push `claude/*` branches (some cloud
sessions) cannot record: it reports the record as pending.

## Integration

Run by the [Integration & Release Agent](../../.claude/agents/integration-release.md), in its own worktree.

1. `git fetch origin --prune`. Read both records from the branch tips. Both must be `ready` with the current
   `round`, and each sha must
   pass `git merge-base --is-ancestor <sha> origin/<Developer>`. Otherwise report who is missing and stop.
2. Put `integration/dev` on the latest `main`:
   - it does not exist: `git worktree add -b integration/dev <path> origin/main`
   - it exists: check it out, `git merge --ff-only origin/integration/dev`, then `git merge origin/main`.
   - it holds commits from an abandoned or withdrawn attempt: close its pull request and, with both developers'
     explicit approval, delete `integration/dev` and create it again from `main`. Do not revert a merge to take
     a developer's work out: a later merge of the same commits would silently leave them out.
3. `git merge --no-ff <Edwin sha>`, then `git merge --no-ff <Philip sha>`.
4. Resolve conflicts here, keeping both behaviours. Where the two chose incompatible designs, ask the
   developers.
5. Migrations: `git diff --name-only origin/main...<sha> -- supabase/migrations` for each. Check for the same
   table, function or policy changed twice, timestamps older than a migration already applied, and that every
   file is declared in `supabase/migration-environments.json`. Applying one needs Philip's approval.
6. Nothing lost: for each developer, `git diff <sha> HEAD -- <files they changed>` and account for every
   removed line.
7. `npm ci`, `npm run check`, `npm run smoke`, `npm run build:web -w @0rqestra/web`. Commit, push
   `integration/dev` (a normal push).
8. Open the pull request `integration/dev` → `main` with the report below. CI runs `Check` and `Build` on
   Windows and macOS. Get an independent review.
9. Just before merging, fetch and read both records again: each must still be `ready` with the sha you
   integrated. `git merge-base --is-ancestor origin/main origin/integration/dev` must succeed; if it does not,
   merge `main` into `integration/dev` and verify again.
10. Merge only with green checks and a developer's explicit approval, as **Create a merge commit** with the
    default title. Squash or rebase would break the ancestry that "Integrated", `round` and the branch sync rely
    on.

If a step fails, fix it on `integration/dev` or stop there. The personal branches stay as they are.

A merge to `main` can deploy Dev and staging by itself (see the `push` triggers in `.github/workflows/`), so
say which ones will run before asking for approval. Say also whether the repository variables
`WEB_PRODUCTION_ON_PUSH` or `WORKER_DEPLOY_ON_PUSH` are `true`.

**Dev Cloud tests.** The `e2e-dev` environment accepts `main` only, so the two-user test
([`docs/e2e-two-user-plan.md`](../e2e-two-user-plan.md)) runs after the merge. Before it, `sql-tests` and the
Live server tests run on the pull request; anything that needs the real Dev project is tried by hand, and the
report says which of these happened.

### Integration report

- Edwin: approved sha and what it changes. Philip: the same.
- Conflicts and how they were resolved; design and migration findings.
- Checks run, where, with results and links; what was not tested.
- Known limitations; deploys the merge will start; release notes (what a user notices).

## Critical hotfix

For a fix that cannot wait for both developers: a security hole, data loss or corruption, or something that
stops users of a released or deployed app. A feature, an ordinary bug or "the other developer is not ready" does
not qualify.

1. `git fetch origin`, then branch `hotfix/<slug>` from `origin/main` in its own worktree (a cloud session that
   can only push `claude/*`: `claude/hotfix-<slug>`). Not from a personal branch, so no unapproved work follows.
2. The smallest fix, with a test. `npm run check`.
3. Pull request to `main` titled `Hotfix: …`, saying what is broken, why it cannot wait, how it was tested, what
   was not, and which deploys the merge starts. Get an independent review.
4. When the review is done and the four checks are green, ask Edwin or Philip: "This is a hotfix because …;
   merge it?" Only a yes to that question counts, not auto-merge or a standing "merge when green". Write who
   approved and where in the pull request, then merge with a merge commit. Ask the other one to look if they can
   be reached; do not wait for them. Tell them either way.

A hotfix carries no migration, workflow or ruleset change and loosens no agent guard, unless that is itself the
fault; then it needs Philip's approval too.

It does not allow bypassing the ruleset, releasing, deploying to Commercial or applying a migration: each still
needs its own approval. Afterwards both developers merge `main` at their next session start, and an open
`integration/dev` merges `main` and is verified again (step 9 requires it). Readiness records stay valid: `round`
counts integration merges only.

## Automation: next step (proposed, not built)

One system, so that two never disagree:

- `tools/integration/status.mjs` reads the two readiness files and git, and holds every rule that a machine can
  check. It writes nothing. Agents and people run it instead of the commands above.
- `.github/workflows/integration-check.yml` only calls that script. It reports on every pull request to `main`
  and passes at once for one that does not come from `integration/dev`, so that it can later become a required
  check without stranding other pull requests. It therefore validates integration pull requests only; it does
  not stop another branch from going to `main`. Making it required is the owner's decision.

Readiness stays in the two files: no labels, commit statuses or second record.

## After the merge

Sync the branch of the developer you work for, with a clean tree:
`git fetch origin`, then `git merge --ff-only origin/main`, and if that refuses (your readiness commit alone is
enough), `git merge origin/main`. Run `npm run check`, then push. The other developer's next session does the same at
start; do it for them only with their permission.

## What enforces this

Enforced by GitHub today (ruleset on `main`, [`docs/repo-protection.md`](../repo-protection.md)): pull request
required, four checks green, no force push, no deletion. It requires no approvals and allows squash and rebase.

Claude Code sessions are told the branch and these duties at start by `.claude/hooks/session-start.mjs`; Codex
reads `AGENTS.md`. Followed by people and agents only: branch ownership, readiness, the merge method, the
approval, the hotfix conditions and the integration steps. Changing rulesets or environments needs the owner's approval.

## Pull requests opened before this workflow

Pull requests from `claude/*` or `chatgpt/*` to `main` that were open on 30 December 2026 are not covered. Their
owner decides whether to finish them as they are or move them to their personal branch.
