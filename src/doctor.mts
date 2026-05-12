import { execFile as execFileWithCallback } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";

import { loadReviewConfig } from "./config.mjs";
import { buildDoctorChecks, getRequiredReviewFiles, type DoctorStatus } from "./doctor-core.mjs";

const execFile = promisify(execFileWithCallback);

const usage = [
  "Usage:",
  "  sandcastle-review doctor [--config sandcastle.config.mjs]",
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

const commandSucceeds = async (command: string, commandArgs: string[]) => {
  try {
    await execFile(command, commandArgs);
    return true;
  } catch {
    return false;
  }
};

const { config, configPath } = await loadReviewConfig({
  configPath: flags.get("--config"),
});
const existingPaths = new Set(
  getRequiredReviewFiles(config).filter((filePath) => existsSync(path.resolve(filePath))),
);
const git = await commandSucceeds("git", ["rev-parse", "--show-toplevel"]);
const docker = await commandSucceeds("docker", ["--version"]);
const dockerImage = docker
  ? await commandSucceeds("docker", ["image", "inspect", config.imageName])
  : false;
const gh = config.createPr ? await commandSucceeds("gh", ["auth", "status", "--hostname", "github.com"]) : false;
const codexHome = process.env.CODEX_HOME ? path.resolve(process.env.CODEX_HOME) : path.join(homedir(), ".codex");
const codexAuth = existsSync(path.join(codexHome, "auth.json"));
const checks = buildDoctorChecks({
  config,
  existingPaths,
  probes: {
    git,
    docker,
    dockerImage,
    gh,
    codexAuth,
  },
});
const labels: Record<DoctorStatus, string> = {
  ok: "ok",
  warn: "warn",
  fail: "fail",
};

console.log(`Config: ${configPath ?? "(defaults)"}`);
console.log(`Base ref: ${config.baseRef}`);
console.log(`Image: ${config.imageName}`);

for (const check of checks) {
  console.log(`[${labels[check.status]}] ${check.name}: ${check.message}`);
}

process.exit(checks.some((check) => check.status === "fail") ? 1 : 0);
