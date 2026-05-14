import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import * as path from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

import { DEFAULT_REVIEW_CONFIG, isReviewRunner, type ReviewRunner } from "./config.mjs";
import {
  PACKAGE_MANAGERS,
  detectPackageManager,
  getBuildCommand,
  getGeneratedGitignoreEntries,
  getGeneratedScripts,
  getReviewCommand,
  getSandboxInstallCommand,
  isPackageManager,
  mergeGitignoreEntries,
  type PackageManager,
} from "./init-core.mjs";

const usage = [
  "Usage:",
  "  sandcastle-review init [--force] [--package-manager pnpm|npm|bun] [--runner codex|claude-code] [--base origin/main] [--no-wizard]",
  "",
  "Clean setup:",
  "  pnpm add -D @ppucc/sandcastle-review",
  "  pnpm exec sandcastle-review init",
  "  pnpm review:build",
  "  pnpm review --base origin/main",
].join("\n");

const args = process.argv.slice(2);
const flags = new Map<string, string>();

for (let index = 0; index < args.length; index++) {
  const arg = args[index];

  if (!arg.startsWith("--")) {
    continue;
  }

  const equalsIndex = arg.indexOf("=");
  if (equalsIndex > 2) {
    flags.set(arg.slice(0, equalsIndex), arg.slice(equalsIndex + 1));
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

const force = flags.has("--force");
const cwd = process.cwd();
const defaultBaseRef = flags.get("--base") ?? DEFAULT_REVIEW_CONFIG.baseRef;

const parsePackageManager = (): PackageManager => {
  const packageManager = flags.get("--package-manager");

  if (packageManager === undefined) {
    return detectPackageManager(cwd);
  }

  if (!isPackageManager(packageManager)) {
    console.error(
      `Unsupported package manager: ${packageManager}. Expected one of ${PACKAGE_MANAGERS.join(", ")}.`,
    );
    process.exit(1);
  }

  return packageManager;
};

const parseRunner = (): ReviewRunner => {
  const runner = flags.get("--runner");

  if (runner === undefined) {
    return DEFAULT_REVIEW_CONFIG.runner;
  }

  if (!isReviewRunner(runner)) {
    console.error(`Unsupported runner: ${runner}. Expected one of codex, claude-code.`);
    process.exit(1);
  }

  return runner;
};

const canPrompt = () =>
  !flags.has("--no-wizard") &&
  !process.env.CI &&
  input.isTTY === true &&
  output.isTTY === true;

const askYesNo = async (
  rl: ReturnType<typeof createInterface>,
  question: string,
  defaultValue: boolean,
) => {
  const suffix = defaultValue ? " [Y/n] " : " [y/N] ";
  const answer = (await rl.question(`${question}${suffix}`)).trim().toLowerCase();

  if (!answer) {
    return defaultValue;
  }

  return answer === "y" || answer === "yes";
};

const askText = async (
  rl: ReturnType<typeof createInterface>,
  question: string,
  defaultValue: string,
) => {
  const answer = (await rl.question(`${question} [${defaultValue}] `)).trim();
  return answer || defaultValue;
};

const askPackageManager = async (
  rl: ReturnType<typeof createInterface>,
  detectedPackageManager: PackageManager,
) => {
  const answer = (
    await rl.question(
      `Package manager for generated commands and sandbox install (${PACKAGE_MANAGERS.join("/")}) [${detectedPackageManager}] `,
    )
  )
    .trim()
    .toLowerCase();

  if (!answer) {
    return detectedPackageManager;
  }

  if (isPackageManager(answer)) {
    return answer;
  }

  console.log(`Unsupported package manager "${answer}", using ${detectedPackageManager}.`);
  return detectedPackageManager;
};

const askRunner = async (
  rl: ReturnType<typeof createInterface>,
  detectedRunner: ReviewRunner,
) => {
  const answer = (await rl.question(`Default review runner (codex/claude-code) [${detectedRunner}] `))
    .trim()
    .toLowerCase();

  if (!answer) {
    return detectedRunner;
  }

  if (isReviewRunner(answer)) {
    return answer;
  }

  console.log(`Unsupported runner "${answer}", using ${detectedRunner}.`);
  return detectedRunner;
};

const runCliCommand = async (commandArgs: string[]) => {
  const child = spawn(process.execPath, [process.argv[1] ?? "sandcastle-review", ...commandArgs], {
    stdio: "inherit",
  });

  const exitCode = await new Promise<number>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? 1));
  });

  return exitCode;
};

