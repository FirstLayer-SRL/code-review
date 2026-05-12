# Sandcastle Review

Reusable CLI for the Sandcastle/Codex PR review workflow prototyped in the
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
pnpm dev -- doctor
pnpm dev -- build-image --dry-run
pnpm dev -- run --base origin/main --no-pr
```

Before the package is published to npm, install or run it from GitHub:

```bash
npx github:FirstLayer-SRL/code-review init --base origin/main --package-spec github:FirstLayer-SRL/code-review
```

Planned published usage:

```bash
npx @ppucc/sandcastle-review init
sandcastle-review doctor
sandcastle-review build-image
pnpm sandcastle:review --base origin/main
```

## Configuration

`sandcastle-review init` writes `sandcastle.config.mjs`. Without a config file,
`run` keeps the prototype-compatible defaults from `conakry`, including
`origin/staging`, `sandcastle:kathmandu`, the pnpm install command, Codex model
defaults, prompt paths under `.sandcastle`, and PR creation enabled.

Project config can override:

```js
export default {
  baseRef: "origin/main",
  imageName: "sandcastle:review",
  packageManager: "pnpm",
  installCommand:
    "pnpm install --frozen-lockfile --ignore-scripts --prefer-offline --store-dir /.pnpm-store",
  createPr: true,
  model: "gpt-5.5",
  fastModel: "gpt-5.5",
  fastServiceTier: "fast",
  promptDir: ".sandcastle",
  dockerfilePath: ".sandcastle/Dockerfile",
  dockerBuildContext: ".sandcastle",
  codexCliVersion: "0.130.0",
};
```

## Extraction Plan

1. Keep `src/run.mts`, `src/core.mts`, and `src/cleanup.mts` behavior-compatible
   with the prototype.
2. Move repo-specific constants behind project config.
3. Make `init` idempotent and conservative.
4. Use `conakry` as the first real consumer before removing its local runner.
