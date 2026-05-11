# Sandcastle automation

## Context

- `.sandcastle/` contains a custom PR-review automation using the Docker sandbox provider.
- See `tasks/sandcastle-automation/sandcastle-flow.md` for a compact Mermaid flow diagram of the current review pipeline.
- The generated Docker image is named `sandcastle:kathmandu`.
- On macOS, the host user's primary group is commonly GID `20` (`staff`).
- In the base image `node:22-bookworm`, GID `20` already exists as `dialout`, so a plain `groupmod -g 20 node` fails during image build.

## Implementation

- `.sandcastle/Dockerfile` now checks whether `AGENT_GID` already exists before calling `groupmod`.
- If the requested GID exists, the Dockerfile reuses it as the `agent` user's primary group.
- If the requested GID does not exist, the Dockerfile keeps the default Sandcastle behavior and changes the `node` group to `AGENT_GID`.
- `.sandcastle/pr-review.mts` adds a branch review pipeline that does not require GitHub issues.
- `pnpm sandcastle:review --base origin/staging` runs up to twelve automated cycles against the current branch by default, continuing until the final re-review gate is clean or a blocking condition is reached:
  - four parallel reviewer profiles (`security`, `correctness`, `tests`, `architecture`) emit structured findings with Codex `model_reasoning_effort="xhigh"` from isolated sidecar sandbox branches
  - the host aggregator deduplicates reviewer findings by fingerprint and records profile provenance before verification
  - independent verifier classifies the aggregated findings with Codex `model_reasoning_effort="high"`
  - fixer applies only verified `valid` findings with Codex `model_reasoning_effort="high"`
  - three parallel re-review profiles (`resolution`, `regression`, `edge-cases`) check whether valid findings were fixed and whether new issues were introduced with Codex `model_reasoning_effort="xhigh"` from isolated sidecar sandbox branches
  - the final host gate aggregates all re-review findings; any remaining finding is carried into the next automated pass so unresolved issues cannot disappear just because a later reviewer pass omits them