let packageManager = parsePackageManager();
let runner = parseRunner();

if (canPrompt() && !flags.has("--package-manager")) {
  const rl = createInterface({ input, output });
  try {
    packageManager = await askPackageManager(rl, packageManager);
  } finally {
    rl.close();
  }
}

if (canPrompt() && !flags.has("--runner")) {
  const rl = createInterface({ input, output });
  try {
    runner = await askRunner(rl, runner);
  } finally {
    rl.close();
  }
}

const updatePackageJson = async () => {
  const packageJsonPath = path.join(cwd, "package.json");

  if (!existsSync(packageJsonPath)) {
    console.log("skip package.json scripts (package.json not found)");
    return;
  }

  const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8")) as {
    scripts?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };

  packageJson.scripts = {
    ...packageJson.scripts,
    ...getGeneratedScripts(),
  };

  await writeFile(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`);
  console.log("update package.json scripts");
};

const updateGitignore = async () => {
  const gitignorePath = path.join(cwd, ".gitignore");
  const existing = existsSync(gitignorePath) ? await readFile(gitignorePath, "utf8") : "";
  const next = mergeGitignoreEntries(existing, getGeneratedGitignoreEntries());

  if (next === existing) {
    console.log("skip .gitignore (already ignores local review artifacts)");
    return;
  }

  await writeFile(gitignorePath, next);
  console.log("update .gitignore");
};

const configPath = path.join(cwd, "sandcastle.config.mjs");
if (!existsSync(configPath) || force) {
  const config = {
    baseRef: defaultBaseRef,
    runner,
    imageName: "sandcastle:review",
    packageManager,
    installCommand: getSandboxInstallCommand(packageManager),
    model: DEFAULT_REVIEW_CONFIG.model,
    fastModel: DEFAULT_REVIEW_CONFIG.fastModel,
    claudeModel: DEFAULT_REVIEW_CONFIG.claudeModel,
    fastServiceTier: DEFAULT_REVIEW_CONFIG.fastServiceTier,
    codexCliVersion: DEFAULT_REVIEW_CONFIG.codexCliVersion,
    claudeCodeVersion: DEFAULT_REVIEW_CONFIG.claudeCodeVersion,
  };

  await writeFile(
    configPath,
    [
      `export default ${JSON.stringify(config, null, 2)};`,
      "",
    ].join("\n"),
  );
  console.log("write sandcastle.config.mjs");
} else {
  console.log("skip sandcastle.config.mjs (already exists)");
}

await updatePackageJson();
await updateGitignore();

console.log("");
console.log("Next steps:");
console.log(`  ${getBuildCommand(packageManager)}`);
console.log(`  ${getReviewCommand(packageManager, defaultBaseRef)}`);

if (canPrompt()) {
  const rl = createInterface({ input, output });
  try {
    const buildNow = await askYesNo(rl, "Build the Sandcastle Docker image now?", false);

    if (!buildNow) {
      process.exit(0);
    }

    rl.pause();
    const buildExitCode = await runCliCommand(["build-image"]);
    rl.resume();

    if (buildExitCode !== 0) {
      process.exit(buildExitCode);
    }

    const reviewNow = await askYesNo(rl, "Run the first review now?", false);

    if (!reviewNow) {
      process.exit(0);
    }

    const baseRef = await askText(rl, "Base branch/ref for review", defaultBaseRef);
    const reviewArgs = ["run", "--base", baseRef];

    rl.pause();
    const reviewExitCode = await runCliCommand(reviewArgs);
    rl.resume();
    process.exit(reviewExitCode);
  } finally {
    rl.close();
  }
}
