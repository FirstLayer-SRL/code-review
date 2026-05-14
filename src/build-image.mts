import { spawn } from "node:child_process";

import { buildDockerBuildArgs, loadReviewConfig, resolveReviewConfig } from "./config.mjs";
import { shellEscape } from "./core.mjs";

const usage = [
  "Usage:",
  "  sandcastle-review build-image [--config sandcastle.config.mjs] [--image-name name] [--dockerfile path] [--context path] [--codex-cli-version version] [--claude-code-version version] [--dry-run]",
].join("\n");

const args = process.argv.slice(2);
const flags = new Map<string, string>();

for (let index = 0; index < args.length; index++) {
  const arg = args[index];

  if (!arg.startsWith("--")) {
    continue;
  }

  const next = args[index + 1];
  if (!next || next.startsWith("--")) {
    flags.set(arg, "true");
    continue;
  }

  flags.set(arg, next);
  index++;
}

if (flags.has("--help") || flags.has("-h")) {
  console.log(usage);
  process.exit(0);
}

const { config } = await loadReviewConfig({
  configPath: flags.get("--config"),
});
const effectiveConfig = resolveReviewConfig({
  ...config,
  ...(flags.get("--image-name") ? { imageName: flags.get("--image-name") } : {}),
  ...(flags.get("--dockerfile") ? { dockerfilePath: flags.get("--dockerfile") } : {}),
  ...(flags.get("--context") ? { dockerBuildContext: flags.get("--context") } : {}),
  ...(flags.get("--codex-cli-version")
    ? { codexCliVersion: flags.get("--codex-cli-version") }
    : {}),
  ...(flags.get("--claude-code-version")
    ? { claudeCodeVersion: flags.get("--claude-code-version") }
    : {}),
});
const dockerArgs = buildDockerBuildArgs(effectiveConfig);
const printableCommand = ["docker", ...dockerArgs].map(shellEscape).join(" ");

if (flags.has("--dry-run")) {
  console.log(printableCommand);
  process.exit(0);
}

console.log(printableCommand);

const child = spawn("docker", dockerArgs, {
  stdio: "inherit",
});

const exitCode = await new Promise<number>((resolve, reject) => {
  child.on("error", reject);
  child.on("close", (code) => resolve(code ?? 1));
});

process.exit(exitCode);
