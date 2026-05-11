# Sandcastle Review

Reusable CLI for the Sandcastle/Codex PR review workflow prototyped in the Plus39
`conakry` workspace.

## Current Status

This repository currently contains a mechanical extraction of the working
prototype. The first goal is behavioral parity with the local `.sandcastle`
workflow in `conakry`; generalization should happen after the copied runner and
tests are green here.

## Commands

```bash
pnpm install
pnpm build
pnpm test
pnpm dev -- init --base origin/main
pnpm dev -- run --base origin/main --no-pr
```

Planned published usage:

```bash
npx @plus39/sandcastle-review init
pnpm sandcastle:review --base origin/main
```

## Extraction Plan

1. Keep `src/run.mts`, `src/core.mts`, and `src/cleanup.mts` behavior-compatible
   with the prototype.
2. Move repo-specific constants behind `sandcastle.config.ts`.
3. Make `init` idempotent and conservative.
4. Use `conakry` as the first real consumer before removing its local runner.
