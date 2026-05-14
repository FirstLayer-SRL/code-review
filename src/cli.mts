#!/usr/bin/env node

const usage = [
  "Usage:",
  "  review init [--force] [--package-manager pnpm|npm|bun] [--runner codex|claude-code] [--base origin/main] [--no-wizard]",
  "  review run [review options...]",
  "  review cleanup [cleanup options...]",
  "  review build-image [build options...]",
  "  review doctor [--config review.config.mjs]",
  "",
  "Development:",
  "  pnpm dev -- init",
  "  pnpm dev -- run --base origin/main",
].join("\n");

const rawArgs = process.argv.slice(2);
const normalizedArgs = rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs;
const [command, ...rest] = normalizedArgs;

if (!command || command === "--help" || command === "-h") {
  console.log(usage);
  process.exit(0);
}

process.argv = [process.argv[0] ?? "node", process.argv[1] ?? "review", ...rest];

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
  case "build-image":
    await import("./build-image.mjs");
    break;
  case "doctor":
    await import("./doctor.mjs");
    break;
  default:
    console.error(`Unknown command: ${command}`);
    console.error(usage);
    process.exit(1);
}
