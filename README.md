# Review

Code review, but with a bigger engine.

`@ppucc/review` is a tiny CLI that turns an AI code review workflow into a
repeatable developer command. It builds an isolated Docker runner, reviews your
branch against a base ref, lets the fixer work through validated findings, and
can open a PR with a clean title and body when the loop is done.

It is built for teams that like sharp tools: one command to install, one command
to initialize, one command to run the review. If your taste leans toward
OpenClaw/HermesAgent-style workflows where the CLI does the heavy lifting and
stays out of your way, this should feel immediately familiar.

## Why It Exists

Most review automation is either too shallow to trust or too custom to reuse.
Review takes the useful middle path:

- It runs in a disposable Docker workspace, not on your laptop's live checkout.
- It supports both Codex and Claude Code as review runners.
- It keeps prompts, Dockerfile, and review defaults inside the npm package.
- It writes only the small project config and package scripts you actually need.
- It tracks review cycles, fixes, rereviews, verification, and PR copy as one
  coherent run.

The point is not "AI said some stuff". The point is a review loop you can run
again tomorrow and expect it to behave like a tool.

## Quick Start

Install it in the repo you want to review:

```bash
pnpm add -D @ppucc/review
```

Initialize the project:

```bash
pnpm exec review init
```

Build the review runner:

```bash
pnpm review:build
```

Run the review:

```bash
pnpm review --base origin/main
```

That is the happy path. No prompt folder copied into your repo. No mystery
scripts to babysit. No ceremony.

## What `init` Adds

`review init` detects your package manager, asks for the default runner, and
writes the local pieces that make the workflow easy to reuse:

```json
{
  "review": "review run",
  "review:build": "review build-image",
  "review:clean": "review cleanup"
}
```

It also creates `review.config.mjs` and updates local ignore rules for review
artifacts. The reusable runtime pieces stay in `node_modules/@ppucc/review`,
where they belong.

Prefer non-interactive setup?

```bash
pnpm exec review init --no-wizard --base origin/main --runner codex
```

## npm And Bun

Same idea, different package manager:

```bash
npm install -D @ppucc/review
npm exec -- review init
npm run review:build
npm run review -- --base origin/main
```

```bash
bun add -d @ppucc/review
bunx review init
bun run review:build
bun run review --base origin/main
```

## Runner Choice

Use Codex:

```bash
pnpm exec review init --runner codex
pnpm review --base origin/main
```

Use Claude Code:

```bash
pnpm exec review init --runner claude-code
pnpm review --base origin/main
```

Override it for one run:

```bash
pnpm review --base origin/main --runner claude-code
```

Need a faster Codex pass?

```bash
pnpm review --base origin/main --fast
```

## The Review Loop

When you run `review`, the CLI:

1. Creates a run id and local run ledger under `.context/review-runs`.
2. Starts an isolated Docker sandbox.
3. Reviews the diff against your base ref.
4. Validates findings before treating them as real work.
5. Lets the fixer commit changes in a side branch when fixes are needed.
6. Rereviews and verifies the result for multiple cycles.
7. Pushes `review/run/<run-id>` and creates a GitHub PR when publication is
   appropriate.

If there are no valid findings, no new findings, or the configured cycle budget
is exhausted, the run exits cleanly with the ledger intact. If a PR is created,
the title and body come from the run history and git history, not from vibes.

## Configuration

`review init` writes a small `review.config.mjs`. You can keep it boring:

```js
export default {
  baseRef: "origin/main",
  runner: "codex",
};
```

Or tune the workflow:

```js
export default {
  baseRef: "origin/main",
  runner: "codex", // or "claude-code"
  imageName: "review:runner",
  packageManager: "pnpm",
  installCommand:
    "pnpm install --frozen-lockfile --ignore-scripts --prefer-offline --store-dir /.pnpm-store",
  model: "gpt-5.5",
  fastModel: "gpt-5.5",
  claudeModel: "claude-opus-4-6",
  fastServiceTier: "fast",
  codexCliVersion: "0.130.0",
  claudeCodeVersion: "latest",
  maxCycles: 12,
};
```

By default, prompt files and the Dockerfile resolve from the installed npm
package. Override them only when your team really wants to fork the behavior.

## Useful Commands

```bash
pnpm review --base origin/main
pnpm review --base origin/staging --cycles 4
pnpm review --base origin/main --brief docs/review-brief.md
pnpm review:build --dry-run
pnpm exec review doctor
pnpm review:clean --prune-ledgers
```

## What Ships To npm

The npm package intentionally includes the CLI build, templates, README, and MIT
license:

```json
{
  "files": ["dist", "templates", "README.md", "LICENSE"]
}
```

That means a consumer project gets everything needed to run the CLI, including
the packaged prompts and Dockerfile, without copying runtime folders into the
project.

## Requirements

- Node.js 22 or newer.
- Docker.
- Git.
- A working Codex or Claude Code auth setup, depending on the selected runner.
- GitHub CLI authentication if you want automatic PR creation.

Run the built-in doctor when something feels off:

```bash
pnpm exec review doctor
```

## Development

```bash
pnpm install
pnpm build
pnpm test
pnpm dev -- init
pnpm dev -- doctor
pnpm dev -- build-image --dry-run
pnpm dev -- run --base origin/main
```

## License

MIT.
