#!/usr/bin/env node

const usage = [
  "Usage:",
  "  sandcastle-review init [--base origin/main] [--force]",
  "  sandcastle-review run [review options...]",
  "  sandcastle-review cleanup [cleanup options...]",
  "",
  "Development:",
  "  pnpm dev -- init",
  "  pnpm dev -- run --base origin/main --no-pr",
].join("\n");

const [command, ...rest] = process.argv.slice(2);

if (!command || command === "--help" || command === "-h") {
  console.log(usage);
  process.exit(0);
}

process.argv = [process.argv[0] ?? "node", process.argv[1] ?? "sandcastle-review", ...rest];

switch (command) {
  case "init":
    await import("./init.mjs");
    break;
  case "run":
  case "review":
    await import("./run.mjs");
    break;
  case "cleanup":
    await import("./cleanup.mjs");
    break;
  default:
    console.error(`Unknown command: ${command}`);
    console.error(usage);
    process.exit(1);
}
