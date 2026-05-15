# Review Automation

This document describes how `@ppucc/review` runs the review pipeline behind the
CLI. It is meant as public implementation documentation: enough detail to help
contributors understand the design without exposing local run logs or internal
workspace history.

## Architecture

`@ppucc/review` packages the CLI, prompts, review standards, and Dockerfile.
Consumer repositories only need the generated package scripts, a small
`review.config.mjs`, and local ignore rules for runtime artifacts.

The default runner image is named `review:runner`. It is built from the packaged
Dockerfile and includes:

- Node.js with pnpm through Corepack.
- `ripgrep` for fast source inspection.
- Codex CLI and Claude Code support.
- A non-root `agent` user matched to the host UID/GID when possible.

The packaged Dockerfile handles common macOS/Linux group-id collisions. If the
requested host GID already exists in the base image, the image reuses that group
for the `agent` user instead of failing the build.

## Pipeline

`review run` reviews the current branch against a base git ref such as
`origin/main`. It works from git diffs directly and does not require GitHub
issues or hosted pull request state to start.

By default, a run can perform multiple cycles:

1. Reviewer profiles inspect the branch in parallel.
2. The host aggregates and deduplicates structured findings.
3. A verifier classifies which findings are valid.
4. A fixer applies only verified findings.
5. Re-review profiles check resolution, regressions, and edge cases.
6. The host carries unresolved findings into the next cycle.

The default reviewer profiles are `security`, `correctness`, `tests`, and
`architecture`. The default re-review profiles are `resolution`, `regression`,
and `edge-cases`.

## Sandboxing

Review phases run in Docker sandboxes so the CLI can inspect and modify code
without relying on the host checkout directly. Review, verification, re-review,
and PR-description phases run read-only. The fixer phase runs with write access
to the sandbox workspace so it can commit targeted fixes.

The runner intentionally blocks common API-token environment variables inside
the sandbox. Codex auth is passed through a temporary sandbox auth file when
Codex is selected. Claude Code uses the host Claude configuration mounted into
the sandbox when Claude Code is selected.

For pnpm projects, the default install command uses a Linux package store under
`.context/review/pnpm-store-linux/`. Each sandbox keeps its own virtual store
while sharing downloaded package content across runs.

## Prompts And Validation

Prompt templates live in `templates/` and are loaded from the installed npm
package by default. `templates/REVIEW_STANDARDS.md` centralizes the review policy
used by reviewer, verifier, fixer, and re-review phases.

The CLI validates structured outputs before using them:

- Reviewer output must contain well-formed findings.
- Verifier output must return one known verdict for every candidate finding.
- Fixer output must account for every verified finding.
- Re-review output must use known stop reasons and valid finding shapes.

Malformed or incomplete output blocks the cycle instead of being treated as a
clean review.

## Branches And PRs

When the fixer creates commits and the run exits through a publishable stop
reason, the CLI preserves a `review/run/<run-id>` branch, pushes it to `origin`,
and opens a GitHub PR back to the configured base branch.

The PR title and body are generated from the run ledger and git history by a
final read-only phase. The host process creates the PR; the review agent is not
allowed to merge or mutate it.

Temporary sidecar branches use `review/sidecar/<run-id>/...` and are cleaned up
after their isolated worktree is removed. The CLI refuses to start from generated
review branches by default to avoid accidental review-on-review runs.

## Runtime Artifacts

Local runtime data is intentionally kept out of git:

- `.context/review-runs/<run-id>/` stores run ledgers.
- `.context/review/pnpm-store-linux/` stores the shared Linux pnpm cache.
- `.sandcastle/` stores runtime worktrees, logs, and local environment files.

`review cleanup` removes interrupted-run containers, runtime worktrees, stale
git worktree metadata, and review branches associated with the current
workspace. Use `--dry-run` to inspect the cleanup plan and `--prune-ledgers` to
remove local run ledgers.

## Verification

Useful checks while developing the CLI:

```bash
pnpm test
pnpm run typecheck
pnpm dev -- build-image --dry-run
pnpm dev -- doctor
```

For a full local smoke test, build the Docker image and run a review against a
test branch:

```bash
pnpm review:build
pnpm review --base origin/main
```