- `.sandcastle/pr-review-brief.md` is the default review brief; pass `--brief path/to/brief.md` only when a run needs custom instructions.
- Run records are written under `.context/review-runs/<run-id>/`, which is ignored by the root `.gitignore`.
- The Docker image installs pinned Codex CLI `0.130.0`, `ripgrep`, and `pnpm` through Corepack so sandbox hooks and agents use the repo's expected command-line tools. Update the Codex pin only with matching CLI flag and parser verification.
- `.sandcastle/pr-review.mts` pre-creates the temporary review branch before calling Sandcastle because Sandcastle 0.5.10 detects missing branches by matching English Git stderr; localized Git output such as Italian `riferimento non valido` bypasses that fallback.
- Codex remains the only review agent. Default strict runs use `gpt-5.5`; each pipeline phase sets its own Codex reasoning effort explicitly.
- Fast-inference mode is enabled with `pnpm sandcastle:review --fast`; this keeps the default model at `gpt-5.5` and passes Codex CLI `-c service_tier="fast"`. Use `--model` with `--fast` only when choosing another model that supports Codex fast service tiers.
- Profiled reviewer and re-reviewer calls run in parallel on isolated sidecar branches under `sandcastle/pr-review-sidecar/<run-id>/...`. This follows the Sandcastle parallel-planner pattern: each parallel agent gets its own worktree/sandbox/branch, and the host aggregates JSON outputs instead of sharing one container.
- Sidecar cleanup removes any registered sidecar worktree before deleting its branch, so interrupted or completed sidecar runs do not leave branches stuck as "used by worktree".
- When the fixer creates commits, the pipeline preserves the temporary `sandcastle/pr-review/<run-id>` branch, pushes it to `origin`, and creates a GitHub PR back into the branch where the command started. Pass `--no-pr` for a local-only run.
- `pnpm sandcastle:cleanup` removes interrupted-run artifacts for the current workspace: Sandcastle Docker containers that bind-mount the workspace, `.sandcastle/worktrees/*`, stale Git worktree metadata, and Sandcastle branches associated with this workspace when no worktree still uses them. It intentionally skips branches checked out by other workspaces; pass `--all-local` only when cleaning all local Sandcastle workspaces together. `--dry-run` reports the planned cleanup, and `--prune-ledgers` also removes `.context/review-runs/`.
- Sandbox startup intentionally blanks `.sandcastle/.env` keys and runs checked setup commands after sandbox creation: `sandbox-setup-safe-directory` (`git config --global --add safe.directory /home/agent/workspace`) and `sandbox-setup-install` (`pnpm install --frozen-lockfile --ignore-scripts --prefer-offline --store-dir /.pnpm-store`). A nonzero setup command fails before the completion signal and blocks the run as `verification_blocked`.
- Docker sandboxes mount the host parent `.git` directory a second time inside `/home/agent/workspace/.sandcastle/sandbox-git` and overlay a sandbox-only `.git` file pointing at that workspace-local mount. This keeps `git add`/`git commit` writes inside Codex `workspace-write` permissions while still updating the host review branch.
- Sandbox installs mount a shared Linux pnpm store from host `.sandcastle/pnpm-store-linux/` to sandbox `/.pnpm-store` and run with `--prefer-offline --store-dir /.pnpm-store`. This keeps per-worktree `node_modules` isolated while avoiding repeated package downloads across the main sandbox and sidecar sandboxes.
- Docker sandboxes no longer copy host `node_modules` into Linux worktrees. Each sandbox installs dependencies for its own platform, avoiding macOS-native optional packages such as esbuild or rolldown leaking into Linux runs.
- The host-side `.sandcastle/pnpm-store-linux/` cache is ignored so dependency caching does not dirty the repo.
- Codex credentials are injected only when Codex runs: host `CODEX_HOME/auth.json` (or `~/.codex/auth.json`) is sent through stdin into a `0600` temporary file at sandbox `CODEX_HOME/auth.json`, and `OPENAI_API_KEY` is not injected into the sandbox. The runner avoids FIFO-based auth injection because Codex CLI `0.130.0` can start without attaching the bearer auth header when `auth.json` is served through a FIFO.
- The generated Codex wrapper script is newline-separated instead of semicolon-joined so shell setup, auth file creation, Codex execution, status capture, and cleanup remain parseable as POSIX shell.
- Codex runs with phase-specific sandbox modes: read-only for review, verify, and re-review; workspace-write only for the fixer.
- GitHub PR creation runs on the host, preflights `gh`, and passes `GH_TOKEN` loaded from `.sandcastle/.env` when present. It does not auto-push the base branch; the remote base must already contain the local starting commit. Pass `--no-pr` when host GitHub CLI auth is not available.
- The reviewer prompt now explicitly forbids Markdown outside the required tagged JSON response, and the host parser can recover simple Markdown findings if a reviewer still omits `<findings>` tags.
- Reviewer, verifier, fixer, and re-review prompts no longer pre-expand the full branch patch. They include bounded branch context (`git status`, commit list, diff stat, changed file list, and largest file deltas) and instruct the agent to inspect targeted file-level diffs inside the sandbox with commands such as `git diff --find-renames <base>...HEAD -- <path>`.
- `.sandcastle/REVIEW_STANDARDS.md` centralizes prompt-level review policy for reviewers, verifier, fixer, and re-reviewers.
- Reviewer, fixer, and re-review outputs are validated structurally before aggregation. Missing arrays, missing required finding fields, invalid severities/confidence values, incomplete fix summaries, and inconsistent re-review stop reasons block the cycle instead of being treated as clean.
- Verifier output must return exactly one known verdict for every candidate finding; missing, duplicate, unknown, malformed, or invalid verdicts stop the cycle as `verification_blocked`.
- Fixer output must return a valid `fix_summary` whose fixed and skipped fingerprints exactly cover all verifier-valid findings; malformed or incomplete fixer output stops the cycle as `verification_blocked`.
- After each fixer pass, the host compares the pre-fix branch SHA against the review branch. Changed files must be tied to verifier-valid affected files, and sensitive paths such as package metadata, workflow files, credential-like files, and Sandcastle runner files require a verifier-valid finding fingerprint on that exact path.
- The pipeline has no human-intervention state: ambiguous product or policy claims are treated as false positives unless the code evidence is strong enough to fix autonomously.
- Prompt policy keeps automated cycles focused on blocking issues: duplicate root causes, generic test gaps, advisory hardening, and operational preferences are treated as false positives unless they show a concrete failure or exploit path in the changed code.
- Cycle state is persisted in `.context/review-runs/<run-id>/`, but later agents do not receive the entire historical transcript. Within a cycle, verifier/fixer/re-reviewer receive structured JSON findings, verdicts, and fix summaries. Across cycles, only unresolved findings from the previous re-review gate are carried forward into the next review aggregation, preventing remaining issues from disappearing without growing every prompt with all previous review text.
- The runner refuses to start from generated `sandcastle/pr-review/**` or `sandcastle/pr-review-sidecar/**` branches by default, avoiding accidental review-on-review runs. Use `--allow-review-branch` only for intentional debugging of a preserved review branch.
- Review PRs are only created for publishable terminal states (`clean`, `no_findings`, or `no_valid_findings`). Branches with remaining findings, verification blocks, or exhausted cycles stay preserved with a ledger but are not opened as ready review-fix PRs; skipped PR creation is printed in the terminal and recorded in `run.json`.
- Temporary review branches are cleaned up when a run produces no fixer commits; if the fixer commits changes, the branch, commit SHAs, and PR URL or PR error are preserved in `run.json`.

## Ledger

Each cycle records both raw ensemble outputs and aggregated gate outputs:

- `cycle-<n>-review-<profile>.stdout.md`
- `cycle-<n>-review-outputs.json`
- `cycle-<n>-aggregated-findings.json`
- `cycle-<n>-verdicts.json`
- `cycle-<n>-fix-summary.json`
- `cycle-<n>-rereview-<profile>.stdout.md`
- `cycle-<n>-rereview-outputs.json`
- `cycle-<n>-aggregated-rereview.json`
- `run.json`

## Verification

- `npx sandcastle docker build-image --image-name sandcastle:kathmandu --dockerfile .sandcastle/Dockerfile`
- `docker run --rm --entrypoint id sandcastle:kathmandu`
  - Result: `uid=501(agent) gid=20(dialout) groups=20(dialout)`
- `pnpm sandcastle:review --help`
- `pnpm vitest run --project node .sandcastle/pr-review-core.test.ts`
  - Covers the generated Codex shell command with `sh -n` so regressions like `&;` fail before a sandbox run.
  - Covers prompt guardrails so review phases do not accidentally pre-expand the full branch patch.
- `pnpm exec tsc --noEmit --module nodenext --target es2022 --moduleResolution nodenext --esModuleInterop .sandcastle/pr-review.mts .sandcastle/pr-review-core.mts`
- `docker run --rm -v "$PWD":/home/agent/workspace -w /home/agent/workspace --user "$(id -u):$(id -g)" --entrypoint sh sandcastle:kathmandu -lc 'pnpm --version && codex --version'`
  - Result: `pnpm 10.33.0`, `codex-cli 0.130.0`
