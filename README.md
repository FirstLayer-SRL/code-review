# Sandcastle Review

Reusable CLI for the Sandcastle/Codex PR review workflow prototyped in the
`conakry` workspace.

## Commands

```bash
pnpm install
pnpm build
pnpm test
pnpm dev -- init
pnpm dev -- doctor
pnpm dev -- build-image --dry-run
pnpm dev -- run --base origin/main --no-pr
```

Published package setup:

```bash
pnpm add -D @ppucc/sandcastle-review
pnpm exec sandcastle-review init
pnpm review:build
pnpm review --base origin/main
```

The same flow works with npm or bun:

```bash
npm install -D @ppucc/sandcastle-review
npm exec -- sandcastle-review init
npm run review:build
npm run review -- --base origin/main
```

```bash
bun add -d @ppucc/sandcastle-review
bunx sandcastle-review init
bun run review:build
bun run review --base origin/main
```

`sandcastle-review init` detects the package manager from the lockfile, writes
clean package scripts, then offers an interactive wizard. If you choose to build
the image, it can also launch the first review and ask for the base branch/ref.
Use `--no-wizard` for CI or fully non-interactive setup.

Cleanup stays available through the generated script:

```bash
pnpm review:clean --prune-ledgers
```

## Configuration

`sandcastle-review init` writes `sandcastle.config.mjs`. Without a config file,
`run` keeps the default review settings, including `origin/main`,
`sandcastle:kathmandu`, the pnpm install command, Codex model defaults, prompt
paths under `.sandcastle`, and PR creation enabled.

Project config can override:

```js
export default {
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
