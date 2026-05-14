# Sandcastle Review

Reusable CLI for the Sandcastle/Codex PR review workflow prototyped in the
`conakry` workspace.

## Develop This CLI

```bash
pnpm install
pnpm build
pnpm test
pnpm dev -- init
pnpm dev -- doctor
pnpm dev -- build-image --dry-run
pnpm dev -- run --base origin/main
```

## Run In A New Project

Install the package once in the project that should use Sandcastle review:

```bash
pnpm add -D @ppucc/sandcastle-review
```

Initialize the project. This writes clean package scripts, a small
`sandcastle.config.mjs`, and local artifact ignore rules; prompts and Dockerfile
stay inside the installed npm package. The wizard stores a default runner so
plain `pnpm review` uses the team's configured choice:

```bash
pnpm exec sandcastle-review init
```

Build the local review image:

```bash
pnpm review:build
```

Run a review against the base branch:

```bash
pnpm review --base origin/main
```

Cleanup stays available through the generated script:

```bash
pnpm review:clean --prune-ledgers
```

The same setup works with npm:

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

After `init`, each package manager can use the same generated scripts:

```json
{
  "review": "sandcastle-review run",
  "review:build": "sandcastle-review build-image",
  "review:clean": "sandcastle-review cleanup"
}
```

`sandcastle-review init` detects the package manager from the lockfile, writes
the review configuration, then offers an interactive wizard for the default
runner (`codex` or `claude-code`). It does not copy runtime files into the
project. If you choose to build the image, it can also launch the first review
and ask for the base branch/ref. Use `--no-wizard` for CI or fully
non-interactive setup:

```bash
pnpm exec sandcastle-review init --no-wizard --base origin/main
```

## Configuration

`sandcastle-review init` writes `sandcastle.config.mjs`. Without a config file,
`run` keeps the default review settings, including `origin/main`,
`sandcastle:review`, the pnpm install command, `codex` as the runner, model
defaults for Codex and Claude Code, prompt and Dockerfile paths inside
`node_modules/@ppucc/sandcastle-review`.

Project config can override:

```js
export default {
  runner: "codex", // or "claude-code"
  imageName: "sandcastle:review",
  packageManager: "pnpm",
  installCommand:
    "pnpm install --frozen-lockfile --ignore-scripts --prefer-offline --store-dir /.pnpm-store",
  model: "gpt-5.5",
  fastModel: "gpt-5.5",
  claudeModel: "claude-opus-4-6",
  fastServiceTier: "fast",
  // Optional overrides. By default these come from the installed npm package.
  promptDir: "review/prompts",
  dockerfilePath: "review/Dockerfile",
  dockerBuildContext: "review",
  codexCliVersion: "0.130.0",
  claudeCodeVersion: "latest",
};
```
